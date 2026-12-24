import html
import re

from django.urls import reverse
from django.utils import timezone

from reports import publishing, retention, worker
from reports.models import Report

from .base import (
    PREVIEW_ORIGIN,
    FakeDiscord,
    FakeGitHub,
    age,
    picture_bytes,
)
from .test_panel import PanelTestCase


class ReviewTestCase(PanelTestCase):
    def setUp(self):
        super().setUp()
        self.github = FakeGitHub()
        self.github.__enter__()
        self.addCleanup(self.github.__exit__, None, None, None)
        self.client.force_login(self.moderator)
        self.open_report(
            message="Jan Kowalski widzi *0%*",
            pictures=[
                {"part": "p1", "origin": "page", "hidden": 3},
                {"part": "p2", "origin": "file", "hidden": 0},
            ],
            person={"name": "Ada", "email": "ada@example.com"},
        )

    def open_report(self, origin=None, **payload):
        payload = self.payload(**payload)
        parts = {"p1": picture_bytes(), "p2": picture_bytes(colour="blue")}
        if "pictures" not in payload:
            parts = {}
        response = self.send(payload, parts, **({"origin": origin} if origin else {}))
        self.assertEqual(response.status_code, 201, response.content)
        self.report = self.report_of(payload)
        self.address = reverse("admin:reports_report_change", args=[self.report.pk])

    def test_the_version_is_shown_with_the_details(self):
        self.open_report(release="2026.12.1")
        self.assertContains(self.page(), "<dt>Wersja aplikacji</dt><dd>2026.12.1<br>")

    def page(self):
        response = self.client.get(self.address)
        self.assertEqual(response.status_code, 200)
        return response

    def form(self, **changes):
        """The form as the page shows it, with changes made without JavaScript."""
        context = self.page().context
        draft = context["draft"]
        return {
            "kind": draft.kind,
            "public_title": draft.title,
            "public_body": draft.text,
            "pictures": list(draft.pictures),
            "fingerprint": context["preview"].fingerprint,
            **changes,
        }

    def decide(self, decision, **data):
        response = self.client.post(self.address, {"decision": decision, **data})
        self.report = Report.objects.get(pk=self.report.pk)
        return response

    def preview(self, data):
        url = reverse("admin:reports_report_preview", args=[self.report.pk])
        return self.client.post(url, data)


