import gettext
import json
import re
from html import unescape
from unittest.mock import patch

import requests
from django.conf import settings
from django.contrib import admin
from django.contrib.admin.templatetags.admin_urls import admin_urlname
from django.test import override_settings
from django.urls import reverse

from applications.models import Application
from reports.models import Picture, Report
from users.models import User

from .base import ORIGIN, FakeResponse, ServiceTestCase, picture_bytes


class PanelTestCase(ServiceTestCase):
    def setUp(self):
        super().setUp()
        self.other_app = Application.objects.create(
            name="Other", allowed_origins=[ORIGIN]
        )
        self.moderator = self.user("mod@example.com")
        self.app.moderators.add(self.moderator)
        self.stranger = self.user("other@example.com")
        self.other_app.moderators.add(self.stranger)
        self.superuser = User.objects.create_superuser(email="root@example.com")
        self.report = self.stored(message="Nasze", person={"email": "ada@example.com"})

    def user(self, email):
        return User.objects.create_user(email=email, is_active=True)


class AccessTests(PanelTestCase):
    """Every address of the panel, tried by a moderator of another application."""

    PRIVATE = ("Nasze", "ada@example.com", "Example")

    def setUp(self):
        super().setUp()
        self.send_with_pictures(picture_bytes(), message="Nasze z obrazem")
        self.picture = Picture.objects.get()
        # A report of theirs, so that they may open the panel at all.
        self.theirs = Report.objects.create(application=self.other_app, message="Cudze")

    def addresses(self):
        """All addresses about our report and application, from the panel itself."""
        found = {}
        for model, pk in ((Report, self.report.pk), (Application, self.app.pk)):
            admin_page = reverse(admin_urlname(model._meta, "changelist"))
            for pattern in admin.site.get_model_admin(model).get_urls():
                route = str(pattern.pattern)
                if "<" in route:
                    found[pattern.name or f"{admin_page} short"] = admin_page + re.sub(
                        "<.*?>", str(pk), route
                    )
        found["picture"] = reverse("private_picture", args=[self.picture.pk])
        return found

    def test_a_moderator_of_another_application_gets_nothing(self):
        addresses = self.addresses()
        for name in (
            "reports_report_change",
            "reports_report_preview",
            "reports_report_history",
            "reports_report_delete",
            "applications_application_change",
            "picture",
        ):
            self.assertIn(name, addresses)
        self.client.force_login(self.stranger)
        before = Report.objects.values().get(pk=self.report.pk)
        for name, address in addresses.items():
            for method in ("get", "post"):
                with self.subTest(name=name, method=method):
                    data = {"decision": "reject", "kind": "bug", "public_body": "x"}
                    response = getattr(self.client, method)(address, data)
                    self.assertIn(response.status_code, (302, 403, 404, 405))
                    body = getattr(response, "content", b"").decode()
                    for private in self.PRIVATE:
                        self.assertNotIn(private, body)
        self.assertEqual(Report.objects.values().get(pk=self.report.pk), before)

    def test_the_lists_show_only_their_own(self):
        self.client.force_login(self.stranger)
        reports = reverse("admin:reports_report_changelist")
        applications = reverse("admin:applications_application_changelist")
        for address in (
            reports,
            f"{reports}?queue=all",
            f"{reports}?q=Nasze",
            f"{reports}?q={self.report.number}",
            f"{reports}?application__id__exact={self.app.pk}",
            applications,
            f"{applications}?q=Example",
        ):
            with self.subTest(address=address):
                response = self.client.get(address, follow=True)
                # The page repeats the question, so look for the addresses.
                self.assertNotContains(response, str(self.report.pk))
                self.assertNotContains(response, f"{self.app.pk}/change")
        self.assertContains(self.client.get(reports), "Cudze")

    def test_actions_on_the_list_touch_only_their_own(self):
        self.client.force_login(self.stranger)
        self.client.post(
            reverse("admin:reports_report_changelist") + "?queue=all",
            {
                "action": "reject_selected",
                "_selected_action": [self.report.pk, self.theirs.pk],
            },
        )
        self.report.refresh_from_db()
        self.theirs.refresh_from_db()
        self.assertEqual((self.report.status, self.theirs.status), ("new", "rejected"))

    def test_a_duplicate_cannot_point_into_another_application(self):
        self.client.force_login(self.stranger)
        address = reverse("admin:reports_report_change", args=[self.theirs.pk])
        for number in (self.report.number, "SF-2222222222"):
            response = self.client.post(
                address, {"decision": "duplicate", "duplicate_of": number}
            )
            # The same answer, whether or not the number exists somewhere.
            self.assertContains(response, "nie ma innego", status_code=422)

    def test_accounts_that_lost_access(self):
        address = reverse("admin:reports_report_change", args=[self.report.pk])
        picture = reverse("private_picture", args=[self.picture.pk])
        self.client.force_login(self.moderator)
        self.assertEqual(self.client.get(address).status_code, 200)
        self.assertEqual(self.client.get(picture).status_code, 200)
        self.app.moderators.remove(self.moderator)
        self.assertEqual(self.client.get(address).status_code, 404)
        self.assertEqual(self.client.get(picture).status_code, 404)
        self.client.logout()
        for anonymous in (address, picture):
            response = self.client.get(anonymous)
            self.assertEqual(response.status_code, 302)
            self.assertIn("/admin/login/", response["Location"])

    def test_an_account_without_applications_has_no_access(self):
        self.client.force_login(self.user("nobody@example.com"))
        response = self.client.get(reverse("admin:reports_report_changelist"))
        self.assertEqual(response.status_code, 403)

    def test_only_superusers_delete(self):
        address = reverse("admin:reports_report_delete", args=[self.report.pk])
        self.client.force_login(self.moderator)
        self.assertEqual(self.client.post(address, {"post": "yes"}).status_code, 403)
        self.client.force_login(self.superuser)
        self.client.post(address, {"post": "yes"})
        self.assertFalse(Report.objects.filter(pk=self.report.pk).exists())


