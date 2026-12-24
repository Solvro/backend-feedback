"""Cleaning what a browser sends before anything is stored.

The widget cleans technical details too, but a request can be made without it.
"""

import json
import re
from urllib.parse import urlsplit

from . import limits

REMOVED = "[usunięto]"

# --- text --------------------------------------------------------------------


def storable(value):
    """Text a database can hold: no NUL and no halves of surrogate pairs."""
    value = value.encode("utf-16", "surrogatepass").decode("utf-16", "replace")
    return value.replace("\x00", "")


def short_text(value, length):
    """One line of optional text, cut to `length`. Anything but text is dropped."""
    if isinstance(value, bool) or not isinstance(value, (str, int)):
        return ""
    if isinstance(value, int) and abs(value) > 10**30:
        return ""
    return " ".join(storable(str(value)).split())[:length].strip()


# --- addresses ---------------------------------------------------------------


def page_address(value):
    """The address without query, fragment, user name and password, or None."""
    if not isinstance(value, str):
        return None
    value = re.split(r"[?#]", storable(value).strip(), maxsplit=1)[0]
    if re.search(r"[\s\x00-\x1f\x7f]", value):
        return None
    try:
        parts = urlsplit(value)
        host, port = parts.hostname, parts.port
    except ValueError:
        return None
    if parts.scheme not in ("http", "https") or not host:
        return None
    if ":" in host:
        host = f"[{host}]"
    address = f"{parts.scheme}://{host}" + (f":{port}" if port else "")
    address += parts.path or "/"
    return address if len(address) <= limits.MAX_URL_LENGTH else None


def page_route(value):
    """A template has no query. A page that sends its real address instead must not
    leave us the secrets in it."""
    if not isinstance(value, str):
        return ""
    value = re.split(r"[?#]", storable(value), maxsplit=1)[0]
    return re.sub(r"(?<=//)[^/]*@", "", value)[: limits.MAX_URL_LENGTH]


# --- technical details -------------------------------------------------------

_ADDRESS = re.compile(r"\b[a-z][a-z0-9+.-]*://[^\s\"'<>]+", re.IGNORECASE)
_USERINFO = re.compile(r"(?<=://)[^/?#\s]*@")
_QUERY = re.compile(r"[?#].*", re.DOTALL)
# `/quiz/3?code=abc` without a host in front.
_RELATIVE_QUERY = re.compile(r"(?<=[\w/])[?#](?=[^\s\"'<>]*=)[^\s\"'<>]+")
# Repetitions below are bounded: a hostile text must not cost quadratic time.
_EMAIL = re.compile(r"[\w.+'-]{1,64}@[\w-]{1,63}(?:\.[\w-]{1,63})+")
_SECRET_WORDS = (
    r"token|passwords?|passwd|pwd|passphrase|has[łl]o|secret|authorization|"
    r"cookie|session|credentials?|key|jwt|bearer"
)
_SECRET_NAME = re.compile(_SECRET_WORDS, re.IGNORECASE)
_WHOLE_LINE = re.compile(
    r"((?:authorization|cookie)[\"']?\s*[:=])(?!\s*\[usunięto\])([ \t]*)[^\r\n]+",
    re.IGNORECASE,
)
_NAMED = re.compile(
    rf"([\w-]{{0,30}}(?:{_SECRET_WORDS})[\w-]{{0,30}}[\"'\]]*(?:\s*(?::|=>?)\s*|\s+is\s+))"
    r"(?!\[usunięto\])(\"[^\"]*\"|'[^']*'|`[^`]*`|(?:Bearer|Basic)\s+\S+|[^\s,;&)}\]]+)",
    re.IGNORECASE,
)
# "password hunter2": without a separator, only something that is not a word.
_NAMED_LOOSE = re.compile(
    rf"(\b[\w-]{{0,30}}(?:{_SECRET_WORDS})\s+)(?!\[usunięto\])"
    r"(\"[^\"]+\"|'[^']+'|(?=[^\s]*\d)[^\s,;)}\]]{4,})",
    re.IGNORECASE,
)
_UUID = r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}"
_THREE_BLOCKS = re.compile(r"(?<![\w.-])[\w-]{8,}\.[\w-]{8,}\.[\w-]{6,}")
_LONG_RUN = re.compile(
    rf"(?<![\w-])(?!{_UUID}(?![\w-]))[A-Za-z0-9_-]{{32,}}", re.IGNORECASE
)


