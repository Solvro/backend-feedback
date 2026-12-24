"""The public text of a report: what GitHub gets, and nothing else.

`public_content` is the only place that reads a report for publishing. It copies
the fields named in the specification; the renderer never sees the report, so a
new field on the model cannot become public by accident.
"""

from dataclasses import dataclass

from . import markdown
from .models import Report

MAX_TITLE = 80
MAX_BODY = 65536  # GitHub refuses longer issue and comment bodies.

KIND_LABELS = {
    Report.Kind.BUG: "bug",
    Report.Kind.IDEA: "enhancement",
    Report.Kind.QUESTION: "question",
}
KIND_NAMES = {
    Report.Kind.BUG: "Bug",
    Report.Kind.IDEA: "Idea",
    Report.Kind.QUESTION: "Question",
}


class TooLong(Exception):
    def __init__(self, excess):
        self.excess = excess
        super().__init__(f"{excess} characters over GitHub's limit")


@dataclass(frozen=True)
class PublicContent:
    """The complete list of what may be public."""

    number: str
    kind: str
    message: str
    moderator_title: str
    moderator_text: str
    application: str
    route: str
    release: str
    environment: str
    browser: str
    labels: tuple
    picture_urls: tuple
    is_comment: bool


@dataclass(frozen=True)
class PublicText:
    title: str
    body: str
    labels: list
    # False when the moderator's formatting had to be dropped.
    formatting_kept: bool

    @property
    def excess(self):
        return max(0, len(self.body) - MAX_BODY)


def last_line(number):
    return f"Solvro Feedback · {number}"


def public_content(report, pictures=None):
    """`pictures` are the ones to include; the ticked ones by default."""
    if pictures is None:
        pictures = [p for p in report.pictures.all() if p.ticked]
    environment = report.environment
    if environment == Report.Environment.DEVELOPMENT:
        environment = ""
    return PublicContent(
        number=report.number,
        kind=report.kind,
        message=report.message,
        moderator_title=report.public_title,
        moderator_text=report.public_body,
        application=report.application.name,
        route=report.public_route,
        release=report.release,
        environment=environment,
        browser=", ".join(filter(None, [report.browser, report.os])),
        labels=tuple(report.application.github_labels),
        picture_urls=tuple(p.public_url for p in pictures),
        is_comment=report.is_pull_request_comment,
    )


def _cut_at_word(text, length):
    if len(text) <= length:
        return text
    cut = text[: length - 1]
    if text[length - 1] != " " and " " in cut:
        cut = cut[: cut.rindex(" ")]
    return cut.rstrip(" ,;:-") + "…"


def _first_line(text):
    for line in markdown.normalise(text).split("\n"):
        if line := markdown.one_line(line):
            return line
    return ""


def _title(content, moderated_markdown):
    if title := markdown.one_line(content.moderator_title):
        return title
    if moderated_markdown is not None:
        line = _first_line(markdown.visible_text(moderated_markdown))
    else:
        line = _first_line(content.message)
    return _cut_at_word(line, MAX_TITLE) or f"{KIND_NAMES[content.kind]} report"


def _labels(content):
    labels = {}
    for label in (*content.labels, KIND_LABELS[content.kind]):
        labels.setdefault(label.lower(), label)
    return list(labels.values())


def _facts(content):
    rows = (
        ("Type", KIND_NAMES[content.kind]),
        ("Application", markdown.plain(markdown.one_line(content.application))),
        # Code formatting: a release that looks like a commit is not linked.
        ("Page", f"`{content.route}`" if content.route else ""),
        ("Version", f"`{content.release}`" if content.release else ""),
        ("Environment", content.environment),
        ("Browser", content.browser),
    )
    return "\n".join(f"- {name}: {value}" for name, value in rows if value)


def render(content):
    kept, moderated = True, None
    if content.moderator_text.strip():
        moderated, kept = markdown.moderated(content.moderator_text)
        text = moderated
    else:
        text = markdown.plain(content.message)

    parts = [text]
    if content.is_comment:
        title = ""
        if heading := markdown.one_line(content.moderator_title):
            parts.insert(0, f"**{markdown.plain(heading)}**")
    else:
        title = markdown.without_mentions(_title(content, moderated))
    parts += [
        f"![Picture {index}]({url})"
        for index, url in enumerate(content.picture_urls, start=1)
    ]
    parts += [_facts(content), last_line(content.number)]
    return PublicText(
        title=title,
        body="\n\n".join(part for part in parts if part),
        labels=[] if content.is_comment else _labels(content),
        formatting_kept=kept,
    )


def render_report(report, pictures=None):
    return render(public_content(report, pictures))
