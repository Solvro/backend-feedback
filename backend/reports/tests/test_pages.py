import re
from pathlib import Path

from django.conf import settings
from django.contrib.staticfiles import finders
from django.test import TestCase
from django.urls import reverse

from users.models import User

HEADER = "Content-Security-Policy"
OWN_PAGES = ("/", "/docs/", "/admin/login/", "/admin/register/", "/r", "/nothing-here/")
LOADED = re.compile(
    r"<(?:script|link|img|iframe|source)\b[^>]*?\b(?:src|href)=[\"']([^\"']+)",
    re.IGNORECASE,
)
INLINE = re.compile(
    r"<script(?![^>]*\bsrc=)|<style|\sstyle=|\son[a-z]+=", re.IGNORECASE
)


class PageTests(TestCase):
    def policy(self, response):
        return dict(
            part.strip().split(" ", 1) for part in response.headers[HEADER].split(";")
        )

    def assertServedByUs(self, html):
        loaded = LOADED.findall(html)
        self.assertTrue(loaded)
        for address in loaded:
            self.assertRegex(address, r"^/(?!/)")
            if address.startswith("/static/"):
                self.assertTrue(finders.find(address.removeprefix("/static/")), address)

    def test_our_pages_load_nothing_from_elsewhere_and_run_nothing_inline(self):
        for path in OWN_PAGES:
            with self.subTest(path=path):
                response = self.client.get(path)
                self.assertIn(response.status_code, (200, 404))
                html = response.content.decode()
                self.assertServedByUs(html)
                self.assertNotRegex(html, INLINE)
                policy = self.policy(response)
                self.assertEqual(policy["default-src"], "'none'")
                self.assertEqual(policy["script-src"], "'self'")
                self.assertEqual(policy["style-src"], "'self'")
                self.assertEqual(policy["frame-ancestors"], "'none'")
                self.assertNotIn("http", response.headers[HEADER])

    def test_the_failure_page_needs_no_database_and_no_other_host(self):
        self.client.raise_request_exception = False
        with (
            self.settings(ROOT_URLCONF="reports.tests.failing_urls"),
            self.assertLogs("django.request", "ERROR"),
        ):
            response = self.client.get("/fails/")
        self.assertEqual(response.status_code, 500)
        self.assertServedByUs(response.content.decode())
        self.assertIn(HEADER, response.headers)

    def test_the_panel_forbids_other_hosts_and_inline_scripts(self):
        self.client.force_login(
            User.objects.create_superuser(email="root@example.com", password="x")
        )
        for name in ("admin:index", "admin:reports_report_changelist"):
            response = self.client.get(reverse(name))
            self.assertEqual(response.status_code, 200)
            self.assertServedByUs(response.content.decode())
            policy = self.policy(response)
            self.assertEqual(policy["script-src"], "'self' 'unsafe-eval'")
            self.assertNotIn("http", response.headers[HEADER])

    def test_the_api_description_comes_from_us_too(self):
        page = self.client.get("/docs/").content.decode()
        script = next(a for a in LOADED.findall(page) if "script=" in a)
        response = self.client.get(script)
        self.assertEqual(response.status_code, 200)
        self.assertIn("/schema/", response.content.decode())
        self.assertEqual(self.client.get("/schema/").status_code, 200)

    def test_no_template_or_style_of_ours_names_another_host_to_load(self):
        root = Path(settings.BASE_DIR)
        for path in [*root.glob("templates/**/*.html"), *root.glob("static/**/*.css")]:
            text = path.read_text()
            self.assertNotRegex(text, r"(src|@import|url\()\W{0,3}https?:", path.name)