def _clean_address(match):
    address = _USERINFO.sub(f"{REMOVED}@", match.group())
    scheme, rest = address.split("://", 1)
    return f"{scheme}://" + _QUERY.sub(lambda m: m.group()[0] + REMOVED, rest)


def clean_text(value):
    """Replace addresses' private parts, emails and anything like a secret."""
    value = storable(value)
    value = _ADDRESS.sub(_clean_address, value)
    value = _RELATIVE_QUERY.sub(lambda m: m.group()[0] + REMOVED, value)
    value = _EMAIL.sub(REMOVED, value)
    value = _WHOLE_LINE.sub(rf"\1\2{REMOVED}", value)
    value = _NAMED.sub(rf"\1{REMOVED}", value)
    value = _NAMED_LOOSE.sub(rf"\1{REMOVED}", value)
    value = _THREE_BLOCKS.sub(REMOVED, value)
    return _LONG_RUN.sub(REMOVED, value)


def _cleaned(value, length):
    if not isinstance(value, str):
        return ""
    # Cut twice: a huge text must not reach the expressions above.
    return clean_text(value[: length * 5])[:length]


def _number(value, low, high):
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    return value if low <= value <= high else None


def _error(entry):
    if not isinstance(entry, dict):
        return None
    message = _cleaned(entry.get("message"), limits.MAX_ERROR_MESSAGE)
    if not message:
        return None
    return {
        "time": _cleaned(entry.get("time"), 40),
        "message": message,
        "place": _cleaned(entry.get("place"), limits.MAX_VALUE_TEXT),
    }


def _values(raw):
    values = {}
    for name, value in raw.items():
        if len(values) == limits.MAX_DETAIL_VALUES:
            break
        name = _cleaned(str(name), 100)
        if not name:
            continue
        if isinstance(value, bool) or _number(value, -1e15, 1e15) is not None:
            values[name] = REMOVED if _SECRET_NAME.search(name) else value
        elif isinstance(value, str):
            secret = _SECRET_NAME.search(name)
            values[name] = REMOVED if secret else _cleaned(value, limits.MAX_VALUE_TEXT)
    return values


def _size(details):
    return len(json.dumps(details, ensure_ascii=False).encode())


def technical_details(raw):
    """Only what diagnostics.md lists, cleaned. Everything unknown is dropped."""
    if not isinstance(raw, dict):
        return {}
    details = {}
    for name, length in (("browser", 60), ("system", 60), ("language", 16)):
        if text := _cleaned(raw.get(name), length):
            details[name] = text
    window = raw.get("window")
    if isinstance(window, dict):
        width = _number(window.get("width"), 0, 100_000)
        height = _number(window.get("height"), 0, 100_000)
        if width is not None and height is not None:
            details["window"] = {"width": width, "height": height}
    density = _number(raw.get("pixel_density"), 0, 100)
    if density is not None:
        details["pixel_density"] = density
    if isinstance(raw.get("online"), bool):
        details["online"] = raw["online"]
    if isinstance(raw.get("values"), dict):
        details["values"] = _values(raw["values"])
    if raw.get("values_missing") is True:
        details["values_missing"] = True

    dropped = _number(raw.get("errors_dropped"), 0, 1_000_000)
    dropped = int(dropped or 0)
    if isinstance(raw.get("errors"), list):
        entries = raw["errors"]
        kept = entries[-limits.MAX_DETAIL_ERRORS :]
        dropped += len(entries) - len(kept)
        details["errors"] = [e for e in map(_error, kept) if e]
    if dropped:
        details["errors_dropped"] = dropped
    while details.get("errors") and _size(details) > limits.MAX_DETAILS_BYTES:
        details["errors"].pop(0)
        dropped += 1
        details["errors_dropped"] = dropped
    return details


# --- the person --------------------------------------------------------------


def person(raw):
    if not isinstance(raw, dict):
        return {}
    fields = {
        "id": short_text(raw.get("id"), 200),
        "name": short_text(raw.get("name"), 200),
        "email": short_text(raw.get("email"), 254),
    }
    return {name: value for name, value in fields.items() if value}
