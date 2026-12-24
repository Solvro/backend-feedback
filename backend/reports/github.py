"""GitHub: preview details, and saving the public text of approved reports.

Only `publishing.py` creates anything here, with a text that was stored first.
Messages in exceptions are Polish, because moderators read them. They never
contain GitHub's answer or our text.
"""

import hashlib
import logging
import re
from urllib.parse import quote

import requests
from django.conf import settings
from django.core.cache import cache

from . import github_access
from .github_access import SignInFailed

logger = logging.getLogger(__name__)

LOOKUP_TIMEOUT = 5
TIMEOUT = 15
CACHE_SECONDS = 60
# How long we believe that a pull request is still as we last saw it.
SEEN_SECONDS = 3600
PAUSE_SECONDS = 30
IDENTITY_CACHE_SECONDS = 3600
_MISSING = "missing"
PER_PAGE = 100
# Looking further back than this is not a check any more; a person decides.
MAX_PAGES = 5


class GitHubUnavailable(Exception):
    """Preview details could not be read."""


class Refused(Exception):
    """GitHub clearly refused: nothing was saved."""

    def __init__(self, message, *, retry_after=None):
        self.retry_after = retry_after
        super().__init__(message)


class NoAnswer(Exception):
    """GitHub did not answer properly. It may have saved the text."""


class CheckFailed(Exception):
    """Nobody can say whether an earlier attempt was saved."""


def configured():
    return github_access.configured()


def _get(path, repo, timeout=TIMEOUT, **params):
    return requests.get(
        f"{settings.GITHUB_API_URL}{path}",
        headers=github_access.headers(repo),
        timeout=timeout,
        params=params or None,
        allow_redirects=False,
    )


# --- preview details ------------------------------------------------------------


def pull_request(repo, number, *, fresh=False):
    """Number, title, address and whether it is open, or None when unknown."""
    key = f"github:pr:{repo.lower()}:{number}"
    cached = None if fresh else cache.get(key)
    if cached is not None:
        return None if cached == _MISSING else cached
    try:
        response = _get(f"/repos/{repo}/pulls/{number}", repo, timeout=LOOKUP_TIMEOUT)
    except (requests.RequestException, SignInFailed) as error:
        logger.warning("Pull request lookup failed: %s", type(error).__name__)
        raise GitHubUnavailable from None
    if response.status_code == 404:
        cache.set(key, _MISSING, CACHE_SECONDS)
        cache.set(_seen_key(repo, number), False, SEEN_SECONDS)
        return None
    if response.status_code != 200:
        logger.warning("Pull request lookup: HTTP %s", response.status_code)
        raise GitHubUnavailable
    try:
        data = response.json()
        details = {
            "number": int(data["number"]),
            "title": str(data.get("title") or ""),
            "url": str(data["html_url"]),
            "open": data["state"] == "open",
        }
    except (ValueError, KeyError, TypeError):
        raise GitHubUnavailable from None
    cache.set(key, details, CACHE_SECONDS)
    cache.set(_seen_key(repo, number), details["open"], SEEN_SECONDS)
    return details


def _seen_key(repo, number):
    return f"github:pr-open:{repo.lower()}:{number}"


def was_open(repo, number):
    """What we saw last, without asking GitHub. False when we do not know."""
    return cache.get(_seen_key(repo, number)) is True


def is_open(repo, number):
    """Asks GitHub. While it does not answer, what we saw last counts."""
    pause = f"github:pause:{repo.lower()}"
    if not cache.get(pause):
        try:
            details = pull_request(repo, number)
        except GitHubUnavailable:
            # Do not make every visitor wait for the same silence.
            cache.set(pause, True, PAUSE_SECONDS)
        else:
            return details is not None and details["open"]
    return was_open(repo, number)


def repository_problem(repo):
    """Why reports cannot be published there, for the setup form, or ""."""
    try:
        response = _get(f"/repos/{repo}", repo, timeout=LOOKUP_TIMEOUT)
        data = response.json() if response.status_code == 200 else {}
    except SignInFailed as failure:
        return str(failure)
    except (requests.RequestException, ValueError):
        return "GitHub nie odpowiedział, więc nie sprawdzono repozytorium."
    if response.status_code != 200:
        reason = {
            301: f"repozytorium {repo} zmieniło nazwę; wpisz nową",
            401: "token GITHUB_TOKEN jest nieprawidłowy lub wygasł",
            404: f"repozytorium {repo} nie istnieje albo usługa go nie widzi",
        }.get(response.status_code, f"kod HTTP {response.status_code}")
        return f"GitHub nie udostępnia repozytorium: {reason}."
    if data.get("archived"):
        return (
            f"Repozytorium {repo} jest zarchiwizowane: niczego się w nim nie zapisze."
        )
    if data.get("has_issues") is False:
        return f"W repozytorium {repo} zgłoszenia (Issues) są wyłączone."
    return ""


