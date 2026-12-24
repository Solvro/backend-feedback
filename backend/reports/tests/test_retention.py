import io
import os
import re
import time

from django.contrib.admin.models import CHANGE, LogEntry
from django.core.management import call_command
from django.db import connection

from reports import publishing, retention, worker, workflow
from reports.models import Delivery, Picture, Report
from users.models import User

from .base import FakeGitHub, ServiceTestCase, age, picture_bytes

PLANTED = re.compile("plant-[a-z]+")


def everything():
    """Every row of every table, as one text."""
    rows = []
    with connection.cursor() as cursor:
        for table in connection.introspection.table_names(cursor):
            cursor.execute(f'SELECT * FROM "{table}" ORDER BY 1')
            rows += [f"{table} {row}" for row in cursor.fetchall()]
    return "\n".join(rows)


class RetentionTests(ServiceTestCase):
    def setUp(self):
        super().setUp()
        self.app.discord_channel_id = "123456789"
        self.app.save()
        self.admin = User.objects.create_superuser(email="root@example.com")

    def plant(self):
        """A report with a private value in every place that takes one."""
        payload = self.payload(
            message="plant-message",
            page={
                "url": "https://app.example/quiz/plant-path?token=x",
                "route": "/quiz/[quizId]",
                "title": "plant-title",
            },
            person={"name": "plant-name", "email": "plant-mail@example.com"},
            details={
                "browser": "plant-browser",
                "errors": [{"message": "plant-error", "place": "plant-place"}],
                "values": {"plant-field": "plant-value"},
            },
            spots=[{"what": "plant-what", "under": "plant-under", "picture": "p1"}],
            pictures=[
                {"part": "p1", "origin": "page", "hidden": 1},
                {"part": "p2", "origin": "file", "hidden": 0},
            ],
        )
        with self.assertNoLogs(level="ERROR"):
            response = self.send(
                payload, {"p1": picture_bytes(), "p2": picture_bytes(colour="blue")}
            )
        self.assertEqual(response.status_code, 201, response.content)
        report = self.report_of(payload)
        report.public_title = "plant-draft"
        report.public_body = "plant-rewritten"
        report.save()
        # What the panel writes for every change.
        LogEntry.objects.log_actions(self.admin.pk, [report], CHANGE)
        return report

    def purge(self, report):
        age(report, days=91)
        with (
            self.captureOnCommitCallbacks(execute=True),
            self.assertLogs("reports.retention", "INFO") as logs,
        ):
            retention.purge()
        self.assertNotRegex(" ".join(logs.output), PLANTED)
        return Report.objects.get(pk=report.pk)

    def test_an_undecided_report(self):
        report = self.plant()
        planted = set(PLANTED.findall(everything()))
        self.assertGreaterEqual(len(planted), 14, planted)
        hashed = report.ip_hash

        report = self.purge(report)
        left = everything()
        self.assertEqual(PLANTED.findall(left), [])
        # The counters of the last two hours use the same hash on purpose.
        kept = [line for line in left.split("\n") if hashed in line]
        self.assertTrue(all("reports_addressminute" in line for line in kept), kept)
        self.assertEqual(self.files(), [])
        self.assertEqual(report.status, "rejected")
        self.assertTrue(report.purged_at)
        self.assertTrue(report.number)

    def test_the_published_copy_and_its_pictures_stay(self):
        report = self.plant()
        report.public_title, report.public_body = "Tytuł", "Treść"
        report.save()
        chosen = report.pictures.get(position=2)
        Picture.objects.filter(pk=chosen.pk).update(ticked=True)
        with FakeGitHub():
            publishing.begin(report)
            while worker.run_next():
                pass
        copy = Report.objects.get(pk=report.pk).published_copy
        before = (copy.title, copy.body)

        report = self.purge(report)
        copy = report.published_copy
        self.assertEqual((copy.title, copy.body), before)
        self.assertEqual(report.status, "published")
        self.assertTrue(report.github_url)
        self.assertEqual(PLANTED.findall(everything()), [])
        self.assertEqual(list(report.pictures.all()), [chosen])
        self.assertEqual(len(self.files()), 1)
        path = re.search(r"/p/\w+\.\w+", copy.body)[0]
        self.assertEqual(self.client.get(path).status_code, 200)

    def test_a_second_run_changes_nothing(self):
        report = self.plant()
        self.purge(report)
        before = everything()
        with self.assertNoLogs("reports.retention", "INFO"):
            self.assertEqual(retention.purge(), (0, 0))
        self.assertEqual(everything(), before)

    def test_younger_reports_and_other_times_are_respected(self):
        report = self.plant()
        age(report, days=89)
        call_command("purge", stdout=io.StringIO())
        report.refresh_from_db()
        self.assertEqual(report.message, "plant-message")
        self.app.retention_days = 30
        self.app.save()
        retention.purge()
        report.refresh_from_db()
        self.assertEqual(report.message, "")

    def test_a_report_on_its_way_to_github(self):
        for answer, status, files in ((None, "published", 1), (404, "rejected", 0)):
            with (
                self.subTest(answer=answer),
                FakeGitHub(on_create=[503, answer, answer]),
            ):
                Report.objects.all().delete()
                for path in self.files():
                    path.unlink()
                self.app.discord_channel_id = ""
                self.app.save()
                report = self.plant()
                report.public_title, report.public_body = "Tytuł", "Treść"
                report.save()
                Picture.objects.filter(position=1).update(ticked=True)
                publishing.begin(report)
                worker.run_next()
                report = self.purge(report)
                self.assertEqual(report.status, "publishing")
                Delivery.objects.update(run_after=report.created_at)
                with self.captureOnCommitCallbacks(execute=True):
                    worker.run_next()
                report.refresh_from_db()
                self.assertEqual(report.status, status)
                self.assertEqual(len(self.files()), files)
                self.assertEqual(PLANTED.findall(everything()), [])

    def test_a_purged_report_cannot_be_reopened_or_published(self):
        report = self.purge(self.plant())
        for work in (workflow.reopen, workflow.accept):
            with self.assertRaisesRegex(workflow.InvalidTransition, "już nie ma"):
                work(report)
        with FakeGitHub(), self.assertRaises(publishing.PublishError):
            publishing.begin(report)

    def test_files_without_a_row_go_after_a_day(self):
        self.plant()
        folder = self.files()[0].parent
        old, fresh = folder / "old.png", folder / "fresh.png"
        for path in (old, fresh):
            path.write_bytes(b"plant-file")
        yesterday = time.time() - 25 * 3600
        for path in [old, *(p for p in self.files() if p != fresh)]:
            os.utime(path, (yesterday, yesterday))
        self.assertEqual(retention.purge(), (0, 1))
        self.assertFalse(old.exists())
        self.assertTrue(fresh.exists())
        self.assertEqual(len(self.files()), 3)
