"""Forgetting: private data goes once an application's retention time is over.

What stays is the row with the number, the decision and its date, and for a
published report the copy of what GitHub got, with the pictures in it.
"""

import contextlib
import logging
from datetime import timedelta

from django.db import transaction
from django.utils import timezone

from applications.models import Application

from . import network, publishing, replacing, workflow
from .models import (
    DRAFT_FIELDS,
    PRIVATE_FIELDS,
    Delivery,
    Picture,
    Report,
    private_storage,
)
from .storage import discard

logger = logging.getLogger(__name__)

FORGOTTEN_FIELDS = (*PRIVATE_FIELDS, *DRAFT_FIELDS)
ORPHAN_AGE = timedelta(days=1)
TIME_IS_UP = "Minął czas przechowywania danych"


def purge():
    """Do everything that is due. Running it again changes nothing."""
    purged = 0
    for application in Application.objects.all():
        oldest = timezone.now() - timedelta(days=application.retention_days)
        due = application.reports.filter(purged_at=None, created_at__lt=oldest)
        for pk in list(due.values_list("pk", flat=True)):
            purged += _purge_report(pk)
    _give_up_stuck()
    orphans = _delete_orphans()
    network.current_salt()
    network.forget_old_counts()
    replacing.forget_old_notes()
    if purged or orphans:
        logger.info("Purged %s reports and %s files", purged, orphans)
    return purged, orphans


def _give_up_stuck():
    """A text nobody could settle must not outlive the retention time."""
    stuck = Report.objects.filter(
        status=Report.Status.PUBLISHING,
        deliveries__kind=Delivery.Kind.PUBLISH,
        deliveries__state=Delivery.State.NEEDS_LOOK,
    ).exclude(purged_at=None)
    for report in stuck:
        # A moderator may have settled it a moment ago.
        with contextlib.suppress(publishing.PublishError):
            publishing.give_up(report, reason=TIME_IS_UP)


@transaction.atomic
def _purge_report(pk):
    report = Report.objects.select_for_update().filter(pk=pk, purged_at=None).first()
    if report is None:
        return 0
    if report.status == Report.Status.NEW:
        # Without its text nobody can decide about it any more.
        workflow.transition(report, Report.Status.REJECTED, reason=TIME_IS_UP)
    forget(report)
    return 1


def forget(report, *, everything=False):
    """Empty the private fields and delete what is not public, or `everything`."""
    for name in FORGOTTEN_FIELDS:
        setattr(report, name, Report._meta.get_field(name).get_default())
    report.spots.all().delete()
    pictures = report.pictures.all()
    if not everything:
        pictures = pictures.filter(published=False)
    # One by one, so that each file goes with its row.
    for picture in pictures:
        picture.delete()
    report.deliveries.exclude(last_error="").update(last_error="")
    report.purged_at = timezone.now()
    report.set_aside = ""
    workflow.record(
        report,
        "Usunięto dane prywatne",
        fields=(*FORGOTTEN_FIELDS, "purged_at", "set_aside"),
    )


def _delete_orphans():
    """Files whose row is gone, for example after a crash between the two."""
    storage, deleted = private_storage(), 0
    oldest = timezone.now() - ORPHAN_AGE
    try:
        _, names = storage.listdir("pictures")
    except FileNotFoundError:
        return 0
    except OSError as error:
        logger.error("The pictures cannot be listed: %s", type(error).__name__)
        return 0
    known = set(Picture.objects.values_list("file", flat=True))
    for name in names:
        path = f"pictures/{name}"
        if path in known:
            continue
        try:
            is_old = storage.get_modified_time(path) < oldest
        except OSError:
            continue
        if is_old and discard(storage, path):
            deleted += 1
    return deleted
