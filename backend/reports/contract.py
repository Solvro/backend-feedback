"""Reading the `report` part: strict about what matters, forgiving about the rest.

A wrong id, kind, message, address or picture list refuses the report. Optional
context (release, route, title, places, details) is dropped or cut instead,
because the person who wrote the report can do nothing about it. Unknown fields
are ignored, so an older service accepts a newer widget.
"""

import json
import re
import uuid
from dataclasses import dataclass, field

from . import cleaning, limits, markdown
from .errors import ApiError, Code
from .models import Picture

_RELEASE = re.compile(rf"[A-Za-z0-9._+-]{{1,{limits.MAX_RELEASE_LENGTH}}}")
_LANGUAGE = re.compile(r"[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*")


@dataclass(frozen=True)
class PictureInput:
    part: str
    origin: str
    hidden: int


@dataclass(frozen=True)
class SpotInput:
    what: str
    under: str
    hook: str
    picture: str


@dataclass(frozen=True)
class ReportInput:
    kind: str
    message: str
    page_url: str
    page_route: str = ""
    page_title: str = ""
    language: str = ""
    release: str = ""
    pictures: list = field(default_factory=list)
    spots: list = field(default_factory=list)
    person: dict = field(default_factory=dict)
    details: dict = field(default_factory=dict)


def _invalid(detail):
    return ApiError(Code.INVALID_REQUEST, detail)


def read_json(raw):
    try:
        payload = json.loads(raw.decode("utf-8"))
    except (ValueError, RecursionError):
        raise _invalid("The `report` part is not valid JSON.") from None
    if not isinstance(payload, dict):
        raise _invalid("The `report` part must be a JSON object.")
    return payload


def read_id(payload):
    value = payload.get("id")
    try:
        if not isinstance(value, str) or len(value) > 45:
            raise ValueError
        return uuid.UUID(value)
    except ValueError:
        raise _invalid("`id` must be a UUID.") from None


def is_trapped(payload):
    """People never see this field, so only a program fills it in."""
    value = payload.get("trap")
    return bool(value.strip() if isinstance(value, str) else value)


def _list(payload, name):
    value = payload.get(name)
    if value is None:
        return []
    if not isinstance(value, list) or not all(isinstance(i, dict) for i in value):
        raise _invalid(f"`{name}` must be a list of objects.")
    return value


def _message(value):
    if value is None:
        raise ApiError(Code.MESSAGE_EMPTY)
    if not isinstance(value, str):
        raise _invalid("`message` must be text.")
    message = markdown.normalise(cleaning.storable(value)).strip()
    if not message:
        raise ApiError(Code.MESSAGE_EMPTY)
    if len(message) > limits.MAX_MESSAGE_LENGTH:
        raise ApiError(
            Code.MESSAGE_TOO_LONG,
            f"`message` has {len(message)} characters; "
            f"the limit is {limits.MAX_MESSAGE_LENGTH}.",
        )
    return message


def _pictures(payload):
    entries = _list(payload, "pictures")
    if len(entries) > limits.MAX_PICTURES:
        raise ApiError(Code.TOO_MANY_PICTURES)
    pictures = []
    for entry in entries:
        part, origin = entry.get("part"), entry.get("origin")
        hidden = entry.get("hidden", 0)
        if not isinstance(part, str) or not 0 < len(part) <= 64 or part == "report":
            raise _invalid("`pictures[].part` must name a file part.")
        if part in [picture.part for picture in pictures]:
            raise _invalid("`pictures[].part` must be different for each picture.")
        if origin not in Picture.Origin.values:
            raise _invalid("`pictures[].origin` must be `page` or `file`.")
        if (
            isinstance(hidden, bool)
            or not isinstance(hidden, int)
            or not 0 <= hidden < 2**31
        ):
            raise _invalid("`pictures[].hidden` must be a whole number.")
        pictures.append(PictureInput(part, origin, hidden))
    return pictures


def _spots(payload, parts):
    entries = _list(payload, "spots")
    if len(entries) > limits.MAX_SPOTS:
        raise _invalid(f"At most {limits.MAX_SPOTS} `spots` are accepted.")
    spots = []
    for entry in entries:
        picture = entry.get("picture")
        spots.append(
            SpotInput(
                what=cleaning.short_text(entry.get("what"), limits.MAX_SPOT_TEXT),
                under=cleaning.short_text(entry.get("under"), limits.MAX_SPOT_TEXT),
                hook=cleaning.short_text(entry.get("hook"), limits.MAX_SPOT_HOOK),
                picture=picture if picture in parts else "",
            )
        )
    return [spot for spot in spots if spot.what or spot.under or spot.hook]


def _matching(value, pattern, length):
    matches = isinstance(value, str) and len(value) <= length
    return value if matches and pattern.fullmatch(value) else ""


def read_report(payload, accepted_kinds):
    kind = payload.get("kind")
    if not isinstance(kind, str):
        raise _invalid("`kind` is required.")
    if kind not in accepted_kinds:
        raise ApiError(Code.KIND_NOT_ACCEPTED)
    message = _message(payload.get("message"))

    page = payload.get("page")
    if not isinstance(page, dict):
        raise _invalid("`page` is required.")
    url = cleaning.page_address(page.get("url"))
    if url is None:
        raise _invalid("`page.url` must be an http(s) address, up to 2,048 characters.")
    # Kept as sent, and only for moderators, until it is found on the list.
    route = cleaning.page_route(page.get("route"))

    pictures = _pictures(payload)
    return ReportInput(
        kind=kind,
        message=message,
        page_url=url,
        page_route=route,
        page_title=cleaning.short_text(page.get("title"), limits.MAX_PAGE_TITLE_LENGTH),
        language=_matching(payload.get("language"), _LANGUAGE, 16),
        release=_matching(payload.get("release"), _RELEASE, limits.MAX_RELEASE_LENGTH),
        pictures=pictures,
        spots=_spots(payload, [picture.part for picture in pictures]),
        person=cleaning.person(payload.get("person")),
        details=cleaning.technical_details(payload.get("details")),
    )
