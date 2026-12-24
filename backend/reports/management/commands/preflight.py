from django.core.management.base import BaseCommand, CommandError

from backend_solvro_feedback import preflight


class Command(BaseCommand):
    help = "Checks that the settings are fit for production."
    requires_system_checks = ()

    def handle(self, *args, **options):
        if found := preflight.problems():
            raise CommandError("Not starting:\n- " + "\n- ".join(found))
