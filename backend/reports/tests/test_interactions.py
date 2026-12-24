import json
import time
from unittest.mock import patch

from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat
from django.test import override_settings

from applications import checks
from reports import discord, publishing, worker, workflow
from users.models import User

from .base import FakeDiscord, FakeGitHub, ServiceTestCase

KEY = Ed25519PrivateKey.generate()
PUBLIC = KEY.public_key().public_bytes(Encoding.Raw, PublicFormat.Raw).hex()
DISCORD_ID = "80351110224678912"


@override_settings(DISCORD_PUBLIC_KEY=PUBLIC)
class InteractionTests(ServiceTestCase):
    def setUp(self):
        super().setUp()
        self.app.discord_channel_id = "123456789"
        self.app.save()
        self.moderator = User.objects.create_user(
            email="mod@example.com", is_active=True, discord_id=DISCORD_ID
        )
        self.app.moderators.add(self.moderator)
        self.report = self.stored(message="Tajna treść", person={"name": "Kowalski"})

    def press(self, decision="reject", *, person=DISCORD_ID, number=None, **changes):
        call = {
            "type": 3,
            "member": {"user": {"id": person}},
            "data": {"custom_id": f"{decision}:{number or self.report.number}"},
        }
        return self.call({**call, **changes})

    def call(self, body, *, key=KEY, at=None, tamper=False):
        raw = body if isinstance(body, bytes) else json.dumps(body).encode()
        at = str(int(at or time.time()))
        signature = key.sign(at.encode() + raw).hex()
        if tamper:
            raw += b" "
        return self.client.post(
            "/hooks/discord/",
            raw,
            content_type="application/json",
            headers={"X-Signature-Ed25519": signature, "X-Signature-Timestamp": at},
        )

    def status(self):
        self.report.refresh_from_db()
        return self.report.status

    def test_discord_checks_that_we_are_there(self):
        self.assertEqual(self.call({"type": 1}).json(), {"type": 1})

    def test_the_message_has_the_buttons_and_nothing_private(self):
        with FakeDiscord() as fake:
            worker.run_next()
        ((_, sent, _),) = fake.messages
        (row,) = sent["components"]
        publish, reject, spam = row["components"]
        # Publishing only opens the panel.
        self.assertEqual(publish["style"], 5)
        self.assertNotIn("custom_id", publish)
        self.assertTrue(publish["url"].endswith(f"/report/{self.report.pk}/change/"))
        self.assertEqual(
            [reject["custom_id"], spam["custom_id"]],
            [f"reject:{self.report.number}", f"spam:{self.report.number}"],
        )
        for private in ("Tajna", "Kowalski", "3f2a"):
            self.assertNotIn(private, json.dumps(sent, ensure_ascii=False))
        with override_settings(DISCORD_PUBLIC_KEY=""):
            self.assertNotIn("components", discord.message(self.report))

    def test_a_linked_moderator_decides(self):
        for decision, status in (("reject", "rejected"), ("spam", "spam")):
            with self.subTest(decision=decision):
                self.report = self.stored()
                answer = self.press(decision).json()
                self.assertEqual(self.status(), status)
                entry = self.report.history.first()
                self.assertEqual(entry.history_user, self.moderator)
                self.assertEqual(answer["type"], 7)
                label = self.report.get_status_display()
                self.assertIn(f"Status: {label}", answer["data"]["content"])
                (row,) = answer["data"]["components"]
                (button,) = row["components"]
                self.assertNotIn("custom_id", button)

    def test_everybody_else_gets_the_same_private_refusal(self):
        stranger = User.objects.create_user(
            email="other@example.com", is_active=True, discord_id="11111111"
        )
        blocked = User.objects.create_user(
            email="old@example.com", is_active=False, discord_id="22222222"
        )
        self.app.moderators.add(blocked)
        answers = [
            self.press(person="33333333"),
            self.press(person=""),
            self.press(person=stranger.discord_id),
            self.press(person=blocked.discord_id),
        ]
        self.assertEqual(len({answer.content for answer in answers}), 1)
        data = answers[0].json()
        self.assertEqual((data["type"], data["data"]["flags"]), (4, 64))
        self.assertEqual(self.status(), "new")

    def test_the_buttons_and_the_link_of_a_replaced_report(self):
        key = {"correction_key": "k" * 43}
        first = self.payload(message="Tajna treść", **key)
        number = self.send(first).json()["number"]
        link = f"/admin/reports/report/{self.pk_of(first)}/change/"
        second = self.payload(replaces=first["id"], **key)
        newer = self.send(second).json()["number"]

        # The same words for a moderator and for anybody else.
        answers = [
            self.press(number=number, person=person).json()
            for person in (DISCORD_ID, "33333333")
        ]
        self.assertEqual(answers[0], answers[1])
        self.assertEqual((answers[0]["type"], answers[0]["data"]["flags"]), (4, 64))
        self.assertIn("zastąpiła je nowsza wersja", answers[0]["data"]["content"])
        self.assertNotIn(newer, str(answers))
        self.assertEqual(self.report_of(second).status, "new")

        self.client.force_login(self.moderator)
        page = self.client.get(link)
        self.assertEqual(page.status_code, 404)
        self.assertContains(
            page, f"/report/{self.pk_of(second)}/change/", status_code=404
        )
        # Who may not see the report learns nothing, not even that it was replaced.
        stranger = User.objects.create_user(email="o@example.com", is_active=True)
        self.client.force_login(stranger)
        unknown = f"/admin/reports/report/{self.app.pk}/change/"
        existing = f"/admin/reports/report/{self.report.pk}/change/"
        wrong = "/admin/reports/report/x/change/"
        pages = [self.client.get(a) for a in (link, unknown, existing, wrong)]
        self.assertEqual({page.status_code for page in pages}, {404})
        self.assertEqual(len({page.content for page in pages}), 1)
        self.assertNotContains(pages[0], newer, status_code=404)
        self.client.logout()
        self.assertEqual(self.client.get(link).status_code, 302)

    def test_forged_changed_and_old_calls_are_refused(self):
        button = {
            "type": 3,
            "member": {"user": {"id": DISCORD_ID}},
            "data": {"custom_id": f"reject:{self.report.number}"},
        }
        for reason, options in (
            ("another key", {"key": Ed25519PrivateKey.generate()}),
            ("changed", {"tamper": True}),
            ("old", {"at": time.time() - 600}),
            ("from the future", {"at": time.time() + 600}),
        ):
            with self.subTest(reason=reason):
                self.assertEqual(self.call(button, **options).status_code, 401)
        unsigned = self.client.post(
            "/hooks/discord/", button, content_type="application/json"
        )
        self.assertEqual(unsigned.status_code, 401)
        self.assertEqual(self.status(), "new")

    def test_the_same_call_again_decides_nothing(self):
        now = time.time()
        with patch("time.time", return_value=now):
            self.assertEqual(self.press().status_code, 200)
            self.assertEqual(self.status(), "rejected")
            workflow.reopen(self.report)
            self.assertEqual(self.press().status_code, 401)
        self.assertEqual(self.status(), "new")

    def test_a_decision_that_came_too_late_only_updates_the_message(self):
        workflow.accept(self.report)
        workflow.reject(self.report)
        answer = self.press("spam").json()
        self.assertEqual(self.status(), "rejected")
        self.assertIn("Status: Odrzucone", answer["data"]["content"])

        self.report = self.stored()
        with FakeGitHub():
            publishing.begin(self.report)
            self.press("reject")
            self.assertEqual(self.status(), "publishing")

    def test_there_is_no_way_to_publish(self):
        for decision in ("publish", "accept", "reopen", "", "__class__"):
            self.assertEqual(self.press(decision).status_code, 400)
        self.assertEqual(self.status(), "new")

    def test_signed_nonsense_is_refused_calmly(self):
        for body in (
            b"",
            b"[]",
            b"{}",
            {"type": 2},
            {"type": 3},
            {"type": 3, "data": 1},
        ):
            with self.subTest(body=body):
                self.assertEqual(self.call(body).status_code, 400)

    def test_it_is_off_without_the_key(self):
        with override_settings(DISCORD_PUBLIC_KEY=""):
            self.assertEqual(self.press().status_code, 404)

    def test_the_setup_says_when_no_moderator_is_linked(self):
        def warned():
            return any("numeru konta" in p for p in checks.problems(self.app))

        with FakeGitHub():
            self.assertFalse(warned())
            User.objects.update(discord_id=None)
            self.assertTrue(warned())
