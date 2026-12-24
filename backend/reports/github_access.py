"""How we sign in to GitHub: as a GitHub App, or with the token of an account.

An App signs a short statement with its private key and gets a token for one
repository, valid for an hour. GitHub finds the installation by the repository,
so nobody has to write its number down. Tokens stay in the memory of a process.
"""

import base64
import json
import logging
import time

import requests
from cryptography.exceptions import UnsupportedAlgorithm
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import padding, rsa
from cryptography.hazmat.primitives.serialization import load_pem_private_key
from django.conf import settings

logger = logging.getLogger(__name__)

TIMEOUT = 10
# A little less than the hour GitHub gives.
TOKEN_SECONDS = 50 * 60

_tokens = {}


class SignInFailed(Exception):
    """Nothing was sent. The message is Polish, for moderators."""

    def __init__(self, message, *, retry_after=None):
        self.retry_after = retry_after
        super().__init__(message)


def is_app():
    return bool(settings.GITHUB_APP_ID and settings.GITHUB_APP_PRIVATE_KEY)


def configured():
    return is_app() or bool(settings.GITHUB_TOKEN)


def private_key():
    """The App's key. Raises ValueError when it cannot be one."""
    # Many tools keep a setting in one line, with "\\n" for the line breaks.
    pem = settings.GITHUB_APP_PRIVATE_KEY.replace("\\n", "\n").encode()
    try:
        key = load_pem_private_key(pem, password=None)
    except (TypeError, UnsupportedAlgorithm) as error:
        raise ValueError from error
    if not isinstance(key, rsa.RSAPrivateKey):
        raise ValueError  # noqa: TRY004 - the setting is wrong
    return key


def _encoded(data):
    return base64.urlsafe_b64encode(data).rstrip(b"=")


def _statement():
    """Proves for a few minutes that we are the App (a JWT)."""
    now = int(time.time())
    # Clocks differ, so it starts a minute ago.
    claims = {"iat": now - 60, "exp": now + 540, "iss": settings.GITHUB_APP_ID}
    parts = ({"alg": "RS256", "typ": "JWT"}, claims)
    signed = b".".join(_encoded(json.dumps(part).encode()) for part in parts)
    signature = private_key().sign(signed, padding.PKCS1v15(), hashes.SHA256())
    return (signed + b"." + _encoded(signature)).decode()


def _as_app(method, path, **options):
    try:
        response = method(
            f"{settings.GITHUB_API_URL}{path}",
            headers={**plain_headers(), "Authorization": f"Bearer {_statement()}"},
            timeout=TIMEOUT,
            allow_redirects=False,
            **options,
        )
        data = response.json()
    except requests.RequestException as error:
        logger.warning("Signing in to GitHub: %s", type(error).__name__)
        raise SignInFailed("GitHub nie odpowiedział.", retry_after=60) from None
    except ValueError:
        data = {}
    status = response.status_code
    if status in (200, 201) and isinstance(data, dict):
        return data
    logger.warning("Signing in to GitHub: HTTP %s", status)
    if status >= 500 or status == 429 or response.headers.get("Retry-After"):
        raise SignInFailed("GitHub ma chwilowe problemy.", retry_after=60)
    reason = {
        401: "GITHUB_APP_ID albo GITHUB_APP_PRIVATE_KEY jest nieprawidłowe",
        403: "aplikacja GitHub jest zawieszona albo nie ma uprawnień",
        404: "aplikacja GitHub nie jest zainstalowana w tym repozytorium",
    }.get(status, f"kod HTTP {status}")
    raise SignInFailed(f"GitHub odmówił dostępu: {reason}.")


def _app_token(repo):
    key = (settings.GITHUB_APP_ID, repo.lower())
    token, until = _tokens.get(key, ("", 0))
    if time.monotonic() < until:
        return token
    installation = _as_app(requests.get, f"/repos/{repo}/installation").get("id")
    if not isinstance(installation, int):
        raise SignInFailed("GitHub ma chwilowe problemy.", retry_after=60)
    answer = _as_app(
        requests.post,
        f"/app/installations/{installation}/access_tokens",
        json={"repositories": [repo.split("/")[1]]},
    )
    token = answer.get("token")
    if not token or not isinstance(token, str):
        raise SignInFailed("GitHub ma chwilowe problemy.", retry_after=60)
    _tokens[key] = (token, time.monotonic() + TOKEN_SECONDS)
    return token


def forget_tokens():
    _tokens.clear()


def plain_headers():
    return {
        "Accept": "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "solvro-feedback",
    }


def headers(repo):
    """For a request about `repo`. Raises SignInFailed."""
    token = _app_token(repo) if is_app() else settings.GITHUB_TOKEN
    return plain_headers() | ({"Authorization": f"Bearer {token}"} if token else {})


def own_login():
    """The name an App writes under."""
    slug = _as_app(requests.get, "/app").get("slug")
    if not slug or not isinstance(slug, str):
        raise SignInFailed("GitHub ma chwilowe problemy.", retry_after=60)
    return f"{slug}[bot]"
