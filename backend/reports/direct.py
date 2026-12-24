"""Which reports from a preview may go to its pull request without a moderator.

Everything doubtful waits for a person. That costs a little time, while a wrong
publication cannot be taken back completely.
"""

import re
import unicodedata
from datetime import timedelta
from pathlib import Path

from . import attempts, github, limits, publishing

HOUR = timedelta(hours=1)


def _top_level_domains():
    """From https://data.iana.org/TLD/tlds-alpha-by-domain.txt, both spellings."""
    lines = Path(__file__).with_name("top_level_domains.txt").read_text().split("\n")
    names = {line.lower() for line in lines if line and not line.startswith("#")}
    return names | {
        name.encode().decode("idna") for name in names if name.startswith("xn--")
    }


# "example.pl" is an address. "znika.Trzeba" is only a missing space, because no
# domain ends like that. "nie.To" still counts: .to exists.
_ENDINGS = "|".join(re.escape(name) for name in sorted(_top_level_domains()))
_ADDRESS = re.compile(rf"://|\bwww\.|\w@\w|\w\.(?:{_ENDINGS})(?!\w)", re.IGNORECASE)
# Five digits in a row, or a phone number written in groups.
_LONG_NUMBER = re.compile(r"\d{5}|\d(?:[\s().\-\u2010-\u2015]{0,3}\d){8}")


def is_offered(application):
    """What the widget is told before anybody writes anything."""
    return application.pr_mode == application.PrMode.AUTO and not publishing.blocker(
        application
    )


def publishes_directly(application, number):
    """For a preview that asks. This may call GitHub, unlike sending a report."""
    return is_offered(application) and github.is_open(application.github_repo, number)


def is_harmless(text):
    # Look-alike and invisible characters must not hide an address or a number.
    text = "".join(
        char
        for char in unicodedata.normalize("NFKC", text)
        if unicodedata.category(char) != "Cf"
    ).replace("。", ".")
    return not (_ADDRESS.search(text) or _LONG_NUMBER.search(text))


def is_allowed(report, *, has_pictures):
    return (
        report.is_pull_request_comment
        and is_offered(report.application)
        and not report.set_aside
        and not has_pictures
        and is_harmless(report.message)
        # Nobody waits for GitHub here. When we do not know, a person decides.
        and github.was_open(report.application.github_repo, report.pull_request)
        and not _is_busy(report)
    )


def _limits_of(report):
    """Counted apart from the reports, because withdrawing one deletes it, while its
    comment has already sent notifications."""
    repo = report.application.github_repo.lower()
    return (
        (f"direct:{repo}:{report.pull_request}", limits.DIRECT_PER_PULL_REQUEST_HOUR),
        (f"direct:{repo}", limits.DIRECT_PER_APPLICATION_HOUR),
        (f"direct:address:{report.ip_hash}", limits.DIRECT_PER_ADDRESS_HOUR),
    )


def _is_busy(report):
    """Nobody reads twenty new comments an hour; then something is wrong."""
    return any(attempts.spent(k, limit, HOUR) for k, limit in _limits_of(report))


def count(report):
    for key, _ in _limits_of(report):
        attempts.add(key)
