"""Withdrawing a report: the person who sent it wants everything gone.

A report that never reached GitHub is deleted at once. For the others the row
stays, without any text, until our text is gone from GitHub too. The worker
does that. Where it may not, a moderator does it by hand and confirms.
"""

import logging
from dataclasses import dataclass
from datetime import datetime

from django.db import transaction
from django.utils import timezone

from . import deliveries, github, publishing, rendering, retention, workflow
from .models import Delivery, PublishedCopy, Report
from .publishing import Outcome, Result

logger = logging.getLogger(__name__)

Status = Report.Status
State = Delivery.State

NOT_CHECKED = "GitHub nie odpowiedział, więc nie wiadomo, czy tekst zniknął."
NOT_CONFIGURED = "Usługa nie ma już dostępu do GitHuba."

# Everybody may read these on GitHub, so they are English like our other texts.
# The last line stays: a repeated attempt has to recognise the text as ours.
TITLE = "Withdrawn report"
BODY = "The person who sent this report has withdrawn it."


@transaction.atomic
def withdraw(report):
    """Forget the report. True when nothing of it is left to remove."""
    report = Report.objects.select_for_update().filter(pk=report.pk).first()
    if report is None:
        return True
    if report.status == Status.WITHDRAWN:
        return False
    on_github, sending = publishing.call_off(report)
    if not on_github:
        report.delete()
        return True

    # Nobody has to hear about it on Discord any more.
    report.deliveries.filter(kind=Delivery.Kind.DISCORD, state=State.QUEUED).delete()
    retention.forget(report, everything=True)
    job = deliveries.enqueue(report, Delivery.Kind.WITHDRAW)
    if not report.github_url:
        # The request that creates the text may still be on its way. Look for
        # its result when it has surely ended.
        wait = deliveries.LEASE if sending else deliveries.WAITS[0]
        job.run_after = timezone.now() + wait
        job.save(update_fields=["run_after"])
    return False


@dataclass(frozen=True)
class Place:
    """Where our text is, or may be when there is no address."""

    repo: str
    pull_request: int | None
    since: datetime
    address: str = ""


def places(report):
    found = []
    if copy := PublishedCopy.objects.filter(report=report).first():
        where = (copy.repo, copy.pull_request, copy.created_at)
        found.append(Place(*where, report.github_url))
    for left in report.maybe_left:
        since = datetime.fromisoformat(left["since"])
        found.append(Place(left["repo"], left["pull_request"], since))
    return found


def attempt(report):
    """Remove our text from GitHub. Doing it twice does no harm."""
    if not github.configured():
        return Outcome(Result.NEEDS_LOOK, NOT_CONFIGURED)
    # All places get their turn, and the worst result counts.
    outcomes = [_clear(place, report.number) for place in places(report)]
    for result in (Result.LATER, Result.NEEDS_LOOK):
        if bad := [outcome for outcome in outcomes if outcome.result is result]:
            return bad[0]
    return Outcome(Result.DONE)


def _clear(place, number):
    line = rendering.last_line(number)
    try:
        if place.address:
            addresses = [place.address]
        else:
            addresses = [found["url"] for found in publishing.sent_to(place, number)]
        for address in addresses:
            github.remove(place.repo, address, line, title=TITLE, body=BODY)
    except github.CheckFailed:
        return Outcome(Result.LATER, NOT_CHECKED)
    except github.Refused as refusal:
        later = refusal.retry_after is not None
        return Outcome(
            Result.LATER if later else Result.NEEDS_LOOK,
            str(refusal),
            refusal.retry_after,
        )
    return Outcome(Result.DONE)


# --- one published picture ---------------------------------------------------------


@transaction.atomic
def withdraw_picture(report, position, *, actor=None):
    """Its public address stops working at once. False when there is none."""
    report = Report.objects.select_for_update().get(pk=report.pk)
    picture = report.pictures.filter(position=position, published=True).first()
    if picture is None or not report.is_public:
        return False
    if report.purged_at:
        # It was kept only because it was public.
        picture.delete()
    else:
        picture.published = False
        picture.save(update_fields=["published"])
    workflow.record(report, f"Wycofano obraz {position}", actor=actor)
    return True


# --- when a moderator has to remove the text -----------------------------------------


def _take_stuck(report):
    report = Report.objects.select_for_update().filter(pk=report.pk).first()
    job = (
        report
        and report.deliveries.filter(
            kind=Delivery.Kind.WITHDRAW, state=State.NEEDS_LOOK
        ).first()
    )
    if not job:
        raise publishing.PublishError("To zgłoszenie nie wymaga już sprawdzenia.")
    return report, job


@transaction.atomic
def try_again(report, *, actor=None):
    report, job = _take_stuck(report)
    deliveries.again(job)
    workflow.record(report, "Ponownie usuwamy tekst z GitHuba", actor=actor)


@transaction.atomic
def removed_by_hand(report):
    """A moderator removed the text from GitHub, so the last trace can go."""
    report, _ = _take_stuck(report)
    report.delete()
