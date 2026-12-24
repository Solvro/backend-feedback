"""Two ways from somebody's text to GitHub Markdown.

`plain` is for the reporter's words: they appear exactly as typed and do
nothing. `moderated` keeps Markdown but switches off HTML, pictures,
notifications and links to other issues. Its result is rendered with GitHub's
own parser and inspected; when anything slipped through, the text is treated as
plain instead.
"""

import re
from html.parser import HTMLParser
from urllib.parse import urlsplit

import nh3
from cmarkgfm import cmark

BREAK = "\u200b"  # An invisible separator.
NBSP = "\u00a0"

_CONTROLS = re.compile(r"[\x00-\x08\x0e-\x1f\x7f-\x84\x86-\x9f\ufeff\ufff9-\ufffb]")
_NEWLINES = re.compile(r"\r\n|[\r\x0b\x0c\x85\u2028\u2029]")
# Overrides that reorder the text around them. Plain direction marks stay in a
# text; a title loses those too.
_DIRECTION_OVERRIDES = re.compile("[\u202a-\u202e\u2066-\u2069]")
_DIRECTION = re.compile("[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]")

_WEB_ADDRESS = re.compile(r"\bhttps?://[^\s<>\"'`|\\^{}\x00-\x1f]+", re.IGNORECASE)
_HASH = re.compile(r"(?<![0-9A-Za-z])[0-9a-f]{7,64}(?![0-9A-Za-z])", re.IGNORECASE)
_REFERENCE_WORD = re.compile(r"\b(GH|GHSA|CVE)-(?=\w)", re.IGNORECASE)
_GITHUB_HOST = re.compile(r"github\.com/", re.IGNORECASE)
_ENTITY = re.compile(r"&#?\w+;")


def normalise(text):
    """Newlines as "\\n", no other control characters."""
    return _CONTROLS.sub("", _NEWLINES.sub("\n", text))


def one_line(text):
    """A title: one line without control and text-direction characters."""
    return " ".join(_DIRECTION.sub("", normalise(text)).split())


# --- web addresses -------------------------------------------------------------


def _trim_address(address):
    """Without the punctuation that belongs to the sentence around it."""
    while address:
        last = address[-1]
        if last in "?!.,:;*_~" or (
            last in ")]" and address.count(last) > address.count("(["[last == "]"])
        ):
            address = address[:-1]
        else:
            break
    return address


def _host(address):
    try:
        return (urlsplit(address).hostname or "").rstrip(".").lower()
    except ValueError:
        return ""


def _is_github(address):
    host = _host(address)
    return host == "github.com" or host.endswith(".github.com")


def _is_github_reference(address):
    """An address GitHub turns into a link between issues."""
    return _is_github(address) and bool(
        re.search(
            r"/(issues|pull|pulls|commit|commits|discussions|compare)(/|$|[?#])",
            urlsplit(address).path,
            re.IGNORECASE,
        )
    )


def _can_stay_clickable(address):
    return bool(_host(address)) and not _ENTITY.search(address)


def _split_addresses(text):
    """Yield (is_address, piece) for the whole text."""
    position = 0
    for match in _WEB_ADDRESS.finditer(text):
        address = _trim_address(match.group())
        if not _host(address):
            continue
        yield False, text[position : match.start()]
        yield True, address
        position = match.start() + len(address)
    yield False, text[position:]


def count_addresses(text):
    return sum(is_address for is_address, _ in _split_addresses(text))


# --- references and notifications ------------------------------------------------


def _cut_hash(match):
    value = match.group()
    return BREAK.join(value[i : i + 6] for i in range(0, len(value), 6))


def _silence(text):
    """Break everything GitHub links or notifies about, invisibly."""
    text = _HASH.sub(_cut_hash, text)
    text = re.sub(r"@(?=\w)", f"@{BREAK}", text)
    text = re.sub(r"#(?=\d)", f"#{BREAK}", text)
    text = _REFERENCE_WORD.sub(rf"\1-{BREAK}", text)
    return _GITHUB_HOST.sub(lambda m: m.group() + BREAK, text)


