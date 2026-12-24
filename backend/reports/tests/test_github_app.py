import base64
import json
from unittest.mock import patch

import requests
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import ec, padding, rsa
from cryptography.hazmat.primitives.serialization import (
    Encoding,
    NoEncryption,
    PrivateFormat,
)
from django.test import override_settings

from backend_solvro_feedback import preflight
from reports import github, github_access, publishing
from reports.models import Report
from reports.publishing import Result

from .base import FakeGitHub, FakeResponse, ServiceTestCase


def pem(key):
    return key.private_bytes(Encoding.PEM, PrivateFormat.PKCS8, NoEncryption()).decode()


KEY = rsa.generate_private_key(65537, 2048)
PEM = pem(KEY)


class FakeApp(FakeGitHub):
    """GitHub as an App sees it. `on_sign_in` works like `on_read`."""

    def __init__(self, *, on_sign_in=(), **options):
        super().__init__(**options)
        self.on_sign_in = list(on_sign_in)
        self.statements = []
        self.tokens = 0

    def _sign_in(self, url, headers):
        self.statements.append((url, headers["Authorization"]))
        planned = self.on_sign_in.pop(0) if self.on_sign_in else None
        if isinstance(planned, Exception):
            raise planned
        if planned:
            return FakeResponse(planned, {"message": "no"})
        if url.endswith("/installation"):
            return FakeResponse(200, {"id": 77})
        if url.endswith("/app"):
            return FakeResponse(200, {"slug": "solvro-feedback"})
        self.tokens += 1
        return FakeResponse(201, {"token": f"installation-{self.tokens}"})

    def get(self, url, **kwargs):
        if url.endswith(("/installation", "/app")):
            return self._sign_in(url, kwargs["headers"])
        if url.endswith("/users/solvro-feedback%5Bbot%5D"):
            return FakeResponse(200, {"id": self.OURS})
        assert not url.endswith("/user"), "an App has no /user"
        return super().get(url, **kwargs)

    def post(self, url, **kwargs):
        if url.endswith("/access_tokens"):
            self.asked = (url, kwargs["json"])
            return self._sign_in(url, kwargs["headers"])
        return super().post(url, **kwargs)

    def __enter__(self):
        super().__enter__()
        self._app = override_settings(
            GITHUB_APP_ID="12345", GITHUB_APP_PRIVATE_KEY=PEM, GITHUB_TOKEN=""
        )
        self._app.enable()
        github_access.forget_tokens()
        return self

    def __exit__(self, *exc):
        self._app.disable()
        github_access.forget_tokens()
        super().__exit__(*exc)


class GitHubAppTests(ServiceTestCase):
    def publish(self):
        self.report = publishing.begin(self.stored())
        return publishing.attempt(self.report)

    def test_publishing_with_a_token_for_that_repository_only(self):
        with FakeApp() as app:
            self.assertEqual(self.publish().result, Result.DONE)
            self.assertEqual(self.publish().result, Result.DONE)
        for _, _, options in app.created:
            self.assertEqual(
                options["headers"]["Authorization"], "Bearer installation-1"
            )
        url, asked = app.asked
        self.assertTrue(url.endswith("/app/installations/77/access_tokens"))
        self.assertEqual(asked, {"repositories": ["example"]})

    def test_the_statement_is_signed_and_short(self):
        with FakeApp() as app:
            self.publish()
        _, authorization = app.statements[0]
        head, claims, signature = authorization.removeprefix("Bearer ").split(".")

        def decoded(part):
            return base64.urlsafe_b64decode(part + "=" * (-len(part) % 4))

        KEY.public_key().verify(
            decoded(signature),
            f"{head}.{claims}".encode(),
            padding.PKCS1v15(),
            hashes.SHA256(),
        )
        claims = json.loads(decoded(claims))
        self.assertEqual(claims["iss"], "12345")
        self.assertLessEqual(claims["exp"] - claims["iat"], 600)

    def test_a_lost_answer_is_found_by_the_name_of_the_app(self):
        with FakeApp(on_create=["lost"]) as app:
            self.assertEqual(self.publish().result, Result.LATER)
            self.assertEqual(publishing.attempt(self.report).result, Result.DONE)
        self.assertEqual(len(app.created), 1)

    def test_a_failed_sign_in_sends_nothing(self):
        for planned, result in (
            (requests.ConnectionError(), Result.LATER),
            (503, Result.LATER),
            (404, Result.REFUSED),
            (401, Result.REFUSED),
        ):
            with self.subTest(planned=planned), FakeApp(on_sign_in=[planned]) as app:
                self.assertEqual(self.publish().result, result)
                self.assertEqual(app.created, [])
                self.report = Report.objects.get(pk=self.report.pk)
                if result is Result.LATER:
                    # Certainly not sent, so there is nothing to look for.
                    self.assertFalse(self.report.published_copy.maybe_sent)

    def test_a_token_withdrawn_early_is_replaced(self):
        with FakeApp(on_create=[401]) as app:
            self.assertEqual(self.publish().result, Result.LATER)
            self.assertEqual(publishing.attempt(self.report).result, Result.DONE)
        self.assertEqual(app.tokens, 2)

    def test_an_old_token_is_replaced(self):
        with FakeApp() as app:
            self.publish()
            clock = github_access.time.monotonic()
            with patch("reports.github_access.time.monotonic") as later:
                later.return_value = clock + 3000
                self.publish()
        self.assertEqual(app.tokens, 2)

    def test_the_setup_says_when_the_app_is_not_installed(self):
        with FakeApp(on_sign_in=[404]):
            problem = github.repository_problem("Solvro/example")
        self.assertIn("nie jest zainstalowana", problem)

    def test_the_key_never_reaches_a_log(self):
        with FakeApp(on_sign_in=[401, 500]), self.assertLogs(level="DEBUG") as logs:
            self.publish()
            self.publish()
        text = " ".join(logs.output)
        self.assertNotIn("Bearer", text)
        self.assertNotIn(PEM.splitlines()[1], text)

    def test_wrong_keys_are_noticed_before_the_start(self):
        elliptic = pem(ec.generate_private_key(ec.SECP256R1()))

        def words(app_id, key, token=""):
            with override_settings(
                GITHUB_APP_ID=app_id, GITHUB_APP_PRIVATE_KEY=key, GITHUB_TOKEN=token
            ):
                return [p for p in preflight.problems() if "GITHUB" in p]

        self.assertEqual(words("1", PEM), [])
        self.assertEqual(words("1", PEM.replace("\n", "\\n")), [])
        for wrong in (
            words("1", ""),
            words("", PEM),
            words("1", "nonsense"),
            words("1", elliptic),
            words("1", PEM, "t0ken"),
        ):
            self.assertEqual(len(wrong), 1)
