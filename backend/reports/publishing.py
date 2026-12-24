"""Publishing a report to GitHub so that it happens at most once.

`begin` renders the text, stores it as the copy and puts it in the queue. The
worker calls `attempt`, which sends that copy.
The copy is marked before every request that creates something, so after a crash
or a missing answer the next attempt first looks for what may already be there.
"""

import enum
import hashlib
import json
import logging
import re
from dataclasses import dataclass
from datetime import timedelta

from django.db import transaction
from django.utils import timezone

from . import deliveries, github, rendering, workflow
from .models import Delivery, PublishedCopy, Report

logger = logging.getLogger(__name__)

Status = Report.Status

# Clocks differ; look a little further back than the copy's own time.
CLOCK_MARGIN = timedelta(minutes=10)

NO_ANSWER = "GitHub nie odpowiedział; tekst mógł zostać zapisany."
CANNOT_TELL = (
    "Nie udało się sprawdzić, czy tekst jest już na GitHubie. "
    "Niczego nie wysłaliśmy ponownie."
)
NOT_CHECKED = "Nie udało się sprawdzić pull requesta na GitHubie."
NOT_OPEN = "Pull request nie jest otwarty, więc zdecyduje moderator."
GAVE_UP = "Przerwano publikowanie."
GAVE_UP_UNSURE = "Przerwano publikowanie; tekst mógł trafić na GitHuba"

# For a text that appeared on GitHub when nobody was waiting for it any more.
STRAY_TITLE = "Created by mistake"
STRAY_BODY = "This issue was created by mistake. Please ignore it."


class PublishError(Exception):
    """Publishing cannot start. The message is written for the moderator."""


class Result(enum.Enum):
    DONE = "done"
    REFUSED = "refused"  # Clearly not saved; the report went back.
    LATER = "later"  # Try again after `retry_after` seconds.
    NEEDS_LOOK = "needs_look"  # A person has to check GitHub.


@dataclass(frozen=True)
class Outcome:
    result: Result
    message: str = ""
    retry_after: int | None = None


def can_publish(report):
    return workflow.can_transition(report, Status.PUBLISHING)


def blocker(application):
    """Why its reports cannot be published at all, or an empty string."""
    if not github.configured():
        return (
            "Publikowanie nie jest skonfigurowane: administrator musi ustawić "
            "dostęp do GitHuba i uruchomić usługę ponownie."
        )
    if not application.github_repo:
        return (
            f"Aplikacja {application.name} nie ma repozytorium GitHub. "
            "Ustaw je najpierw w aplikacji."
        )
    return ""


def fingerprint(report, text, pictures):
    """Identifies everything that `begin` would store for GitHub."""
    everything = [
        report.application.github_repo,
        report.pull_request if report.is_pull_request_comment else None,
        text.title,
        text.body,
        text.labels,
        [picture.position for picture in pictures],
    ]
    return hashlib.sha256(json.dumps(everything).encode()).hexdigest()


def begin(report, *, actor=None, expected=None, direct=False):
    """Store what will be sent and take the report. Raises PublishError.

    `expected` is the fingerprint of the text the moderator has seen. `direct`
    means that there was no moderator.
    """
    if problem := blocker(report.application):
        raise PublishError(problem)
    with transaction.atomic():
        report = (
            Report.objects.select_for_update(of=("self",))
            .select_related("application")
            .get(pk=report.pk)
        )
        if report.status == Status.PUBLISHING:
            raise PublishError("To zgłoszenie jest już publikowane.")
        if not can_publish(report):
            raise PublishError(str(workflow.InvalidTransition(report, "publishing")))
        pictures = [p for p in report.pictures.all() if p.ticked]
        text = rendering.render_report(report, pictures)
        if text.excess:
            raise PublishError(
                f"Tekst jest za długi dla GitHuba o {text.excess} znaków. "
                "Skróć go i opublikuj ponownie."
            )
        if expected is not None and expected != fingerprint(report, text, pictures):
            raise PublishError(
                "Tekst zmienił się od ostatniego podglądu, więc nic nie wysłano. "
                "Sprawdź podgląd i opublikuj ponownie."
            )
        PublishedCopy.objects.create(
            report=report,
            repo=report.application.github_repo,
            pull_request=(
                report.pull_request if report.is_pull_request_comment else None
            ),
            title=text.title,
            body=text.body,
            labels=text.labels,
            pictures=[p.position for p in pictures],
            previous_status=report.status,
            requested_by=actor,
            direct=direct,
        )
        # GitHub fetches the pictures while it saves the text.
        report.pictures.filter(pk__in=[p.pk for p in pictures]).update(published=True)
        workflow.transition(
            report,
            Status.PUBLISHING,
            actor=actor,
            reason="Publikacja od razu, bez moderatora" if direct else "",
        )
        deliveries.enqueue(report, Delivery.Kind.PUBLISH)
    return report


