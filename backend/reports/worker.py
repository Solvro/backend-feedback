"""Carrying out the jobs of the queue, one at a time."""

import logging

from django.db import transaction

from . import deliveries, discord, publishing, withdrawal
from .logs import where
from .models import Delivery, Report
from .publishing import Result

logger = logging.getLogger(__name__)

State = Delivery.State

UNEXPECTED = "Nieoczekiwany błąd usługi. Szczegóły są w jej dzienniku."
INTERRUPTED = "Usługa kilka razy przerwała pracę w trakcie wysyłania."
NOT_PUBLISHED = "Publikowanie nie doszło do skutku."


def run_next():
    """Do one job that is due. False when there is none."""
    delivery = deliveries.claim()
    if delivery is None:
        return False
    run(delivery)
    return True


def run(delivery):
    work = {
        Delivery.Kind.PUBLISH: _publish,
        Delivery.Kind.DISCORD: _tell_discord,
        Delivery.Kind.WITHDRAW: _withdraw,
    }[delivery.kind]
    try:
        if delivery.attempts > deliveries.MAX_ATTEMPTS:
            # Every attempt ended without a word, so the job may stop the worker.
            _give_up(delivery, delivery.last_error or INTERRUPTED)
            return
        work(delivery)
    except Exception as error:  # noqa: BLE001 - one bad job must not stop the rest
        logger.error(
            "Delivery %s of %s failed: %s", delivery.pk, delivery.report, where(error)
        )
        _later(delivery, UNEXPECTED)


def _later(delivery, error, retry_after=None):
    if delivery.attempts >= deliveries.MAX_ATTEMPTS:
        _give_up(delivery, error)
        return
    wait = deliveries.wait_after(delivery, retry_after)
    deliveries.settle(delivery, State.QUEUED, error, wait=wait)


def _give_up(delivery, error):
    if delivery.kind == Delivery.Kind.WITHDRAW:
        deliveries.settle(delivery, State.NEEDS_LOOK, error)
        return
    if delivery.kind != Delivery.Kind.PUBLISH:
        deliveries.settle(delivery, State.FAILED, error)
        return
    with transaction.atomic():
        report = (
            Report.objects.select_for_update().filter(pk=delivery.report_id).first()
        )
        if report is None:
            return
        in_progress = report.status == Report.Status.PUBLISHING
        unclear = in_progress and report.published_copy.maybe_sent
        state = State.NEEDS_LOOK if unclear else State.FAILED
        if deliveries.settle(delivery, state, error) and in_progress and not unclear:
            publishing.give_back(report, "Nie udało się wysłać na GitHuba.")


def _tell_discord(delivery):
    try:
        message_id = discord.send(delivery.report)
    except discord.Failed as error:
        deliveries.settle(delivery, State.FAILED, str(error))
    except discord.TryLater as error:
        _later(delivery, str(error), error.retry_after)
    else:
        Report.objects.filter(pk=delivery.report_id).update(
            discord_message_id=message_id[:32]
        )
        deliveries.settle(delivery, State.DONE)


def _withdraw(delivery):
    outcome = withdrawal.attempt(delivery.report)
    if outcome.result is Result.LATER:
        _later(delivery, outcome.message, outcome.retry_after)
    elif outcome.result is Result.NEEDS_LOOK:
        deliveries.settle(delivery, State.NEEDS_LOOK, outcome.message)
    else:
        with transaction.atomic():
            if deliveries.settle(delivery, State.DONE):
                # Nothing is left on GitHub, so the last trace here can go.
                delivery.report.delete()


def _publish(delivery):
    report = delivery.report
    if report.status != Report.Status.PUBLISHING:
        # The worker before us finished the work but not the job.
        done = report.is_public
        deliveries.settle(
            delivery,
            State.DONE if done else State.FAILED,
            "" if done else NOT_PUBLISHED,
        )
        return
    outcome = publishing.attempt(report, still_mine=lambda: deliveries.keep(delivery))
    if outcome.result is Result.LATER:
        _later(delivery, outcome.message, outcome.retry_after)
        return
    state = {
        Result.DONE: State.DONE,
        Result.REFUSED: State.FAILED,
        Result.NEEDS_LOOK: State.NEEDS_LOOK,
    }[outcome.result]
    deliveries.settle(delivery, state, outcome.message)
