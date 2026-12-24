"""An earlier, uncovered version of a report must not stay, whatever comes first,
and nobody without its key can touch it."""

import itertools
import secrets
import uuid
from datetime import timedelta

from django.core import serializers
from django.core.cache import cache
from django.test import override_settings
from django.utils import timezone

from applications.models import Application
from reports import (
    github,
    publishing,
    receipts,
    replacing,
    retention,
    review,
    worker,
    workflow,
)
from reports.models import Delivery, Picture, ReplacedReport, Report
from users.models import User

from .base import ORIGIN, PREVIEW_ORIGIN, FakeGitHub, ServiceTestCase, picture_bytes


@override_settings(GITHUB_TOKEN="t0ken", GITHUB_API_URL="http://127.0.0.1:9")
class ReplacingTests(ServiceTestCase):
    def setUp(self):
        super().setUp()
        self.key = secrets.token_urlsafe(32)

    def version(self, *older, **over):
        """A report with one picture, not sent yet. `older` with the newest first."""
        over.setdefault("correction_key", self.key)
        if older:
            over.setdefault("replaces", [old["id"] for old in older])
        pictures = [{"part": "p1", "origin": "page", "hidden": 0}]
        return self.payload(pictures=pictures, **over)

    def upload(self, payload, status=None, **options):
        with self.captureOnCommitCallbacks(execute=True):
            files = {"p1": picture_bytes()} if payload.get("pictures") else {}
            answer = self.send(payload, files, **options)
        self.assertIn(answer.status_code, (200, 201), answer.content)
        if status:
            self.assertEqual(answer.status_code, status)
        return answer.json()

    def clear(self):
        ReplacedReport.objects.all().delete()
        with self.captureOnCommitCallbacks(execute=True):
            Report.objects.all().delete()

    def assertOnly(self, *payloads):
        ids = {self.pk_of(payload) for payload in payloads}
        self.assertEqual(set(Report.objects.values_list("pk", flat=True)), ids)
        self.assertEqual(Picture.objects.count(), len(ids))
        self.assertEqual(len(self.files()), len(ids))
        self.assertEqual(set(Report.history.values_list("id", flat=True)), ids)

    # --- both orders ---------------------------------------------------------------

    def test_the_first_version_was_here(self):
        first = self.version()
        second = self.version(first)
        answer = self.upload(first, 201)
        self.assertNotIn("replaced", answer)
        self.assertNotIn("earlier_receipt", answer)
        answer = self.upload(second, 201)
        self.assertIs(answer["replaced"], True)
        self.assertNotIn("earlier_receipt", answer)
        self.assertOnly(second)
        self.assertEqual(self.upload(second, 200), {**answer, "receipt": None})
        # The connection of the first one was not dead after all.
        late = self.upload(first, 200)
        self.assertEqual((late["number"], late["receipt"]), (answer["number"], None))
        self.assertOnly(second)

    def test_the_first_version_comes_late(self):
        first = self.version()
        second = self.version(first)
        answer = self.upload(second, 201)
        self.assertIs(answer["replaced"], True)
        for _ in range(2):
            late = self.upload(first, 200)
            self.assertEqual(late["number"], answer["number"])
            self.assertIsNone(late["receipt"])
            self.assertOnly(second)
        self.assertEqual(self.upload(second, 200), {**answer, "receipt": None})

    def test_late_even_after_the_new_one_was_withdrawn(self):
        first = self.version()
        self.upload(self.version(first))
        with self.captureOnCommitCallbacks(execute=True):
            Report.objects.get().delete()
        late = self.upload(first, 200)
        self.assertEqual((late["state"], late["receipt"]), ("received", None))
        self.assertOnly()

    def test_one_id_without_a_list(self):
        first = self.version()
        self.upload(first)
        second = self.version(replaces=first["id"])
        self.assertTrue(self.upload(second)["replaced"])
        self.assertOnly(second)

    def test_three_versions_in_every_order_and_with_any_lost(self):
        for count in (1, 2, 3):
            for order in itertools.permutations((0, 1, 2), count):
                if 2 not in order:
                    continue
                with self.subTest(order=order):
                    self.clear()
                    first = self.version()
                    second = self.version(first)
                    third = self.version(second, first)
                    for number in order:
                        answer = self.upload((first, second, third)[number])
                        self.assertIsNot(answer.get("replaced"), False)
                    self.assertOnly(third)

    # --- whose key -------------------------------------------------------------------

    def test_an_id_alone_deletes_nothing(self):
        """Ids are part of the panel's links."""
        other = Application.objects.create(name="Other", allowed_origins=[ORIGIN])
        foreign, no_key = self.version(), self.version(correction_key=None)
        somebodys = self.version(correction_key=secrets.token_urlsafe(32))
        self.upload(foreign, app=other)
        self.upload(no_key)
        self.upload(somebodys)
        before = dict(Report.objects.values_list("pk", "receipt_hash"))
        answers = []
        itself = str(uuid.uuid4())
        for wrong in (
            foreign["id"],
            no_key["id"],
            somebodys["id"],
            str(uuid.uuid4()),
            "x",
            "",
            [foreign["id"], somebodys["id"], "x"],
            itself,
        ):
            answer = self.upload(self.version(id=itself, replaces=wrong), 201)
            answers.append({**answer, "number": "", "receipt": ""})
            self.report_of({"id": itself, "correction_key": self.key}).delete()
        self.assertTrue(all(answer == answers[0] for answer in answers), answers)
        self.assertIs(answers[0]["replaced"], True)
        self.assertEqual(dict(Report.objects.values_list("pk", "receipt_hash")), before)
        # Our notes about these ids do not touch their reports later either.
        for payload, options in (
            (foreign, {"app": other}),
            (no_key, {}),
            (somebodys, {}),
        ):
            again = self.upload(payload, 200, **options)
            stored = self.report_of(payload, options.get("app"))
            self.assertEqual(again["number"], stored.number)

    def test_the_same_when_somebody_acted_on_it(self):
        """No new receipt, and no hint that the report exists."""
        moderator = User.objects.create_user(email="mod@example.com")
        somebodys = self.version(correction_key=secrets.token_urlsafe(32))
        self.upload(somebodys)
        report = Report.objects.get()
        workflow.accept(report, actor=moderator)
        answer = self.upload(self.version(somebodys), 201)
        self.assertIs(answer["replaced"], True)
        self.assertNotIn("earlier_receipt", answer)
        now = Report.objects.get(pk=report.pk)
        self.assertEqual(now.receipt_hash, report.receipt_hash)

    def test_a_late_version_needs_the_key_too(self):
        first = self.version()
        second = self.version(first)
        self.upload(second)
        for key in (secrets.token_urlsafe(32), None):
            with self.subTest(key=bool(key)):
                stranger = {**first, "correction_key": key}
                answer = self.upload(stranger, 201)
                self.assertIsNotNone(answer["receipt"])
                self.assertOnly(second, stranger)
                # The true one is still dropped, and the stranger's stays.
                self.upload(first, 200)
                self.assertOnly(second, stranger)
                with self.captureOnCommitCallbacks(execute=True):
                    self.report_of(stranger).delete()

    def test_a_copy_with_another_key_is_a_new_report(self):
        moderator = User.objects.create_user(email="mod@example.com")
        first = self.version()
        self.upload(first)
        workflow.accept(Report.objects.get(), actor=moderator)
        second = self.version(first)
        self.assertIs(self.upload(second)["replaced"], False)
        stranger = {**second, "correction_key": secrets.token_urlsafe(32)}
        answer = self.upload(stranger, 201)
        self.assertIs(answer["replaced"], True)
        self.assertNotEqual(answer["number"], self.report_of(second).number)
        self.assertOnly(first, second, stranger)

    def test_what_is_refused(self):
        many = [str(uuid.uuid4()) for _ in range(11)]
        for changes in (
            {"replaces": many[0], "correction_key": None},
            {"replaces": many[:1], "correction_key": None},
            {"replaces": many},
            {"replaces": 7},
            {"replaces": {"id": many[0]}},
            {"replaces": [7]},
            {"correction_key": ""},
            {"correction_key": "short"},
            {"correction_key": self.key + "\n"},
            {"correction_key": self.key[:-1] + "ą"},
            {"correction_key": [self.key]},
        ):
            with self.subTest(changes=changes):
                answer = self.send(self.version(**changes), {"p1": picture_bytes()})
                self.assertRefused(answer, "invalid_request", 400)
                self.assertNotIn(self.key, answer.content.decode())
        self.assertFalse(Report.objects.exists())
        answer = self.upload(self.version(replaces=many[:10]), 201)
        self.assertTrue(answer["replaced"])
        self.assertEqual(ReplacedReport.objects.count(), 10)
        for nothing in ([], None):
            self.assertNotIn("replaced", self.upload(self.version(replaces=nothing)))

    def test_a_trapped_report_gets_the_same_answer(self):
        first = self.version()
        self.upload(first)
        real = self.upload(self.version(first))
        trapped = self.upload(self.version(first, trap="x"), 201)
        self.assertEqual(set(trapped), set(real))
        self.assertIs(trapped["replaced"], True)

    def test_the_key_is_written_nowhere(self):
        first = self.version()
        second = self.version(first)
        with self.assertLogs(level="DEBUG") as logs, self.settings(DEBUG=True):
            for payload in (first, second, second, first):
                self.upload(payload)
            self.send({**second, "correction_key": self.key + "x"})
            self.send({**second, "id": "x"})
            # At least one line, so that there is something to look at.
            self.client.get("/nothing-here")
        self.assertNotIn(self.key, "\n".join(logs.output))
        for model in (Report, Report.history.model, ReplacedReport):
            self.assertNotIn(
                self.key, serializers.serialize("json", model.objects.all())
            )
        # Our id does not give the sent one away either.
        text = serializers.serialize("json", Report.objects.all())
        self.assertNotIn(second["id"], text)

    # --- already handled ----------------------------------------------------------------

    def test_what_somebody_acted_on_stays(self):
        moderator = User.objects.create_user(email="mod@example.com")

        def save(report):
            draft = review.Draft("bug", "Tytuł", "Treść", ())
            review.save_draft(report, draft, actor=moderator)

        def publish(report):
            publishing.begin(report, actor=moderator)
            worker.run_next()

        for name, act, status in (
            ("accepted", lambda r: workflow.accept(r, actor=moderator), "accepted"),
            ("rejected", lambda r: workflow.reject(r, actor=moderator), "rejected"),
            ("edited", save, "new"),
            ("being published", lambda r: publishing.begin(r, actor=moderator), None),
            ("published", publish, "published"),
        ):
            with self.subTest(name), FakeGitHub():
                Delivery.objects.all().delete()
                self.clear()
                first = self.version()
                never_shown = self.upload(first)["receipt"]
                act(self.report_of(first))
                second = self.version(first)
                answer = self.upload(second, 201)
                self.assertIs(answer["replaced"], False)
                self.assertOnly(first, second)
                old = self.report_of(first)
                self.assertEqual(old.status, status or "publishing")

                # The person can withdraw both, each with its own secret.
                secret = answer["earlier_receipt"]
                self.assertRegex(secret, r"^[\w-]{43}$")
                self.assertEqual(receipts.find(secret, "x"), old)
                new = receipts.find(answer["receipt"], "x")
                self.assertEqual(new.pk, self.pk_of(second))
                self.assertIsNone(receipts.find(never_shown, "x"))

                # A repeat says the same, and leaves the secrets alone.
                again = self.upload(second, 200)
                expected = {**answer, "receipt": None, "earlier_receipt": None}
                self.assertEqual(again, expected)
                self.assertEqual(self.upload(first, 200)["number"], old.number)
                self.assertEqual(receipts.find(secret, "x"), old)
                self.assertOnly(first, second)

                # Also when the person has withdrawn it in the meantime.
                with self.captureOnCommitCallbacks(execute=True):
                    old.delete()
                self.assertEqual(self.upload(second, 200), expected)
                self.upload(first, 200)
                self.assertOnly(second)

    def test_the_receipt_is_for_the_newest_that_stays(self):
        moderator = User.objects.create_user(email="mod@example.com")
        first, middle = self.version(), self.version()
        last = self.version()
        for payload in (first, middle, last):
            self.upload(payload)
        for payload in (first, middle):
            workflow.accept(self.report_of(payload), actor=moderator)
        newest = self.version(last, middle, first)
        answer = self.upload(newest)
        self.assertIs(answer["replaced"], False)
        found = receipts.find(answer["earlier_receipt"], "x")
        self.assertEqual(found.pk, self.pk_of(middle))
        self.assertOnly(first, middle, newest)

    def test_a_late_one_does_not_end_the_receipt_of_the_earliest(self):
        moderator = User.objects.create_user(email="mod@example.com")
        first = self.version()
        self.upload(first)
        workflow.accept(Report.objects.get(), actor=moderator)
        second = self.version(first)
        third = self.version(second, first)
        secret = self.upload(third)["earlier_receipt"]
        late = self.upload(second, 200)
        self.assertEqual((late["replaced"], late["earlier_receipt"]), (False, None))
        self.assertEqual(receipts.find(secret, "x").pk, self.pk_of(first))
        self.assertOnly(first, third)

    def test_one_waiting_to_go_out_without_a_moderator(self):
        self.app.pr_mode = "auto"
        self.app.save()
        cache.clear()
        key = {"correction_key": self.key}
        with FakeGitHub() as fake:
            github.pull_request("Solvro/example", 12)
            for running in (False, True):
                with self.subTest(running=running):
                    first = self.payload(message="Nie działa", **key)
                    answer = self.upload(first, origin=PREVIEW_ORIGIN)
                    self.assertEqual(answer["state"], "publishing")
                    if running:
                        Delivery.objects.update(
                            state="running",
                            lease_until=timezone.now() + timedelta(minutes=5),
                        )
                    second = self.payload(
                        message="Zakryte", replaces=first["id"], **key
                    )
                    answer = self.upload(second, origin=PREVIEW_ORIGIN)
                    self.assertEqual(answer["replaced"], not running)
                    while worker.run_next():
                        pass
            bodies = [comment["body"] for comment in fake.comments[12]]
        self.assertEqual(len(bodies), 2)
        self.assertNotIn("Nie działa", str(bodies))

    # --- the rest ------------------------------------------------------------------------

    def test_a_refused_correction_deletes_nothing(self):
        first = self.version()
        self.upload(first)
        refused = self.send(self.version(first), {"p1": b"junk"})
        self.assertRefused(refused, "picture_invalid", 400, picture="p1")
        self.assertOnly(first)
        self.assertFalse(ReplacedReport.objects.exists())

    def test_the_notes_are_forgotten_after_a_month(self):
        self.upload(self.version(self.version()))
        retention.purge()
        self.assertEqual(ReplacedReport.objects.count(), 1)
        earlier = timezone.now() - replacing.REMEMBER - timedelta(hours=1)
        ReplacedReport.objects.update(created_at=earlier)
        retention.purge()
        self.assertFalse(ReplacedReport.objects.exists())
