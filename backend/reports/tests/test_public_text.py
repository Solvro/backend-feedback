import re
from dataclasses import fields
from html.parser import HTMLParser

from django.test import SimpleTestCase, override_settings

from applications import routes
from reports import markdown, rendering
from reports.models import Picture, Report, Spot

from .base import PREVIEW_ORIGIN, ServiceTestCase, picture_bytes


class Page(HTMLParser):
    """Visible text and links of what GitHub's parser makes of a Markdown text."""

    def __init__(self, source):
        super().__init__()
        self.text, self.links, self.tags = "", [], set()
        # The option turns single newlines into breaks, as issues do.
        options = markdown.cmark.Options.CMARK_OPT_UNSAFE
        self.html = markdown._to_html(source, options)
        self.feed(self.html)
        self.close()

    def handle_starttag(self, tag, attrs):
        self.tags.add(tag)
        if tag == "a":
            self.links.append(dict(attrs)["href"])

    def handle_data(self, data):
        self.text += data


def shown(text):
    page = Page(markdown.plain(text))
    page.text = page.text.replace(markdown.BREAK, "").replace(markdown.NBSP, " ")
    # An empty line is held open by one invisible space.
    page.text = re.sub(r"(?m)^ $", "", page.text.removesuffix("\n"))
    return page


class ReporterTextTests(SimpleTestCase):
    def test_everything_looks_as_typed_and_does_nothing(self):
        for text in (
            "# big",
            "<b>",
            "![x](http://example.com/x.png)",
            "<!-- x -->",
            "&lt;",
            "&amp;copy; &#35;12",
            "---",
            "Tytuł\n---",
            "Tytuł\n===",
            "a\nb\n\nc\n\n\nd",
            "    code\n\tcode",
            "two  spaces   three",
            "```\ncode\n```",
            "~~~\nx",
            "1. one\n2) two\n10. ten",
            "- a\n+ b\n* c\n- [ ] d",
            "> quote\n> [!NOTE]",
            "| a | b |\n|---|---|\n| 1 | 2 |",
            "a\n:--",
            "[a]: http://example.com\n[a] [b](javascript:x) [^1]",
            "*a* **b** _c_ __d__ ~~e~~ `f`",
            "back\\slash \\* \\",
            "$x$ and $$y$$ and $`z`$",
            ":tada: :+1: 12:30:45",
            "<details><summary>x",
            "www.example.com and jan@example.com",
            "ftp://example.com",
            "https://example.com/a_b*c?x=1&copy=2#top, (https://example.com/a_(b)).",
            "\u05d0\u05d1 abc",
        ):
            with self.subTest(text=text):
                page = shown(text)
                self.assertEqual(page.text, text.replace("\t", "    "))
                self.assertLessEqual(page.tags, {"p", "br", "a", "span"})
                for link in page.links:
                    self.assertRegex(link, "^https?://example.com")
        self.assertEqual(
            shown("https://example.com/a_b*c?x=1&copy=2#top, x").links,
            ["https://example.com/a_b*c?x=1&copy=2#top"],
        )

    def test_nobody_is_notified_and_nothing_is_linked(self):
        for text in (
            "@octocat",
            "(@org/team)",
            "mail@octocat",
            "#12",
            "(#12)",
            "GH-12",
            "gh-12",
            "owner/repo#12",
            "owner/repo@a5c3785ed8d6a35868bc169f07e40e889087fd2e",
            "a5c3785ed8d6a35868bc169f07e40e889087fd2e",
            "a5c3785",
            "1234567",
            "https://github.com/owner/repo/issues/12",
            "http://www.GitHub.com/owner/repo/pull/12#issuecomment-1",
            "https://x@github.com/owner/repo/commit/a5c3785",
        ):
            with self.subTest(text=text):
                self.assertEqual(shown(text).text, text)
                self.assertSilent(Page(markdown.plain(text)))

    def assertSilent(self, page):
        self.assertEqual(page.links, [])
        self.assertNotRegex(page.text, r"@\w")
        self.assertNotRegex(page.text, r"#\d")
        self.assertNotRegex(page.text, r"(?i)gh-\d")
        self.assertNotRegex(page.text, r"(?i)(?<![0-9a-z])[0-9a-f]{7,40}(?![0-9a-z])")
        self.assertNotRegex(page.text, r"(?i)github\.com/\w")


