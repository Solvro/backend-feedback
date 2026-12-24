"""A corrected report takes the place of the ones sent before it.

The person stopped sending, covered something and sent again. An earlier version
may have reached us, may be on its way, or may never come. It must not stay in
any of these cases, so we also remember its id and drop it when it comes late.

The widget makes one secret key for all versions of a report. Our own id of a
report is made from the application, the id it was sent with, and this key. So
nobody without the key can name a stored report: the same id with another key, or
for another application, is a different report, and nothing in the answer says
that somebody else has used it.
"""

import re
import uuid
from dataclasses import dataclass
from datetime import timedelta

from django.db import connection, transaction
from django.utils import timezone

from . import limits, publishing
from .errors import ApiError, Code
from .models import ReplacedReport, Report

# A browser does not go on trying for this long.
REMEMBER = timedelta(days=30)
MAX_STEPS = 20
_KEY = re.compile(r"[A-Za-z0-9_-]{43}")


def our_id(application, sent_id, key=""):
    """One-way, so the panel's links tell neither the sent id nor the key."""
    return uuid.uuid5(application.pk, f"{sent_id}:{key}")


@dataclass(frozen=True)
class Identity:
    """Our id of a report and of the earlier versions it names, newest first."""

    pk: uuid.UUID
    older: tuple = ()
    # Whether it names any, also ones that cannot exist.
    corrects: bool = False


def read(application, sent_id, payload):
    key, names = payload.get("correction_key"), payload.get("replaces")
    if key is not None and not (isinstance(key, str) and _KEY.fullmatch(key)):
        raise ApiError(
            Code.INVALID_REQUEST, "`correction_key` must be 32 bytes in base64url."
        )
    pk = our_id(application, sent_id, key or "")
    if names is None or names == []:
        return Identity(pk)
    if not key:
        raise ApiError(Code.INVALID_REQUEST, "`replaces` needs a `correction_key`.")
    names = [names] if isinstance(names, str) else names
    if (
        not isinstance(names, list)
        or len(names) > limits.MAX_REPLACED
        or not all(isinstance(name, str) for name in names)
    ):
        raise ApiError(
            Code.INVALID_REQUEST,
            f"`replaces` must be an id or a list of at most {limits.MAX_REPLACED}.",
        )
    older = []
    for name in names:
        try:
            old = our_id(application, uuid.UUID(name[:46]), key)
        except ValueError:
            continue  # Like an id we have never seen.
        if old != pk and old not in older:
            older.append(old)
    return Identity(pk, tuple(older), corrects=True)


def one_at_a_time(identity):
    """Until the end of the transaction nobody else stores or replaces these.

    Otherwise two versions could arrive at once without seeing each other. SQLite
    has only one writer anyway.
    """
    if connection.vendor != "postgresql":
        return
    # Always in the same order, so that two requests never wait for each other.
    with connection.cursor() as cursor:
        for key in sorted({i.int % 2**63 for i in (identity.pk, *identity.older)}):
            cursor.execute("SELECT pg_advisory_xact_lock(%s)", [key])


def late_note(identity):
    """The note saying that this version was replaced before it came, or None."""
    note = ReplacedReport.objects.filter(old_id=identity.pk).first()
    if note and Report.objects.filter(pk=identity.pk).exists():
        # It was here in time and somebody acted on it: an ordinary repeat.
        return None
    return note


def replace(application, older, new_id):
    """Delete the earlier versions nobody has acted on, and remember all their ids.

    Returns those that stay, the newest first.
    """
    found = Report.objects.select_for_update(of=("self",)).filter(pk__in=older)
    stay = []
    for old in list(found.order_by("pk")):
        if publishing.is_untouched(old):
            old.delete()
        else:
            stay.append(old)
    ReplacedReport.objects.bulk_create(
        [
            ReplacedReport(application=application, old_id=old_id, new_id=new_id)
            for old_id in older
        ],
        ignore_conflicts=True,
    )
    return sorted(stay, key=lambda old: older.index(old.pk))


class TooLate(Exception):
    """The report that arrives was already replaced."""

    def __init__(self, note):
        super().__init__()
        self.note = note


@transaction.atomic
def drop_late(note, identity):
    """An earlier version has come after all. Nothing of it is stored.

    It may name even older ones. Returns the newest version, or None when that is
    gone as well.
    """
    one_at_a_time(identity)
    replace(note.application, identity.older, note.new_id)
    return newest_instead_of(identity.pk)


def newest_instead_of(old_id):
    """The stored report that took the place of this one, or None."""
    newest = old_id
    for _ in range(MAX_STEPS):
        note = ReplacedReport.objects.filter(old_id=newest).first()
        if note is None:
            break
        newest = note.new_id
    if newest == old_id:
        return None
    return Report.objects.filter(pk=newest).select_related("application").first()


def earlier_stays(identity, report=None):
    """For a repeat: the same answer as the first time."""
    if report and report.earlier_stayed:
        return True
    return Report.objects.filter(pk__in=identity.older).exists()


def forget_old_notes():
    ReplacedReport.objects.filter(created_at__lt=timezone.now() - REMEMBER).delete()