def sent_to(place, number):
    """What we wrote there about this report. Raises CheckFailed when unsure."""
    line = rendering.last_line(number)
    since = place.since - CLOCK_MARGIN
    if place.pull_request:
        return github.our_comments(place.repo, place.pull_request, line, since)
    return github.our_issues(place.repo, line, since)


def _create(copy):
    if copy.pull_request:
        return github.create_comment(copy.repo, copy.pull_request, copy.body)
    return github.create_issue(copy.repo, copy.title, copy.body, copy.labels)


def _set_maybe_sent(copy, value):
    copy.maybe_sent = value
    copy.save(update_fields=["maybe_sent"])


def attempt(report, *, still_mine=lambda: True):
    """Send the stored copy once, unless it is already on GitHub.

    `still_mine` is asked right before creating anything, for callers that
    share the work with other processes.
    """
    copy = report.published_copy
    if copy.maybe_sent:
        try:
            found = next(sent_to(copy, report.number), None)
        except github.CheckFailed:
            workflow.record(report, CANNOT_TELL)
            return Outcome(Result.NEEDS_LOOK, CANNOT_TELL)
        if found:
            finish(report, found["url"], found["number"])
            return Outcome(Result.DONE)
    if copy.direct and (outcome := _refuse_closed(report, copy)):
        return outcome
    return send(report, still_mine=still_mine)


def _refuse_closed(report, copy):
    """Without a moderator only an open pull request may get a comment."""
    try:
        details = github.pull_request(copy.repo, copy.pull_request, fresh=True)
    except github.GitHubUnavailable:
        return Outcome(Result.LATER, NOT_CHECKED)
    if details and details["open"]:
        return None
    give_back(report, NOT_OPEN)
    return Outcome(Result.REFUSED, NOT_OPEN)


def send(report, *, still_mine=lambda: True):
    """Create the issue or comment without looking for an earlier one."""
    copy = report.published_copy
    if not still_mine():
        return Outcome(Result.LATER, retry_after=60)
    _set_maybe_sent(copy, True)
    # Once more, right before sending: this process may have been stopped for longer
    # than its lease since the last look, and somebody else sends the text then.
    if not still_mine():
        return Outcome(Result.LATER, retry_after=60)
    try:
        created = _create(copy)
    except github.Refused as refusal:
        if refusal.retry_after:
            _set_maybe_sent(copy, False)
            return Outcome(Result.LATER, str(refusal), refusal.retry_after)
        give_back(report, "GitHub odmówił; niczego nie zapisał.")
        return Outcome(Result.REFUSED, str(refusal))
    except github.NoAnswer:
        workflow.record(report, NO_ANSWER)
        return Outcome(Result.LATER, NO_ANSWER)
    finish(report, created["url"], created["number"])
    if not Report.objects.filter(pk=report.pk, github_url=created["url"]).exists():
        _remove_stray(report, copy, created["url"])
    return Outcome(Result.DONE)


def _remove_stray(report, copy, url):
    """While we were sending, the report was withdrawn, given up or published by
    another worker. Nobody would ever look after this text."""
    logger.warning("Removing a text of %s that nobody waits for", report.number)
    line = rendering.last_line(report.number)
    try:
        github.remove(copy.repo, url, line, title=STRAY_TITLE, body=STRAY_BODY)
    except (github.CheckFailed, github.Refused):
        logger.error("A text of %s stays in %s; remove it", report.number, copy.repo)


