from datetime import datetime, timedelta
from unittest.mock import patch

from django.test import RequestFactory, SimpleTestCase, override_settings
from django.utils import timezone

from applications.models import Application
from reports import limits, network, workflow
from reports.models import AddressMinute, AddressSalt, Report

from .base import ANSWER, ORIGIN, ServiceTestCase, age

CAMPUS, ELSEWHERE = "156.17.1.1", "203.0.113.7"


class SharedNetworkTests(ServiceTestCase):
    def send_from(self, address, app=None, **overrides):
        payload = self.payload(**overrides)
        response = self.send(payload, app=app, REMOTE_ADDR=address)
        if response.status_code != 201:
            return response, None
        return response, self.report_of(payload, app)

    def fill(self, count, address=CAMPUS, app=None, set_aside=""):
        """Earlier reports from one address, without sending each of them."""
        _, first = self.send_from(address, app)
        Report.objects.bulk_create(
            Report(
                application=first.application,
                message="x",
                ip_hash=first.ip_hash,
                set_aside=set_aside,
            )
            for _ in range(count - 1)
        )

    def test_spam_never_affects_anybody_else(self):
        other_app = Application.objects.create(name="Other", allowed_origins=[ORIGIN])
        for _ in range(5):
            _, report = self.send_from(CAMPUS)
            workflow.mark_spam(report)
        for app in (None, other_app):
            response, report = self.send_from(CAMPUS, app)
            self.assertEqual(response.status_code, 201)
            self.assertEqual((report.status, report.set_aside), ("new", ""))

    def test_above_sixty_an_hour_reports_are_set_aside(self):
        self.fill(59)
        _, sixtieth = self.send_from(CAMPUS)
        self.assertEqual(sixtieth.set_aside, "")
        response, next_one = self.send_from(CAMPUS)
        self.assertEqual(next_one.set_aside, "address")
        self.assertEqual(next_one.status, "new")
        # The reporter cannot tell.
        body = response.json()
        self.assertEqual(set(body), ANSWER)
        self.assertEqual((body["state"], body["public_url"]), ("received", None))
        self.assertTrue(body["receipt"])
        _, elsewhere = self.send_from(ELSEWHERE)
        self.assertEqual(elsewhere.set_aside, "")
        for report in Report.objects.all():
            age(report, hours=1, minutes=1)
        _, later = self.send_from(CAMPUS)
        self.assertEqual(later.set_aside, "")

    def test_one_address_cannot_use_up_an_applications_allowance(self):
        self.fill(limits.USUAL_PER_ADDRESS_HOUR)
        for _ in range(3):
            self.send_from(CAMPUS)
        self.fill(limits.USUAL_PER_APPLICATION_HOUR, set_aside="address")
        self.assertLess(
            Report.objects.filter(set_aside="").count(),
            limits.USUAL_PER_APPLICATION_HOUR,
        )
        _, elsewhere = self.send_from(ELSEWHERE)
        self.assertEqual(elsewhere.set_aside, "")

    def test_a_flood_from_many_addresses_is_set_aside_not_refused(self):
        Report.objects.bulk_create(
            Report(application=self.app, message="x", ip_hash=str(i))
            for i in range(limits.USUAL_PER_APPLICATION_HOUR)
        )
        response, report = self.send_from(ELSEWHERE)
        self.assertEqual(response.status_code, 201)
        self.assertEqual(report.set_aside, "application")

    def test_only_above_six_hundred_an_hour_are_requests_refused(self):
        now = timezone.now().replace(second=30)
        with patch("django.utils.timezone.now", return_value=now) as clock:
            self.send_from(CAMPUS)
            AddressMinute.objects.update(count=399)
            clock.return_value = now + timedelta(minutes=20)
            self.send_from(CAMPUS)
            AddressMinute.objects.filter(count=1).update(count=200)
            self.assertEqual(self.send_from(CAMPUS)[0].status_code, 201)

            response, _ = self.send_from(CAMPUS)
            self.assertRefused(response, "rate_limited", 429)
            wait = response.json()["retry_after"]
            self.assertEqual(response["Retry-After"], str(wait))
            self.assertAlmostEqual(wait, 40 * 60, delta=60)
            self.assertEqual(self.send_from(ELSEWHERE)[0].status_code, 201)

            clock.return_value += timedelta(seconds=wait)
            self.assertEqual(self.send_from(CAMPUS)[0].status_code, 201)

    def test_refused_requests_count_against_nobody_elses_website(self):
        for _ in range(3):
            self.send(origin="https://evil.example", REMOTE_ADDR=CAMPUS)
        self.assertFalse(AddressMinute.objects.exists())

    def test_many_links_are_set_aside(self):
        links = " ".join(f"https://example.com/{i}" for i in range(6))
        self.assertEqual(self.send_from(CAMPUS, message=links)[1].set_aside, "links")
        five = links.rsplit(" ", 1)[0]
        _, report = self.send_from(CAMPUS, message=five)
        self.assertEqual(report.set_aside, "")

    def test_a_moderator_takes_a_report_back(self):
        self.fill(60)
        _, report = self.send_from(CAMPUS)
        workflow.take_back(report)
        report.refresh_from_db()
        self.assertEqual((report.set_aside, report.status), ("", "new"))


