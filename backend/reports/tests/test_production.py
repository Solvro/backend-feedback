import secrets
import tempfile
from pathlib import Path
from unittest.mock import patch

from django.core.exceptions import ImproperlyConfigured
from django.core.management import CommandError, call_command
from django.db import DatabaseError
from django.test import SimpleTestCase, TestCase, override_settings

from backend_solvro_feedback import preflight

POSTGRES = {"ENGINE": "django.db.backends.postgresql", "PASSWORD": "Kx7" * 8}
GOOD = {
    "DEBUG": False,
    "SECRET_KEY": secrets.token_urlsafe(64),
    "PUBLIC_BASE_URL": "https://feedback.solvro.pl",
    "ALLOWED_HOSTS": ["feedback.solvro.pl"],
    "NUM_PROXIES_TEXT": "1",
    "GITHUB_TOKEN": "",
    "GITHUB_APP_ID": "",
    "GITHUB_APP_PRIVATE_KEY": "",
    "GITHUB_WEBHOOK_SECRET": "",
    "DISCORD_BOT_TOKEN": "",
    "DISCORD_PUBLIC_KEY": "",
    "SOLVRO_AUTH": {"CLIENT_ID": "", "CLIENT_SECRET": ""},
}


class PreflightTests(SimpleTestCase):
    def problems(self, database=POSTGRES, **settings):
        with (
            override_settings(**{**GOOD, **settings}),
            patch.object(preflight.settings, "DATABASES", {"default": database}),
        ):
            return preflight.problems()

    def test_good_settings_and_development(self):
        self.assertEqual(self.problems(), [])
        # Developers may start the server as it is, the image may not.
        with override_settings(**{**GOOD, "DEBUG": True, "SECRET_KEY": "x"}):
            preflight.require()

    def test_every_development_secret_is_refused(self):
        for changes, words in (
            ({"SECRET_KEY": "django-insecure-" + "abcdefghijk" * 6}, "SECRET_KEY"),
            ({"SECRET_KEY": "a" * 80}, "SECRET_KEY"),
            ({"DEBUG": True}, "DEBUG"),
            ({"NUM_PROXIES_TEXT": ""}, "NUM_PROXIES"),
            ({"NUM_PROXIES_TEXT": "one"}, "NUM_PROXIES"),
            ({"NUM_PROXIES_TEXT": "-1"}, "NUM_PROXIES"),
            ({"PUBLIC_BASE_URL": "http://127.0.0.1:8100"}, "PUBLIC_BASE_URL"),
            ({"ALLOWED_HOSTS": ["localhost"]}, "ALLOWED_HOSTS"),
            ({"ALLOWED_HOSTS": ["feedback.solvro.pl", "*"]}, "ALLOWED_HOSTS"),
            ({"database": {"ENGINE": "django.db.backends.sqlite3"}}, "DB_ENGINE"),
            ({"database": {**POSTGRES, "PASSWORD": ""}}, "DB_PASSWORD"),
            ({"database": {**POSTGRES, "PASSWORD": "postgres"}}, "DB_PASSWORD"),
            ({"database": {**POSTGRES, "PASSWORD": "change-me-please-now"}}, "DB_PASS"),
            ({"GITHUB_TOKEN": "your-token"}, "GITHUB_TOKEN"),
            ({"GITHUB_WEBHOOK_SECRET": "k0rt"}, "GITHUB_WEBHOOK_SECRET"),
            ({"DISCORD_PUBLIC_KEY": "abc"}, "DISCORD_PUBLIC_KEY"),
            ({"DISCORD_PUBLIC_KEY": "a1" * 32}, "DISCORD_BOT_TOKEN"),
            ({"SOLVRO_AUTH": {"CLIENT_ID": "x", "CLIENT_SECRET": ""}}, "SOLVRO_AUTH"),
        ):
            with self.subTest(changes=changes):
                (problem,) = self.problems(**changes)
                self.assertIn(words, problem)

    def test_the_command_and_the_server_refuse_without_quoting_secrets(self):
        with override_settings(**{**GOOD, "SECRET_KEY": "change-me-kot"}):
            for start, error in (
                (lambda: call_command("preflight"), CommandError),
                (preflight.require, ImproperlyConfigured),
            ):
                with self.assertRaises(error) as refused:
                    start()
                self.assertIn("SECRET_KEY", str(refused.exception))
                self.assertNotIn("kot", str(refused.exception))


class HealthTests(TestCase):
    def test_the_website_is_healthy_only_with_its_database(self):
        self.assertEqual(self.client.get("/health/").status_code, 200)
        broken = "backend_solvro_feedback.views.connection.cursor"
        with patch(broken, side_effect=DatabaseError("sekret")):
            response = self.client.get("/health/")
        self.assertEqual((response.status_code, response.content), (503, b"database"))

    def test_the_worker_leaves_a_sign_of_life(self):
        with tempfile.TemporaryDirectory() as folder:
            heartbeat = Path(folder) / "alive"
            with (
                override_settings(WORKER_HEARTBEAT=str(heartbeat)),
                patch("signal.signal"),
                patch("threading.Event.is_set", side_effect=[False, True]),
                patch("threading.Event.wait"),
            ):
                call_command("work")
            self.assertTrue(heartbeat.exists())

    def test_the_worker_sends_even_when_it_cannot_tidy(self):
        with (
            patch("signal.signal"),
            patch("threading.Event.is_set", side_effect=[False, True]),
            patch("threading.Event.wait"),
            patch("reports.retention.purge", side_effect=PermissionError("sekret")),
            patch("reports.worker.run_next") as run_next,
            self.assertLogs("reports", "ERROR") as logs,
        ):
            call_command("work")
        run_next.assert_called_once()
        self.assertNotIn("sekret", str(logs.output))
