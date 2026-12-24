from django.core.management.base import BaseCommand

from reports import retention


class Command(BaseCommand):
    help = (
        "Deletes private data that is past its application's retention time. "
        "The worker does this every hour by itself."
    )

    def handle(self, *args, **options):
        reports, files = retention.purge()
        self.stdout.write(f"Reports purged: {reports}. Leftover files: {files}.")