def _still_publishing(report):
    """Lock the report and say whether nobody else has finished it."""
    now = Report.objects.select_for_update().values_list("status", flat=True)
    return now.filter(pk=report.pk).first() == Status.PUBLISHING


def finish(report, url, number, *, actor=None):
    """Record where the text is. The copy stays as the record of what was sent."""
    copy = report.published_copy
    with transaction.atomic():
        if not _still_publishing(report):
            return report
        report.github_url = url
        report.github_number = number
        report.published_by = copy.requested_by
        report.published_at = timezone.now()
        return workflow.transition(
            report,
            Status.PUBLISHED,
            actor=actor or copy.requested_by,
            reason="Opublikowano na GitHubie",
            extra_fields=(
                "github_url",
                "github_number",
                "published_by",
                "published_at",
            ),
            by_publisher=True,
        )


def give_back(report, reason, *, actor=None):
    """Drop the copy and restore the status: GitHub has nothing, or we gave up."""
    copy = report.published_copy
    with transaction.atomic():
        if _still_publishing(report):
            report.pictures.update(published=False)
            if report.purged_at:
                for picture in report.pictures.all():
                    picture.delete()
            workflow.transition(
                report,
                # Purged reports have no text to decide about again.
                Status.REJECTED if report.purged_at else copy.previous_status,
                actor=actor or copy.requested_by,
                reason=reason,
                by_publisher=True,
            )
            copy.delete()
            if copy.direct:
                # Until now nobody had to know about this report.
                deliveries.tell_moderators(report)
    # The deleted copy must not be reachable through this object any more.
    if Report.objects.filter(pk=report.pk).exists():
        report.refresh_from_db()


# --- what a person does when nobody can tell ----------------------------------------


def stuck_delivery(report):
    """The job that needs a look, or None."""
    return report.deliveries.filter(
        kind=Delivery.Kind.PUBLISH, state=Delivery.State.NEEDS_LOOK
    ).first()


def _take_stuck(report):
    report = Report.objects.select_for_update(of=("self",)).get(pk=report.pk)
    delivery = stuck_delivery(report)
    if report.status != Status.PUBLISHING or delivery is None:
        raise PublishError("To zgłoszenie nie wymaga już sprawdzenia.")
    return report, delivery


def check_again(report, *, actor=None):
    """Look for the text on GitHub once more before sending anything."""
    with transaction.atomic():
        report, delivery = _take_stuck(report)
        deliveries.again(delivery)
        workflow.record(report, "Sprawdzamy GitHuba ponownie", actor=actor)
    return report


def send_again(report, *, actor=None):
    """A person looked at GitHub and the text is not there."""
    with transaction.atomic():
        report, delivery = _take_stuck(report)
        _set_maybe_sent(report.published_copy, False)
        deliveries.again(delivery)
        workflow.record(
            report, "Tekstu nie ma na GitHubie; wysyłamy ponownie", actor=actor
        )
    return report


def give_up(report, *, actor=None, reason=GAVE_UP):
    """Stop publishing for good. Works whenever no worker is sending right now.

    When the text may already be on GitHub, the report remembers where, so that
    withdrawing it later looks there too.
    """
    with transaction.atomic():
        report = Report.objects.select_for_update(of=("self",)).get(pk=report.pk)
        delivery = (
            report.deliveries.select_for_update()
            .filter(
                kind=Delivery.Kind.PUBLISH,
                state__in=(Delivery.State.QUEUED, Delivery.State.NEEDS_LOOK),
            )
            .first()
        )
        if report.status != Status.PUBLISHING or delivery is None:
            raise PublishError(
                "Tego publikowania nie można teraz przerwać. Odśwież stronę."
            )
        copy = report.published_copy
        if copy.maybe_sent:
            place = {
                "repo": copy.repo,
                "pull_request": copy.pull_request,
                "since": copy.created_at.isoformat(),
            }
            report.maybe_left = [*report.maybe_left, place]
            Report.objects.filter(pk=report.pk).update(maybe_left=report.maybe_left)
            reason = GAVE_UP_UNSURE if reason == GAVE_UP else reason
        delivery.state, delivery.last_error = Delivery.State.FAILED, ""
        delivery.save(update_fields=["state", "last_error", "updated_at"])
        give_back(report, reason, actor=actor)
    return report