# --- creating ---------------------------------------------------------------------


def _create(path, repo, payload):
    try:
        headers = github_access.headers(repo)
    except SignInFailed as failure:
        raise Refused(str(failure), retry_after=failure.retry_after) from None
    try:
        return requests.post(
            f"{settings.GITHUB_API_URL}{path}",
            headers=headers,
            timeout=TIMEOUT,
            json=payload,
            allow_redirects=False,
        )
    except requests.RequestException as error:
        logger.warning("Creating on GitHub got no answer: %s", type(error).__name__)
        raise NoAnswer from None


def _retry_after(response):
    """Seconds to wait when GitHub limits our requests, otherwise None."""
    try:
        seconds = int(response.headers.get("Retry-After") or 0)
    except ValueError:
        seconds = 0
    if response.status_code == 429 or seconds:
        return max(seconds, 60)
    if response.headers.get("X-RateLimit-Remaining") == "0":
        return 900
    return None


def _refusal(response, repo):
    status = response.status_code
    logger.warning("GitHub refused to create in %s: HTTP %s", repo, status)
    if status == 401 and github_access.is_app():
        # The token may have been withdrawn early. The next attempt gets a new one.
        github_access.forget_tokens()
        return Refused("GitHub nie uznał dostępu.", retry_after=60)
    if retry_after := _retry_after(response):
        return Refused(
            "GitHub ograniczył liczbę zapytań. Spróbujemy ponownie później.",
            retry_after=retry_after,
        )
    reason = {
        401: "token GITHUB_TOKEN jest nieprawidłowy lub wygasł",
        403: "usługa nie ma uprawnień do zapisu w tym repozytorium",
        404: f"repozytorium {repo} nie istnieje albo usługa go nie widzi",
        410: f"w repozytorium {repo} zgłoszenia (Issues) są wyłączone",
        422: "GitHub odrzucił treść",
        **dict.fromkeys(
            (301, 302, 307, 308),
            f"repozytorium {repo} zmieniło nazwę; administrator musi wpisać nową "
            "w aplikacji",
        ),
    }.get(status, f"kod HTTP {status}")
    return Refused(f"GitHub odmówił zapisania: {reason}.")


def _saved(response, repo, number=None):
    """The address of what was created, from GitHub's answer."""
    status = response.status_code
    # A redirect saves nothing either: we do not follow it.
    if 300 <= status < 500 and status != 408:
        raise _refusal(response, repo)
    if status != 201:
        logger.warning("Creating in %s: unclear answer, HTTP %s", repo, status)
        raise NoAnswer
    try:
        data = response.json()
        return {"url": str(data["html_url"]), "number": number or int(data["number"])}
    except (ValueError, KeyError, TypeError):
        # Saved, but we cannot say where; the next attempt will find it.
        raise NoAnswer from None


def create_issue(repo, title, body, labels):
    path = f"/repos/{repo}/issues"
    payload = {"title": title, "body": body}
    if labels:
        response = _create(path, repo, {**payload, "labels": list(labels)})
        # Labels can need more access than an issue; the report matters more.
        refused = response.status_code in (403, 422) and not _retry_after(response)
        if not refused:
            return _saved(response, repo)
    return _saved(_create(path, repo, payload), repo)


def create_comment(repo, number, body):
    response = _create(f"/repos/{repo}/issues/{number}/comments", repo, {"body": body})
    return _saved(response, repo, number)


# --- removing ---------------------------------------------------------------------


NOT_OURS = "Pod tym adresem na GitHubie nie ma już tekstu, który wysłaliśmy."


def _ask(method, path, repo, **options):
    """A request that may be repeated. None when the thing does not exist."""
    try:
        response = method(
            f"{settings.GITHUB_API_URL}{path}",
            headers=github_access.headers(repo),
            timeout=TIMEOUT,
            allow_redirects=False,
            **options,
        )
    except SignInFailed as failure:
        raise Refused(str(failure), retry_after=failure.retry_after) from None
    except requests.RequestException as error:
        logger.warning("GitHub did not answer: %s", type(error).__name__)
        raise CheckFailed from None
    status = response.status_code
    if status >= 500 or status == 408:
        logger.warning("GitHub has problems: HTTP %s", status)
        raise CheckFailed
    if status in (404, 410):
        return None
    if not 200 <= status < 300:
        raise _refusal(response, repo)
    return response


