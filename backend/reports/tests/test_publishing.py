from unittest.mock import patch

import requests
from django.core.cache import cache

from reports import publishing, rendering, workflow
from reports.models import Picture, PublishedCopy, Report
from reports.publishing import Result
from users.models import User

from .base import PREVIEW_ORIGIN, FakeGitHub, ServiceTestCase, picture_bytes

Status = Report.Status


class PublishingTests(ServiceTestCase):
    def setUp(self):
        super().setUp()
        self.report = self.stored(message="Wynik to 0%.")
        self.user = User.objects.create_user(email="mod@example.com")

    def publish(self):
        self.report = publishing.begin(self.report, actor=self.user)
        return publishing.attempt(self.report)

    def reasons(self):
        reasons = self.report.history.values_list("history_change_reason", flat=True)
        return [reason or "" for reason in reasons]

    def test_an_issue_and_its_copy(self):
        with FakeGitHub() as github:
            self.assertEqual(self.publish().result, Result.DONE)
        self.report.refresh_from_db()
        copy = self.report.published_copy
        ((url, payload, _),) = github.created
        self.assertEqual(url, "https://api.github.com/repos/Solvro/example/issues")
        self.assertEqual(
            payload,
            {"title": copy.title, "body": copy.body, "labels": ["feedback", "bug"]},
        )
        self.assertEqual(self.report.status, Status.PUBLISHED)
        self.assertEqual(self.report.published_by, self.user)
        self.assertEqual(self.report.github_number, 7)
        self.assertTrue(self.report.github_url.endswith("/issues/7"))

    def test_a_preview_report_becomes_a_comment(self):
        payload = self.payload()
        self.send(payload, origin=PREVIEW_ORIGIN)
        self.report = self.report_of(payload)
        with FakeGitHub() as github:
            self.assertEqual(self.publish().result, Result.DONE)
        ((url, sent, _),) = github.created
        self.assertTrue(url.endswith("/repos/Solvro/example/issues/12/comments"))
        self.assertEqual(set(sent), {"body"})
        self.report.refresh_from_db()
        self.assertIn("#issuecomment-", self.report.github_url)

    def test_the_copy_is_saved_before_sending(self):
        seen = []

        def look(*args, **kwargs):
            copy = PublishedCopy.objects.get()
            seen.append((copy.maybe_sent, copy.body, kwargs["json"]["body"]))
            raise requests.ReadTimeout

        with FakeGitHub(), patch("reports.github.requests.post", look):
            self.publish()
        ((maybe_sent, stored, sent),) = seen
        self.assertTrue(maybe_sent)
        self.assertEqual(stored, sent)

    def test_a_lost_answer_is_found_and_nothing_is_sent_twice(self):
        for origin in ("https://app.example", PREVIEW_ORIGIN):
            with self.subTest(origin=origin), FakeGitHub(on_create=["lost"]) as github:
                payload = self.payload()
                self.send(payload, origin=origin)
                self.report = self.report_of(payload)
                outcome = self.publish()
                self.assertEqual(outcome.result, Result.LATER)
                self.assertEqual(outcome.message, publishing.NO_ANSWER)
                self.report.refresh_from_db()
                self.assertEqual(self.report.status, Status.PUBLISHING)
                self.assertIn(publishing.NO_ANSWER, self.reasons())

                self.assertEqual(publishing.attempt(self.report).result, Result.DONE)
                self.assertEqual(len(github.created), 1)
                self.report.refresh_from_db()
                self.assertEqual(self.report.status, Status.PUBLISHED)
                self.assertTrue(self.report.github_url)

    def test_a_retry_sends_the_same_text(self):
        with FakeGitHub(on_create=[requests.ConnectionError()]) as github:
            self.publish()
            Report.objects.update(message="changed", public_title="changed")
            self.app.name = "Changed"
            self.app.save()
            self.report = Report.objects.get(pk=self.report.pk)
            self.assertEqual(publishing.attempt(self.report).result, Result.DONE)
        self.assertEqual(github.created[0][:2], github.created[1][:2])
        self.assertEqual(len(github.issues), 1)

    def test_only_our_own_exact_last_line_counts(self):
        line = rendering.last_line(self.report.number)
        with FakeGitHub(on_create=[502]) as github:
            self.publish()
            github.write(f"x\n\n{line}", author=1)
            github.write(f"{line}\n\nis what I saw")
            github.write(f"x\n\nsee {line}")
            github.write(f"x\n\n{rendering.last_line('SF-2222222222')}")
            self.assertEqual(publishing.attempt(self.report).result, Result.DONE)
        self.assertEqual(len(github.created), 2)

    def test_a_reporter_typing_another_reports_last_line(self):
        other = self.stored(message=rendering.last_line(self.report.number))
        with FakeGitHub(on_create=[None, "lost"]) as github:
            publishing.attempt(publishing.begin(other))
            self.publish()
            self.assertEqual(publishing.attempt(self.report).result, Result.DONE)
        self.assertEqual(len(github.created), 2)
        self.report.refresh_from_db()
        other.refresh_from_db()
        self.assertNotEqual(self.report.github_url, other.github_url)

    def test_an_inconclusive_check_creates_nothing(self):
        for reads in (
            [500],
            [requests.ConnectionError()],
            [None, 403],
            [None, requests.ReadTimeout()],
        ):
            with self.subTest(reads=reads), FakeGitHub(on_create=["lost"]) as github:
                self.report = self.stored()
                self.publish()
                cache.clear()
                github.on_read = list(reads)
                outcome = publishing.attempt(self.report)
                self.assertEqual(outcome.result, Result.NEEDS_LOOK)
                self.assertEqual(len(github.created), 1)
                self.report.refresh_from_db()
                self.assertEqual(self.report.status, Status.PUBLISHING)
                self.assertTrue(self.report.published_copy.maybe_sent)

    def test_a_check_that_cannot_see_everything_is_inconclusive(self):
        with FakeGitHub(on_create=["lost"]) as github:
            self.publish()
            for _ in range(500):
                github.write("somebody else's", author=1)
            outcome = publishing.attempt(self.report)
        self.assertEqual(outcome.result, Result.NEEDS_LOOK)

    def test_a_clear_refusal_drops_the_copy_and_restores_the_status(self):
        for before, status in (("new", 404), ("accepted", 401), ("new", 410)):
            with self.subTest(status=status):
                self.send_with_pictures(picture_bytes())
                self.report = Report.objects.first()
                Picture.objects.update(ticked=True)
                if before == "accepted":
                    workflow.accept(self.report)
                with FakeGitHub(on_create=[status, status]):
                    outcome = self.publish()
                self.assertEqual(outcome.result, Result.REFUSED)
                self.assertTrue(outcome.message)
                self.report.refresh_from_db()
                self.assertEqual(self.report.status, before)
                self.assertFalse(PublishedCopy.objects.exists())
                self.assertFalse(self.report.pictures.get().published)
                self.assertNotIn("nic nie wys", " ".join(self.reasons()).lower())

    def test_a_rate_limit_waits_and_keeps_the_copy(self):
        with FakeGitHub(on_create=[429]) as github:
            outcome = self.publish()
            self.assertEqual(outcome.result, Result.LATER)
            self.assertGreaterEqual(outcome.retry_after, 60)
            self.assertFalse(self.report.published_copy.maybe_sent)
            self.assertEqual(publishing.attempt(self.report).result, Result.DONE)
        self.assertEqual(github.reads, [])
        self.assertEqual(len(github.issues), 1)

    def test_refused_labels_do_not_stop_the_issue(self):
        with FakeGitHub(labels_refused=True) as github:
            self.assertEqual(self.publish().result, Result.DONE)
        self.assertEqual(len(github.issues), 1)
        self.assertNotIn("labels", github.created[1][1])

    def test_a_text_that_does_not_fit_is_refused_before_sending(self):
        self.report.public_body = "a" * 65_536
        self.report.save()
        expected = len(rendering.render_report(self.report).body) - 65_536
        with FakeGitHub() as github, self.assertRaises(publishing.PublishError) as e:
            self.publish()
        self.assertIn(str(expected), str(e.exception))
        self.assertEqual(github.created, [])
        self.report.refresh_from_db()
        self.assertEqual(self.report.status, Status.NEW)
        self.report.public_body = "a" * (65_536 - expected)
        self.report.save()
        with FakeGitHub():
            self.assertEqual(self.publish().result, Result.DONE)

    def test_only_ticked_pictures_get_a_public_address(self):
        self.send_with_pictures(picture_bytes(), picture_bytes())
        self.report = Report.objects.first()
        Picture.objects.filter(position=2).update(ticked=True)
        with FakeGitHub():
            self.publish()
        self.assertEqual(self.report.published_copy.pictures, [2])
        first, second = self.report.pictures.all()
        self.assertEqual((first.published, second.published), (False, True))
        self.assertIn(second.public_token, self.report.published_copy.body)
        self.assertNotIn(first.public_token, self.report.published_copy.body)

    def test_what_stops_publishing(self):
        with self.assertRaisesRegex(publishing.PublishError, "dostęp do GitHuba"):
            self.publish()
        with FakeGitHub():
            self.app.github_repo = ""
            self.app.save()
            self.report.refresh_from_db()
            with self.assertRaisesRegex(publishing.PublishError, "repozytorium"):
                self.publish()
            self.app.github_repo = "Solvro/example"
            self.app.save()
            self.report = Report.objects.get(pk=self.report.pk)
            workflow.reject(self.report)
            with self.assertRaises(publishing.PublishError):
                self.publish()


class WorkflowTests(ServiceTestCase):
    def test_changes_are_recorded_with_the_moderator(self):
        report = self.stored()
        user = User.objects.create_user(email="mod@example.com")
        workflow.reject(report, actor=user)
        report.refresh_from_db()
        self.assertEqual(report.status, Status.REJECTED)
        self.assertEqual(report.moderated_by, user)
        latest = report.history.first()
        self.assertEqual(latest.history_user, user)
        self.assertEqual(latest.history_change_reason, "Nowe → Odrzucone")

    def test_a_change_that_makes_no_sense(self):
        report = self.stored()
        workflow.mark_spam(report)
        with self.assertRaises(workflow.InvalidTransition):
            workflow.reject(report)
        workflow.reopen(report)
        self.assertEqual(report.status, Status.NEW)