# --- the reporter's text -----------------------------------------------------------

_SPECIAL = re.compile(r"[\\`*_{}\[\]<>#|~&]")
_LINE_START = re.compile(r"^(\d{1,9})([.)])|^([-+=:])")
_SCHEME = re.compile(r"(?<=[A-Za-z]):(?=//)")


def _escape(text):
    text = _silence(text)
    # `:tada:` would become a picture of confetti.
    text = re.sub(r":(?=[a-z0-9_+-]+:)", f":{BREAK}", text)
    text = _SPECIAL.sub(lambda m: "\\" + m.group(), text)
    text = _SCHEME.sub(r"\\:", text)
    return re.sub(r"\bwww\.", r"www\\.", text, flags=re.IGNORECASE)


def _keep_spaces(line):
    """Markdown drops leading spaces and joins the others; keep them visible."""
    line = re.sub(r"^ +", lambda m: NBSP * len(m.group()), line.rstrip(" "))
    return re.sub(r" {2,}", lambda m: NBSP * (len(m.group()) - 1) + " ", line)


def _plain_line(line):
    if not line.strip(" "):
        return NBSP
    line = _LINE_START.sub(
        lambda m: f"{m[1]}\\{m[2]}" if m[1] else "\\" + m[3], _keep_spaces(line)
    )
    return line


def without_mentions(line):
    """For a title, which has no Markdown to escape in. Nobody gets a message about
    it, neither now nor when the title is quoted in a comment or a commit."""
    return re.sub(r"@(?=\w)", f"@{BREAK}", line)


def plain(text):
    """Markdown that shows `text` exactly as typed."""
    text = _DIRECTION_OVERRIDES.sub("", normalise(text)).replace("\t", "    ")
    text = text.strip("\n")
    pieces = []
    for is_address, piece in _split_addresses(text):
        if is_address and not _is_github(piece) and _can_stay_clickable(piece):
            pieces.append(f"<{piece}>")
        else:
            pieces.append(_escape(piece))
    result = "\\\n".join(map(_plain_line, "".join(pieces).split("\n")))
    if result.count("$") > 1:
        # Two dollar signs make a formula, and a backslash does not stop that.
        head = re.split(r"(<https?://[^>\n]*>)", result)
        head[::2] = [part.replace("$", "<span>$</span>") for part in head[::2]]
        result = "".join(head)
    return result


# --- the moderator's text ------------------------------------------------------------

_FENCE = re.compile(r"^[\s>]*(?:(?:[-*+]|\d{1,9}[.)])\s+)*(`{3,}|~{3,})(.*)$")
_CODE_SPAN = re.compile(
    r"(?<![`\\])(`+)(?!`)((?:(?!\n\s*\n).)+?)(?<!`)\1(?!`)", re.DOTALL
)
_GITHUB_LINK = re.compile(r"\[([^\[\]\n]*)\]\(\s*<?(https?://[^\s<>()]+)>?[^()\n]*\)")
_UNESCAPED = r"(?<!\\)((?:\\\\)*)"


def _unlink(match):
    if not _is_github_reference(match[2]):
        return match.group()
    return f"{match[1]} ({match[2]})"


def _moderated_text(text):
    text = _GITHUB_LINK.sub(_unlink, text)
    pieces = []
    for is_address, piece in _split_addresses(text):
        if is_address:
            if _is_github_reference(piece):
                piece = _SCHEME.sub(r"\\:", _silence(piece))
                if pieces and pieces[-1].endswith("<"):
                    pieces[-1] = pieces[-1][:-1] + "\\<"
            pieces.append(piece)
            continue
        piece = re.sub(_UNESCAPED + r"<(?=[A-Za-z/!?])", r"\1\\<", piece)
        piece = re.sub(_UNESCAPED + r"!\[", r"\1\\![", piece)
        piece = re.sub(_UNESCAPED + r"&(?=#?\w+;)", r"\1\\&", piece)
        pieces.append(_silence(piece))
    return "".join(pieces)