def _is_there(path, repo, last_line):
    """Whether our text is there. Anybody else's text is never touched."""
    response = _ask(requests.get, path, repo)
    if response is None:
        # A repository we may not see looks the same as a deleted text.
        if _ask(requests.get, f"/repos/{repo}", repo) is None:
            raise Refused(f"Usługa nie widzi już repozytorium {repo}.")
        return False
    try:
        item = response.json()
        author, body = (item.get("user") or {}).get("id"), item.get("body")
    except (ValueError, AttributeError):
        raise CheckFailed from None
    if author != our_identity(repo) or _last_line(body) != last_line:
        raise Refused(NOT_OURS)
    return True


def delete_comment(repo, comment, last_line):
    path = f"/repos/{repo}/issues/comments/{comment}"
    if _is_there(path, repo, last_line):
        _ask(requests.delete, path, repo)


def empty_issue(repo, number, title, body, last_line):
    """Issues cannot be deleted with our access, so replace the text and close it."""
    path = f"/repos/{repo}/issues/{number}"
    if _is_there(path, repo, last_line):
        changed = {
            "title": title,
            "body": body,
            "state": "closed",
            "state_reason": "not_planned",
        }
        _ask(requests.patch, path, repo, json=changed)


def remove(repo, address, last_line, *, title, body):
    """Delete our comment, or empty our issue, at `address`."""
    if comment := re.search(r"#issuecomment-([0-9]+)$", address):
        delete_comment(repo, int(comment[1]), last_line)
    else:
        number = int(address.rsplit("/", 1)[1])
        empty_issue(repo, number, title, f"{body}\n\n{last_line}", last_line)


# --- finding an earlier attempt ------------------------------------------------------


def _check(path, repo, **params):
    try:
        response = _get(path, repo, **params)
        if response.status_code != 200:
            logger.warning("Checking GitHub: HTTP %s", response.status_code)
            raise CheckFailed
        return response.json()
    except (requests.RequestException, SignInFailed, ValueError) as error:
        logger.warning("Checking GitHub failed: %s", type(error).__name__)
        raise CheckFailed from None


def our_identity(repo):
    """The numeric id of the account that writes for us."""
    access = settings.GITHUB_APP_ID if github_access.is_app() else settings.GITHUB_TOKEN
    key = f"github:identity:{hashlib.sha256(access.encode()).hexdigest()[:16]}"
    identity = cache.get(key)
    if identity is None:
        path = "/user"
        if github_access.is_app():
            try:
                path = f"/users/{quote(github_access.own_login())}"
            except SignInFailed:
                raise CheckFailed from None
        data = _check(path, repo)
        identity = data.get("id") if isinstance(data, dict) else None
        if not isinstance(identity, int):
            raise CheckFailed
        cache.set(key, identity, IDENTITY_CACHE_SECONDS)
    return identity


def _last_line(body):
    lines = str(body or "").rstrip().splitlines()
    return lines[-1].strip() if lines else ""


def _ours(path, repo, last_line, since, **params):
    """Every text of ours that ends with this line, page by page."""
    ours = our_identity(repo)
    for page in range(1, MAX_PAGES + 1):
        items = _check(
            path,
            repo,
            per_page=PER_PAGE,
            page=page,
            since=since.strftime("%Y-%m-%dT%H:%M:%SZ"),
            **params,
        )
        if not isinstance(items, list):
            raise CheckFailed
        for item in items:
            if not isinstance(item, dict):
                raise CheckFailed
            author = item.get("user") or {}
            if author.get("id") == ours and _last_line(item.get("body")) == last_line:
                yield item
        if len(items) < PER_PAGE:
            return
    # More was written than we can look through.
    raise CheckFailed


def our_issues(repo, last_line, since):
    """The issues earlier attempts created, the newest first. There are certainly
    no others, unless this raises CheckFailed."""
    path = f"/repos/{repo}/issues"
    order = {"state": "all", "sort": "created", "direction": "desc"}
    for item in _ours(path, repo, last_line, since, **order):
        try:
            yield {"url": str(item["html_url"]), "number": int(item["number"])}
        except (KeyError, TypeError, ValueError):
            raise CheckFailed from None


def our_comments(repo, number, last_line, since):
    path = f"/repos/{repo}/issues/{number}/comments"
    for item in _ours(path, repo, last_line, since):
        if not item.get("html_url"):
            raise CheckFailed
        yield {"url": str(item["html_url"]), "number": number}
