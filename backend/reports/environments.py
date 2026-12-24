"""Preview, production or development, decided from `Origin` alone."""

import ipaddress
from urllib.parse import urlsplit

from .models import Report

_LOCAL_NAMES = (".localhost", ".local", ".test", ".internal")


def _is_local(origin):
    host = urlsplit(origin or "").hostname or ""
    if host == "localhost" or host.endswith(_LOCAL_NAMES):
        return True
    try:
        address = ipaddress.ip_address(host)
    except ValueError:
        return False
    return address.is_private or address.is_loopback


def environment_of(application, origin):
    if application.preview_pull_request(origin) is not None:
        return Report.Environment.PREVIEW
    if _is_local(origin):
        return Report.Environment.DEVELOPMENT
    return Report.Environment.PRODUCTION
