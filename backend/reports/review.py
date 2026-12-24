"""The review page: everything a moderator needs to decide, on one screen.

Publishing sends exactly what the page showed. The page carries a fingerprint
of the text it displayed, and `publishing.begin` refuses when the text it is
about to store has another one.
"""

import contextlib
import json
from dataclasses import dataclass, replace

from django.db import transaction
from django.urls import reverse

from applications import routes
from applications.models import Application

from . import deliveries, markdown, publishing, rendering, withdrawal, workflow
from .models import Delivery, PublishedCopy, Report

Status = Report.Status

EDITABLE = (Status.NEW, Status.ACCEPTED)
MAX_TITLE = Report._meta.get_field("public_title").max_length


class Problem(Exception):
    """The message is written for the moderator, who can correct it."""

    def __init__(self, message):
        super().__init__(message)
        self.message = message


@dataclass(frozen=True)
class Draft:
    """What the moderator can change before publishing."""

    kind: str
    title: str
    text: str
    pictures: tuple  # Positions of the ticked pictures.


def can_edit(report):
    return report.status in EDITABLE and not report.purged_at


def stored_draft(report):
    return Draft(
        kind=report.kind,
        title=report.public_title,
        text=report.public_body or markdown.normalise(report.message),
        pictures=tuple(p.position for p in report.pictures.all() if p.ticked),
    )


def read_draft(report, data):
    """The form as the moderator left it. Raises Problem."""
    kind = data.get("kind", "")
    if kind not in Report.Kind.values:
        raise Problem("Wybierz rodzaj zgłoszenia.")
    title = markdown.one_line(data.get("public_title", ""))
    if len(title) > MAX_TITLE:
        raise Problem(f"Tytuł może mieć najwyżej {MAX_TITLE} znaków.")
    text = markdown.normalise(data.get("public_body", "")).strip("\n")
    if not text.strip():
        raise Problem("Treść nie może być pusta.")
    if len(text) > rendering.MAX_BODY:
        raise Problem(f"Treść może mieć najwyżej {rendering.MAX_BODY} znaków.")
    known = {str(p.position): p.position for p in report.pictures.all()}
    ticked = {known[p] for p in data.getlist("pictures") if p in known}
    return Draft(kind, title, text, tuple(sorted(ticked)))


def typed(data):
    """The form exactly as it was sent, to show it again after a mistake."""
    return Draft(
        kind=data.get("kind", ""),
        title=data.get("public_title", ""),
        text=data.get("public_body", ""),
        pictures=tuple(int(p) for p in data.getlist("pictures") if p.isdecimal()),
    )


def _apply(report, draft):
    report.kind = draft.kind
    report.public_title = draft.title
    # The reporter's own words are shown literally; only a text that somebody
    # changed is treated as Markdown.
    unchanged = draft.text == markdown.normalise(report.message).strip("\n")
    report.public_body = "" if unchanged else draft.text


def save_draft(report, draft, *, actor):
    with transaction.atomic():
        report = (
            Report.objects.select_for_update(of=("self",))
            .select_related("application")
            .get(pk=report.pk)
        )
        if not can_edit(report):
            raise Problem("Tego zgłoszenia nie można już zmienić.")
        before = stored_draft(report)
        _apply(report, draft)
        report.pictures.update(ticked=False)
        report.pictures.filter(position__in=draft.pictures).update(ticked=True)
        if stored_draft(report) != before:
            workflow.record(
                report,
                "Zmieniono wersję publiczną",
                actor=actor,
                fields=("kind", "public_title", "public_body"),
            )
    return report


# --- the preview ----------------------------------------------------------------------


@dataclass(frozen=True)
class Preview:
    title: str
    body: str
    html: str
    labels: list
    fingerprint: str
    warning: str = ""


def _html(body, pictures):
    """Pictures have no public address yet, so show the moderator's one."""
    html = markdown.preview_html(body)
    for picture in pictures:
        html = html.replace(picture.public_url, private_address(picture))
    return html