class AddressTests(ServiceTestCase):
    def test_the_address_is_stored_only_as_a_hash(self):
        self.send(REMOTE_ADDR=ELSEWHERE)
        self.assertRegex(Report.objects.get().ip_hash, r"^[0-9a-f]{64}$")

    def test_the_salt_changes_every_week_and_the_old_one_is_deleted(self):
        request = RequestFactory().get("/", REMOTE_ADDR=ELSEWHERE)
        monday = timezone.make_aware(datetime(2026, 12, 21, 0, 5))
        hashes = []
        for days in (0, 6, 7):
            now = monday + timedelta(days=days)
            with patch("django.utils.timezone.now", return_value=now):
                hashes.append(network.address_hash(request))
        self.assertEqual(hashes[0], hashes[1])
        self.assertNotEqual(hashes[1], hashes[2])
        salt = AddressSalt.objects.get()
        self.assertEqual(str(salt.week), "2026-12-28")
        self.assertEqual(len(salt.salt), 64)

    def test_old_counts_are_forgotten(self):
        self.send()
        AddressMinute.objects.update(minute=timezone.now() - timedelta(hours=3))
        network.forget_old_counts()
        self.assertFalse(AddressMinute.objects.exists())


class ClientAddressTests(SimpleTestCase):
    def address(self, forwarded, proxies):
        request = RequestFactory().get(
            "/", REMOTE_ADDR="10.0.0.1", headers={"X-Forwarded-For": forwarded}
        )
        with override_settings(NUM_PROXIES=proxies):
            return network.client_ip(request)

    def test_only_configured_proxies_are_trusted(self):
        self.assertEqual(self.address("1.1.1.1, 2.2.2.2", 0), "10.0.0.1")
        self.assertEqual(self.address("1.1.1.1, 2.2.2.2", 1), "2.2.2.2")
        self.assertEqual(self.address("1.1.1.1, 2.2.2.2", 2), "1.1.1.1")

    def test_a_number_that_does_not_fit_is_reported_once(self):
        for forwarded, proxies in (("1.1.1.1", 0), ("1.1.1.1", 2), ("", 1)):
            with self.subTest(forwarded=forwarded, proxies=proxies):
                network._warn_about_proxies.cache_clear()
                with self.assertLogs("reports.network", "WARNING") as logs:
                    for _ in range(3):
                        self.address(forwarded, proxies)
                self.assertEqual(len(logs.output), 1)
                self.assertNotIn("1.1.1.1", logs.output[0])

    def test_one_ipv6_connection_is_one_address(self):
        one = network.one_connection
        self.assertEqual(one("2001:db8:1:2::1"), one("2001:db8:1:2:ffff::9"))
        self.assertNotEqual(one("2001:db8:1:2::1"), one("2001:db8:1:3::1"))
        self.assertEqual(one("::ffff:156.17.1.1"), CAMPUS)
