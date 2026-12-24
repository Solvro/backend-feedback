from datetime import timedelta
from unittest.mock import patch

import requests
from django.core.cache import cache
from django.db.models import F
from django.test import override_settings
from django.urls import reverse

from reports import direct, limits, publishing, withdrawal, worker
from reports.models import AddressMinute, PublishedCopy, Report
from users.models import User

from .base import (
    ORIGIN,
    PREVIEW_ORIGIN,
    FakeDiscord,
    FakeGitHub,
    ServiceTestCase,
    picture_bytes,
)

Status = Report.Status

HARMLESS = "Przycisk „Zakończ” nic nie robi. Było 4/10 punktów, jest 0%…"


@override_settings(GITHUB_TOKEN="t0ken", GITHUB_API_URL="http://127.0.0.1:9")
class DirectTests(ServiceTestCase):
    def setUp(self):
        super().setUp()
        self.app.pr_mode = "auto"
        self.app.discord_channel_id = "123456789"
        self.app.save()
        self.look()

    def look(self, *closed, origin=PREVIEW_ORIGIN, **answers):
        """The widget asks for the settings when it opens."""
        cache.delete_many(
            ["github:pr:solvro/example:12", "github:pause:solvro/example"]
        )
        with FakeGitHub(**answers) as github:
            github.closed_pulls.update(closed)
            self.assertIn(self.config(origin), ("directly", "after_review"))

    def report(
        self,
        files=None,
        *,
        origin=PREVIEW_ORIGIN,
        state="publishing",
        address=None,
        **over,
    ):
        payload = self.payload(**{"message": HARMLESS, **over})
        sender = "127.0.0.1"
        if address is not None:
            sender = f"198.51.{address // 256}.{address % 256}"
        response = self.send(payload, files, origin=origin, REMOTE_ADDR=sender)
        self.assertEqual(response.status_code, 201, response.content)
        self.assertEqual(response.json()["state"], state)
        self.assertIsNone(response.json()["public_url"])
        self.sent = payload
        return self.report_of(payload)

    def jobs(self, report):
        return sorted(report.deliveries.values_list("kind", "state"))

    def test_a_harmless_report_becomes_a_comment_without_a_moderator(self):
        report = self.report(person={"name": "Ada", "email": "ada@example.com"})
        self.assertEqual(self.jobs(report), [("publish", "queued")])
        with FakeGitHub() as github:
            worker.run_next()
        report.refresh_from_db()
        self.assertEqual(report.status, Status.PUBLISHED)
        self.assertIsNone(report.published_by)
        ((url, sent, _),) = github.created
        self.assertTrue(url.endswith("/repos/Solvro/example/issues/12/comments"))
        self.assertNotIn("Ada", sent["body"])
        self.assertNotIn("3f2a", sent["body"])

        again = self.send(self.sent, origin=PREVIEW_ORIGIN).json()
        self.assertEqual(again["state"], "publishing")
        self.assertEqual(again["public_url"], report.github_url)

    def test_everything_doubtful_waits_for_a_moderator(self):
        picture = {"pictures": [{"part": "p1", "origin": "page", "hidden": 0}]}
        for reason, files, changes in (
            ("picture", {"p1": picture_bytes()}, picture),
            ("address", None, {"message": "Zobacz https://example.com/x"}),
            ("address without a scheme", None, {"message": "Zobacz example.com"}),
            ("www", None, {"message": "Zobacz www.x"}),
            ("email", None, {"message": "Napisz do ada@example.com"}),
            ("local email", None, {"message": "Napisz do ada@pwr"}),
            ("number", None, {"message": "Indeks 26123"}),
            ("phone", None, {"message": "Zadzwoń: +48 601-234-567"}),
            ("phone in pairs", None, {"message": "71 (320) 22 77 1"}),
            ("hidden address", None, {"message": "exam\u200bple.\u200bcom"}),
            ("hidden number", None, {"message": "26\u200b12\u20603"}),
            ("wide digits", None, {"message": "２６１２３"}),
            ("another website", None, {"origin": ORIGIN}),
        ):
            with self.subTest(reason=reason):
                report = self.report(files, state="received", **changes)
                self.assertEqual(report.status, Status.NEW)
                self.assertEqual(self.jobs(report), [("discord", "queued")])

    def test_only_when_the_application_allows_it_and_it_can_work(self):
        for field, value in (("pr_mode", "moderated"), ("github_repo", "")):
            with self.subTest(field=field):
                before = getattr(self.app, field)
                setattr(self.app, field, value)
                self.app.save()
                self.report(state="received")
                self.assertEqual(self.config(), "after_review")
                setattr(self.app, field, before)
                self.app.save()
        with override_settings(GITHUB_TOKEN=""):
            self.report(state="received")
            self.assertEqual(self.config(), "after_review")
        self.assertEqual(self.config(), "directly")

    def config(self, origin=PREVIEW_ORIGIN):
        response = self.client.get(self.url("app-config"), headers={"Origin": origin})
        return response.json()["preview"]["publishes"]

    def test_a_pull_request_known_to_be_closed_is_not_promised(self):
        self.look(12)
        self.assertEqual(self.config(), "after_review")
        with patch("reports.github.requests.get") as github:
            report = self.report(state="received")
        self.assertEqual(github.call_count, 0)
        self.assertEqual(self.jobs(report), [("discord", "queued")])
        self.look()
        self.report()

    def test_a_missing_or_never_seen_pull_request_is_not_promised(self):
        self.look(on_read=[404])
        self.report(state="received")
        cache.clear()
        self.report(state="received")

    def test_while_github_is_silent_the_last_known_state_counts(self):
        self.look(on_read=[503])
        self.report()
        with patch("reports.github.requests.get") as github:
            self.assertEqual(self.config(), "directly")
        self.assertEqual(github.call_count, 0)
        cache.clear()
        self.look(on_read=[requests.ReadTimeout()])
        self.assertEqual(self.config(), "after_review")
        self.report(state="received")

    def test_a_closed_pull_request_gets_nothing(self):
        report = self.report()
        with FakeGitHub() as github:
            github.closed_pulls.add(12)
            worker.run_next()
        report.refresh_from_db()
        self.assertEqual(github.created, [])
        self.assertEqual(report.status, Status.NEW)
        self.assertFalse(PublishedCopy.objects.exists())
        # Now somebody has to decide, so they hear about it.
        self.assertEqual(
            self.jobs(report), [("discord", "queued"), ("publish", "failed")]
        )
        self.assertEqual(
            self.send(self.sent, origin=PREVIEW_ORIGIN).json()["state"], "received"
        )
        with FakeDiscord() as discord:
            worker.run_next()
        self.assertEqual(len(discord.messages), 1)
        # A moderator may still publish it there.
        with FakeGitHub() as github:
            github.closed_pulls.add(12)
            outcome = publishing.attempt(publishing.begin(report))
        self.assertEqual(outcome.result, publishing.Result.DONE)

    def test_an_unknown_pull_request_gets_nothing(self):
        report = self.report()
        with FakeGitHub(on_read=[404]) as github:
            worker.run_next()
        report.refresh_from_db()
        self.assertEqual((github.created, report.status), ([], Status.NEW))

    def test_when_github_does_not_answer_the_comment_waits(self):
        report = self.report()
        with FakeGitHub(on_read=[503]) as github:
            worker.run_next()
        self.assertEqual(github.created, [])
        self.assertEqual(self.jobs(report), [("publish", "queued")])

    def test_a_lost_answer_creates_no_second_comment(self):
        report = self.report()
        with FakeGitHub(on_create=["lost"]) as github:
            publishing.attempt(report)
            github.closed_pulls.add(12)
            report = Report.objects.get(pk=report.pk)
            self.assertEqual(publishing.attempt(report).result, publishing.Result.DONE)
        self.assertEqual(len(github.created), 1)

    def test_a_flood_waits_for_a_moderator(self):
        for i in range(limits.DIRECT_PER_PULL_REQUEST_HOUR):
            self.report(address=i)
        self.report(state="received", address=99)
        # Another pull request has its own allowance, but not without end.
        for number in (13, 14):
            origin = f"https://app-pr-{number}.example"
            self.look(origin=origin)
            for i in range(limits.DIRECT_PER_PULL_REQUEST_HOUR):
                self.report(origin=origin, address=20 * number + i)
        self.look(origin="https://app-pr-15.example")
        self.report(origin="https://app-pr-15.example", state="received", address=98)
        AddressMinute.objects.update(minute=F("minute") - timedelta(minutes=61))
        self.report()

    def test_one_address_cannot_go_on_by_withdrawing(self):
        for _ in range(limits.DIRECT_PER_ADDRESS_HOUR):
            withdrawal.withdraw(self.report())
        self.assertFalse(Report.objects.exists())
        self.report(state="received")
        self.report(address=5)

    def test_a_report_set_aside_is_answered_like_an_ordinary_one(self):
        self.app.pr_mode = "auto"
        for _ in range(limits.USUAL_PER_ADDRESS_HOUR):
            self.stored()
        report = self.report(state="received")
        self.assertEqual(report.set_aside, "address")
        self.assertEqual(self.jobs(report), [])

    def test_usual_texts_are_harmless(self):
        for text in (
            HARMLESS,
            "Nie działa: „Zapisz”.",
            "Wersja 2.10, krok 3/4",
            "24.12.2026 o 9:05 wynik to 12 z 30",
            "a.b",
            "Wynik znika.Trzeba odświeżyć",
            "Nie działa.Nic się nie dzieje...Proszę o pomoc",
            "Błąd w index.html i np.funkcja",
        ):
            self.assertTrue(direct.is_harmless(text), text)

    def test_real_addresses_are_found_in_every_spelling(self):
        for text in (
            "http://localhost",
            "ftp://x",
            "WWW.x",
            "Example.COM",
            "example.com/x",
            "example.com.",
            "example.com:80",
            "(example.pl)",
            "a.example.technology,b",
            "пример.рф",
            "example.xn--p1ai",
            "example.भारत",
            "example\uff0ecom",
            "example。com",
            "ada@pwr",
        ):
            self.assertFalse(direct.is_harmless(text), text)

    def test_the_setup_offers_it(self):
        self.client.force_login(
            User.objects.create_superuser(email="root@example.com", password="x")
        )
        page = self.client.get(
            reverse("admin:applications_application_change", args=[self.app.pk])
        )
        self.assertContains(page, '<option value="auto" selected>')
