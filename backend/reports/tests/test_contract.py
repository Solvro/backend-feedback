import io
import json
import logging
import threading
import uuid
from pathlib import Path
from typing import ClassVar
from unittest.mock import patch

from django.db import connection
from django.test import TransactionTestCase

from applications.models import Application
from reports import numbers, retention
from reports.models import Picture, Report, Spot
from reports.views import ReportCreateView

from .base import (
    ANSWER,
    ORIGIN,
    PREVIEW_ORIGIN,
    FakeResponse,
    ServiceMixin,
    ServiceTestCase,
    picture_bytes,
)

# One full report, also read by the widget's tests.
EXAMPLE = json.loads(Path(__file__).with_name("example-report.json").read_text())


class SendTests(ServiceTestCase):
    def send_example(self):
        parts = {"p1": picture_bytes(), "p2": picture_bytes(form="JPEG")}
        return self.send(EXAMPLE, parts)

    def test_the_example_is_accepted_and_a_repeat_stores_nothing(self):
        first = self.send_example()
        self.assertEqual(first.status_code, 201, first.content)
        body = first.json()
        self.assertRegex(body["number"], numbers.PATTERN)
        self.assertEqual(set(body), ANSWER | {"replaced"})
        self.assertEqual((body["state"], body["public_url"]), ("received", None))
        # 32 random bytes, shown once.
        self.assertRegex(body["receipt"], r"^[\w-]{43}$")

        second = self.send_example()
        self.assertEqual(second.status_code, 200)
        self.assertEqual(second.json(), {**body, "receipt": None})
        self.assertEqual(Report.objects.count(), 1)
        self.assertEqual(len(self.files()), 2)

        report = Report.objects.get()
        self.assertEqual(report.pk, self.pk_of(EXAMPLE))
        # Our own id: the panel's links do not tell the one the widget uses.
        self.assertNotEqual(str(report.pk), EXAMPLE["id"])
        self.assertEqual(report.message, EXAMPLE["message"])
        self.assertEqual(report.release, "2026.12.1")
        self.assertEqual(report.language, "pl")
        self.assertEqual(report.page_url, EXAMPLE["page"]["url"])
        self.assertEqual(report.raw_path, "/quiz/3f2a")
        self.assertEqual(report.page_title, "Quiz: Analiza")
        self.assertEqual(report.reporter, EXAMPLE["person"])
        sent = {k: v for k, v in EXAMPLE["details"].items() if k != "values_missing"}
        self.assertEqual(report.details, sent)
        self.assertEqual((report.browser, report.os), ("Chrome", "macOS"))
        first_picture, second_picture = report.pictures.all()
        self.assertEqual((first_picture.origin, first_picture.hidden), ("page", 3))
        self.assertEqual(second_picture.mime, "image/jpeg")
        spot = Spot.objects.get()
        self.assertEqual((spot.hook, spot.picture), ("finish-quiz", first_picture))

    def test_other_content_with_the_same_id_keeps_the_first_version(self):
        payload = self.payload()
        first = self.send(payload)
        second = self.send({**payload, "message": "", "kind": "nonsense"})
        self.assertEqual(second.status_code, 200)
        self.assertEqual(
            second.json(),
            {**first.json(), "receipt": None, "earlier_version_kept": True},
        )
        self.assertEqual(Report.objects.get().message, payload["message"])

    def test_a_repeat_says_when_the_persons_changes_were_not_saved(self):
        files = {"p1": picture_bytes(), "p2": picture_bytes(form="JPEG")}
        self.assertFalse(self.send(EXAMPLE, files).json()["earlier_version_kept"])
        first, second = EXAMPLE["pictures"]

        def kept(files=files, **changes):
            answer = self.send({**EXAMPLE, **changes}, files)
            self.assertEqual(answer.status_code, 200, answer.content)
            return answer.json()["earlier_version_kept"]

        for what, same in (
            ("nothing", {}),
            ("spaces around", {"message": f"  {EXAMPLE['message']}\n"}),
            ("technical details", {"details": {"online": False}}),
            ("language", {"language": "en"}),
        ):
            with self.subTest(same=what):
                self.assertFalse(kept(**same))
        for what, changed in (
            ("text", {"message": EXAMPLE["message"] + " Zawsze."}),
            ("too long", {"message": "a" * 10_001}),
            ("kind", {"kind": "idea"}),
            ("person", {"person": {}}),
            ("spots", {"spots": []}),
            ("fewer pictures", {"pictures": [first]}),
            ("more covered", {"pictures": [{**first, "hidden": 4}, second]}),
            (
                "another picture",
                {"files": {**files, "p1": picture_bytes(colour="blue")}},
            ),
            ("no picture", {"files": {}}),
        ):
            with self.subTest(changed=what):
                self.assertTrue(kept(**changed))

        report = Report.objects.get()
        self.assertEqual(report.message, EXAMPLE["message"])
        self.assertEqual(len(self.files()), 2)
        # What a moderator changes is not the person's change.
        report.kind = "question"
        report.save()
        self.assertFalse(kept())
        # Without our copy nobody can tell.
        retention.forget(report)
        self.assertFalse(kept(message="Inny tekst"))

    def test_the_example_uses_every_field_of_the_described_format(self):
        """So a field that one side renames or drops is noticed."""
        described = json.loads(
            (Path(__file__).resolve().parents[3] / "openapi.json").read_text()
        )["components"]["schemas"]

        def compare(value, schema, where):
            while "$ref" in schema or "allOf" in schema:
                schema = schema.get("allOf", [schema])[0]
                if "$ref" in schema:
                    schema = described[schema["$ref"].rsplit("/", 1)[1]]
            if schema.get("type") == "array":
                for item in value:
                    compare(item, schema["items"], where)
            elif "properties" in schema:
                self.assertEqual(set(value), set(schema["properties"]), where)
                for name, inner in schema["properties"].items():
                    compare(value[name], inner, f"{where}.{name}")

        compare(EXAMPLE, described["ReportInput"], "report")

    def test_nobody_learns_that_an_id_is_already_used(self):
        """Another application or another key makes it an ordinary new report."""
        other = Application.objects.create(name="Other", allowed_origins=[ORIGIN])
        payload = self.payload(correction_key="k" * 43)
        number = self.send(payload).json()["number"]
        numbers = {number}
        for changes, app in (
            ({}, other),
            ({"correction_key": "x" * 43}, None),
            ({"correction_key": None}, None),
        ):
            with self.subTest(changes=changes, app=app):
                first = self.send({**payload, **changes}, app=app)
                self.assertEqual(first.status_code, 201)
                self.assertIsNotNone(first.json()["receipt"])
                self.assertNotIn(first.json()["number"], numbers)
                numbers.add(first.json()["number"])
                again = self.send({**payload, **changes}, app=app)
                self.assertEqual(again.status_code, 200)
                self.assertEqual(again.json()["number"], first.json()["number"])
        self.assertEqual(self.send(payload).json()["number"], number)
        self.assertEqual(Report.objects.count(), 4)

    def test_a_report_without_optional_fields(self):
        payload = {
            "id": str(uuid.uuid4()),
            "kind": "question",
            "message": "  Jak zmienić hasło?\r\n",
            "page": {"url": "https://app.example"},
        }
        response = self.send(payload)
        self.assertEqual(response.status_code, 201, response.content)
        report = Report.objects.get()
        self.assertEqual(report.message, "Jak zmienić hasło?")
        self.assertEqual(report.route_state, Report.RouteState.MISSING)
        self.assertEqual((report.reporter, report.details), ({}, {}))

    def test_a_route_that_is_a_real_address_keeps_no_secrets(self):
        for sent, kept in (
            ("/reset?code=plant#plant", "/reset"),
            ("/reset#plant", "/reset"),
            ("https://ada:plant@app.example/x?plant", "https://app.example/x"),
            ("/quiz/[[...slug]]", "/quiz/[[...slug]]"),
        ):
            with self.subTest(sent=sent):
                page = {"url": "https://app.example/x", "route": sent}
                self.assertEqual(self.stored(page=page).route, kept)

    def test_unknown_fields_and_parts_are_ignored(self):
        payload = self.payload(mood="great", page={"url": ORIGIN, "scroll": 3})
        response = self.send(payload, {"video": b"later"})
        self.assertEqual(response.status_code, 201)
        self.assertEqual(self.files(), [])

    def test_a_failed_store_leaves_no_row_and_no_file(self):
        for broken in (
            "reports.views.Spot.objects.bulk_create",
            "reports.models.Picture.save",
        ):
            with (
                self.subTest(broken=broken),
                patch(broken, side_effect=RuntimeError("disk")),
                self.assertLogs("reports.errors", "ERROR"),
            ):
                response = self.send_example()
                self.assertRefused(response, "server_error", 500)
            self.assertFalse(Report.objects.exists())
            self.assertFalse(Picture.objects.exists())
            self.assertEqual(self.files(), [])

    def test_a_filled_trap_looks_like_success(self):
        response = self.send(self.payload(trap="https://spam.example"))
        self.assertEqual(response.status_code, 201)
        body = response.json()
        self.assertRegex(body["number"], numbers.PATTERN)
        self.assertEqual(set(body), ANSWER)
        self.assertRegex(body["receipt"], r"^[\w-]{43}$")
        self.assertFalse(Report.objects.exists())
        self.assertEqual(self.send(self.payload(trap="")).status_code, 201)
        self.assertEqual(Report.objects.count(), 1)

    def test_a_repeat_after_publishing_tells_the_address(self):
        payload = self.payload()
        self.send(payload)
        report = Report.objects.get()
        url = "https://github.com/Solvro/example/issues/7"
        Report.objects.filter(pk=report.pk).update(status="published", github_url=url)
        response = self.send(payload)
        self.assertEqual(response.json()["public_url"], url)


