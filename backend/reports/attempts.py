"""Counting what one person should do only a few times: passwords, accounts, comments."""

import hashlib
import hmac
from datetime import timedelta

from django.db.models import Sum
from django.utils import timezone

from .models import AddressMinute
from .network import add_one, current_salt

WINDOW = timedelta(minutes=15)


def _hash(key):
    """Keys contain addresses, which we do not keep."""
    return hmac.new(current_salt().encode(), key.encode(), hashlib.sha256).hexdigest()


def spent(key, limit, window=WINDOW):
    """Whether the limit is reached. Counts are kept for two hours."""
    recent = AddressMinute.objects.filter(
        ip_hash=_hash(key), minute__gt=timezone.now() - window
    )
    return (recent.aggregate(total=Sum("count"))["total"] or 0) >= limit


def add(key):
    add_one(_hash(key))