class ModeratorTextTests(SimpleTestCase):
    def test_markdown_works(self):
        text = "## Błąd\n\n**Ważne**, `@kod #12`:\n\n1. jeden\n2. dwa\n\n```py\n@x <b>\n```"
        result, kept = markdown.moderated(text)
        self.assertTrue(kept)
        self.assertEqual(result, text)
        self.assertLessEqual({"h2", "strong", "ol", "pre"}, Page(result).tags)

    def test_html_pictures_notifications_and_references_do_not(self):
        for text in (
            "<b>x</b> <img src=x> <!-- x",
            "![x](https://example.com/x.png)",
            "![x][y]\n\n[y]: https://example.com/x.png",
            "\\\\![x](https://example.com/x.png)",
            "@octocat and @org/team and \\@octocat and &#64;octocat",
            "#12 GH-12 owner/repo#12 \\#12 &#35;12 GH\\-12",
            "a5c3785ed8d6a35868bc169f07e40e889087fd2e",
            "https://github.com/o/r/issues/1 <https://github.com/o/r/pull/1>",
            "[x](https://github.com/o/r/issues/1)",
            "[x]\n\n[x]: https://github.com/o/r/issues/1",
            "[x](//github.com/o/r/issues/1)",
            "[x](javascript:alert(1))",
            "`a\n\nb` @octocat",
            "```\n@code\n",
        ):
            with self.subTest(text=text):
                result, _ = markdown.moderated(text)
                page = Page(re.sub(r"(?s)```.*?```", "", result))
                self.assertLessEqual(page.tags, {"p", "br", "a", "code"})
                self.assertNotRegex(page.text, r"@\w|#\d|\b(?i:gh)-\d")
                for link in page.links:
                    self.assertRegex(link, "^https://example.com/")

    def test_an_open_code_block_does_not_swallow_what_follows(self):
        for text in ("```\ncode", "- a\n\n  ~~~~\n  code", "> ```\n> code"):
            with self.subTest(text=text):
                result, _ = markdown.moderated(text)
                self.assertTrue(
                    Page(f"{result}\n\nlast").html.endswith("<p>last</p>\n")
                )

    def test_the_preview_for_the_panel_is_safe(self):
        html = markdown.preview_html(
            "**a**\n\n<script>alert(1)</script><a href='javascript:x' onclick=x>y</a>"
        )
        self.assertIn("<strong>a</strong>", html)
        for part in ("<script", "javascript:", "onclick"):
            self.assertNotIn(part, html)


class RouteTests(SimpleTestCase):
    def test_valid_templates(self):
        for template in (
            "/",
            "/quiz/[quizId]",
            "/docs/[...slug]",
            "/shop/[[...slug]]",
            "/a.b_c~d-e/[x]/edit",
            "/changelog-for-everyone",
        ):
            self.assertEqual(routes.problem(template), "", template)

    def test_invalid_templates(self):
        for template in (
            "",
            None,
            "quiz",
            "/quiz/123",
            "/quiz/0b3f1c9e-6a34-4a55-9a0e-6b1f2f6f9d11",
            "/quiz/abcdefghijklmno1",
            "/quiz?x",
            "/quiz#x",
            "/a b",
            "/a\n",
            "/[...rest]/more",
            "/quiz//x",
            "/quiz/",
            "/[]",
            "/żółw",
            "/" + "a" * 200,
        ):
            self.assertTrue(routes.problem(template), template)

    def test_fitting_a_path(self):
        for template, path, fits in (
            ("/", "/", True),
            ("/", "/quiz", False),
            ("/quiz/[id]", "/quiz/3f2a", True),
            ("/quiz/[id]", "/quiz/3f2a/", True),
            ("/quiz/[id]", "/quiz", False),
            ("/quiz/[id]", "/quiz/3f2a/edit", False),
            ("/other/[id]", "/quiz/3f2a", False),
            ("/docs/[...slug]", "/docs/a/b", True),
            ("/docs/[...slug]", "/docs", False),
            ("/docs/[[...slug]]", "/docs", True),
        ):
            self.assertEqual(routes.fits(template, path), fits, (template, path))


