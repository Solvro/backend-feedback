import io

from django.core.management import call_command
from django.core.management.base import CommandError
from django.test import override_settings

from applications.models import Application
from users.models import User

from .base import ServiceTestCase


class SeedDemoTests(ServiceTestCase):
    @override_settings(DEBUG=True)
    def test_seed_is_idempotent(self):
        for _ in range(2):
            call_command("seed_demo", stdout=io.StringIO())
        app = Application.objects.get(pk="00000000-0000-4000-8000-000000000001")
        self.assertEqual(
            app.allowed_origins, ["http://127.0.0.1:4175", "http://localhost:4175"]
        )
        self.assertEqual(app.preview_pull_request("http://pr-12.localhost:4175"), 12)
        user = User.objects.get(email="admin@solvro.pl")
        self.assertTrue(user.is_superuser and user.check_password("admin"))
        self.assertEqual(list(app.moderators.all()), [user])

    @override_settings(DEBUG=False)
    def test_seed_refuses_outside_debug(self):
        with self.assertRaises(CommandError):
            call_command("seed_demo", stdout=io.StringIO())
        self.assertFalse(User.objects.filter(email="admin@solvro.pl").exists())
