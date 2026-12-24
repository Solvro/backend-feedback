"""Every status change of a report goes through here."""

from django.db import transaction
from django.utils import timezone

from .models import Report

Status = Report.Status

ALLOWED = {
    Status.NEW: {
        Status.ACCEPTED,
        Status.PUBLISHING,
        Status.REJECTED,
        Status.SPAM,
        Status.DUPLICATE,
    },
    Status.ACCEPTED: {
        Status.PUBLISHING,
        Status.NEW,
        Status.REJECTED,
        Status.DUPLICATE,
    },
    # Only publishing.py leaves this one, for whatever reason. See `can_transition`.
    Status.PUBLISHING: {
        Status.PUBLISHED,
        Status.NEW,
        Status.ACCEPTED,
        # Only when the text was purged in the meantime.
        Status.REJECTED,
    },
    Status.PUBLISHED: {Status.RESOLVED},
    Status.RESOLVED: {Status.PUBLISHED},
    Status.REJECTED: {Status.NEW},
    Status.SPAM: {Status.NEW},
    Status.DUPLICATE: {Status.NEW},
}
# The person who sent a report may withdraw it whatever we decided. That is final.
for _targets in ALLOWED.values():
    _targets.add(Status.WITHDRAWN)


class InvalidTransition(Exception):
    def __init__(self, report, to):
        self.report = report
        self.to = to
        if report.purged_at and to in NEEDS_TEXT:
            super().__init__(
                "Minął czas przechowywania danych: treści tego zgłoszenia już nie ma."
            )
            return
        super().__init__(
            f"Zgłoszenie ma status „{report.get_status_display()}” "
            f"i nie może dostać statusu „{Status(to).label}”."
        )


# These need the text, which is gone after the retention time.
NEEDS_TEXT = {Status.NEW, Status.ACCEPTED, Status.PUBLISHING}


def can_transition(report, to, *, by_publisher=False):
    """While a text is being sent, only the publishing code may change the status."""
    if report.status == Status.PUBLISHING and not by_publisher:
        return False
    if report.purged_at and to in NEEDS_TEXT:
        return False
    return to in ALLOWED.get(report.status, set())


@transaction.atomic
def transition(
    report, to, *, actor=None, reason="", extra_fields=(), by_publisher=False
):
    """Move `report` to status `to`, recording who did it in the history.

    The status is read again under a lock: two people, or a person and the
    worker, may decide at the same moment, and only the first one succeeds.
    """
    now = Report.objects.select_for_update().values_list("status", "purged_at")
    report.status, report.purged_at = now.get(pk=report.pk)
    if not can_transition(report, to, by_publisher=by_publisher):
        raise InvalidTransition(report, to)
    previous = report.get_status_display()
    report.status = to
    report.status_changed_at = timezone.now()
    report.moderated_by = actor
    record(
        report,
        reason or f"{previous} → {Status(to).label}",
        actor=actor,
        fields=("status", "status_changed_at", "moderated_by", *extra_fields),
    )
    return report


def record(report, reason, *, actor=None, fields=()):
    """Save the named fields with a line in the history."""
    report._history_user = actor
    report._change_reason = reason[:100]
    report.save(update_fields=[*fields, "updated_at"])


def accept(report, *, actor=None):
    """Valid and approved by a moderator, but not on GitHub (yet)."""
    return transition(report, Status.ACCEPTED, actor=actor)


def reject(report, *, actor=None):
    return transition(report, Status.REJECTED, actor=actor)


def mark_spam(report, *, actor=None):
    """Says something about this report only, never about its sender's network."""
    return transition(report, Status.SPAM, actor=actor)


def reopen(report, *, actor=None):
    return transition(report, Status.NEW, actor=actor)


def take_back(report, *, actor=None):
    """An unusual report turned out to be a normal one."""
    report.set_aside = ""
    record(report, "Przywrócono do kolejki", actor=actor, fields=("set_aside",))
    return report