@override_settings(PUBLIC_BASE_URL="https://feedback.example")
class RenderingTests(ServiceTestCase):
    def test_the_layout(self):
        self.send_with_pictures(
            picture_bytes(),
            picture_bytes(),
            picture_bytes(),
            message="Wynik to 0%.\nZawsze.",
            release="2026.12.1",
        )
        report = Report.objects.get()
        Picture.objects.filter(position__in=[1, 3]).update(ticked=True)
        first, _, third = report.pictures.all()
        text = rendering.render_report(report)
        self.assertEqual(text.title, "Wynik to 0%.")
        self.assertEqual(text.labels, ["feedback", "bug"])
        self.assertEqual(
            text.body,
            "Wynik to 0%.\\\nZawsze.\n\n"
            f"![Picture 1]({first.public_url})\n\n"
            f"![Picture 2]({third.public_url})\n\n"
            "- Type: Bug\n"
            "- Application: Example\n"
            "- Page: `/quiz/[quizId]`\n"
            "- Version: `2026.12.1`\n"
            "- Environment: production\n"
            "- Browser: Chrome, macOS\n\n"
            f"Solvro Feedback · {report.number}",
        )

    def test_a_comment_has_no_title_but_shows_the_moderators(self):
        payload = self.payload()
        self.send(payload, origin=PREVIEW_ORIGIN)
        report = Report.objects.get()
        text = rendering.render_report(report)
        self.assertEqual((text.title, text.labels), ("", []))
        self.assertTrue(text.body.startswith("Po wysłaniu"))
        self.assertIn("- Environment: preview\n", text.body)
        report.public_title = "Zły wynik *quizu*"
        body = rendering.render_report(report).body
        self.assertTrue(body.startswith("**Zły wynik \\*quizu\\***\n\nPo wysłaniu"))

    def test_a_title_mentions_nobody(self):
        report = self.stored(message="@octocat i @Solvro/team, ada@example.com")
        for title in ("", "Pyta @octocat"):
            report.public_title = title
            self.assertNotRegex(rendering.render_report(report).title, r"@\w")
            self.assertIn("@\u200boctocat", rendering.render_report(report).title)

    def test_titles(self):
        report = self.stored()
        for message, title in (
            ("\n\n  Pierwsza\nDruga", "Pierwsza"),
            ("\u202eodwrócony\u2066 tekst", "odwrócony tekst"),
            ("słowo " * 30, "słowo " * 13 + "…"),
            ("x" * 200, "x" * 79 + "…"),
        ):
            report.message = message
            result = rendering.render_report(report).title
            self.assertEqual(result.replace(" …", "…"), title.replace(" …", "…"))
            self.assertLessEqual(len(result), 80)
        report.public_body = "## **Zły** wynik\n\ntekst"
        self.assertEqual(rendering.render_report(report).title, "Zły wynik")
        report.public_title = "Tytuł\r\nmoderatora"
        self.assertEqual(rendering.render_report(report).title, "Tytuł moderatora")

    def test_labels_have_no_duplicates(self):
        self.app.github_labels = ["Bug", "feedback"]
        self.app.save()
        for kind, label in (("idea", "enhancement"), ("question", "question")):
            report = self.stored(kind=kind)
            labels = rendering.render_report(report).labels
            self.assertEqual(labels, ["Bug", "feedback", label])
        self.assertEqual(
            rendering.render_report(self.stored()).labels, ["Bug", "feedback"]
        )

    def test_only_a_registered_template_that_fits_is_shown(self):
        State = Report.RouteState
        self.app.page_routes = ["/quiz/[quizId]", "/other/[id]"]
        self.app.save()
        for route, state in (
            ("/quiz/[quizId]", State.REGISTERED),
            ("/quiz/3f2a", State.UNREGISTERED),
            ("/quiz/[id]", State.UNREGISTERED),
            ("/quiz/123", State.INVALID),
            ("/other/[id]", State.INVALID),
            ("/quiz/[quizId]" + " " * 300, State.INVALID),
            (None, State.MISSING),
        ):
            with self.subTest(route=route):
                page = {"url": "https://app.example/quiz/3f2a", "route": route}
                report = self.stored(page=page)
                self.assertEqual(report.route_state, state)
                shows = "- Page:" in rendering.render_report(report).body
                self.assertEqual(shows, state == State.REGISTERED)

    def test_private_values_never_become_public(self):
        planted = {
            "page": {
                "url": "https://app.example/quiz/plantedpath",
                "route": "/quiz/plantedroute",
                "title": "plantedtitle",
            },
            "person": {
                "id": "plantedid",
                "name": "plantedname",
                "email": "planted@mail.example",
            },
            "details": {
                "browser": "plantedbrowser",
                "errors": [{"message": "plantederror", "place": "plantedplace"}],
                "values": {"plantedkey": "plantedvalue"},
            },
            "language": "pl-planted",
            "spots": [
                {"what": "plantedwhat", "under": "plantedunder", "hook": "plantedhook"}
            ],
        }
        self.send_with_pictures(picture_bytes(), **planted)
        report = Report.objects.get()
        self.assertEqual(Spot.objects.count(), 1)
        Report.objects.update(user_agent="plantedagent", ip_hash="plantedhash")
        report.refresh_from_db()
        for ticked in (False, True):
            Picture.objects.update(ticked=ticked)
            text = rendering.render_report(report)
            public = text.title + text.body + "".join(text.labels)
            self.assertNotIn("planted", public)
            self.assertNotIn(str(report.id), public)
            self.assertEqual("/p/" in public, ticked)

    def test_the_renderer_sees_only_the_listed_fields(self):
        self.assertEqual(
            {field.name for field in fields(rendering.PublicContent)},
            {
                *("number", "kind", "message", "moderator_title", "moderator_text"),
                *("application", "route", "release", "environment", "browser"),
                *("labels", "picture_urls", "is_comment"),
            },
        )

    def test_the_last_line_survives_any_text(self):
        report = self.stored(message="x")
        for text in ("```\nopen", "<!-- open", "> quote", "- list", "| a |\n|---|"):
            for field in ("message", "public_body"):
                report.message, report.public_body = "x", ""
                setattr(report, field, text)
                html = Page(rendering.render_report(report).body).html
                last = f"<p>Solvro Feedback · {report.number}</p>\n"
                self.assertTrue(html.endswith(last), html)