def nothing_left(report, *, actor=None):
    """A person looked at GitHub after giving up, and the text is not there."""
    with transaction.atomic():
        report = Report.objects.select_for_update(of=("self",)).get(pk=report.pk)
        if not report.maybe_left or report.status == Status.WITHDRAWN:
            raise PublishError("To zgłoszenie nie wymaga już sprawdzenia.")
        report.maybe_left = []
        reason = "Sprawdzono: tekstu nie ma na GitHubie"
        workflow.record(report, reason, actor=actor, fields=("maybe_left",))
    return report


def is_untouched(report):
    """Whether no person has done anything with the (locked) report, and nothing of
    it went to GitHub or may go there while we look."""
    people = report.history.exclude(history_user=None)
    if report.maybe_left or people.exists():
        return False
    if report.status != Status.PUBLISHING:
        return report.status == Status.NEW
    # Waiting to go out without a moderator. Locked, so that no worker starts now.
    jobs = report.deliveries.select_for_update().filter(
        kind=Delivery.Kind.PUBLISH, state__in=deliveries.OPEN
    )
    waits = all(job.state == Delivery.State.QUEUED for job in list(jobs))
    return waits and not report.published_copy.maybe_sent


def call_off(report):
    """The person withdraws the (locked) report: forget the text we were to send.

    Returns whether GitHub may have it, and whether a worker is sending it now.
    """
    copy = PublishedCopy.objects.filter(report=report).first()
    # Locked, so that no worker can start on the text any more.
    jobs = list(
        report.deliveries.select_for_update().filter(
            kind=Delivery.Kind.PUBLISH, state__in=deliveries.OPEN
        )
    )
    sending = any(job.state == Delivery.State.RUNNING for job in jobs)
    known = copy is not None and (copy.maybe_sent or sending)
    if not known and not report.maybe_left:
        return False, False
    for job in jobs:
        job.state, job.lease = Delivery.State.FAILED, None
        job.save(update_fields=["state", "lease", "updated_at"])
    if copy:
        copy.title, copy.body, copy.labels, copy.pictures = "", "", [], []
        copy.save(update_fields=["title", "body", "labels", "pictures"])
    workflow.transition(
        report,
        Status.WITHDRAWN,
        reason="Osoba wycofała zgłoszenie",
        by_publisher=True,
    )
    return True, sending


def _number_in(copy, url, repo):
    repo = re.escape(repo)
    if copy.pull_request:
        path = rf"(?:pull|issues)/({copy.pull_request})#issuecomment-[0-9]{{1,20}}"
    else:
        path = r"issues/([1-9][0-9]{0,8})"
    match = re.fullmatch(
        rf"https://github\.com/{repo}/{path}", url, re.IGNORECASE | re.ASCII
    )
    return int(match[1]) if match else None


def found_at(report, url, *, actor=None):
    """A person looked at GitHub and the text is there, at `url`."""
    url = url.strip()
    with transaction.atomic():
        report, delivery = _take_stuck(report)
        copy = report.published_copy
        # After a new name of the repository both addresses are right.
        for repo in (copy.repo, report.application.github_repo):
            if number := repo and _number_in(copy, url, repo):
                break
        else:
            what = "komentarza" if copy.pull_request else "zgłoszenia (issue)"
            raise PublishError(f"To nie jest adres {what} w repozytorium {copy.repo}.")
        copy.repo = repo
        copy.save(update_fields=["repo"])
        delivery.state = Delivery.State.DONE
        delivery.last_error = ""
        delivery.save(update_fields=["state", "last_error", "updated_at"])
        return finish(report, url, number, actor=actor)
