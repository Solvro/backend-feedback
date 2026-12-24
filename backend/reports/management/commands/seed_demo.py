import uuid

from django.conf import settings
from django.core.management.base import BaseCommand, CommandError

from applications.models import Application
from users.models import User

PLAYGROUND_ID = uuid.UUID("00000000-0000-4000-8000-000000000001")
ADMIN_EMAIL = "admin@solvro.pl"
ADMIN_PASSWORD = "admin"
ORIGINS = ["http://127.0.0.1:4175", "http://localhost:4175"]
PREVIEW_PATTERN = "http://pr-{pr}.localhost:4175"


class Command(BaseCommand):
    help = "Create a local superuser and the Playground application. Development only."

    def add_arguments(self, parser):
        parser.add_argument(
            "--github-repo",
            default="Solvro/solvro-feedback",
            help="owner/name of the repository the Playground application targets.",
        )

    def handle(self, *args, github_repo, **options):
        if not settings.DEBUG:
            raise CommandError(
                "seed_demo creates an account with a known password. "
                "It only runs with DEBUG=True."
            )

        user = User.objects.filter(email=ADMIN_EMAIL).first()
        if user is None:
            user = User.objects.create_superuser(
                email=ADMIN_EMAIL,
                password=ADMIN_PASSWORD,
                first_name="Local",
                last_name="Admin",
            )
        else:
            user.is_active = True
            user.is_superuser = True
            user.set_password(ADMIN_PASSWORD)
            user.save()

        application, created = Application.objects.update_or_create(
            pk=PLAYGROUND_ID,
            defaults={
                "name": "Playground",
                "code": "playground",
                "is_active": True,
                "allowed_origins": ORIGINS,
                "preview_origin_pattern": PREVIEW_PATTERN,
                "github_repo": github_repo,
                "github_labels": ["feedback"],
            },
        )
        application.full_clean()
        application.moderators.add(user)

        self.stdout.write(self.style.SUCCESS("Demo data is ready."))
        self.stdout.write(f"  Admin:      {ADMIN_EMAIL} / {ADMIN_PASSWORD}")
        self.stdout.write(
            f"  App key:    {application.pk} "
            f"({'created' if created else 'updated'} “{application.name}”)"
        )
        self.stdout.write(f"  Origins:    {', '.join(ORIGINS)}")
        self.stdout.write(f"  Previews:   {PREVIEW_PATTERN}")
        self.stdout.write(f"  GitHub:     {github_repo}")
