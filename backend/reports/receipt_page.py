"""The page behind the private link from the widget's confirmation.

The secret is in the link after `#`, so the browser does not send it with the
address. A small script moves it into the body of a POST. There is no cookie:
whoever knows the secret may see the state and withdraw the report. The chosen
language travels with the forms for the same reason.
"""

from django.shortcuts import render
from django.utils.translation.trans_real import parse_accept_lang_header
from django.views.decorators.cache import never_cache
from django.views.decorators.csrf import csrf_exempt
from django.views.decorators.debug import sensitive_post_parameters
from django.views.decorators.http import require_http_methods

from . import network, receipts, withdrawal
from .models import Delivery, Report
from .receipt_texts import DEFAULT, NAMES, STATES, TEXTS

Status = Report.Status

# These say the same to everybody, so they can be shown again in the other
# language without another guess.
SAME_FOR_ALL = ("ask", "unknown", "wait")


@never_cache
@csrf_exempt
@sensitive_post_parameters("secret", "proof")
@require_http_methods(["GET", "HEAD", "POST"])
def receipt(request):
    response = _answer(request)
    response["Referrer-Policy"] = "no-referrer"
    return response


def _answer(request):
    if request.method != "POST":
        return _page(request, "ask")
    if request.POST.get("again") in SAME_FOR_ALL:
        return _page(request, request.POST["again"])
    secret = request.POST.get("secret", "").strip()[:200]
    # From our own page: this secret belonged to a report that was withdrawn.
    proof = request.POST.get("proof", "")
    withdrawn = receipts.withdrawn_from(secret, proof)
    try:
        report = receipts.find(secret, network.address_hash(request), known=withdrawn)
    except receipts.TooManyGuesses:
        response = _page(request, "wait", status=429)
        response["Retry-After"] = str(receipts.WINDOW)
        return response

    shown = {"report": report, "secret": secret}
    if report is None and withdrawn:
        shown |= {"proof": proof, "was_public": withdrawn == receipts.PUBLIC}
        return _page(request, "gone", **shown)
    if report is None:
        return _page(request, "unknown", status=404)

    # Withdrawing deletes the language too, so remember it for the answer.
    shown["language"] = _language(request, report)
    if "withdraw" in request.POST and report.status != Status.WITHDRAWN:
        if request.POST.get("sure") != "yes":
            return _page(request, "state", unsure=True, status=422, **shown)
        if withdrawal.withdraw(report):
            proof = receipts.proof_of(secret, receipts.PRIVATE)
            return _page(request, "gone", proof=proof, **shown)
        report.refresh_from_db()
    if report.status == Status.WITHDRAWN:
        by_hand = report.deliveries.filter(
            kind=Delivery.Kind.WITHDRAW, state=Delivery.State.NEEDS_LOOK
        ).exists()
        proof = receipts.proof_of(secret, receipts.PUBLIC)
        return _page(request, "withdrawn", by_hand=by_hand, proof=proof, **shown)
    return _page(request, "state", **shown)


def _chosen(request):
    chosen = request.POST.get("language")
    return chosen if chosen in NAMES else None


def _language(request, report=None):
    """What the person chose, then the widget's language, then the browser's."""
    if chosen := _chosen(request):
        return chosen
    if report and (tag := report.language.lower().split("-")[0]) in NAMES:
        return tag
    accepted = parse_accept_lang_header(request.headers.get("Accept-Language", ""))
    for tag, weight in accepted:
        if weight and (name := tag.split("-")[0]) in NAMES:
            return name
    # A browser in some third language: English helps more people.
    return "en" if accepted else DEFAULT


def _page(request, step, *, status=200, language=None, report=None, **context):
    # Once a report is shown, its language stays for the next steps. Before that
    # only a choice does, because the report may be in another language.
    keep = language or _chosen(request)
    language = language or _language(request)
    other = next(name for name in NAMES if name != language)
    values = {
        "number": report.number if report else "",
        "minutes": receipts.WINDOW // 60,
    }
    context |= {
        "step": step,
        "same_for_all": step in SAME_FOR_ALL,
        "language": language,
        "keep": keep,
        "other": other,
        "other_name": NAMES[other],
        "t": {name: text.format(**values) for name, text in TEXTS[language].items()},
        "report": report,
    }
    if step == "state":
        context |= {
            "state": STATES[language][report.status],
            "public_url": report.github_url if report.is_public else "",
            "is_comment": report.is_pull_request_comment,
        }
    return render(request, "receipt.html", context, status=status)
