"""The private receipt: one secret that shows a report's state and withdraws it.

The person gets the secret once, with the first answer. We keep only its hash.
"""

import hashlib
import secrets

from django.core import signing
from django.core.cache import cache

from . import limits
from .models import Report

WINDOW = 10 * 60

# Whether a withdrawn report may have been on GitHub.
PRIVATE, PUBLIC = "private", "public"
_signer = signing.Signer(salt="withdrawn-receipt")


def new():
    """The secret for the person, and the hash for the database."""
    secret = secrets.token_urlsafe(32)
    return secret, hash_of(secret)


def hash_of(secret):
    # A long random secret needs no slow hash: nobody can guess it.
    return hashlib.sha256(secret.encode()).hexdigest()


def renew(report):
    """A new secret for a stored report. The one given before stops working."""
    secret, secret_hash = new()
    Report.objects.filter(pk=report.pk).update(receipt_hash=secret_hash)
    return secret


def proof_of(secret, where):
    """For our own page. It can say later that the report is gone, while we keep
    nothing about it."""
    return _signer.sign(f"{where}:{hash_of(secret)}")


def withdrawn_from(secret, proof):
    """`PRIVATE` or `PUBLIC`, or None when the proof is not ours for this secret."""
    try:
        where, _, found = _signer.unsign(proof).partition(":")
    except signing.BadSignature:
        return None
    return where if found == hash_of(secret) else None


class TooManyGuesses(Exception):
    pass


def find(secret, ip_hash, *, known=False):
    """The report, or None. Wrong secrets slow down whoever sends them.

    `known` is for a secret that was right before its report was withdrawn.
    """
    key = f"receipt:wrong:{ip_hash}"
    if not known and cache.get(key, 0) >= limits.WRONG_RECEIPTS:
        raise TooManyGuesses
    report = (
        Report.objects.select_related("application")
        .filter(receipt_hash=hash_of(secret))
        .first()
    )
    if report is None and not known and not cache.add(key, 1, WINDOW):
        cache.incr(key)
    return report