class PublishingFlowTests(ReviewTestCase):
    def test_everything_is_on_one_screen(self):
        page = self.page()
        body = page.context["preview"].body
        self.assertContains(page, html.escape(body))
        for shown in ("Jan Kowalski", "ada@example.com", "https://app.example/quiz/"):
            self.assertContains(page, shown)
        for picture in self.report.pictures.all():
            self.assertContains(page, reverse("private_picture", args=[picture.pk]))
            self.assertNotContains(page, picture.public_token)
        for decision in ("publish", "accept", "reject", "spam", "duplicate"):
            self.assertContains(page, f'value="{decision}"')

    def test_the_whole_flow_with_the_live_preview(self):
        data = self.form(
            kind="idea",
            public_title="Wynik 0%",
            public_body="Wynik to **0%**.\r\n\r\nZawsze.",
            pictures=["2"],
        )
        shown = self.preview(data).json()
        chosen = self.report.pictures.get(position=2)
        self.assertIn(chosen.public_url, shown["body"])
        # Nothing is public yet, so the page shows the moderator's address.
        self.assertNotIn(chosen.public_token, shown["html"])
        self.assertIn(str(chosen.pk), shown["html"])
        self.assertIn("<strong>0%</strong>", shown["html"])
        self.assertEqual(
            self.client.get(f"/p/{chosen.public_token}.png").status_code, 404
        )

        data["fingerprint"] = shown["fingerprint"]
        response = self.decide("publish", **data)
        self.assertRedirects(response, self.address)
        self.assertContains(self.page(), "Wysyłamy na GitHuba")
        worker.run_next()
        ((_, sent, _),) = self.github.created
        self.assertEqual((sent["title"], sent["body"]), (shown["title"], shown["body"]))
        self.assertIn("enhancement", sent["labels"])
        self.assertNotIn("Kowalski", str(sent))
        self.assertNotIn("ada@example.com", str(sent))
        page = self.page()
        self.assertContains(page, "https://github.com/Solvro/example/issues/7")
        self.assertContains(page, html.escape(sent["body"]))
        self.assertEqual(self.report.published_copy.requested_by, self.moderator)

    def test_a_text_nobody_saw_is_not_sent(self):
        changed = self.form(public_body="Co innego", pictures=["1"])
        response = self.decide("publish", **changed)
        self.assertContains(response, "zmienił się od ostatniego", status_code=422)
        self.assertEqual(self.report.status, "new")
        self.assertEqual(self.report.public_body, "Co innego")
        # The answer shows the new text; pressing again sends it.
        shown = response.context["preview"]
        self.assertIn("Co innego", shown.body)
        self.decide("publish", **{**changed, "fingerprint": shown.fingerprint})
        self.assertEqual(self.report.published_copy.body, shown.body)
        self.assertEqual(self.report.published_copy.pictures, [1])

    def test_a_setup_changed_meanwhile_is_noticed(self):
        data = self.form()
        self.app.github_repo = "Solvro/other"
        self.app.save()
        response = self.decide("publish", **data)
        self.assertEqual(response.status_code, 422)
        self.assertEqual(self.report.status, "new")
        del data["fingerprint"]
        self.assertEqual(self.decide("publish", **data).status_code, 422)

    def test_unchanged_words_stay_literal(self):
        self.decide("save", **self.form())
        self.assertEqual(self.report.public_body, "")
        self.assertIn("\\*0%\\*", self.page().context["preview"].body)

    def test_what_was_typed_survives_a_mistake(self):
        for changes, words in (
            ({"public_body": "  \n"}, "nie może być pusta"),
            ({"public_title": "t" * 201}, "najwyżej 200"),
            ({"kind": "praise"}, "Wybierz rodzaj"),
        ):
            with self.subTest(words=words):
                data = {**self.form(public_title="Mój tytuł"), **changes}
                response = self.decide("publish", **data)
                self.assertContains(response, words, status_code=422)
                self.assertContains(response, data["public_title"], status_code=422)
                self.assertEqual(self.report.public_title, "")
                self.assertEqual(self.preview(data).status_code, 422)

    def test_the_preview_saves_nothing(self):
        before = Report.objects.values().get(pk=self.report.pk)
        self.preview(self.form(public_title="X", public_body="Y", pictures=["1"]))
        self.assertEqual(Report.objects.values().get(pk=self.report.pk), before)
        self.assertFalse(self.report.pictures.filter(ticked=True).exists())

    def test_nothing_from_a_report_runs_on_the_page(self):
        attack = "<script>alert(1)</script><img src=x onerror=alert(1)>"
        self.open_report(
            message=attack,
            person={"name": attack},
            page={"url": "https://app.example/x", "title": attack, "route": attack},
            details={"values": {attack: attack}, "errors": [{"message": attack}]},
        )
        page = self.page().content.decode()
        self.assertNotIn("<script>alert", page)
        self.assertNotIn("<img src=x", page)
        shown = self.preview(self.form(public_body=f"x {attack}")).json()
        self.assertNotIn("<script", shown["html"])
        self.assertNotIn("<img", shown["html"])

    def test_a_comment_on_a_pull_request(self):
        self.open_report(origin=PREVIEW_ORIGIN)
        self.assertContains(self.page(), "Komentarz w pull requeście #12")
        self.decide("publish", **self.form())
        worker.run_next()
        self.assertEqual(self.report.published_copy.title, "")
        self.assertIn(12, self.github.comments)

    def test_a_missing_setup_stops_the_button(self):
        self.app.github_repo = ""
        self.app.save()
        page = self.page()
        self.assertContains(page, "nie ma repozytorium GitHub")
        self.assertRegex(page.content.decode(), r'value="publish"[^>]*disabled')
        self.assertEqual(self.decide("publish", **self.form()).status_code, 422)


