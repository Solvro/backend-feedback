import io
import json
import re
import shutil
import tempfile
import uuid
from datetime import timedelta
from pathlib import Path
from unittest.mock import patch

import requests
from django.core.cache import cache
from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import TestCase, override_settings
from django.urls import reverse
from django.utils import timezone
from PIL import Image

from applications.models import Application
from reports import replacing
from reports.models import Report

ORIGIN = "https://app.example"
PREVIEW_ORIGIN = "https://app-pr-12.example"
ANSWER = {
    "number",
    "state",
    "public_url",
    "receipt",
    "earlier_version_kept",
}
CHROME_ON_MAC = (
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36"
)


def picture_bytes(size=(8, 6), colour="red", form="PNG", mode="RGB", **options):
    out = io.BytesIO()
    Image.new(mode, size, colour).save(out, form, **options)
    return out.getvalue()


class ServiceMixin:
    """Files go to a temporary directory; every test starts with empty counters."""

    def setUp(self):
        super().setUp()
        self._media = tempfile.mkdtemp(prefix="feedback-tests-")
        override = override_settings(PRIVATE_MEDIA_ROOT=self._media)
        override.enable()
        self.addCleanup(shutil.rmtree, self._media, ignore_errors=True)
        self.addCleanup(override.disable)
        cache.clear()
        self.app = Application.objects.create(
            name="Example",
            allowed_origins=[ORIGIN],
            preview_origin_pattern="https://app-pr-{pr}.example",
            github_repo="Solvro/example",
            github_labels=["feedback"],
            page_routes=["/quiz/[quizId]"],
        )

    def url(self, name="report-create", app=None):
        return reverse(name, kwargs={"app_key": (app or self.app).pk})

    def payload(self, **overrides):
        data = {
            "id": str(uuid.uuid4()),
            "kind": "bug",
            "message": "Po wysłaniu quizu wynik pokazuje 0%.",
            "page": {
                "url": "https://app.example/quiz/3f2a",
                "route": "/quiz/[quizId]",
                "title": "Quiz: Analiza",
            },
        }
        data.update(overrides)
        return data

    def send(self, payload=None, files=None, *, app=None, origin=ORIGIN, **extra):
        payload = self.payload() if payload is None else payload
        report = payload if isinstance(payload, str) else json.dumps(payload)
        data = {"report": report}
        for part, content in (files or {}).items():
            data[part] = SimpleUploadedFile("IMG_2041.png", content, "image/png")
        headers = {"User-Agent": CHROME_ON_MAC}
        if origin is not None:
            headers["Origin"] = origin
        return self.client.post(self.url(app=app), data, headers=headers, **extra)

    def send_with_pictures(self, *contents, **overrides):
        """One report with a picture for each content; returns the answer."""
        parts = {f"p{i}": content for i, content in enumerate(contents, start=1)}
        pictures = [{"part": p, "origin": "file", "hidden": 0} for p in parts]
        return self.send(self.payload(pictures=pictures, **overrides), parts)

    def stored(self, **overrides):
        """A report sent through the API, as a model."""
        payload = self.payload(**overrides)
        response = self.send(payload)
        self.assertEqual(response.status_code, 201, response.content)
        return self.report_of(payload)

    def pk_of(self, payload, app=None):
        """The id under which we store a report sent like this."""
        key = payload.get("correction_key") or ""
        return replacing.our_id(app or self.app, payload["id"], key)

    def report_of(self, payload, app=None):
        return Report.objects.get(pk=self.pk_of(payload, app))

    def assertRefused(self, response, code, status, picture=None):
        self.assertEqual(response.status_code, status, response.content)
        body = response.json()
        self.assertEqual(set(body), {"code", "detail", "picture", "retry_after"})
        self.assertEqual(body["code"], code)
        self.assertEqual(body["picture"], picture)
        self.assertIsInstance(body["detail"], str)

    def files(self):
        return [p for p in Path(self._media).rglob("*") if p.is_file()]


class ServiceTestCase(ServiceMixin, TestCase):
    pass


class FakeResponse:
    def __init__(self, status, body=None, headers=None):
        self.status_code = status
        self.body = body
        self.headers = headers or {}

    def json(self):
        if self.body is None:
            raise ValueError("not JSON")
        return self.body