class PrivateAddressTests(ServiceTestCase):
    def test_query_fragment_and_password_are_never_stored_or_logged(self):
        with self.assertLogs(level="DEBUG") as logs:
            report = self.stored(
                page={"url": "https://ada:hunter2@app.example/quiz/3?code=c0de#fr4g"}
            )
            # Something has to be logged for assertLogs.
            logging.getLogger("reports").info("end")
        self.assertEqual(report.page_url, "https://app.example/quiz/3")
        everything = "\n".join(logs.output) + self.database_text()
        for secret in ("hunter2", "c0de", "fr4g"):
            self.assertNotIn(secret, everything)

    def database_text(self):
        rows = []
        with connection.cursor() as cursor:
            for table in connection.introspection.table_names():
                cursor.execute(f"SELECT * FROM {connection.ops.quote_name(table)}")
                rows += [repr(row) for row in cursor.fetchall()]
        self.assertTrue(rows)
        return "\n".join(rows)

    def test_wrong_addresses(self):
        for url in (
            None,
            "",
            "javascript:alert(1)",
            "ftp://app.example/",
            "/quiz/3",
            "https://",
            "https://app.example/" + "a" * 2048,
            "https://app.example/a b",
            "http://[::1",
        ):
            with self.subTest(url=url):
                response = self.send(self.payload(page={"url": url}))
                self.assertRefused(response, "invalid_request", 400)
        # The part that is removed does not count towards the length.
        long = "https://app.example/quiz?x=" + "a" * 4000
        self.assertEqual(self.stored(page={"url": long}).raw_path, "/quiz")

    def test_private_fields_are_not_in_the_history(self):
        report = self.stored()
        history = report.history.model
        names = {field.name for field in history._meta.get_fields()}
        private = {
            *("message", "page_url", "page_title", "route", "reporter", "details"),
            *("user_agent", "ip_hash", "language"),
        }
        self.assertFalse(names & private)
        self.assertFalse(any("path" in name for name in names))


