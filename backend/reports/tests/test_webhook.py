import hashlib
import hmac
import json
from datetime import timedelta

from django.test import override_settings
from django.utils import timezone

from reports import publishing, workflow
from reports.models import Report

from .base import PREVIEW_ORIGIN, FakeGitHub, ServiceTestCase

Status = Report.Status
SECRET = "webhook-secret-for-tests-only-000"


@override_settings(GITHUB_WEBHOOK_SECRET=SECRET)
class WebhookTests(ServiceTestCase):
    def setUp(self):
        super().setUp()
        self.report = self.published()
        self.now = timezone.now()

    def published(self, origin=None):
        payload = self.payload()
        self.send(payload, **({"origin": origin} if origin else {}))
        report = self.report_of(payload)
        with FakeGitHub():
            publishing.attempt(publishing.begin(report))
        report.refresh_from_db()
        return report

    def body(self, action="closed", reason="completed", minutes=0, **changes):
        at = self.now + timedelta(minutes=minutes)
        issue = {
            "number": self.report.github_number,
            "state_reason": reason,
            "updated_at": at.strftime("%Y-%m-%dT%H:%M:%SZ"),
        }
        repository = {"full_name": changes.pop("repo", "solvro/Example")}
        return json.dumps(
            {"action": action, "issue": issue | changes, "repository": repository}
        ).encode()

    def call(self, body, *, secret=SECRET, event="issues", signature=None):
        if signature is None:
            digest = hmac.new(secret.encode(), body, hashlib.sha256).hexdigest()
            signature = f"sha256={digest}"
        return self.client.post(
            "/hooks/github/",
            body,
            content_type="application/json",
            headers={"X-Hub-Signature-256": signature, "X-GitHub-Event": event},
        )

    def state(self):
        self.report.refresh_from_db()
        return self.report.status, self.report.history.count()

    def test_closed_as_completed_resolves_and_opening_again_undoes_it(self):
        self.assertEqual(self.call(self.body()).status_code, 200)
        self.assertEqual(self.state()[0], Status.RESOLVED)
        entry = self.report.history.first()
        self.assertEqual(
            entry.history_change_reason, "Zamknięto na GitHubie jako ukończone"
        )
        self.assertIsNone(entry.history_user)
        self.call(self.body("reopened", None, minutes=1))
        self.assertEqual(self.state()[0], Status.PUBLISHED)

    def test_a_forged_call_changes_nothing(self):
        before, body = self.state(), self.body()
        good = hmac.new(SECRET.encode(), body, hashlib.sha256).hexdigest()
        for signature in ("", good, "sha256=", "sha1=" + good, "sha256=" + "0" * 64):
            with self.subTest(signature=signature):
                self.assertEqual(self.call(body, signature=signature).status_code, 403)
        self.assertEqual(self.call(body, secret="another").status_code, 403)
        changed = body.replace(b"closed", b"closed ")
        self.assertEqual(
            self.call(changed, signature="sha256=" + good).status_code, 403
        )
        self.assertEqual(self.state(), before)

    def test_a_repeated_or_late_call_changes_nothing(self):
        closed = self.body()
        self.call(closed)
        after = self.state()
        self.call(closed)
        self.assertEqual(self.state(), after)
        # A moderator disagrees; an old call must not decide again.
        workflow.transition(self.report, Status.PUBLISHED)
        after = self.state()
        self.call(closed)
        self.assertEqual(self.state(), after)
        # Opened again before the closing arrived.
        self.call(self.body("reopened", None, minutes=5))
        self.call(self.body(minutes=3))
        self.assertEqual(self.state(), after)

    def test_other_events_change_nothing(self):
        before = self.state()
        number = self.report.github_number
        for body, event in (
            (self.body(reason="not_planned"), "issues"),
            (self.body(reason=None), "issues"),
            (self.body("edited"), "issues"),
            (self.body(number=number + 1), "issues"),
            (self.body(repo="solvro/other"), "issues"),
            (self.body(), "issue_comment"),
            (b"{}", "ping"),
        ):
            with self.subTest(body=body, event=event):
                self.assertEqual(self.call(body, event=event).status_code, 200)
                self.assertEqual(self.state(), before)

    def test_a_comment_is_not_resolved_with_the_issue_of_the_same_number(self):
        comment = self.published(PREVIEW_ORIGIN)
        self.call(self.body(number=comment.github_number))
        comment.refresh_from_db()
        self.assertEqual(comment.status, Status.PUBLISHED)

    def test_signed_nonsense_is_refused_calmly(self):
        for body in (b"", b"[]", b"{}", b'{"issue": 1}', self.body(updated_at="x")):
            with self.subTest(body=body):
                self.assertEqual(self.call(body).status_code, 400)

    def test_it_is_off_without_a_secret(self):
        body = self.body()
        with override_settings(GITHUB_WEBHOOK_SECRET=""):
            self.assertEqual(self.call(body, secret="").status_code, 404)
        self.assertEqual(self.client.get("/hooks/github/").status_code, 405)
        self.assertEqual(self.state()[0], Status.PUBLISHED)