class FakeGitHub:
    """A small GitHub in memory. No test may reach the real one.

    `on_create`, `on_read` and `on_change` say what happens to the next requests: a
    status code, an exception, or "lost" for a text that is saved while the
    answer never arrives. When a list is empty, requests succeed.
    """

    OURS = 4242

    def __init__(self, *, on_create=(), on_read=(), on_change=(), labels_refused=False):
        self.on_create = list(on_create)
        self.on_read = list(on_read)
        self.on_change = list(on_change)
        self.changes = []
        self.labels_refused = labels_refused
        self.issues = []
        self.comments = {}
        self.closed_pulls = set()
        self.created = []
        self.reads = []

    def write(self, body, *, author=OURS, title="", labels=(), pull=None):
        now = timezone.now()
        entry = {
            "user": {"id": author},
            "body": body,
            "title": title,
            "labels": list(labels),
            "at": now,
        }
        if pull is None:
            entry["number"] = 7 + len(self.issues)
            entry["html_url"] = (
                f"https://github.com/Solvro/example/issues/{entry['number']}"
            )
            self.issues.append(entry)
        else:
            comments = self.comments.setdefault(pull, [])
            entry["html_url"] = (
                f"https://github.com/Solvro/example/pull/{pull}"
                f"#issuecomment-{99 + len(comments)}"
            )
            comments.append(entry)
        return entry

    def _texts(self):
        return [*self.issues, *(c for group in self.comments.values() for c in group)]

    def _one(self, url):
        """The issue or comment behind an address of the API, or None."""
        kind, number = url.rsplit("/", 2)[1:]
        end = f"#issuecomment-{number}" if kind == "comments" else f"/issues/{number}"
        return next((t for t in self._texts() if t["html_url"].endswith(end)), None)

    def _change(self, url, change):
        planned = self.on_change.pop(0) if self.on_change else None
        self.changes.append(url)
        if isinstance(planned, Exception):
            raise planned
        if isinstance(planned, int):
            return FakeResponse(planned, {"message": "no"})
        if planned == "lost":
            change(self._one(url))
            raise requests.ReadTimeout
        change(self._one(url))
        return FakeResponse(200, {})

    def delete(self, url, **kwargs):
        def remove(entry):
            for group in self.comments.values():
                if entry in group:
                    group.remove(entry)

        return self._change(url, remove)

    def patch(self, url, *, json, **kwargs):
        return self._change(url, lambda entry: entry.update(json))

    def get(self, url, *, params=None, **kwargs):
        self.reads.append((url, params, kwargs))
        planned = self.on_read.pop(0) if self.on_read else None
        if isinstance(planned, Exception):
            raise planned
        if isinstance(planned, int):
            return FakeResponse(planned, {"message": "no"})
        if url.endswith("/user"):
            return FakeResponse(200, {"id": self.OURS, "login": "solvro-bot"})
        if "/pulls/" in url:
            number = int(url.rsplit("/", 1)[1])
            state = "closed" if number in self.closed_pulls else "open"
            address = f"https://github.com/Solvro/example/pull/{number}"
            return FakeResponse(
                200, {"number": number, "state": state, "html_url": address}
            )
        if url.endswith("/repos/Solvro/example"):
            return FakeResponse(200, {"has_issues": True})
        if re.search(r"/issues/(comments/)?[0-9]+$", url):
            entry = self._one(url)
            if entry is None:
                return FakeResponse(404, {"message": "no"})
            return FakeResponse(200, {k: v for k, v in entry.items() if k != "at"})
        if url.endswith("/comments"):
            found = self.comments.get(int(url.split("/")[-2]), [])
        else:
            found = list(reversed(self.issues))
        start = (params["page"] - 1) * params["per_page"]
        page = found[start : start + params["per_page"]]
        return FakeResponse(
            200, [{k: v for k, v in e.items() if k != "at"} for e in page]
        )

    def post(self, url, *, json, **kwargs):
        planned = self.on_create.pop(0) if self.on_create else None
        self.created.append((url, json, kwargs))
        if isinstance(planned, Exception):
            raise planned
        if isinstance(planned, int):
            return FakeResponse(planned, {"message": "no"})
        if self.labels_refused and "labels" in json:
            return FakeResponse(422, {"message": "no"})
        pull = int(url.split("/")[-2]) if url.endswith("/comments") else None
        entry = self.write(
            json["body"],
            title=json.get("title", ""),
            labels=json.get("labels", ()),
            pull=pull,
        )
        if planned == "lost":
            raise requests.ReadTimeout
        return FakeResponse(201, {k: v for k, v in entry.items() if k != "at"})

    def __enter__(self):
        self._stack = [
            override_settings(
                GITHUB_TOKEN="t0ken", PUBLIC_BASE_URL="https://feedback.example"
            ),
            patch("reports.github.requests.get", side_effect=self.get),
            patch("reports.github.requests.post", side_effect=self.post),
            patch("reports.github.requests.patch", side_effect=self.patch),
            patch("reports.github.requests.delete", side_effect=self.delete),
        ]
        for item in self._stack:
            item.__enter__()
        return self

    def __exit__(self, *exc):
        for item in reversed(self._stack):
            item.__exit__(*exc)


class FakeDiscord:
    """Collects messages. `answers` are status codes, responses or exceptions."""

    def __init__(self, *answers):
        self.answers = list(answers)
        self.messages = []

    def post(self, url, *, json, **kwargs):
        planned = self.answers.pop(0) if self.answers else 200
        self.messages.append((url, json, kwargs))
        if isinstance(planned, Exception):
            raise planned
        if isinstance(planned, FakeResponse):
            return planned
        return FakeResponse(planned, {"id": "998877"} if planned == 200 else {})

    def __enter__(self):
        self._stack = [
            override_settings(
                DISCORD_BOT_TOKEN="b0t", PUBLIC_BASE_URL="https://feedback.example"
            ),
            patch("reports.discord.requests.post", side_effect=self.post),
        ]
        for item in self._stack:
            item.__enter__()
        return self

    def __exit__(self, *exc):
        for item in reversed(self._stack):
            item.__exit__(*exc)


def age(report, **delta):
    """Pretend the report was sent some time ago."""
    Report.objects.filter(pk=report.pk).update(
        created_at=timezone.now() - timedelta(**delta)
    )
    report.refresh_from_db()