class FieldTests(ServiceTestCase):
    def test_messages(self):
        for value in ("", "  \n\t", None):
            with self.subTest(value=value):
                response = self.send(self.payload(message=value))
                self.assertRefused(response, "message_empty", 400)
        missing = self.payload()
        del missing["message"]
        self.assertRefused(self.send(missing), "message_empty", 400)
        self.assertRefused(self.send(self.payload(message=7)), "invalid_request", 400)
        response = self.send(self.payload(message="ą" * 10_001))
        self.assertRefused(response, "message_too_long", 400)
        self.assertEqual(len(self.stored(message=" " + "ą" * 10_000).message), 10_000)

    def test_characters_a_database_cannot_hold(self):
        payload = json.dumps(self.payload()).replace("quizu", "\\u0000x\\ud800y")
        self.assertEqual(self.send(payload).status_code, 201)
        self.assertNotIn("\x00", Report.objects.get().message)

    def test_a_release_with_other_characters_is_dropped(self):
        for release, kept in (
            ("1.2.3+build_7-x", "1.2.3+build_7-x"),
            ("v1 <b>", ""),
            ("1" * 65, ""),
            ("1.0\n", ""),
            (12, ""),
        ):
            with self.subTest(release=release):
                self.assertEqual(self.stored(release=release).release, kept)

    def test_kinds(self):
        self.app.accepts_kinds = ["bug"]
        self.app.save()
        for kind in ("idea", "praise"):
            response = self.send(self.payload(kind=kind))
            self.assertRefused(response, "kind_not_accepted", 403)
        self.assertRefused(self.send(self.payload(kind=None)), "invalid_request", 400)

    def test_requests_in_another_format(self):
        for report in ("", "[]", "{", '"x"', "[" * 5000):
            with self.subTest(report=report[:5]):
                self.assertRefused(self.send(report), "invalid_request", 400)
        for value in (None, "", "42", 7, "x" * 500):
            with self.subTest(id=value):
                response = self.send(self.payload(id=value))
                self.assertRefused(response, "invalid_request", 400)
        big = self.payload(details={"values": {"x": "y" * 140_000}})
        self.assertRefused(self.send(big), "invalid_request", 400)
        response = self.client.post(
            self.url(),
            json.dumps(self.payload()),
            content_type="application/json",
            headers={"Origin": ORIGIN},
        )
        self.assertRefused(response, "invalid_request", 400)
        response = self.client.post(
            self.url(),
            b"no boundary here",
            content_type="multipart/form-data; boundary=xyz",
            headers={"Origin": ORIGIN},
        )
        self.assertRefused(response, "invalid_request", 400)

    def test_a_json_blob_is_as_good_as_a_string(self):
        blob = io.BytesIO(json.dumps(self.payload()).encode())
        blob.name = "blob"
        response = self.client.post(
            self.url(), {"report": blob}, headers={"Origin": ORIGIN}
        )
        self.assertEqual(response.status_code, 201, response.content)

    def test_context_is_cut_instead_of_refusing_the_report(self):
        report = self.stored(
            page={"url": ORIGIN, "title": "t" * 400, "route": ["x"]},
            person={"id": 42, "name": ["Ada"], "email": "e" * 300, "phone": "1"},
            language="pl_PL; drop",
            spots=[{"what": "w" * 300, "hook": "h" * 300, "picture": "gone"}, {}],
        )
        self.assertEqual(len(report.page_title), 300)
        self.assertEqual(report.reporter, {"id": "42", "email": "e" * 254})
        self.assertEqual((report.language, report.route), ("", ""))
        spot = report.spots.get()
        self.assertEqual((len(spot.what), len(spot.hook)), (200, 100))
        self.assertIsNone(spot.picture)
        nine = [{"what": "x"}] * 9
        self.assertRefused(self.send(self.payload(spots=nine)), "invalid_request", 400)


