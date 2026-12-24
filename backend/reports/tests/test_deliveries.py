import json
from datetime import timedelta
from unittest.mock import patch

import requests
from django.core.cache import cache
from django.core.management import call_command
from django.test import override_settings
from django.utils import timezone

from reports import deliveries, publishing, worker
from reports.models import Delivery, PublishedCopy, Report
from users.models import User

from .base import (
    PREVIEW_ORIGIN,
    FakeDiscord,
    FakeGitHub,
    FakeResponse,
    ServiceTestCase,
)

State = Delivery.State
Status = Report.Status


class Killed(BaseException):
    """The process ends here; nothing after this line runs."""


# Nothing listens there: a request that no fake catches fails at once.
nowhere = override_settings(GITHUB_TOKEN="t0ken", GITHUB_API_URL="http://127.0.0.1:9")


@nowhere
class DeliveryTestCase(ServiceTestCase):
    def setUp(self):
        super().setUp()
        self.user = User.objects.create_user(email="mod@example.com")

    def begin(self, report=None):
        self.report = publishing.begin(report or self.stored(), actor=self.user)
        self.delivery = self.report.deliveries.filter(kind="publish").first()
        return self.delivery

    def pass_time(self, **delta):
        """Move every waiting job closer instead of moving the clock."""
        for job in Delivery.objects.all():
            job.run_after -= timedelta(**delta)
            if job.lease_until:
                job.lease_until -= timedelta(**delta)
            job.save()

    def look(self):
        self.report = Report.objects.get(pk=self.report.pk)
        self.delivery.refresh_from_db()
        return self.report.status, self.delivery.state


class QueueTests(DeliveryTestCase):
    def test_two_workers_never_take_the_same_job(self):
        job = self.begin()
        # Both saw the job as due before either took it.
        first, second = deliveries.take(job.pk), deliveries.take(job.pk)
        self.assertEqual(first, job)
        self.assertIsNone(second)
        self.assertIsNone(deliveries.claim())

    def test_a_job_of_a_dead_worker_is_taken_over(self):
        self.begin()
        dead = deliveries.claim()
        self.pass_time(minutes=6)
        heir = deliveries.claim()
        self.assertEqual((heir.pk, heir.attempts), (dead.pk, 2))
        # The first worker was only slow. It may not touch the job any more.
        self.assertFalse(deliveries.keep(dead))
        self.assertFalse(deliveries.settle(dead, State.FAILED, "x"))
        self.assertTrue(deliveries.keep(heir))

    def test_a_worker_that_lost_its_job_sends_nothing(self):
        self.begin()
        slow = deliveries.claim()
        self.pass_time(minutes=6)
        deliveries.claim()
        with FakeGitHub() as github:
            worker.run(slow)
        self.assertEqual(github.created, [])
        self.assertEqual(self.look(), ("publishing", "running"))

    def test_a_slow_refusal_does_not_undo_what_another_worker_published(self):
        self.begin()
        report = Report.objects.get(pk=self.report.pk)
        publishing.finish(self.report, "https://github.com/Solvro/example/issues/7", 7)
        publishing.give_back(report, "x")
        self.assertEqual(self.look()[0], "published")
        self.assertTrue(PublishedCopy.objects.exists())

    def test_stalled_jobs_are_noticed(self):
        self.begin()
        self.assertFalse(deliveries.is_stalled())
        self.pass_time(minutes=6)
        self.assertTrue(deliveries.is_stalled())


