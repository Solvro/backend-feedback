"""The one shape of every refusal: `{"code", "detail", "picture", "retry_after"}`.

`code` is a promise to the widget and never changes meaning. `detail` is English
text for developers. Nothing from the request, no path and no exception text may
appear in it, because it is also what ends up in other people's logs.
"""

import logging
import math

from django.core.exceptions import PermissionDenied
from django.db import InterfaceError, OperationalError
from django.db.models import TextChoices
from django.http import Http404, JsonResponse
from rest_framework.exceptions import APIException, Throttled
from rest_framework.response import Response

from .logs import where

logger = logging.getLogger(__name__)

BUSY_RETRY_SECONDS = 10


class Code(TextChoices):
    INVALID_REQUEST = "invalid_request"
    MESSAGE_EMPTY = "message_empty"
    MESSAGE_TOO_LONG = "message_too_long"
    TOO_MANY_PICTURES = "too_many_pictures"
    PICTURE_INVALID = "picture_invalid"
    PICTURE_TOO_LARGE = "picture_too_large"
    REPORT_TOO_LARGE = "report_too_large"
    ORIGIN_NOT_ALLOWED = "origin_not_allowed"
    APP_PAUSED = "app_paused"
    KIND_NOT_ACCEPTED = "kind_not_accepted"
    APP_UNKNOWN = "app_unknown"
    PREVIEW_UNKNOWN = "preview_unknown"
    RATE_LIMITED = "rate_limited"
    GITHUB_UNAVAILABLE = "github_unavailable"
    BUSY = "busy"
    SERVER_ERROR = "server_error"


STATUS = {
    Code.INVALID_REQUEST: 400,
    Code.MESSAGE_EMPTY: 400,
    Code.MESSAGE_TOO_LONG: 400,
    Code.TOO_MANY_PICTURES: 400,
    Code.PICTURE_INVALID: 400,
    Code.PICTURE_TOO_LARGE: 413,
    Code.REPORT_TOO_LARGE: 413,
    Code.ORIGIN_NOT_ALLOWED: 403,
    Code.APP_PAUSED: 403,
    Code.KIND_NOT_ACCEPTED: 403,
    Code.APP_UNKNOWN: 404,
    Code.PREVIEW_UNKNOWN: 404,
    Code.RATE_LIMITED: 429,
    Code.GITHUB_UNAVAILABLE: 503,
    Code.BUSY: 503,
    Code.SERVER_ERROR: 500,
}

DETAIL = {
    Code.INVALID_REQUEST: "The request does not have the agreed format.",
    Code.MESSAGE_EMPTY: "`message` is required and may not be blank.",
    Code.MESSAGE_TOO_LONG: "`message` is over the limit.",
    Code.TOO_MANY_PICTURES: "The report has too many pictures.",
    Code.PICTURE_INVALID: "The picture is not a readable PNG or JPEG.",
    Code.PICTURE_TOO_LARGE: "The picture has too many bytes or pixels.",
    Code.REPORT_TOO_LARGE: "The report is too large as a whole.",
    Code.ORIGIN_NOT_ALLOWED: "This origin is not on the application's list.",
    Code.APP_PAUSED: "The application is switched off.",
    Code.KIND_NOT_ACCEPTED: "The application does not accept this kind.",
    Code.APP_UNKNOWN: "Unknown application key.",
    Code.PREVIEW_UNKNOWN: "Not a preview, or no such pull request.",
    Code.RATE_LIMITED: "Too many requests from this address.",
    Code.GITHUB_UNAVAILABLE: "GitHub could not be reached.",
    Code.BUSY: "The service is overloaded or restarting.",
    Code.SERVER_ERROR: "Something went wrong in the service.",
}


class ApiError(APIException):
    """A refusal with a code from the contract."""

    def __init__(self, code, detail=None, *, picture=None, retry_after=None):
        self.code = Code(code)
        self.status_code = STATUS[self.code]
        self.picture = picture
        self.retry_after = retry_after
        super().__init__(detail or DETAIL[self.code], self.code.value)


def error_body(code, detail=None, *, picture=None, retry_after=None):
    code = Code(code)
    return {
        "code": code.value,
        "detail": detail or DETAIL[code],
        "picture": picture,
        "retry_after": retry_after,
    }


def _headers(retry_after):
    headers = {"Cache-Control": "no-store"}
    if retry_after is not None:
        headers["Retry-After"] = str(retry_after)
    return headers


def as_api_error(exc):
    """Turn anything a view can raise into a refusal from the contract."""
    if isinstance(exc, ApiError):
        return exc
    if isinstance(exc, (OperationalError, InterfaceError)):
        # The database is restarting, locked or out of connections.
        log_unexpected(exc, "The database is not available")
        return ApiError(Code.BUSY, retry_after=BUSY_RETRY_SECONDS)
    if isinstance(exc, Throttled):
        return ApiError(Code.RATE_LIMITED, retry_after=math.ceil(exc.wait or 60))
    if isinstance(exc, (Http404, PermissionDenied)):
        return ApiError(Code.INVALID_REQUEST)
    if isinstance(exc, APIException) and exc.status_code < 500:
        # Wrong method, media type and the like: the framework's own refusals.
        return ApiError(Code.INVALID_REQUEST, _framework_detail(exc))
    log_unexpected(exc, "Unexpected error")
    return ApiError(Code.SERVER_ERROR)


def _framework_detail(exc):
    return {
        405: "This method is not supported here.",
        406: "Only application/json answers are available.",
        415: "This content type is not supported here.",
    }.get(exc.status_code)


def log_unexpected(exc, what):
    logger.error("%s: %s", what, where(exc))


def exception_handler(exc, context):
    error = as_api_error(exc)
    return Response(
        error_body(
            error.code,
            str(error.detail),
            picture=error.picture,
            retry_after=error.retry_after,
        ),
        status=error.status_code,
        headers=_headers(error.retry_after),
    )


def json_error(code, *, retry_after=None):
    """The same shape for refusals made outside the API views."""
    return JsonResponse(
        error_body(code, retry_after=retry_after),
        status=STATUS[Code(code)],
        headers=_headers(retry_after),
    )
