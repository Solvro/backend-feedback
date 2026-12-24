"""Limits per network address, without ever judging the people behind it.

A campus or a dormitory shares one address. So an address never blocks anybody:
many reports from it are stored and set aside for later, and only a flood that
no group of people produces is refused for a while.

Addresses are stored as a hash with a random salt that changes every week. Old
salts are deleted, so older hashes cannot be traced back or compared.
"""

import hashlib
import hmac
import ipaddress
import logging
import math
import secrets
from datetime import timedelta
from functools import lru_cache

from django.conf import settings
from django.db.models import F, Sum
from django.utils import timezone
from rest_framework.throttling import SimpleRateThrottle

from . import limits, markdown
from .errors import ApiError, Code
from .models import AddressMinute, AddressSalt, Report

logger = logging.getLogger(__name__)

HOUR = timedelta(hours=1)


def client_ip(request):
    """The client's address, trusting only as many proxies as are configured."""
    forwarded = request.META.get("HTTP_X_FORWARDED_FOR", "")
    hops = [hop.strip() for hop in forwarded.split(",") if hop.strip()]
    proxies = settings.NUM_PROXIES
    if len(hops) < proxies or (hops and not proxies):
        _warn_about_proxies(len(hops), proxies)
    if proxies and hops:
        return hops[-min(proxies, len(hops))]
    return request.META.get("REMOTE_ADDR", "")


@lru_cache(maxsize=1)
def _warn_about_proxies(found, expected):
    """Once for each process: with a wrong number all clients look like one."""
    logger.warning(
        "A request came with %s addresses in X-Forwarded-For, but NUM_PROXIES is %s. "
        "Limits for one address may count everybody together.",
        found,
        expected,
    )


def one_connection(address):
    """IPv6 gives one connection a whole /64, so that counts as one address."""
    try:
        parsed = ipaddress.ip_address(address)
    except ValueError:
        return address
    if parsed.version == 6:
        if parsed.ipv4_mapped:
            return str(parsed.ipv4_mapped)
        return str(ipaddress.ip_network((parsed, 64), strict=False))
    return str(parsed)


def current_salt():
    """This week's salt. Making a new one deletes every earlier one."""
    today = timezone.localdate()
    week = today - timedelta(days=today.weekday())
    salt = AddressSalt.objects.filter(week=week).first()
    if salt is None:
        # Not get_or_create: after a race PostgreSQL would write the lost salt into
        # its log.
        fresh = AddressSalt(week=week, salt=secrets.token_hex(32))
        AddressSalt.objects.bulk_create([fresh], ignore_conflicts=True)
        salt = AddressSalt.objects.get(week=week)
        AddressSalt.objects.exclude(week=week).delete()
    return salt.salt


def address_hash(request):
    address = client_ip(request)
    if not address:
        return ""
    return hmac.new(
        current_salt().encode(), one_connection(address).encode(), hashlib.sha256
    ).hexdigest()


# --- refusing a flood ------------------------------------------------------------


def count_request(ip_hash):
    """Count one request, or refuse it when the address is far over any use."""
    if not ip_hash:
        return
    now = timezone.now()
    minutes = AddressMinute.objects.filter(ip_hash=ip_hash, minute__gt=now - HOUR)
    total = minutes.aggregate(total=Sum("count"))["total"] or 0
    if total >= limits.REFUSE_PER_ADDRESS_HOUR:
        # Room appears when the oldest minutes leave the hour.
        excess, wait = total - limits.REFUSE_PER_ADDRESS_HOUR + 1, HOUR
        for minute in minutes.order_by("minute"):
            excess -= minute.count
            wait = minute.minute + HOUR - now
            if excess <= 0:
                break
        seconds = max(1, math.ceil(wait.total_seconds()))
        raise ApiError(Code.RATE_LIMITED, retry_after=seconds)

    add_one(ip_hash)


def add_one(hashed):
    """Count something in this minute, whatever the hash stands for."""
    now = timezone.now().replace(second=0, microsecond=0)
    row = {"ip_hash": hashed, "minute": now}
    # A new row that is already there is no error for the database, so it logs none.
    AddressMinute.objects.bulk_create(
        [AddressMinute(**row, count=0)], ignore_conflicts=True
    )
    AddressMinute.objects.filter(**row).update(count=F("count") + 1)


def forget_old_counts():
    AddressMinute.objects.filter(minute__lt=timezone.now() - 2 * HOUR).delete()


# --- setting aside ----------------------------------------------------------------


def reason_to_set_aside(application, ip_hash, message):
    """Why a report should wait apart from the others, or ""."""
    recent = Report.objects.filter(created_at__gt=timezone.now() - HOUR)
    if (
        ip_hash
        and recent.filter(ip_hash=ip_hash).count() >= limits.USUAL_PER_ADDRESS_HOUR
    ):
        return Report.SetAside.ADDRESS
    # Reports set aside do not count, so one address cannot use this up.
    usual = recent.filter(application=application, set_aside="").count()
    if usual >= limits.USUAL_PER_APPLICATION_HOUR:
        return Report.SetAside.APPLICATION
    if markdown.count_addresses(message) > limits.USUAL_ADDRESSES_IN_TEXT:
        return Report.SetAside.LINKS
    return ""


class LookupThrottle(SimpleRateThrottle):
    """For the cheap read-only calls the widget makes when it opens."""

    scope = "lookup_ip"

    def get_cache_key(self, request, view):
        ident = address_hash(request)
        return self.cache_format % {"scope": self.scope, "ident": ident}
