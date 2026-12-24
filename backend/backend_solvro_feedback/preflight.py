"""Refuses to run in production with settings that are only good for development."""

import re
from urllib.parse import urlsplit

from django.conf import settings
from django.core.exceptions import ImproperlyConfigured

from reports import github_access

PLACEHOLDERS = ("change", "example", "insecure", "secret", "your", "placeholder")
WEAK_PASSWORDS = {"postgres", "password", "admin", "root", "feedback"}


def _is_weak_key(key):
    return len(key) < 50 or len(set(key)) < 10 or _is_placeholder(key)


def _is_placeholder(value):
    # Looks only at the start: a random value may contain any word.
    return value.lower().startswith(PLACEHOLDERS) or value.startswith("django-insecure")


def problems():
    """What has to be set before a real start. Never contains a secret's value."""
    found = []
    if settings.DEBUG:
        found.append("DEBUG must be off.")
    if _is_weak_key(settings.SECRET_KEY):
        found.append(
            "SECRET_KEY must be your own random value of 50 or more characters."
        )
    address = urlsplit(settings.PUBLIC_BASE_URL)
    if address.scheme != "https" or not address.hostname:
        found.append("PUBLIC_BASE_URL must be the public https:// address.")
    elif address.hostname not in settings.ALLOWED_HOSTS:
        found.append(f"ALLOWED_HOSTS must contain {address.hostname}.")
    if "*" in settings.ALLOWED_HOSTS:
        found.append("ALLOWED_HOSTS must not contain *.")
    if not re.fullmatch("[0-9]", settings.NUM_PROXIES_TEXT):
        found.append(
            "NUM_PROXIES must say how many proxies add to X-Forwarded-For: "
            "1 behind one proxy, 0 when clients connect directly."
        )
    database = settings.DATABASES["default"]
    if "postgresql" not in database["ENGINE"]:
        found.append("DB_ENGINE must be django.db.backends.postgresql.")
    else:
        password = database["PASSWORD"]
        if password.lower() in WEAK_PASSWORDS or _is_placeholder(password):
            found.append("DB_PASSWORD must not be a default or a placeholder.")
        elif len(password) < 16:
            found.append("DB_PASSWORD must have 16 or more characters.")
    auth = settings.SOLVRO_AUTH
    if auth["CLIENT_ID"] and not auth["CLIENT_SECRET"]:
        found.append("SOLVRO_AUTH_CLIENT_SECRET is missing.")
    for name in ("GITHUB_TOKEN", "GITHUB_WEBHOOK_SECRET", "DISCORD_BOT_TOKEN"):
        if (value := getattr(settings, name)) and _is_placeholder(value):
            found.append(f"{name} is a placeholder. Set a real one or leave it out.")
    if bool(settings.GITHUB_APP_ID) != bool(settings.GITHUB_APP_PRIVATE_KEY):
        found.append("GITHUB_APP_ID and GITHUB_APP_PRIVATE_KEY only work together.")
    elif settings.GITHUB_APP_ID:
        try:
            github_access.private_key()
        except ValueError:
            found.append("GITHUB_APP_PRIVATE_KEY is not an RSA key in PEM format.")
        if settings.GITHUB_TOKEN:
            found.append("Set GITHUB_TOKEN or the GitHub App, not both.")
    if 0 < len(settings.GITHUB_WEBHOOK_SECRET) < 32:
        found.append("GITHUB_WEBHOOK_SECRET must have 32 or more characters.")
    if key := settings.DISCORD_PUBLIC_KEY:
        if not re.fullmatch(r"[0-9a-fA-F]{64}", key):
            found.append("DISCORD_PUBLIC_KEY must have 64 hexadecimal digits.")
        elif not settings.DISCORD_BOT_TOKEN:
            found.append("DISCORD_PUBLIC_KEY needs DISCORD_BOT_TOKEN too.")
    return found


def require():
    """For the server itself, which developers also start on their computers."""
    if settings.DEBUG:
        return
    if found := problems():
        raise ImproperlyConfigured("Not starting:\n- " + "\n- ".join(found))
