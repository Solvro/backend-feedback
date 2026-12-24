"""Only the publishing code ends "publishing", and it always can."""

from datetime import timedelta
from unittest.mock import patch

from django.urls import reverse
from django.utils import timezone

from reports import (
    deliveries,
    publishing,
    receipts,
    retention,
    webhook,
    withdrawal,
    worker,
    workflow,
)
from reports.models import Delivery, Report

from .base import age
from .test_review import ReviewTestCase

Status = Report.Status
SURE = {"sure": "yes"}


class GiveUpTestCase(ReviewTestCase):
    def setUp(self):
        super().setUp()
        self.chosen = self.report.pictures.get(position=2)
        self.report.pictures.filter(pk=self.chosen.pk).update(ticked=True)

    def stick(self, *, saved):
        """The answer never came and GitHub cannot be asked."""
        self.github.on_create = ["lost" if saved else 502]
        self.github.on_read = [502] * 5
        publishing.begin(self.report)
        worker.run_next()
        Delivery.objects.update(run_after=timezone.now())
        worker.run_next()
        self.github.on_read = []
        self.report.refresh_from_db()
        self.assertEqual(self.report.deliveries.get().state, "needs_look")

    def picture_status(self):
        address = self.chosen.public_url.removeprefix("https://feedback.example")
        return self.client.get(address).status_code


class OnlyThePublisherTests(GiveUpTestCase):
    def test_no_other_way_out(self):
        publishing.begin(self.report)
        for status in Status:
            with self.subTest(status=status):
                self.assertFalse(workflow.can_transition(self.report, status))
                with self.assertRaises(workflow.InvalidTransition):
                    workflow.transition(self.report, status)

    def test_the_list_and_the_webhook(self):
        publishing.begin(self.report)
        self.client.post(
            reverse("admin:reports_report_changelist"),
            {"action": "reject_selected", "_selected_action": [self.report.pk]},
        )
        Report.objects.update(github_number=7)
        webhook._apply("solvro/example", 7, Status.RESOLVED, timezone.now())
        self.report.refresh_from_db()
        self.assertEqual(self.report.status, "publishing")


class GiveUpTests(GiveUpTestCase):
    def test_a_text_that_may_be_public(self):
        self.stick(saved=True)
        self.assertEqual(self.picture_status(), 200)
        self.assertContains(self.page(), "Nie wiadomo, czy tekst jest na GitHubie")
        self.assertEqual(self.decide("give_up").status_code, 422)
        self.assertEqual(self.report.status, "publishing")

        self.assertEqual(self.decide("give_up", **SURE).status_code, 302)
        self.assertEqual(self.report.status, "new")
        self.assertEqual(self.picture_status(), 404)
        self.assertContains(self.page(), "Tekst może być na GitHubie")
        self.assertContains(self.page(), "https://github.com/Solvro/example/issues?q=")
        stuck = reverse("admin:reports_report_changelist") + "?queue=stuck"
        self.assertContains(self.client.get(stuck), self.report.number)
        self.assertEqual(self.decide("give_up", **SURE).status_code, 422)
        self.assertFalse(worker.run_next())
        # Somebody looked there.
        self.decide("nothing_left")
        self.assertNotContains(self.page(), "Tekst może być na GitHubie")
        self.assertNotContains(self.client.get(stuck), self.report.number)
        self.assertEqual(self.decide("nothing_left").status_code, 422)

    def test_a_text_that_certainly_stayed_here(self):
        self.github.on_create = [429]
        publishing.begin(self.report)
        worker.run_next()
        self.assertContains(self.page(), "Na GitHuba nic jeszcze nie trafiło")
        self.decide("give_up")
        self.assertEqual(self.report.status, "new")
        self.assertEqual(self.report.maybe_left, [])
        self.assertNotContains(self.page(), "Tekst może być na GitHubie")

    def test_not_while_a_worker_sends(self):
        publishing.begin(self.report)
        deliveries.claim()
        with self.assertRaises(publishing.PublishError):
            publishing.give_up(self.report)

    def test_withdrawing_afterwards_still_looks_on_github(self):
        for again in (False, True):
            with self.subTest(published_again=again):
                self.open_report()
                self.github.issues.clear()
                self.stick(saved=True)
                self.decide("give_up", **SURE)
                if again:
                    publishing.begin(self.report)
                    worker.run_next()
                self.assertFalse(withdrawal.withdraw(self.report))
                Delivery.objects.update(run_after=timezone.now())
                worker.run_next()
                titles = [issue["title"] for issue in self.github.issues]
                self.assertEqual(titles, [withdrawal.TITLE] * (2 if again else 1))
                self.assertFalse(Report.objects.filter(pk=self.report.pk).exists())

    def test_the_receipt_page_says_what_we_do_not_know(self):
        secret, self.report.receipt_hash = receipts.new()
        self.report.save()
        self.stick(saved=True)
        self.decide("give_up", **SURE)
        page = self.client.post("/r", {"secret": secret})
        self.assertContains(page, "nie wiemy na pewno")

    def test_the_retention_time_ends_it(self):
        self.stick(saved=True)
        with self.captureOnCommitCallbacks(execute=True):
            age(self.report, days=100)
            retention.purge()
        self.report.refresh_from_db()
        self.assertEqual(self.report.status, "rejected")
        self.assertFalse(hasattr(self.report, "published_copy"))
        self.assertEqual(self.files(), [])
        self.assertEqual(self.picture_status(), 404)
        self.assertContains(self.page(), "Tekst może być na GitHubie")
        self.assertEqual(retention.purge(), (0, 0))