def private_address(picture):
    return reverse("private_picture", args=[picture.pk])


def preview(report, draft=None):
    """What GitHub would get for `draft`, or for the stored version."""
    draft = draft or stored_draft(report)
    # A fresh object, so that nothing unsaved can leak into the stored report.
    shown = Report.objects.select_related("application").get(pk=report.pk)
    _apply(shown, draft)
    pictures = [p for p in shown.pictures.all() if p.position in draft.pictures]
    text = rendering.render_report(shown, pictures)
    result = Preview(
        title=text.title,
        body=text.body,
        html=_html(text.body, pictures),
        labels=text.labels,
        fingerprint=publishing.fingerprint(shown, text, pictures),
    )
    if text.excess:
        return replace(
            result,
            warning=f"Tekst jest za długi dla GitHuba o {text.excess} znaków. "
            "Skróć go przed publikacją.",
        )
    if not text.formatting_kept:
        return replace(
            result,
            warning="Tego formatowania nie da się bezpiecznie pokazać na GitHubie, "
            "więc tekst pojawi się dosłownie, bez formatowania.",
        )
    return result


def published_preview(report):
    """The stored copy, never a new rendering."""
    copy = getattr(report, "published_copy", None)
    if copy is None or report.status == Status.WITHDRAWN:
        return None
    pictures = [p for p in report.pictures.all() if p.position in copy.pictures]
    return Preview(
        title=copy.title,
        body=copy.body,
        html=_html(copy.body, pictures),
        labels=copy.labels,
        fingerprint="",
    )


# --- decisions -------------------------------------------------------------------------


def _publish(report, data, actor):
    report = save_draft(report, read_draft(report, data), actor=actor)
    publishing.begin(report, actor=actor, expected=data.get("fingerprint", ""))
    return "Zgłoszenie czeka na wysłanie na GitHuba. Zwykle trwa to kilka sekund."


def _save(report, data, actor):
    save_draft(report, read_draft(report, data), actor=actor)
    return "Zapisano. Nic nie trafiło na GitHuba."


def _accept(report, data, actor):
    report = save_draft(report, read_draft(report, data), actor=actor)
    workflow.accept(report, actor=actor)
    return "Przyjęto. Zgłoszenie nie jest na GitHubie, dopóki go nie opublikujesz."


def _reject(report, data, actor):
    workflow.reject(report, actor=actor)
    return "Odrzucono."


def _spam(report, data, actor):
    workflow.mark_spam(report, actor=actor)
    return "Oznaczono jako spam. Nie ma to wpływu na inne zgłoszenia z tej sieci."


def _reopen(report, data, actor):
    workflow.reopen(report, actor=actor)
    return "Zgłoszenie znów czeka na decyzję."


def _duplicate(report, data, actor):
    number = data.get("duplicate_of", "").strip().upper()
    if number and not number.startswith("SF-"):
        number = f"SF-{number}"
    # Only within the application: another one's numbers are not theirs to see.
    original = (
        Report.objects.filter(application=report.application_id, number=number)
        .exclude(pk=report.pk)
        .first()
    )
    if original is None:
        raise Problem("W tej aplikacji nie ma innego zgłoszenia o takim numerze.")
    report.duplicate_of = original
    workflow.transition(
        report, Status.DUPLICATE, actor=actor, extra_fields=("duplicate_of",)
    )
    return f"Oznaczono jako duplikat zgłoszenia {original.number}."


def _resolve(report, data, actor):
    workflow.transition(report, Status.RESOLVED, actor=actor)
    return "Oznaczono jako rozwiązane."


def _unresolve(report, data, actor):
    workflow.transition(report, Status.PUBLISHED, actor=actor)
    return "Zgłoszenie znów jest otwarte."


def _take_back(report, data, actor):
    if not report.set_aside:
        raise Problem("To zgłoszenie nie jest odłożone.")
    workflow.take_back(report, actor=actor)
    return "Zgłoszenie wróciło do pozostałych."