class ListTests(PanelTestCase):
    def test_the_list_opens_on_what_waits(self):
        Report.objects.create(application=self.app, message="Dziwne", set_aside="links")
        Report.objects.create(application=self.app, message="Stare", status="rejected")
        self.client.force_login(self.moderator)
        address = reverse("admin:reports_report_changelist")
        for query, seen in (
            ("", {"Nasze"}),
            ("?queue=aside", {"Dziwne"}),
            ("?queue=stuck", set()),
            ("?queue=all", {"Nasze", "Dziwne", "Stare"}),
            ("?q=Stare", {"Stare"}),
            ("?status__exact=rejected", {"Stare"}),
        ):
            with self.subTest(query=query):
                page = self.client.get(address + query).content.decode()
                table = re.search(r"<table.*</table>", page, re.DOTALL)
                table = table[0] if table else ""
                found = {t for t in ("Nasze", "Dziwne", "Stare") if t in table}
                self.assertEqual(found, seen)


class ApplicationSetupTests(PanelTestCase):
    def setUp(self):
        super().setUp()
        self.client.force_login(self.superuser)

    def form(self, **overrides):
        data = {
            "name": "Nowa",
            "code": "nowa",
            "is_active": "on",
            "accepts_kinds": ["bug", "idea", "question"],
            "allowed_origins": "https://app.example/\nHTTPS://Second.example",
            "preview_origin_pattern": "https://app-pr-{pr}.example",
            "pr_mode": "moderated",
            "page_routes": "/quiz/[quizId]\n\n/\n/quiz/[quizId]",
            "github_repo": "Solvro/example",
            "github_labels": "feedback, from-users",
            "discord_channel_id": "",
            "moderators": [self.moderator.pk],
            "retention_days": 30,
        }
        return {**data, **overrides}

    def test_the_setup_example_matches_the_widget(self):
        address = reverse("admin:applications_application_change", args=[self.app.pk])
        with self.settings(PUBLIC_BASE_URL="https://feedback.example"):
            page = unescape(self.client.get(address).content.decode())
        self.assertIn('import { startFeedback } from "@solvro/feedback";', page)
        self.assertIn('service: "https://feedback.example"', page)
        self.assertIn(f'app: "{self.app.pk}"', page)
        self.assertIn("<FeedbackProvider", page)
        self.assertIn(f'app="{self.app.pk}"', page)

    def test_a_new_application_accepts_all_kinds_unless_unticked(self):
        add = reverse("admin:applications_application_add")
        html = self.client.get(add).content.decode()
        for kind in ("bug", "idea", "question"):
            self.assertRegex(
                html, rf'name="accepts_kinds"[^>]*value="{kind}"[^>]*checked'
            )
        self.client.post(add, self.form())
        app = Application.objects.get(name="Nowa")
        self.assertEqual(app.accepts_kinds, ["bug", "idea", "question"])
        self.assertEqual(app.pr_mode, "moderated")
        self.assertEqual(app.page_routes, ["/quiz/[quizId]", "/"])
        self.assertEqual(
            app.allowed_origins, ["https://app.example", "https://second.example"]
        )
        self.assertEqual(app.github_labels, ["feedback", "from-users"])

    def test_no_kind_or_a_wrong_route_is_explained(self):
        add = reverse("admin:applications_application_add")
        response = self.client.post(
            add, self.form(accepts_kinds=[], page_routes="/quiz/123")
        )
        self.assertEqual(response.status_code, 200)
        self.assertContains(response, "/quiz/123")
        self.assertFalse(Application.objects.filter(name="Nowa").exists())

    def test_moderators_look_but_do_not_change(self):
        self.client.force_login(self.moderator)
        response = self.client.get(reverse("admin:applications_application_changelist"))
        self.assertContains(response, "Example")
        self.assertNotContains(response, "Other")
        url = reverse("admin:applications_application_change", args=[self.app.pk])
        page = self.client.get(url)
        self.assertContains(page, str(self.app.pk))
        self.assertEqual(self.client.post(url, self.form()).status_code, 403)

    def saved(self, github=None, discord=None, **overrides):
        """Save the setup against fakes; return what the page says about it."""
        self.app.moderators.add(self.moderator)
        url = reverse("admin:applications_application_change", args=[self.app.pk])
        answers = {"api.github.com": github, "discord.com": discord}

        def get(address, **kwargs):
            answer = answers[address.split("/")[2]]
            if isinstance(answer, Exception):
                raise answer
            return answer

        with (
            override_settings(
                GITHUB_TOKEN="t0ken" if github else "",
                DISCORD_BOT_TOKEN="b0t" if discord else "",
                PUBLIC_BASE_URL="https://feedback.example",
            ),
            patch("reports.github.requests.get", side_effect=get),
        ):
            response = self.client.post(url, self.form(**overrides), follow=True)
        return [str(message) for message in response.context["messages"]]

    def test_a_working_setup_has_nothing_to_explain(self):
        messages = self.saved(
            FakeResponse(200, {"has_issues": True, "archived": False}),
            FakeResponse(200, {"id": "1"}),
            discord_channel_id="123456789",
        )
        self.assertEqual(len(messages), 1, messages)

    def test_a_broken_setup_is_explained_after_saving(self):
        good = FakeResponse(200, {"has_issues": True})
        for github, discord, changes, words in (
            (FakeResponse(404, {}), good, {}, "Solvro/example nie istnieje"),
            (FakeResponse(401, {}), good, {}, "GITHUB_TOKEN jest nieprawidłowy"),
            (FakeResponse(200, {"has_issues": False}), good, {}, "są wyłączone"),
            (FakeResponse(200, {"archived": True}), good, {}, "zarchiwizowane"),
            (requests.ConnectionError(), good, {}, "GitHub nie odpowiedział"),
            (None, good, {}, "nie ma dostępu do GitHuba"),
            (good, FakeResponse(403, {}), {}, "bot nie ma dostępu"),
            (good, FakeResponse(404, {}), {}, "kanał nie istnieje"),
            (good, None, {}, "DISCORD_BOT_TOKEN"),
            (good, good, {"discord_channel_id": ""}, "Brak kanału"),
            (good, good, {"moderators": []}, "Brak aktywnych moderatorów"),
            (good, good, {"github_repo": ""}, "Brak repozytorium"),
            (good, good, {"page_routes": ""}, "szablonów stron jest pusta"),
            (
                good,
                good,
                {"allowed_origins": "", "preview_origin_pattern": ""},
                "żadna strona",
            ),
        ):
            with self.subTest(words=words):
                setup = {"discord_channel_id": "123456789", **changes}
                messages = self.saved(github, discord, **setup)
                self.assertEqual(len(messages), 2, messages)
                self.assertIn(words, messages[1])

    def test_a_wrong_value_is_explained_next_to_its_field(self):
        add = reverse("admin:applications_application_add")
        for field, value, words in (
            ("allowed_origins", "https://app.example/quiz", "bez dalszej ścieżki"),
            ("preview_origin_pattern", "https://app.example", "jednym {pr}"),
            ("github_repo", "https://github.com/Solvro/x", "właściciel/nazwa"),
            ("discord_channel_id", "#ogolny", "same cyfry"),
            ("retention_days", "0", "1"),
            ("page_routes", "/quiz/3f2a91c0-1111-4222-8333-123456789abc", "[id]"),
        ):
            with self.subTest(field=field):
                response = self.client.post(add, self.form(**{field: value}))
                self.assertEqual(response.status_code, 200)
                errors = response.context["adminform"].form.errors
                self.assertEqual(set(errors), {field})
                self.assertIn(words, " ".join(errors[field]))
        self.assertFalse(Application.objects.filter(name="Nowa").exists())

    def test_direct_publishing_is_offered_and_not_the_default(self):
        page = self.client.get(reverse("admin:applications_application_add"))
        self.assertContains(page, '<option value="auto">')
        self.assertContains(page, '<option value="moderated" selected>')