class OriginTests(ServiceTestCase):
    def test_other_origins_are_refused(self):
        for origin in (
            None,
            "null",
            "https://evil.example",
            "http://app.example",
            "https://app.example:8443",
            "https://app.example.evil.io",
            "https://app-pr-.example",
            "https://app-pr-012.example",
        ):
            with self.subTest(origin=origin):
                self.assertRefused(self.send(origin=origin), "origin_not_allowed", 403)
        self.assertFalse(Report.objects.exists())

    def test_wildcard_allows_any_origin_and_none(self):
        self.app.allowed_origins = ["*"]
        self.app.save()
        self.assertEqual(self.send(origin=None).status_code, 201)
        self.assertEqual(self.send(origin="https://any.example").status_code, 201)

    def test_unknown_and_paused_applications(self):
        for key in (uuid.uuid4(), "not-a-uuid"):
            response = self.client.post(
                f"/api/v1/apps/{key}/reports", headers={"Origin": ORIGIN}
            )
            self.assertRefused(response, "app_unknown", 404)
        self.app.is_active = False
        self.app.save()
        self.assertRefused(self.send(), "app_paused", 403)

    def test_the_environment_comes_from_the_origin(self):
        self.app.allowed_origins = ["*"]
        self.app.save()
        for origin, environment, number in (
            (ORIGIN, "production", None),
            (PREVIEW_ORIGIN, "preview", 12),
            ("http://localhost:3000", "development", None),
            ("http://192.168.1.10:3000", "development", None),
        ):
            with self.subTest(origin=origin):
                payload = self.payload(environment="development", pull_request=99)
                self.assertEqual(self.send(payload, origin=origin).status_code, 201)
                report = self.report_of(payload)
                self.assertEqual(report.environment, environment)
                self.assertEqual(report.pull_request, number)

    def test_the_browser_may_read_every_answer(self):
        for origin in (ORIGIN, "https://evil.example"):
            response = self.send(origin=origin)
            self.assertEqual(response["Access-Control-Allow-Origin"], "*")
            self.assertIn("Retry-After", response["Access-Control-Expose-Headers"])