class DecisionTests(ReviewTestCase):
    def test_simple_decisions(self):
        for decision, status in (
            ("accept", "accepted"),
            ("reopen", "new"),
            ("reject", "rejected"),
            ("reopen", "new"),
            ("spam", "spam"),
            ("reopen", "new"),
        ):
            with self.subTest(decision=decision):
                data = self.form() if decision == "accept" else {}
                self.assertEqual(self.decide(decision, **data).status_code, 302)
                self.assertEqual(self.report.status, status)
                self.assertContains(self.page(), str(self.moderator))

    def test_nothing_decides_about_a_report_that_is_being_sent(self):
        publishing.begin(self.report)
        for decision in ("reject", "spam", "reopen", "accept", "resolve", "unresolve"):
            with self.subTest(decision=decision):
                self.client.post(self.address, self.form_of(decision))
                self.report.refresh_from_db()
                self.assertEqual(self.report.status, "publishing")

    @staticmethod
    def form_of(decision):
        return {"decision": decision, "kind": "bug", "public_body": "x"}

    def test_withdrawing_a_published_picture(self):
        chosen = self.report.pictures.get(position=2)
        self.report.pictures.filter(pk=chosen.pk).update(ticked=True)
        publishing.attempt(publishing.begin(self.report))
        address = chosen.public_url.removeprefix("https://feedback.example")
        self.assertEqual(self.client.get(address).status_code, 200)
        self.assertContains(self.page(), "Wycofaj obraz 2")
        self.assertNotContains(self.page(), "Wycofaj obraz 1")

        form = {"decision": "withdraw_picture", "picture": "2"}
        self.assertEqual(self.client.post(self.address, form).status_code, 302)
        self.assertEqual(self.client.get(address).status_code, 404)
        # Moderators keep it until the retention time is over.
        private = reverse("private_picture", args=[chosen.pk])
        self.assertEqual(self.client.get(private).status_code, 200)
        self.assertNotContains(self.page(), "Wycofaj obraz")
        for picture in ("2", "1", "9", "x", ""):
            form["picture"] = picture
            self.assertEqual(self.client.post(self.address, form).status_code, 422)

    def test_a_withdrawn_picture_of_a_purged_report_is_deleted(self):
        self.report.pictures.filter(position=2).update(ticked=True)
        publishing.attempt(publishing.begin(self.report))
        with self.captureOnCommitCallbacks(execute=True):
            age(self.report, days=100)
            retention.purge()
        self.assertEqual(len(self.files()), 1)
        with self.captureOnCommitCallbacks(execute=True):
            self.client.post(
                self.address, {"decision": "withdraw_picture", "picture": "2"}
            )
        self.assertEqual(self.files(), [])
        self.assertEqual(self.page().status_code, 200)

    def test_duplicates(self):
        original = Report.objects.create(application=self.app, message="Pierwsze")
        self.decide("duplicate", duplicate_of=original.number.lower()[3:])
        self.assertEqual(self.report.duplicate_of, original)
        self.assertContains(self.page(), original.number)
        self.decide("reopen")
        response = self.decide("duplicate", duplicate_of=self.report.number)
        self.assertEqual(response.status_code, 422)

    def test_a_decision_that_is_not_possible_any_more(self):
        self.decide("spam")
        for decision in ("reject", "accept", "publish", "save", "resolve", "x", ""):
            with self.subTest(decision=decision):
                data = {"kind": "bug", "public_body": "x"}
                self.assertEqual(self.decide(decision, **data).status_code, 422)
                self.assertEqual(self.report.status, "spam")

    def test_resolved_and_back(self):
        self.decide("publish", **self.form())
        worker.run_next()
        self.decide("resolve")
        self.assertEqual(self.report.status, "resolved")
        self.decide("unresolve")
        self.assertEqual(self.report.status, "published")

    def test_a_report_set_aside(self):
        Report.objects.filter(pk=self.report.pk).update(set_aside="address")
        self.assertContains(self.page(), "z jednej sieci")
        self.decide("take_back")
        self.assertEqual(self.report.set_aside, "")

    def test_only_a_superuser_adds_a_route(self):
        page = {"url": "https://app.example/kurs/7", "route": "/kurs/[id]"}
        self.open_report(page=page)
        self.assertContains(self.page(), "nie ma na liście")
        self.assertNotContains(self.page(), "add_route")
        self.assertEqual(self.decide("add_route").status_code, 422)
        self.client.force_login(self.superuser)
        self.assertNotIn("/kurs/", self.page().context["preview"].body)
        self.decide("add_route")
        self.assertIn("`/kurs/[id]`", self.page().context["preview"].body)
        self.app.refresh_from_db()
        self.assertEqual(self.app.page_routes, ["/quiz/[quizId]", "/kurs/[id]"])
        self.assertEqual(self.decide("add_route").status_code, 422)

    def test_what_was_typed_survives_the_other_buttons(self):
        page = {"url": "https://app.example/kurs/7", "route": "/kurs/[id]"}
        self.open_report(page=page)
        self.client.force_login(self.superuser)
        Report.objects.filter(pk=self.report.pk).update(set_aside="address")
        for decision in ("add_route", "take_back", "accept", "reopen"):
            with self.subTest(decision=decision):
                self.assertContains(self.page(), f'value="{decision}"')
                typed = self.form(public_title=decision, public_body=f"Po {decision}")
                self.assertEqual(self.decide(decision, **typed).status_code, 302)
                self.assertEqual(self.report.public_title, decision)
                self.assertEqual(self.report.public_body, f"Po {decision}")
        self.assertEqual(self.report.status, "new")

    def test_buttons_outside_the_form_send_it_and_enter_stays_harmless(self):
        page = {"url": "https://app.example/kurs/7", "route": "/kurs/[id]"}
        self.open_report(page=page)
        self.client.force_login(self.superuser)
        Report.objects.filter(pk=self.report.pk).update(set_aside="address")
        buttons = re.findall(r"<button [^>]*>", self.page().content.decode())
        ours = [b for b in buttons if 'form="review"' in b]
        values = [re.search('value="([a-z_]+)"', b)[1] for b in ours]
        self.assertEqual(values, ["save", "take_back", "add_route"])

    def test_needs_a_look(self):
        self.github.on_create = ["lost"]
        self.decide("publish", **self.form())
        worker.run_next()
        job = self.report.deliveries.get(kind="publish")
        job.state = "needs_look"
        job.last_error = publishing.CANNOT_TELL
        job.save()
        self.assertContains(self.page(), "Wymaga sprawdzenia")
        self.assertContains(self.page(), publishing.CANNOT_TELL)
        changelist = reverse("admin:reports_report_changelist") + "?queue=stuck"
        self.assertContains(self.client.get(changelist), self.report.number)
        wrong = self.decide("found", github_url="https://evil.example/")
        self.assertContains(wrong, "To nie jest adres", status_code=422)
        self.decide("found", github_url="https://github.com/Solvro/example/issues/7")
        self.assertEqual(self.report.status, "published")

    def test_a_failed_publication_is_visible(self):
        self.github.on_create = [404, 404]
        self.decide("publish", **self.form())
        worker.run_next()
        page = self.page()
        self.assertContains(page, "Ostatnia publikacja się nie udała")
        self.assertContains(page, "Solvro/example nie istnieje")

    def test_a_failed_discord_message_is_visible(self):
        self.app.discord_channel_id = "123456789"
        self.app.save()
        self.open_report()
        worker.run_next()
        self.assertContains(self.page(), "DISCORD_BOT_TOKEN")
        self.decide("tell_discord")
        with FakeDiscord() as discord:
            worker.run_next()
        self.assertEqual(len(discord.messages), 1)
        address = discord.messages[0][1]["content"].splitlines()[-1]
        # The link opens exactly this screen, also after signing in.
        self.assertEqual(address, f"https://feedback.example{self.address}")
        self.client.logout()
        login = self.client.get(self.address)
        self.assertIn(f"next={self.address}", login["Location"])

    def test_a_purged_report_does_not_wait_for_a_decision(self):
        queue = reverse("admin:reports_report_changelist")
        self.decide("accept", **self.form())
        self.assertContains(self.client.get(queue), self.report.number)
        age(self.report, days=100)
        retention.purge()
        self.assertNotContains(self.client.get(queue), self.report.number)
        self.assertContains(self.client.get(queue + "?queue=all"), self.report.number)

    def test_a_purged_report(self):
        self.decide("publish", **self.form())
        worker.run_next()
        age(self.report, days=91)
        retention.purge()
        page = self.page()
        self.assertContains(page, "Dane prywatne usunięto")
        self.assertNotContains(page, "ada@example.com")
        self.assertContains(page, "Wysłany tekst")
        self.assertLess(self.report.created_at, timezone.now())