def _outside_code(text):
    result, position = [], 0
    for match in _CODE_SPAN.finditer(text):
        result += [_moderated_text(text[position : match.start()]), match.group()]
        position = match.end()
    result.append(_moderated_text(text[position:]))
    return "".join(result)


def _switch_off(text):
    """Everything but Markdown itself, outside code."""
    result, waiting, fence = [], [], None

    def flush():
        if waiting:
            result.append(_outside_code("\n".join(waiting)))
            waiting.clear()

    for line in text.split("\n"):
        match = _FENCE.match(line)
        if fence is None and match and not (match[1][0] == "`" and "`" in match[2]):
            flush()
            fence = match[1]
            result.append(line)
        elif fence is not None:
            result.append(line)
            if (
                match
                and match[1][0] == fence[0]
                and len(match[1]) >= len(fence)
                and not match[2].strip()
            ):
                fence = None
        else:
            waiting.append(line)
    flush()
    if fence is not None:
        # Otherwise everything after the text would become part of the code.
        result.append(fence)
    return "\n".join(result)


class _Inspector(HTMLParser):
    """Looks at rendered HTML for anything a moderator's text may not do."""

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.problem = False
        self.text = []
        self._quiet = 0

    def handle_starttag(self, tag, attrs):
        if tag == "img":
            self.problem = True
        if tag in ("code", "pre", "a"):
            self._quiet += 1
        if tag == "a":
            href = dict(attrs).get("href") or ""
            if urlsplit(href).scheme not in ("http", "https", "mailto") or (
                _is_github_reference(href)
            ):
                self.problem = True
        if tag in ("p", "li", "tr", "pre", "h1", "h2", "h3", "h4", "h5", "h6"):
            self.text.append("\n")

    def handle_endtag(self, tag):
        if tag in ("code", "pre", "a"):
            self._quiet -= 1

    def handle_comment(self, data):
        # The parser leaves a comment where it refused raw HTML.
        self.problem = True

    def handle_data(self, data):
        self.text.append(data)
        if not self._quiet and (
            re.search(r"@\w|#\d|\bGH-\w", data, re.IGNORECASE) or _HASH.search(data)
        ):
            self.problem = True


_EXTENSIONS = ("table", "autolink", "tagfilter", "strikethrough", "tasklist")


def _to_html(text, options=0):
    return cmark.markdown_to_html_with_extensions(
        text, options=options, extensions=list(_EXTENSIONS)
    )


def _inspect(text):
    inspector = _Inspector()
    try:
        inspector.feed(_to_html(text))
        inspector.close()
    except ValueError:
        inspector.problem = True
    return inspector


_AFTER = "after the text"


def moderated(text):
    """The moderator's Markdown, or their text as plain when it cannot be kept.

    Returns the Markdown and whether it was kept.
    """
    text = _DIRECTION_OVERRIDES.sub("", normalise(text)).strip("\n")
    result = _switch_off(text)
    ends_cleanly = _to_html(f"{result}\n\n{_AFTER}\n").endswith(f"<p>{_AFTER}</p>\n")
    if ends_cleanly and not _inspect(result).problem:
        return result, True
    return plain(text), False


def visible_text(markdown):
    """What a reader sees, without the formatting."""
    return "".join(_inspect(markdown).text).replace(BREAK, "")


# --- preview for the panel --------------------------------------------------------------

_TAGS = {
    *("p", "br", "hr", "strong", "em", "del", "code", "pre", "blockquote", "span"),
    *("ul", "ol", "li", "h1", "h2", "h3", "h4", "h5", "h6", "a", "img", "input"),
    *("table", "thead", "tbody", "tr", "th", "td"),
}


def preview_html(markdown):
    """Roughly how GitHub shows an issue. Safe to put into a page."""
    options = cmark.Options.CMARK_OPT_HARDBREAKS | cmark.Options.CMARK_OPT_UNSAFE
    return nh3.clean(
        _to_html(markdown, options),
        tags=_TAGS,
        attributes={
            "a": {"href"},
            "img": {"src", "alt"},
            "input": {"type", "checked", "disabled"},
        },
        url_schemes={"http", "https", "mailto"},
        link_rel="noopener noreferrer nofollow",
    )
