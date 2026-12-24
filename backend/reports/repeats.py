"""Reports sent more than once under the same id.

After a lost answer the widget sends the same id again. The first version
stays, so the person has to hear when their later edits were not saved.
Technical details may differ between two attempts, so they do not count.
"""

from . import contract
from .errors import ApiError, Code
from .models import Report
from .numbers import new_number

NUMBER_ATTEMPTS = 5


def insert_once(report):
    """Store a new report. False when somebody has just stored one with its id.

    The database is asked not to complain about a second one, because it would
    write the refused statement, with the whole report, into its log.
    """
    for _ in range(NUMBER_ATTEMPTS):
        Report.objects.bulk_create([report], ignore_conflicts=True)
        winner = Report.objects.filter(pk=report.pk).values_list("receipt_hash")
        if found := winner.first():
            if found[0] != report.receipt_hash:
                return False
            Report.history.bulk_history_create([report])
            return True
        # The random number was taken.
        report.number = new_number()
    raise RuntimeError("No free number for a report")


def differs(report, payload, clean):
    """Does the repeat say something else than the stored report?

    `clean` checks the wanted pictures and returns them as we would store them.

    False also when our copy is already deleted and nobody can tell.
    """
    if report.purged_at:
        return False
    try:
        data = contract.read_report(payload, Report.Kind.values)
        return not (_same_words(report, data) and _same_pictures(report, data, clean))
    except ApiError as error:
        if error.code == Code.BUSY:
            raise
        # It could not have been stored like this.
        return True


def _same_words(report, data):
    # A moderator may have changed the kind since then.
    kind = report.history.order_by("history_id").values_list("kind", flat=True).first()
    parts = {p.part: i for i, p in enumerate(data.pictures, start=1)}
    spots = report.spots.order_by("position")
    stored = list(spots.values_list("what", "under", "hook", "picture__position"))
    return (kind, report.message, report.reporter, stored) == (
        data.kind,
        data.message,
        data.person,
        [(s.what, s.under, s.hook, parts.get(s.picture)) for s in data.spots],
    )


def _same_pictures(report, data, clean):
    stored = list(report.pictures.order_by("position"))
    if [(p.origin, p.hidden) for p in stored] != [
        (p.origin, p.hidden) for p in data.pictures
    ]:
        return False
    # We keep only the cleaned version, so compare that.
    for ours, sent in zip(stored, clean(data.pictures), strict=True):
        with ours.file.open("rb") as file:
            if file.read() != sent.data:
                return False
    return True
