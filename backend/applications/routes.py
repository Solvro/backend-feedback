"""Page templates such as `/quiz/[quizId]`: which are valid, and which path they fit.

A real path can be a secret, so only templates registered for an application are
ever published. The rules here keep mistakes off that list.
"""

import re
from urllib.parse import unquote

MAX_LENGTH = 200

_NAME = r"[A-Za-z_][A-Za-z0-9_-]*"
_ONE = re.compile(rf"\[{_NAME}\]")
_REST = re.compile(rf"\[\.\.\.{_NAME}\]")
_OPTIONAL_REST = re.compile(rf"\[\[\.\.\.{_NAME}\]\]")
_FIXED = re.compile(r"[A-Za-z0-9._~-]+")
_UUID = re.compile(
    r"[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}", re.IGNORECASE
)
_LONG = 16


def _looks_like_identifier(segment):
    return bool(
        segment.isdigit()
        or _UUID.fullmatch(segment)
        or (len(segment) >= _LONG and any(c.isdigit() for c in segment))
    )


def problem(template):
    """What is wrong with a template, in Polish for the setup form, or ''."""
    if not isinstance(template, str) or not template.startswith("/"):
        return "musi zaczynać się od „/”"
    if len(template) > MAX_LENGTH:
        return f"jest dłuższy niż {MAX_LENGTH} znaków"
    if re.search(r"[?#\s\x00-\x1f\x7f]", template):
        return "nie może zawierać „?”, „#” ani spacji"
    if template == "/":
        return ""
    segments = template[1:].split("/")
    for index, segment in enumerate(segments):
        if not segment:
            return "ma pusty fragment (podwójny lub końcowy „/”)"
        if _ONE.fullmatch(segment):
            continue
        if _REST.fullmatch(segment) or _OPTIONAL_REST.fullmatch(segment):
            if index != len(segments) - 1:
                return f"może mieć {segment} tylko na końcu"
            continue
        if not _FIXED.fullmatch(segment):
            return f"ma niedozwolony fragment „{segment}”"
        if _looks_like_identifier(segment):
            return (
                f"zawiera „{segment}”, co wygląda na identyfikator; "
                "wpisz w tym miejscu nazwę w nawiasach, np. [id]"
            )
    return ""


def is_valid(template):
    return problem(template) == ""


def _segments(path):
    path = path.removesuffix("/")
    return [unquote(part) for part in path.split("/")[1:]] if path else []


def fits(template, path):
    """Whether a valid template describes this path."""
    if not path.startswith("/"):
        return False
    wanted, actual = _segments(template), _segments(path)
    for index, segment in enumerate(wanted):
        if _OPTIONAL_REST.fullmatch(segment):
            return all(actual[index:])
        if _REST.fullmatch(segment):
            return len(actual) > index and all(actual[index:])
        if index >= len(actual) or not actual[index]:
            return False
        if not _ONE.fullmatch(segment) and segment != actual[index]:
            return False
    return len(wanted) == len(actual)
