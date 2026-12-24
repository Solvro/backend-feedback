"""The queue of messages to GitHub and Discord. It lives in the database.

A worker takes a job by changing its row in one statement, so two workers never
take the same one. The job stays theirs for a limited time (a lease). When the
worker dies, the lease runs out and somebody else takes the job over.
"""

import uuid
from datetime import timedelta

from django.db.models import F, Q
from django.utils import timezone

from .models import Delivery

State = Delivery.State
Kind = Delivery.Kind

# Longer than all requests of one attempt together, see github.TIMEOUT.
LEASE = timedelta(minutes=5)
# How long to wait after each attempt. The first wait gives GitHub time to show
# a text whose confirmation got lost.
WAITS = tuple(timedelta(minutes=m) for m in (1, 5, 15, 60, 180, 360, 720))
MAX_ATTEMPTS = len(WAITS) + 1
# Nothing should wait this long for a worker that runs.
LATE = timedelta(minutes=5)

OPEN = (State.QUEUED, State.RUNNING, State.NEEDS_LOOK)


def enqueue(report, kind):
    """Call this in the transaction that makes the message necessary."""
    # A job whose worker died after it had finished must not act again.
    report.deliveries.filter(kind=kind, state__in=OPEN).update(
        state=State.FAILED, lease=None, updated_at=timezone.now()
    )
    return Delivery.objects.create(report=report, kind=kind)


def tell_moderators(report):
    hidden = report.set_aside or report.purged_at
    if report.application.discord_channel_id and not hidden:
        enqueue(report, Kind.DISCORD)


def _due(now):
    return Q(state=State.QUEUED, run_after__lte=now) | Q(
        state=State.RUNNING, lease_until__lte=now
    )


def take(pk):
    """Try to take one job. None when somebody else was faster."""
    now, lease = timezone.now(), uuid.uuid4()
    taken = (
        Delivery.objects.filter(pk=pk)
        .filter(_due(now))
        .update(
            state=State.RUNNING,
            lease=lease,
            lease_until=now + LEASE,
            attempts=F("attempts") + 1,
            updated_at=now,
        )
    )
    if not taken:
        return None
    return (
        Delivery.objects.select_related("report__application")
        .filter(pk=pk, lease=lease)
        .first()
    )


def claim():
    """The next job that is due and now ours, or None."""
    due = Delivery.objects.filter(_due(timezone.now())).order_by("run_after", "pk")
    for pk in list(due.values_list("pk", flat=True)[:20]):
        if delivery := take(pk):
            return delivery
    return None


def keep(delivery):
    """Prolong the lease. False when the job is not ours any more."""
    now = timezone.now()
    return bool(
        Delivery.objects.filter(
            pk=delivery.pk, lease=delivery.lease, state=State.RUNNING
        ).update(lease_until=now + LEASE, updated_at=now)
    )


def settle(delivery, state, error="", *, wait=None):
    """Write down how the attempt ended, unless the job is not ours any more."""
    now = timezone.now()
    return bool(
        Delivery.objects.filter(
            pk=delivery.pk, lease=delivery.lease, state=State.RUNNING
        ).update(
            state=state,
            last_error=error[:300],
            run_after=now + (wait or timedelta()),
            lease=None,
            lease_until=None,
            updated_at=now,
        )
    )


def wait_after(delivery, retry_after=None):
    usual = WAITS[min(delivery.attempts, len(WAITS)) - 1]
    if retry_after is None:
        return usual
    return max(timedelta(seconds=retry_after), WAITS[0])


def again(delivery):
    """A person wants a finished or stuck job to run once more."""
    now = timezone.now()
    return bool(
        Delivery.objects.filter(
            pk=delivery.pk, state__in=(State.FAILED, State.NEEDS_LOOK)
        ).update(state=State.QUEUED, attempts=0, run_after=now, updated_at=now)
    )


def is_stalled():
    """Whether jobs wait although they are due: no worker seems to run."""
    return Delivery.objects.filter(
        state=State.QUEUED, run_after__lt=timezone.now() - LATE
    ).exists()
