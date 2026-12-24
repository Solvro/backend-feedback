"""The worker: sends what waits in the queue and deletes old private data every hour."""

import logging
import signal
import threading
import time
from pathlib import Path

from django.conf import settings
from django.core.management.base import BaseCommand
from django.db import DatabaseError, close_old_connections

from reports import retention, worker
from reports.logs import where

logger = logging.getLogger(__name__)

PAUSE = 2
TIDY_EVERY = 3600
TIDY_AGAIN = 300


class Command(BaseCommand):
    help = "Sends messages to GitHub and Discord. Several may run at once."

    def add_arguments(self, parser):
        parser.add_argument(
            "--once", action="store_true", help="Do what is due now, then stop."
        )

    def tidy(self):
        """Returns the seconds until the next time. Messages go out whatever happens."""
        try:
            retention.purge()
        except Exception as error:  # noqa: BLE001
            logger.error("Old data could not be deleted: %s", where(error))
            return TIDY_AGAIN
        return TIDY_EVERY

    def handle(self, *args, once=False, **options):
        if once:
            retention.purge()
            while worker.run_next():
                pass
            return
        stop = threading.Event()
        for name in (signal.SIGTERM, signal.SIGINT):
            # The job in progress is finished first.
            signal.signal(name, lambda *_: stop.set())
        logger.info("Worker started")
        tidy_at = 0
        while not stop.is_set():
            if settings.WORKER_HEARTBEAT:
                Path(settings.WORKER_HEARTBEAT).touch()
            close_old_connections()
            try:
                if time.monotonic() >= tidy_at:
                    tidy_at = time.monotonic() + self.tidy()
                busy = worker.run_next()
            except DatabaseError as error:
                logger.error("The database is not available: %s", where(error))
                busy = False
            if not busy:
                stop.wait(PAUSE)
        logger.info("Worker stopped")