class RenamedRepositoryTests(GiveUpTestCase):
    def test_a_redirect_saves_nothing(self):
        self.github.on_create = [301]
        self.decide("publish", **self.form())
        worker.run_next()
        self.report.refresh_from_db()
        self.assertEqual(self.report.status, "new")
        self.assertContains(self.page(), "zmieniło nazwę")

    def test_the_new_address_is_accepted(self):
        self.stick(saved=True)
        self.app.github_repo = "Solvro/renamed"
        self.app.save()
        address = "https://github.com/Solvro/renamed/issues/7"
        self.decide("found", github_url=address)
        self.assertEqual(self.report.status, "published")
        self.assertEqual(self.report.published_copy.repo, "Solvro/renamed")


class StalledWorkerTests(GiveUpTestCase):
    """One worker sleeps for longer than its lease."""

    def overtake(self):
        Delivery.objects.update(lease_until=timezone.now() - timedelta(seconds=1))
        worker.run_next()

    def test_before_sending_it_sends_nothing(self):
        publishing.begin(self.report)
        job = deliveries.claim()
        mark = publishing._set_maybe_sent

        def stall(copy, value):
            mark(copy, value)
            with patch("reports.publishing._set_maybe_sent", mark):
                self.overtake()

        with patch("reports.publishing._set_maybe_sent", stall):
            worker.run(job)
        self.report.refresh_from_db()
        self.assertEqual(self.report.status, "published")
        self.assertEqual(len(self.github.created), 1)

    def test_while_sending_only_one_text_stays(self):
        publishing.begin(self.report)
        job = deliveries.claim()
        post = self.github.post

        def stall(*args, **kwargs):
            with patch("reports.github.requests.post", post):
                self.overtake()
            return post(*args, **kwargs)

        with patch("reports.github.requests.post", stall):
            worker.run(job)
        self.report.refresh_from_db()
        self.assertEqual(self.report.status, "published")
        first, second = self.github.issues
        self.assertEqual(self.report.github_url, first["html_url"])
        self.assertEqual(second["title"], publishing.STRAY_TITLE)
        self.assertNotIn("Jan Kowalski", second["body"])
        self.assertEqual(second["state"], "closed")
