import json
from pathlib import Path
from unittest.mock import patch

from django.db import OperationalError
from django.test import SimpleTestCase
from rest_framework.throttling import SimpleRateThrottle

from reports import errors, limits, pictures
from reports.errors import DETAIL, STATUS, Code

from .base import ORIGIN, PREVIEW_ORIGIN, FakeResponse, ServiceTestCase, picture_bytes


class CatalogueTests(SimpleTestCase):
    def test_every_code_has_a_status_and_a_detail(self):
        self.assertEqual(set(STATUS), set(Code))
        self.assertEqual(set(DETAIL), set(Code))

    def test_the_description_lists_every_code(self):
        path = Path(__file__).resolve().parents[3] / "openapi.json"
        schemas = json.loads(path.read_text())["components"]["schemas"]
        self.assertEqual(set(schemas["ErrorCode"]["enum"]), set(Code.values))


class EveryCodeTests(ServiceTestCase):
    """Each code from the table, caused the way it happens in reality."""

    def get(self, name, origin=ORIGIN):
        return self.client.get(self.url(name), headers={"Origin": origin})

    def test_all_of_them(self):
        seen = set()

        def expect(response, code, picture=None):
            self.assertRefused(response, code, STATUS[Code(code)], picture=picture)
            self.assertEqual(response["Content-Type"], "application/json")
            self.assertEqual(response["Cache-Control"], "no-store")
            self.assertEqual(response["Access-Control-Allow-Origin"], "*")
            retry_after = response.json()["retry_after"]
            header = response.headers.get("Retry-After")
            self.assertEqual(header, None if retry_after is None else str(retry_after))
            seen.add(Code(code))

        expect(self.send("{"), "invalid_request")
        expect(self.send(self.payload(message=" ")), "message_empty")
        expect(self.send(self.payload(message="x" * 10_001)), "message_too_long")
        five = [picture_bytes()] * 5
        expect(self.send_with_pictures(*five), "too_many_pictures")
        expect(self.send_with_pictures(b"x"), "picture_invalid", "p1")
        big = picture_bytes((4097, 1))
        expect(self.send_with_pictures(big), "picture_too_large", "p1")
        most = b"x" * limits.MAX_PICTURE_BYTES
        expect(self.send_with_pictures(most, most, most, b"x"), "report_too_large")
        expect(self.send(origin="https://evil.example"), "origin_not_allowed")
        self.app.accepts_kinds = ["idea"]
        self.app.save()
        expect(self.send(), "kind_not_accepted")
        expect(self.get("app-preview"), "preview_unknown")
        with patch("reports.github.requests.get", return_value=FakeResponse(500)):
            expect(self.get("app-preview", PREVIEW_ORIGIN), "github_unavailable")
        rates = {**SimpleRateThrottle.THROTTLE_RATES, "lookup_ip": "1/hour"}
        with patch.object(SimpleRateThrottle, "THROTTLE_RATES", rates):
            self.get("app-config")
            expect(self.get("app-config"), "rate_limited")
        with (
            pictures._decoding,
            patch.object(limits, "PICTURE_QUEUE_SECONDS", 0),
        ):
            sent = self.send_with_pictures(picture_bytes(), kind="idea")
            expect(sent, "busy")
        with patch("reports.views.ReportCreateView._store", side_effect=KeyError("x")):
            expect(self.send(self.payload(kind="idea")), "server_error")
        self.app.is_active = False
        self.app.save()
        expect(self.send(), "app_paused")
        self.app.delete()
        expect(self.send(), "app_unknown")
        self.assertEqual(seen, set(Code))


class ShapeTests(ServiceTestCase):
    def test_refusals_of_the_framework_have_the_same_shape(self):
        for method, path in (
            ("get", self.url()),
            ("put", self.url()),
            ("delete", self.url("app-config")),
            ("post", self.url("app-config")),
            ("options", self.url()),
            ("get", "/api/"),
            ("post", "/api/v1/apps"),
            ("get", self.url("app-config") + "/"),
            ("get", f"/api/v2/apps/{self.app.pk}/config"),
        ):
            with self.subTest(method=method, path=path):
                response = getattr(self.client, method)(
                    path, headers={"Origin": ORIGIN}
                )
                self.assertRefused(response, "invalid_request", 400)
        response = self.client.get(
            self.url("app-config"), headers={"Origin": ORIGIN, "Host": "evil.example"}
        )
        self.assertRefused(response, "invalid_request", 400)

    def test_a_database_that_is_away_means_busy(self):
        with (
            patch(
                "reports.views.Application.objects.filter",
                side_effect=OperationalError("password=hunter2 host=db"),
            ),
            self.assertLogs("reports.errors", "ERROR") as logs,
        ):
            response = self.client.get(self.url("app-config"))
        self.assertRefused(response, "busy", 503)
        self.assertNotIn("hunter2", response.content.decode() + "".join(logs.output))

    def test_an_unexpected_error_reveals_nothing(self):
        secret = "s3cret /quiz/42?code=1"
        # In a view, and in a middleware that runs before any view.
        self.client.raise_request_exception = False
        for broken in (
            "reports.views.ReportCreateView._store",
            "corsheaders.middleware.CorsMiddleware.add_response_headers",
        ):
            with (
                self.subTest(broken=broken),
                patch(broken, side_effect=ZeroDivisionError(secret)),
                self.assertLogs(level="ERROR") as logs,
            ):
                response = self.send()
            self.assertRefused(response, "server_error", 500)
            for part in (secret, "ZeroDivision", str(self.app.pk), "reports"):
                self.assertNotIn(part, response.content.decode())
            formatted = [
                errors.where(r.exc_info[1]) if r.exc_info else r.getMessage()
                for r in logs.records
            ]
            self.assertNotIn(secret, "".join(formatted))

    def test_pages_for_people_are_polish_pages(self):
        response = self.client.get("/nothing-here")
        self.assertContains(response, "Nie ma takiej strony", status_code=404)
        self.assertNotContains(response, "nothing-here", status_code=404)