class PublishingJobTests(DeliveryTestCase):
    def run_all(self):
        while worker.run_next():
            pass

    def test_publishing(self):
        self.begin()
        with FakeGitHub() as github:
            self.run_all()
            self.run_all()
        self.assertEqual(len(github.created), 1)
        self.assertEqual(self.look(), ("published", "done"))
        self.assertEqual(self.report.published_by, self.user)

    def test_a_crash_after_github_accepted_creates_no_second_issue(self):
        for origin in (None, PREVIEW_ORIGIN):
            with self.subTest(origin=origin), FakeGitHub() as github:
                payload = self.payload()
                self.send(payload, **({"origin": origin} if origin else {}))
                self.begin(self.report_of(payload))
                with (
                    patch("reports.publishing.finish", side_effect=Killed),
                    self.assertRaises(Killed),
                ):
                    worker.run_next()
                self.assertEqual(self.look(), ("publishing", "running"))
                self.pass_time(minutes=6)
                self.run_all()
                self.assertEqual(len(github.created), 1)
                self.assertEqual(self.look(), ("published", "done"))

    def test_a_crash_before_the_job_was_closed(self):
        self.begin()
        with FakeGitHub() as github:
            with (
                patch("reports.deliveries.settle", side_effect=Killed),
                self.assertRaises(Killed),
            ):
                worker.run_next()
            self.pass_time(minutes=6)
            self.run_all()
        self.assertEqual(len(github.created), 1)
        self.assertEqual(self.look(), ("published", "done"))

    def test_an_old_job_never_sends_a_newer_copy(self):
        self.begin()
        old = deliveries.claim()
        publishing.give_back(self.report, "x")
        new = publishing.begin(self.report, actor=self.user).deliveries.first()
        self.assertNotEqual(new, old)
        with FakeGitHub() as github:
            worker.run(old)
            self.assertEqual(github.created, [])
            self.run_all()
        self.assertEqual(len(github.created), 1)

    def test_retries_wait_longer_and_the_error_is_visible(self):
        self.begin()
        with FakeGitHub(on_create=[503]) as github:
            self.run_all()
            self.assertEqual(self.look(), ("publishing", "queued"))
            self.assertEqual(self.delivery.last_error, publishing.NO_ANSWER)
            wait = self.delivery.run_after - timezone.now()
            self.assertGreater(wait, timedelta(seconds=55))
            self.pass_time(minutes=1)
            self.run_all()
        self.assertEqual(len(github.created), 2)
        self.assertEqual(self.look(), ("published", "done"))
        self.assertEqual(self.delivery.last_error, "")

    def test_a_rate_limit_is_respected(self):
        self.begin()
        limited = FakeResponse(403, {}, {"Retry-After": "1800"})
        with FakeGitHub(), patch("reports.github.requests.post", return_value=limited):
            self.run_all()
        self.look()
        wait = self.delivery.run_after - timezone.now()
        self.assertGreater(wait, timedelta(minutes=29))

    def test_a_refusal_returns_the_report(self):
        self.begin()
        with FakeGitHub(on_create=[404, 404]):
            self.run_all()
        self.assertEqual(self.look(), ("new", "failed"))
        self.assertIn("Solvro/example", self.delivery.last_error)
        with FakeGitHub():
            self.begin(self.report)
            self.run_all()
        self.assertEqual(self.look(), ("published", "done"))

    def test_after_the_last_attempt(self):
        for answer, expected in (
            (503, ("publishing", "needs_look")),
            (429, ("new", "failed")),
        ):
            many = [answer] * (deliveries.MAX_ATTEMPTS + 3)
            with self.subTest(answer=answer), FakeGitHub(on_create=many) as github:
                self.begin()
                for _ in range(deliveries.MAX_ATTEMPTS + 2):
                    self.run_all()
                    self.pass_time(days=1)
                self.assertEqual(self.look(), expected)
                self.assertTrue(self.delivery.last_error)
                self.assertEqual(len(github.created), deliveries.MAX_ATTEMPTS)

    def test_a_job_that_keeps_stopping_the_worker_ends(self):
        self.begin()
        with (
            FakeGitHub(),
            patch("reports.publishing.attempt", side_effect=Killed) as attempt,
        ):
            for _ in range(deliveries.MAX_ATTEMPTS):
                with self.assertRaises(Killed):
                    worker.run_next()
                self.pass_time(days=1)
            self.run_all()
        self.assertEqual(attempt.call_count, deliveries.MAX_ATTEMPTS)
        self.assertEqual(self.look(), ("new", "failed"))
        self.assertEqual(self.delivery.last_error, worker.INTERRUPTED)

    def test_an_unexpected_error_is_not_quoted(self):
        self.begin()
        with (
            patch("reports.publishing.attempt", side_effect=ValueError("sekret")),
            self.assertLogs("reports.worker", "ERROR") as logs,
        ):
            self.run_all()
        self.assertEqual(self.look(), ("publishing", "queued"))
        self.assertEqual(self.delivery.last_error, worker.UNEXPECTED)
        self.assertNotIn("sekret", " ".join(logs.output))


