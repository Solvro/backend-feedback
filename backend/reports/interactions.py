"""The "Odrzuć" and "Spam" buttons under our message on Discord.

Discord signs every call. Who may decide is our own question: the Discord
account must be linked to a moderator of the report's application. Publishing
is not possible from there, because it needs the text in front of one's eyes.
"""

import hashlib
import json
import time

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey
from django.conf import settings
from django.core.cache import cache
from django.http import Http404, HttpResponse, JsonResponse
from django.views.decorators.csrf import csrf_exempt
from django.views.decorators.http import require_POST

from users.models import User

from . import discord, workflow
from .models import Report

# How old a signed call may be, in seconds.
FRESH = 300

PING, BUTTON = 1, 3
PONG, REPLY, UPDATE = 1, 4, 7
ONLY_FOR_THEM = 1 << 6

NOT_YOURS = (
    "Nie możesz decydować o tym zgłoszeniu. Przyciski działają dla moderatorów "
    "aplikacji, których konto na Discordzie jest wpisane w panelu."
)

# Also for people who may not decide: it says nothing about the report.
GONE = (
    "Tego zgłoszenia już nie ma: zastąpiła je nowsza wersja albo zostało usunięte. "
    "Nie trzeba nic z nim robić."
)

DECISIONS = {"reject": workflow.reject, "spam": workflow.mark_spam}


def _is_signed(request):
    sent_at = request.headers.get("X-Signature-Timestamp", "")
    try:
        fresh = abs(time.time() - int(sent_at)) <= FRESH
        key = Ed25519PublicKey.from_public_bytes(
            bytes.fromhex(settings.DISCORD_PUBLIC_KEY)
        )
        signature = bytes.fromhex(request.headers.get("X-Signature-Ed25519", ""))
        key.verify(signature, sent_at.encode() + request.body)
    except (ValueError, InvalidSignature):
        return False
    # The same call again is not a new decision.
    seen = f"discord:call:{hashlib.sha256(signature).hexdigest()}"
    return fresh and cache.add(seen, 1, 3 * FRESH)


@csrf_exempt
@require_POST
def discord_interactions(request):
    if not settings.DISCORD_PUBLIC_KEY:
        raise Http404
    if not _is_signed(request):
        return HttpResponse("signature", status=401, content_type="text/plain")
    try:
        call = json.loads(request.body)
        if call["type"] == PING:
            return JsonResponse({"type": PONG})
        if call["type"] != BUTTON:
            raise ValueError
        person = (call.get("member") or call)["user"]["id"]
        decision, number = call["data"]["custom_id"].split(":")
        decide = DECISIONS[decision]
    except (ValueError, KeyError, TypeError, AttributeError):
        return HttpResponse("format", status=400, content_type="text/plain")
    return JsonResponse(_decide(str(person), number, decide))


def _decide(person, number, decide):
    user = User.objects.filter(discord_id=person).first()
    report = Report.objects.select_related("application").filter(number=number).first()
    if not report:
        return {"type": REPLY, "data": {"content": GONE, "flags": ONLY_FOR_THEM}}
    if not user or not report.application.is_moderated_by(user):
        data = {"content": NOT_YOURS, "flags": ONLY_FOR_THEM}
        return {"type": REPLY, "data": data}
    try:
        decide(report, actor=user)
    except workflow.InvalidTransition:
        # Somebody was faster. The message then shows what they decided.
        report.refresh_from_db()
    return {"type": UPDATE, "data": discord.message(report)}