def _add_route(report, data, actor):
    if not actor.is_superuser:
        raise Problem("Szablony stron dodaje administrator.")
    with transaction.atomic():
        application = Application.objects.select_for_update().get(
            pk=report.application_id
        )
        report.application = application
        if report.route_state != Report.RouteState.UNREGISTERED:
            raise Problem("Tego szablonu nie można dodać do listy.")
        application.page_routes = [*application.page_routes, report.route]
        application.save(update_fields=["page_routes", "updated_at"])
    return f"Dodano {report.route} do listy stron aplikacji."


def _check_again(report, data, actor):
    publishing.check_again(report, actor=actor)
    return "Sprawdzimy GitHuba jeszcze raz."


def _send_again(report, data, actor):
    publishing.send_again(report, actor=actor)
    return "Wysyłamy ponownie."


def _found(report, data, actor):
    publishing.found_at(report, data.get("github_url", ""), actor=actor)
    return "Zapisano adres. Zgłoszenie jest opublikowane."


def _give_up(report, data, actor):
    copy = PublishedCopy.objects.filter(report=report).first()
    if copy and copy.maybe_sent and data.get("sure") != "yes":
        raise Problem("Zaznacz, że tekst może być już publiczny na GitHubie.")
    report = publishing.give_up(report, actor=actor)
    if not report.maybe_left:
        return "Przerwano publikowanie. Nic nie trafiło na GitHuba."
    return (
        "Przerwano publikowanie. Tekst mógł trafić na GitHuba: "
        "poszukaj tam numeru zgłoszenia i usuń tekst, jeśli tam jest."
    )


def _nothing_left(report, data, actor):
    publishing.nothing_left(report, actor=actor)
    return "Zapisano, że tekstu nie ma na GitHubie."


def _tell_discord(report, data, actor):
    delivery = report.deliveries.filter(kind=Delivery.Kind.DISCORD).first()
    if delivery is None or not deliveries.again(delivery):
        raise Problem("Tej wiadomości nie trzeba wysyłać ponownie.")
    return "Wiadomość na Discordzie zostanie wysłana ponownie."


def _remove_again(report, data, actor):
    withdrawal.try_again(report, actor=actor)
    return "Spróbujemy jeszcze raz usunąć tekst z GitHuba."


def _removed(report, data, actor):
    withdrawal.removed_by_hand(report)
    return f"Zgłoszenie {report.number} zostało całkowicie usunięte."


def _withdraw_picture(report, data, actor):
    position = data.get("picture", "")
    if not (
        position.isdecimal()
        and withdrawal.withdraw_picture(report, int(position[:4]), actor=actor)
    ):
        raise Problem("Ten obraz nie jest publiczny.")
    return (
        f"Adres obrazu {position} już nie działa. GitHub może jeszcze przez jakiś czas "
        "pokazywać swoją kopię, więc usuń obraz także z tekstu na GitHubie."
    )


DECISIONS = {
    "publish": _publish,
    "save": _save,
    "accept": _accept,
    "reject": _reject,
    "spam": _spam,
    "reopen": _reopen,
    "duplicate": _duplicate,
    "resolve": _resolve,
    "unresolve": _unresolve,
    "take_back": _take_back,
    "add_route": _add_route,
    "check_again": _check_again,
    "send_again": _send_again,
    "found": _found,
    "give_up": _give_up,
    "nothing_left": _nothing_left,
    "tell_discord": _tell_discord,
    "remove_again": _remove_again,
    "removed": _removed,
    "withdraw_picture": _withdraw_picture,
}


# After these the same form is shown again, so what was typed is saved first.
KEEP_TYPED = {"take_back", "add_route", "tell_discord", "reopen"}