class NeedsALookTests(DeliveryTestCase):
    def setUp(self):
        super().setUp()
        self.github = FakeGitHub(on_create=["lost"])
        self.github.__enter__()
        self.addCleanup(self.github.__exit__, None, None, None)
        self.begin()
        worker.run_next()
        self.pass_time(minutes=1)
        cache.clear()
        self.github.on_read = [500]
        worker.run_next()

    def test_an_inconclusive_check_needs_a_look(self):
        self.assertEqual(self.look(), ("publishing", "needs_look"))
        self.assertEqual(self.delivery.last_error, publishing.CANNOT_TELL)
        self.pass_time(days=9)
        self.assertFalse(worker.run_next())
        self.assertEqual(len(self.github.created), 1)

    def test_checking_again(self):
        publishing.check_again(self.report, actor=self.user)
        worker.run_next()
        self.assertEqual(self.look(), ("published", "done"))
        self.assertEqual(len(self.github.created), 1)

    def test_a_person_found_it(self):
        for wrong in (
            "https://github.com/Solvro/other/issues/7",
            "https://github.com/Solvro/example/pull/7",
            "https://github.com/Solvro/example/issues/7?x=1",
            "https://github.com.evil.example/Solvro/example/issues/7",
            "javascript:alert(1)",
            "",
        ):
            with self.subTest(wrong=wrong), self.assertRaises(publishing.PublishError):
                publishing.found_at(self.report, wrong)
        url = "https://github.com/Solvro/example/issues/7"
        publishing.found_at(self.report, f" {url}\n", actor=self.user)
        self.assertEqual(self.look(), ("published", "done"))
        self.assertEqual((self.report.github_url, self.report.github_number), (url, 7))

    def test_a_person_says_it_is_not_there(self):
        self.github.issues.clear()
        publishing.send_again(self.report, actor=self.user)
        worker.run_next()
        self.assertEqual(self.look(), ("published", "done"))
        self.assertEqual(len(self.github.created), 2)
        with self.assertRaises(publishing.PublishError):
            publishing.send_again(self.report)


class DiscordTests(DeliveryTestCase):
    def setUp(self):
        super().setUp()
        self.app.discord_channel_id = "123456789"
        self.app.save()

    def test_the_summary_says_nothing_private(self):
        self.report = self.stored(
            message="Tajna treść", person={"name": "Jan Kowalski", "email": "j@x.pl"}
        )
        with FakeDiscord() as discord:
            worker.run_next()
        ((url, sent, options),) = discord.messages
        self.assertEqual(url, "https://discord.com/api/v10/channels/123456789/messages")
        self.assertEqual(options["headers"]["Authorization"], "Bot b0t")
        self.assertEqual(
            sent["content"],
            f"Nowe zgłoszenie **{self.report.number}**\n"
            "Rodzaj: Błąd\n"
            "Aplikacja: Example\n"
            "https://feedback.example/admin/reports/report/"
            f"{self.report.pk}/change/",
        )
        self.assertEqual(sent["allowed_mentions"], {"parse": []})
        everything = json.dumps(sent, ensure_ascii=False)
        for private in ("Tajna", "Kowalski", "j@x.pl", "3f2a", "Analiza"):
            self.assertNotIn(private, everything)
        self.report.refresh_from_db()
        self.assertEqual(self.report.discord_message_id, "998877")
        self.assertEqual(self.report.deliveries.get().state, "done")

    def test_reports_set_aside_and_repeats_send_nothing(self):
        links = " ".join(f"https://example.com/{i}" for i in range(6))
        self.stored(message=links)
        self.assertFalse(Delivery.objects.exists())
        payload = self.payload()
        self.send(payload)
        self.send(payload)
        self.assertEqual(Delivery.objects.count(), 1)

    def test_no_channel_no_message(self):
        self.app.discord_channel_id = ""
        self.app.save()
        self.stored()
        self.assertFalse(Delivery.objects.exists())

    def test_failures(self):
        slow_down = FakeResponse(429, {}, {"Retry-After": "0.5"})
        for answer, state in (
            (403, "failed"),
            (404, "failed"),
            (503, "queued"),
            (slow_down, "queued"),
            (requests.ConnectionError("sekret"), "queued"),
        ):
            with self.subTest(answer=answer), FakeDiscord(answer):
                Delivery.objects.all().delete()
                self.stored()
                worker.run_next()
                job = Delivery.objects.get()
                self.assertEqual(job.state, state)
                self.assertTrue(job.last_error)
                self.assertNotIn("sekret", job.last_error)

    def test_a_missing_token_is_visible_and_can_be_repaired(self):
        self.stored()
        worker.run_next()
        job = Delivery.objects.get()
        self.assertEqual(job.state, "failed")
        self.assertIn("DISCORD_BOT_TOKEN", job.last_error)
        deliveries.again(job)
        with FakeDiscord():
            call_command("work", "--once")
        job.refresh_from_db()
        self.assertEqual((job.state, job.last_error), ("done", ""))
