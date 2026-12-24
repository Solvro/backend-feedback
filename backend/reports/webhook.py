"""GitHub tells us that an issue was closed or opened again.

A signature proves that a call comes from GitHub, but not that it is new: GitHub
repeats calls and may send them out of order. So every report remembers the time
of the last change it knows about, and nothing older counts.
"""

import hashlib
import hmac
import json
import logging

from django.conf import settings
from django.db import transaction
from django.http import Http404, HttpResponse
from django.utils.dateparse import parse_datetime
from django.utils.timezone import is_aware
from django.views.decorators.csrf import csrf_exempt
from django.views.decorators.http import require_POST

from . import workflow
from .models import Report

logger = logging.getLogger(__name__)

Status = Report.Status


def _is_signed(request):
    expected = hmac.new(
        settings.GITHUB_WEBHOOK_SECRET.encode(), request.body, hashlib.sha256
    ).hexdigest()
    sent = request.headers.get("X-Hub-Signature-256", "")
    return hmac.compare_digest(f"sha256={expected}".encode(), sent.encode())


@csrf_exempt
@require_POST
def github_webhook(request):
    if not settings.GITHUB_WEBHOOK_SECRET:
        raise Http404
    if not _is_signed(request):
        return HttpResponse("signature", status=403, content_type="text/plain")
    if request.headers.get("X-GitHub-Event") == "issues":
        try:
            change = _read(json.loads(request.body))
        except (ValueError, KeyError, TypeError, AttributeError):
            return HttpResponse("format", status=400, content_type="text/plain")
        _apply(*change)
    return HttpResponse("ok", content_type="text/plain")


def _read(payload):
    issue = payload["issue"]
    at = parse_datetime(issue["updated_at"])
    if at is None or not is_aware(at):
        raise ValueError
    status = None
    if payload["action"] == "closed" and issue.get("state_reason") == "completed":
        status = Status.RESOLVED
    elif payload["action"] == "reopened":
        status = Status.PUBLISHED
    return str(payload["repository"]["full_name"]), int(issue["number"]), status, at


@transaction.atomic
def _apply(repo, number, status, at):
    report = (
        Report.objects.select_for_update(of=("self",))
        .filter(
            github_number=number,
            published_copy__repo__iexact=repo,
            published_copy__pull_request=None,
        )
        .first()
    )
    if status is None or report is None:
        return
    if report.github_changed_at and at <= report.github_changed_at:
        return
    # Without a line in the history: most of these changes mean nothing to us.
    Report.objects.filter(pk=report.pk).update(github_changed_at=at)
    if workflow.can_transition(report, status) and report.is_public:
        workflow.transition(
            report,
            status,
            reason="Zamknięto na GitHubie jako ukończone"
            if status == Status.RESOLVED
            else "Otwarto ponownie na GitHubie",
        )