def decide(report, data, actor):
    """Carry out the pressed button and say what happened. Raises Problem."""
    work = DECISIONS.get(data.get("decision", ""))
    if work is None:
        raise Problem("Nie wiadomo, co zrobić. Naciśnij jeden z przycisków.")
    if data["decision"] in KEEP_TYPED and "public_body" in data and can_edit(report):
        report = save_draft(report, read_draft(report, data), actor=actor)
    try:
        return work(report, data, actor)
    except (publishing.PublishError, workflow.InvalidTransition) as error:
        raise Problem(str(error)) from None


# --- what the page shows --------------------------------------------------------------


DETAIL_NAMES = {
    "browser": "Przeglądarka",
    "system": "System",
    "language": "Język",
    "window": "Okno",
    "pixel_density": "Gęstość pikseli",
    "online": "Połączenie",
}


def _detail_rows(details):
    for name, label in DETAIL_NAMES.items():
        if name not in details:
            continue
        value = details[name]
        if name == "window":
            value = f"{value['width']} × {value['height']}"
        elif name == "online":
            value = "online" if value else "offline"
        yield label, value


def _deliveries(report):
    latest = {}
    for delivery in report.deliveries.all():
        latest.setdefault(delivery.kind, delivery)
    return latest


def context(report, user, *, data=None):
    """Everything the template needs. `data` is a form that could not be used."""
    editable = can_edit(report)
    jobs = _deliveries(report)
    publish_job, discord_job = jobs.get("publish"), jobs.get("discord")
    waiting = publish_job is not None and publish_job.state in (
        Delivery.State.QUEUED,
        Delivery.State.RUNNING,
    )
    draft = shown = stored_draft(report)
    if editable and data and "public_body" in data:
        draft = typed(data)
        with contextlib.suppress(Problem):
            shown = read_draft(report, data)
    pictures = [
        {
            "position": picture.position,
            "address": private_address(picture),
            "from_page": picture.origin == picture.Origin.PAGE,
            "hidden": picture.hidden,
            "width": picture.width,
            "height": picture.height,
            "ticked": picture.position in draft.pictures,
            "published": picture.published and report.is_public,
        }
        for picture in report.pictures.all()
    ]
    return {
        "report": report,
        "draft": draft,
        "kinds": Report.Kind.choices,
        "max_title": MAX_TITLE,
        "editable": editable,
        "preview": preview(report, shown) if editable else published_preview(report),
        "blocker": publishing.blocker(report.application) if editable else "",
        "pictures": pictures,
        "can": {to.value: workflow.can_transition(report, to) for to in Report.Status},
        "can_reopen": not editable
        and workflow.can_transition(report, Status.NEW)
        and report.status != Status.PUBLISHING,
        "publish_job": publish_job,
        "discord_job": discord_job,
        "withdraw_job": jobs.get("withdraw"),
        # Where a person has to look for our text.
        "places": withdrawal.places(report)
        if report.maybe_left or report.status == Status.WITHDRAWN
        else [],
        "discord_failed": discord_job is not None
        and discord_job.state == Delivery.State.FAILED,
        "needs_look": report.status == Status.PUBLISHING
        and publish_job is not None
        and publish_job.state == Delivery.State.NEEDS_LOOK,
        "waiting": waiting and report.status == Status.PUBLISHING,
        "stalled": deliveries.is_stalled(),
        "can_add_route": user.is_superuser
        and report.route_state == Report.RouteState.UNREGISTERED,
        "route_problem": routes.problem(report.route)
        if report.route_state == Report.RouteState.INVALID
        else "",
        "spots": report.spots.select_related("picture"),
        "detail_rows": list(_detail_rows(report.details)),
        "errors": report.details.get("errors", []),
        "errors_dropped": report.details.get("errors_dropped", 0),
        "values": [
            (name, value if isinstance(value, str) else json.dumps(value))
            for name, value in report.details.get("values", {}).items()
        ],
        "values_missing": report.details.get("values_missing", False),
        "history": report.history.select_related("history_user")[:50],
    }
