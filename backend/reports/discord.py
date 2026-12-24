"""The short message moderators get on Discord about a new report.

It names the report and links to the panel. It never contains the text, a
picture or anything about the person: messages stay on Discord for good.
"""

import logging

import requests
from django.conf import settings
from django.urls import reverse
from django.utils.html import strip_tags

from .models import Report

logger = logging.getLogger(__name__)

TIMEOUT = 15
SUPPRESS_EMBEDS = 1 << 2
ROW, BUTTON = 1, 2
NOT_CONFIGURED = "Discord nie jest skonfigurowany: brakuje DISCORD_BOT_TOKEN."


class Failed(Exception):
    """Trying again changes nothing until somebody corrects the setup."""


class TryLater(Exception):
    def __init__(self, message, *, retry_after=None):
        self.retry_after = retry_after
        super().__init__(message)


def configured():
    return bool(settings.DISCORD_BOT_TOKEN)


def panel_address(report):
    path = reverse("admin:reports_report_change", args=[report.pk])
    return f"{settings.PUBLIC_BASE_URL}{path}"


def summary(report):
    application = strip_tags(report.application.name)
    new = report.status == Report.Status.NEW
    decided = "" if new else f"Status: {report.get_status_display()}\n"
    return (
        f"{'Nowe zgłoszenie' if new else 'Zgłoszenie'} **{report.number}**\n"
        f"Rodzaj: {report.get_kind_display()}\n"
        f"Aplikacja: {application}\n"
        f"{decided}"
        f"{panel_address(report)}"
    )


def _buttons(report):
    link = {
        "type": BUTTON,
        "style": 5,
        "label": "Przejrzyj i opublikuj",
        "url": panel_address(report),
    }
    if report.status != Report.Status.NEW:
        return [{**link, "label": "Otwórz w panelu"}]
    choices = (("reject", "Odrzuć", 2), ("spam", "Spam", 4))
    return [
        link,
        *(
            {
                "type": BUTTON,
                "style": style,
                "label": label,
                "custom_id": f"{decision}:{report.number}",
            }
            for decision, label, style in choices
        ),
    ]


def message(report):
    """The message as it should look now, with buttons when they can work."""
    shown = {
        "content": summary(report),
        "allowed_mentions": {"parse": []},
        "flags": SUPPRESS_EMBEDS,
    }
    if settings.DISCORD_PUBLIC_KEY:
        shown["components"] = [{"type": ROW, "components": _buttons(report)}]
    return shown


def _retry_after(response):
    try:
        return max(1, int(float(response.headers.get("Retry-After") or 0)))
    except ValueError:
        return None


def _headers():
    return {
        "Authorization": f"Bot {settings.DISCORD_BOT_TOKEN}",
        "User-Agent": "DiscordBot (https://github.com/Solvro, 1.0)",
    }


def _refusal(status):
    reason = {
        401: "token DISCORD_BOT_TOKEN jest nieprawidłowy",
        403: "bot nie ma dostępu do kanału",
        404: "kanał nie istnieje",
    }.get(status, f"kod HTTP {status}")
    return f"Discord odmówił: {reason}."


def channel_problem(channel):
    """Why messages cannot reach the channel, for the setup form, or ""."""
    if not configured():
        return NOT_CONFIGURED
    try:
        response = requests.get(
            f"{settings.DISCORD_API_URL}/channels/{channel}",
            headers=_headers(),
            timeout=5,
            allow_redirects=False,
        )
    except requests.RequestException:
        return "Discord nie odpowiedział, więc nie sprawdzono kanału."
    return "" if response.status_code == 200 else _refusal(response.status_code)


def send(report):
    """Post the summary and return the id of the message."""
    channel = report.application.discord_channel_id
    if not channel:
        raise Failed("Aplikacja nie ma ustawionego kanału na Discordzie.")
    if not configured():
        raise Failed(NOT_CONFIGURED)
    try:
        response = requests.post(
            f"{settings.DISCORD_API_URL}/channels/{channel}/messages",
            headers=_headers(),
            json={
                **message(report),
                # Discord drops a repeat of a message it got a moment ago.
                "nonce": report.number,
                "enforce_nonce": True,
            },
            timeout=TIMEOUT,
            allow_redirects=False,
        )
    except requests.RequestException as error:
        logger.warning("Discord did not answer: %s", type(error).__name__)
        raise TryLater("Discord nie odpowiedział.") from None
    status = response.status_code
    if status in (200, 201):
        try:
            return str(int(response.json()["id"]))
        except (ValueError, KeyError, TypeError):
            return ""
    logger.warning("Discord refused a message: HTTP %s", status)
    if status == 429:
        raise TryLater(
            "Discord ograniczył liczbę wiadomości.", retry_after=_retry_after(response)
        )
    if status >= 500 or status == 408:
        raise TryLater(f"Discord ma problemy (kod HTTP {status}).")
    raise Failed(_refusal(status))
