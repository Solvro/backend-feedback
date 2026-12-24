import json
import secrets
import threading
from datetime import timedelta
from functools import partial

from django.db import connection
from django.test import TransactionTestCase, override_settings, skipUnlessDBFeature
from django.utils import timezone

from reports import (
    deliveries,
    github,
    publishing,
    webhook,
    withdrawal,
    worker,
    workflow,
)
from reports.models import AddressMinute, Delivery, PublishedCopy, Report
from users.models import User

from .base import PREVIEW_ORIGIN, FakeGitHub, ServiceMixin


def call(work):
    return work()


# Nothing listens there: a request that no fake catches fails at once.
@override_settings(GITHUB_TOKEN="t0ken", GITHUB_API_URL="http://127.0.0.1:9")
@skipUnlessDBFeature("has_select_for_update_skip_locked")
class RaceTests(ServiceMixin, TransactionTestCase):
    """Real connections racing. SQLite has one writer, so this needs PostgreSQL."""

    def race(self, starters, work=None):
        """Run `work` with every starter, or that many times, all at once."""
        if isinstance(starters, int):
            calls = [work] * starters
        else:
            calls = [partial(work, starter) for starter in starters]
        barrier, results = threading.Barrier(len(calls)), []

        def runner(call):
            try:
                barrier.wait(10)
                results.append(call())
            finally:
                connection.close()

        threads = [threading.Thread(target=runner, args=[call]) for call in calls]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join(30)
        self.assertEqual(len(results), len(calls))
        return results

    def setUp(self):
        super().setUp()
        self.moderator = User.objects.create_user(email="mod@example.com")

    def test_many_workers_and_one_job_each(self):
        for _ in range(12):
            publishing_report = self.stored()
            deliveries.enqueue(publishing_report, "discord")

        def drain():
            taken = []
            while job := deliveries.claim():
                taken.append(job.pk)
            return taken

        taken = [pk for part in self.race(6, drain) for pk in part]
        self.assertEqual(len(taken), 12)
        self.assertEqual(len(set(taken)), 12)

    def test_two_moderators_publish_at_once(self):
        report = self.stored()

        def begin():
            try:
                publishing.begin(report)
            except publishing.PublishError:
                return 0
            return 1

        self.assertEqual(sum(self.race(4, begin)), 1)
        self.assertEqual(Delivery.objects.count(), 1)

    def test_only_one_of_several_decisions_counts(self):
        for _ in range(5):
            report = self.stored()

            def decide(work, report=report):
                try:
                    work(Report.objects.get(pk=report.pk))
                except (publishing.PublishError, workflow.InvalidTransition):
                    return 0
                return 1

            choices = [publishing.begin, workflow.reject, workflow.mark_spam]
            self.assertEqual(sum(self.race(choices * 2, decide)), 1)
            report.refresh_from_db()
            queued = report.deliveries.filter(kind="publish").exists()
            self.assertEqual(report.status == "publishing", queued)

    def test_the_same_call_from_github_arrives_several_times_at_once(self):
        report = self.stored()
        with FakeGitHub():
            publishing.attempt(publishing.begin(report))
        at = timezone.now()
        change = ("solvro/example", 7, Report.Status.RESOLVED, at)
        self.race(6, lambda: webhook._apply(*change))
        report.refresh_from_db()
        self.assertEqual(report.status, "resolved")
        self.assertEqual(report.history.filter(status="resolved").count(), 1)

    def test_withdrawing_while_a_worker_publishes(self):
        """Whoever is first, nothing of the report stays on GitHub or here."""
        for _ in range(12):
            report = self.stored()
            publishing.begin(report)
            with FakeGitHub() as fake:
                self.race([worker.run_next, partial(withdrawal.withdraw, report)], call)
                Delivery.objects.update(run_after=timezone.now() - timedelta(minutes=1))
                while worker.run_next():
                    pass
            self.assertFalse(Report.objects.exists())
            for issue in fake.issues:
                self.assertEqual(issue["title"], withdrawal.TITLE)

    def test_a_stuck_text_gets_only_one_answer(self):
        """Giving up, looking again, naming the address and withdrawing at once."""
        address = "https://github.com/Solvro/example/issues/7"
        for _ in range(8):
            report = self.stored()
            publishing.begin(report)
            PublishedCopy.objects.update(maybe_sent=True)
            Delivery.objects.update(state="needs_look")

            def answer(work, report=report):
                try:
                    work(Report.objects.get(pk=report.pk))
                except publishing.PublishError:
                    return 0
                return 1

            choices = [
                publishing.give_up,
                publishing.check_again,
                partial(publishing.found_at, url=address),
            ]
            self.race(choices * 2, answer)
            report.refresh_from_db()
            if report.status == "publishing":
                self.assertEqual(report.deliveries.get().state, "queued")
            else:
                self.assertIn(report.status, ("new", "published"))
                self.assertIn(report.deliveries.get().state, ("done", "failed"))
            self.race([publishing.give_up, withdrawal.withdraw], answer)
            report.refresh_from_db()
            self.assertEqual(report.status, "withdrawn")
            Report.objects.all().delete()

    def test_withdrawing_twice_at_once(self):
        report = self.stored()
        self.race(5, lambda: withdrawal.withdraw(report))
        self.assertFalse(Report.objects.exists())

    def test_the_same_report_sent_twice_at_once(self):
        payload = self.payload()
        answers = self.race(
            5,
            lambda: self.client_class().post(
                self.url(),
                {"report": json.dumps(payload)},
                headers={"Origin": "https://app.example"},
            ),
        )
        statuses = sorted(answer.status_code for answer in answers)
        self.assertEqual(statuses, [200, 200, 200, 200, 201])
        self.assertEqual(len({a.json()["number"] for a in answers}), 1)
        self.assertEqual(Report.objects.count(), 1)

    def test_no_word_of_a_report_can_reach_the_log_of_the_database(self):
        """PostgreSQL logs statements that fail, so here none does."""
        payload, failed = json.dumps(self.payload()), []

        def watch(execute, *args):
            try:
                return execute(*args)
            except Exception as error:
                failed.append(error)
                raise

        def send():
            with connection.execute_wrapper(watch):
                return self.client_class().post(
                    self.url(),
                    {"report": payload},
                    headers={"Origin": "https://app.example"},
                )

        self.race(8, send)
        self.assertEqual(failed, [])
        counts = AddressMinute.objects.values_list("count", flat=True)
        self.assertEqual(sum(counts), 8)
        # If one fails some day, it still carries no values.
        with connection.cursor() as cursor:
            cursor.execute(
                "SELECT query, %s::text FROM pg_stat_activity "
                "WHERE pid = pg_backend_pid()",
                ["plant-value"],
            )
            query, value = cursor.fetchone()
        self.assertEqual(value, "plant-value")
        self.assertNotIn("plant-value", query)

    def test_both_versions_of_a_report_at_once(self):
        """The corrected one stays, whichever transaction is first."""
        for _ in range(15):
            key = {"correction_key": secrets.token_urlsafe(32)}
            first = self.payload(message="plant", **key)
            second = self.payload(message="ok", replaces=first["id"], **key)
            older = [second["id"], first["id"]]
            third = self.payload(message="ok", replaces=older, **key)
            answers = self.race(
                [first, second, third] * 2,
                lambda payload: self.client_class().post(
                    self.url(),
                    {"report": json.dumps(payload)},
                    headers={"Origin": "https://app.example"},
                ),
            )
            self.assertLessEqual({a.status_code for a in answers}, {200, 201})
            self.assertEqual(Report.objects.get().pk, self.pk_of(third))
            Report.objects.all().delete()

    def test_two_reports_that_replace_each_other(self):
        """Nonsense, but it must not make two requests wait for each other."""
        for _ in range(10):
            key = {"correction_key": secrets.token_urlsafe(32)}
            one, two = self.payload(**key), self.payload(**key)
            one["replaces"], two["replaces"] = two["id"], one["id"]
            answers = self.race(
                [one, two],
                lambda payload: self.client_class().post(
                    self.url(),
                    {"report": json.dumps(payload)},
                    headers={"Origin": "https://app.example"},
                ),
            )
            self.assertLessEqual({a.status_code for a in answers}, {200, 201})

    def test_a_correction_while_a_moderator_decides(self):
        for _ in range(10):
            key = {"correction_key": secrets.token_urlsafe(32)}
            first = self.payload(**key)
            self.send(first)
            report = self.report_of(first)
            second = self.payload(replaces=first["id"], **key)

            def decide(report=report):
                try:
                    workflow.accept(report, actor=self.moderator)
                except Report.DoesNotExist:
                    return "gone"
                return "accepted"

            def correct(second=second):
                answer = self.client_class().post(
                    self.url(),
                    {"report": json.dumps(second)},
                    headers={"Origin": "https://app.example"},
                )
                return answer.json()["replaced"]

            results = self.race([decide, correct], call)
            stays = Report.objects.filter(pk=self.pk_of(first)).exists()
            self.assertEqual(stays, "accepted" in results)
            self.assertEqual(stays, True not in results)

    def test_a_direct_report_sent_twice_at_once_becomes_one_comment(self):
        self.app.pr_mode = "auto"
        self.app.save()
        with FakeGitHub():
            github.pull_request("Solvro/example", 12)
        payload = json.dumps(self.payload(message="Nie działa"))
        answers = self.race(
            5,
            lambda: self.client_class().post(
                self.url(), {"report": payload}, headers={"Origin": PREVIEW_ORIGIN}
            ),
        )
        self.assertEqual({a.json()["state"] for a in answers}, {"publishing"})
        with FakeGitHub() as fake:
            self.race(3, worker.run_next)
        self.assertEqual(len(fake.created), 1)