class ConfigTests(ServiceTestCase):
    def get(self, origin=ORIGIN):
        return self.client.get(self.url("app-config"), headers={"Origin": origin})

    def test_config(self):
        self.app.accepts_kinds = ["question", "bug"]
        self.app.save()
        response = self.get()
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response["Cache-Control"], "public, max-age=60")
        self.assertIn("origin", response["Vary"].lower())
        self.assertEqual(
            response.json(),
            {
                "name": "Example",
                "kinds": ["bug", "question"],
                "limits": {
                    "message_length": 10_000,
                    "pictures": 4,
                    "picture_bytes": 5_242_880,
                    "pictures_bytes": 15_728_640,
                    "picture_pixels": 12_000_000,
                    "picture_side": 4096,
                    "spots": 8,
                },
                "preview": None,
            },
        )

    def test_the_preview_and_who_publishes(self):
        self.assertEqual(
            self.get(PREVIEW_ORIGIN).json()["preview"],
            {"number": 12, "publishes": "after_review"},
        )
        self.app.pr_mode = "off"
        self.app.save()
        self.assertIsNone(self.get(PREVIEW_ORIGIN).json()["preview"])

    def test_the_origin_is_checked(self):
        self.assertRefused(self.get("https://evil.example"), "origin_not_allowed", 403)


class PreviewTests(ServiceTestCase):
    PULL: ClassVar[dict] = {
        "number": 12,
        "title": "Add dark mode",
        "html_url": "https://github.com/Solvro/example/pull/12",
        "user": {"login": "octocat"},
        "state": "closed",
        "merged": True,
        "head": {"ref": "feat/dark"},
    }

    def get(self, origin=PREVIEW_ORIGIN):
        return self.client.get(self.url("app-preview"), headers={"Origin": origin})

    def github(self, status=200, body=None):
        response = FakeResponse(status, body or self.PULL)
        return patch("reports.github.requests.get", return_value=response)

    def test_only_number_title_address_and_state(self):
        with self.github() as call:
            response = self.get()
            self.get()
        self.assertEqual(
            response.json(),
            {
                "number": 12,
                "title": "Add dark mode",
                "url": "https://github.com/Solvro/example/pull/12",
                "open": False,
            },
        )
        self.assertEqual(call.call_count, 1)

    def test_not_a_preview(self):
        with self.github() as call:
            self.assertRefused(self.get(ORIGIN), "preview_unknown", 404)
            self.app.github_repo = ""
            self.app.save()
            self.assertRefused(self.get(), "preview_unknown", 404)
        call.assert_not_called()

    def test_github_does_not_know_or_does_not_answer(self):
        with self.github(404):
            self.assertRefused(self.get(), "preview_unknown", 404)
        origin = "https://app-pr-13.example"
        with self.github(500):
            response = self.get(origin)
        self.assertRefused(response, "github_unavailable", 503)
        self.assertEqual(response["Retry-After"], str(response.json()["retry_after"]))


class SameMomentTests(ServiceMixin, TransactionTestCase):
    def test_two_copies_at_the_same_moment_store_one_report(self):
        if connection.vendor == "sqlite":
            # One connection for all threads; the race is forced instead.
            self.race_by_hand(self.payload())
            return
        payload = self.payload(pictures=[{"part": "p1", "origin": "page"}])
        barrier, answers = threading.Barrier(4), []

        def send():
            barrier.wait()
            answers.append(self.send(payload, {"p1": picture_bytes()}))
            connection.close()

        threads = [threading.Thread(target=send) for _ in range(4)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join()
        self.assertEqual(sorted(a.status_code for a in answers), [200, 200, 200, 201])
        self.assertEqual(len({a.json()["number"] for a in answers}), 1)
        self.assertEqual(Report.objects.count(), 1)
        self.assertEqual(len(self.files()), 1)

    def race_by_hand(self, payload):
        """The other copy is stored after this one looked for it."""
        clean = ReportCreateView._clean_pictures
        payload["pictures"] = [{"part": "p1", "origin": "page"}]
        answers = []

        def slow(view, *args):
            cleaned = clean(view, *args)
            if not answers:
                answers.append(None)
                answers[0] = self.send(payload, {"p1": picture_bytes()})
            return cleaned

        with patch.object(ReportCreateView, "_clean_pictures", slow):
            second = self.send(payload, {"p1": picture_bytes()})
        self.assertEqual((answers[0].status_code, second.status_code), (201, 200))
        self.assertEqual(second.json(), {**answers[0].json(), "receipt": None})
        self.assertEqual(Report.objects.count(), 1)
        self.assertEqual(len(self.files()), 1)