class PolishTests(PanelTestCase):
    def test_the_compiled_translation_is_current(self):
        folder = settings.BASE_DIR / "locale/pl/LC_MESSAGES"
        with (folder / "django.mo").open("rb") as file:
            compiled = gettext.GNUTranslations(file)
        source = (folder / "django.po").read_text()
        pairs = re.findall(r'^msgid (".+")\nmsgstr (".+")$', source, re.MULTILINE)
        self.assertGreater(len(pairs), 50)
        for original, polish in pairs:
            with self.subTest(original=original):
                self.assertEqual(
                    compiled.gettext(json.loads(original)), json.loads(polish)
                )

    def test_the_framework_speaks_polish(self):
        self.client.force_login(self.superuser)
        names = ("index", "reports_report_changelist", "users_user_add")
        names += ("applications_application_add", "users_user_changelist")
        english = ("Search apps", "Type to search", "Run the selected", "Toggle ")
        english += ("Select ", "Available shortcuts", "Reset filters", "Go back")
        for name in names:
            page = self.client.get(reverse(f"admin:{name}")).content.decode()
            page = re.sub(r">\s+", ">", page)
            for words in english:
                with self.subTest(page=name, words=words):
                    self.assertNotIn(f">{words}", page)
                    self.assertNotIn(f'"{words}', page)
