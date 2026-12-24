import json

from django.test import SimpleTestCase

from reports import cleaning, limits
from reports.models import Report

from .base import ServiceTestCase

GONE = cleaning.REMOVED


class CleanTextTests(SimpleTestCase):
    def test_what_is_removed(self):
        for text, expected in (
            (
                "GET https://ada:pw@x.pl/quiz/3?code=c0de&x=1#top failed",
                f"GET https://{GONE}@x.pl/quiz/3?{GONE} failed",
            ),
            ("see https://x.pl/a#t0ken", f"see https://x.pl/a#{GONE}"),
            ("GET /quiz/3?code=c0de failed", f"GET /quiz/3?{GONE} failed"),
            ("user ada.k+1@uczelnia.example missing", f"user {GONE} missing"),
            ("token=abc, next", f"token={GONE}, next"),
            ('{"accessToken": "a b c", "x": 1}', f'{{"accessToken": {GONE}, "x": 1}}'),
            ("password is hunter", f"password is {GONE}"),
            ("password hunter2", f"password {GONE}"),
            ("Authorization: Bearer abc.def", f"Authorization: {GONE}"),
            ("cookie: a=b; c=d", f"cookie: {GONE}"),
            ("api_key='x y'", f"api_key={GONE}"),
            ("hasło: tajne", f"hasło: {GONE}"),
            ("eyJhbGciOi.eyJzdWIiOi.SflKxwRJSM", GONE),
            ("id " + "a1" * 16, f"id {GONE}"),
        ):
            with self.subTest(text=text):
                self.assertEqual(cleaning.clean_text(text), expected)
                self.assertEqual(cleaning.clean_text(expected), expected)

    def test_what_stays(self):
        for text in (
            "TypeError: Cannot read properties of undefined (reading 'title')",
            "at QuizPage (https://x.pl/_next/static/chunks/app.js:12:345)",
            "quiz 0b3f1c9e-6a34-4a55-9a0e-6b1f2f6f9d11 not found",
            "Is it done? #later",
            "testownik.solvro.pl",
        ):
            with self.subTest(text=text):
                self.assertEqual(cleaning.clean_text(text), text)


class DetailsTests(SimpleTestCase):
    def test_only_listed_data_is_kept(self):
        details = cleaning.technical_details(
            {
                "browser": "Firefox 143",
                "system": "Windows 11",
                "window": {"width": 390, "height": 844, "x": 1},
                "pixel_density": 3,
                "language": "pl",
                "online": True,
                "referrer": "https://secret.example/",
                "userAgent": "Mozilla",
                "errors": [
                    {"time": "2026-12-24T10:00:00Z", "message": "m", "place": "a.js:1"},
                    {"message": ""},
                    "x",
                ],
                "values": {
                    "quizzes": 3,
                    "beta": False,
                    "plan": "free",
                    "nested": {"a": 1},
                    "list": [1],
                    "sessionToken": "abc",
                    "pin_key": 1234,
                },
                "values_missing": True,
            }
        )
        self.assertEqual(
            details,
            {
                "browser": "Firefox 143",
                "system": "Windows 11",
                "window": {"width": 390, "height": 844},
                "pixel_density": 3,
                "language": "pl",
                "online": True,
                "errors": [
                    {"time": "2026-12-24T10:00:00Z", "message": "m", "place": "a.js:1"}
                ],
                "values": {
                    "quizzes": 3,
                    "beta": False,
                    "plan": "free",
                    "sessionToken": GONE,
                    "pin_key": GONE,
                },
                "values_missing": True,
            },
        )
        for nonsense in (None, [], "x", {"errors": {}, "values": [], "window": 3}):
            self.assertEqual(cleaning.technical_details(nonsense), {})

    def test_the_oldest_errors_give_way(self):
        errors = [
            {"message": f"{i} " + "ł " * 200, "place": "p" * 20} for i in range(60)
        ]
        details = cleaning.technical_details(
            {
                "errors": errors,
                "errors_dropped": 5,
                "values": {f"v{i}": "ż " * 200 for i in range(30)},
            }
        )
        self.assertEqual(len(details["values"]), 20)
        size = len(json.dumps(details, ensure_ascii=False).encode())
        self.assertLessEqual(size, limits.MAX_DETAILS_BYTES)
        kept = len(details["errors"])
        self.assertLess(kept, 20)
        self.assertEqual(details["errors_dropped"], 5 + 60 - kept)
        self.assertTrue(details["errors"][-1]["message"].startswith("59 "))
        self.assertLessEqual(len(details["errors"][-1]["message"]), 300)


class DirectRequestTests(ServiceTestCase):
    def test_a_request_without_the_widget_is_cleaned_too(self):
        report = self.stored(
            details={
                "errors": [
                    {
                        "message": "fetch https://x.pl/a?code=pl4nted failed",
                        "place": "token=pl4nted",
                    }
                ],
                "values": {"mail": "pl4nted@x.pl", "note": "password: pl4nted"},
                "referrer": "https://pl4nted.example",
            }
        )
        self.assertNotIn("pl4nted", json.dumps(report.details))
        self.assertEqual(Report.objects.count(), 1)
