import uuid

from django.conf import settings
from django.contrib.admin.views.decorators import staff_member_required
from django.db import transaction
from django.http import FileResponse, Http404
from django.views.decorators.http import require_safe
from drf_spectacular.types import OpenApiTypes
from drf_spectacular.utils import (
    OpenApiExample,
    OpenApiParameter,
    OpenApiRequest,
    OpenApiResponse,
    extend_schema,
)
from rest_framework.response import Response
from rest_framework.views import APIView

from applications.models import Application

from . import (
    contract,
    deliveries,
    direct,
    environments,
    github,
    limits,
    network,
    pictures,
    publishing,
    receipts,
    repeats,
    replacing,
    uploads,
)
from .errors import DETAIL, STATUS, ApiError, Code
from .models import Picture, Report, Spot
from .numbers import new_number
from .serializers import (
    ConfigSerializer,
    ErrorSerializer,
    PreviewSerializer,
    ReportAnswerSerializer,
    ReportFormSerializer,
)
from .storage import discard
from .useragent import browser_family, os_family

APP_KEY = OpenApiParameter(
    "app_key",
    OpenApiTypes.UUID,
    OpenApiParameter.PATH,
    description="The application's public key.",
)


def _refusals(*codes):
    """Refusals grouped by status, with their codes in the description."""
    grouped = {}
    for code in codes:
        grouped.setdefault(STATUS[code], []).append(code)
    return {
        status: OpenApiResponse(
            ErrorSerializer,
            description="\n".join(f"- `{c.value}`: {DETAIL[c]}" for c in group),
        )
        for status, group in sorted(grouped.items())
    }


COMMON = (
    Code.INVALID_REQUEST,
    Code.ORIGIN_NOT_ALLOWED,
    Code.APP_PAUSED,
    Code.APP_UNKNOWN,
    Code.RATE_LIMITED,
    Code.BUSY,
    Code.SERVER_ERROR,
)


class ApplicationView(APIView):
    """Recognises the application by its key and the `Origin` header."""

    authentication_classes = ()
    permission_classes = ()
    # No description on OPTIONS: openapi.json is the only one.
    metadata_class = None

    def check_permissions(self, request):
        # Runs before the throttles, so requests for unknown applications or
        # from other websites do not use up anybody's allowance.
        super().check_permissions(request)
        try:
            key = uuid.UUID(str(self.kwargs["app_key"]))
        except ValueError:
            raise ApiError(Code.APP_UNKNOWN) from None
        application = Application.objects.filter(pk=key).first()
        if application is None:
            raise ApiError(Code.APP_UNKNOWN)
        origin = request.headers.get("Origin")
        if not application.allows_origin(origin):
            raise ApiError(Code.ORIGIN_NOT_ALLOWED)
        if not application.is_active:
            raise ApiError(Code.APP_PAUSED)
        self.application = application
        self.origin = origin
        self.preview_number = application.shows_previews(origin)

    def finalize_response(self, request, response, *args, **kwargs):
        response = super().finalize_response(request, response, *args, **kwargs)
        if not response.has_header("Cache-Control"):
            response["Cache-Control"] = "no-store"
        return response


def _about_earlier(identity, stays, receipt=None):
    """Only in the answer to a report that names earlier versions."""
    if not identity.corrects:
        return {}
    if stays:
        return {"replaced": False, "earlier_receipt": receipt}
    return {"replaced": True}


def _answer(report, receipt=None, *, earlier_version_kept=False):
    published = report.is_public and report.github_url
    copy = getattr(report, "published_copy", None)
    return {
        "number": report.number,
        "state": "publishing" if copy and copy.direct else "received",
        "public_url": report.github_url if published else None,
        "receipt": receipt,
        "earlier_version_kept": earlier_version_kept,
    }


def _nothing_stored():
    """Looks exactly like the answer to a stored report."""
    receipt, _ = receipts.new()
    return {
        "number": new_number(),
        "state": "received",
        "public_url": None,
        "receipt": receipt,
        "earlier_version_kept": False,
    }


class ReportCreateView(ApplicationView):
    def check_throttles(self, request):
        self.ip_hash = network.address_hash(request)
        network.count_request(self.ip_hash)

    @extend_schema(
        operation_id="send_report",
        summary="Send a report",
        description=(
            "Stores a report privately. Nothing is public until a moderator "
            "approves it, unless `state` is `publishing`: then its text becomes a "
            "comment in the pull request of the preview.\n\n"
            "Send the same request again after a timeout, with its `id` and "
            "`correction_key`: the report is stored once "
            "and the answer describes the first version, with status 200. If the "
            "person changed something in between, `earlier_version_kept` is true.\n\n"
            "Send a corrected report under a new `id`, with the earlier ones in "
            "`replaces` and the same `correction_key`. The earlier versions are then "
            "deleted, or dropped when they arrive later."
        ),
        parameters=[APP_KEY],
        request={
            "multipart/form-data": OpenApiRequest(
                ReportFormSerializer,
                encoding={"report": {"contentType": "application/json"}},
            )
        },
        responses={
            201: OpenApiResponse(
                ReportAnswerSerializer,
                description="Stored.",
                examples=[
                    OpenApiExample(
                        "Received",
                        {
                            "number": "SF-7K3QM2XA9D",
                            "state": "received",
                            "public_url": None,
                            "receipt": "kq0uWn3Jc1m9yS4tQe7xZb2LrVf6HdPaGi8oTsEwNzM",
                            "earlier_version_kept": False,
                        },
                    )
                ],
            ),
            200: OpenApiResponse(
                ReportAnswerSerializer,
                description="A report with this id was already stored.",
            ),
            **_refusals(
                *COMMON,
                Code.MESSAGE_EMPTY,
                Code.MESSAGE_TOO_LONG,
                Code.TOO_MANY_PICTURES,
                Code.PICTURE_INVALID,
                Code.PICTURE_TOO_LARGE,
                Code.REPORT_TOO_LARGE,
                Code.KIND_NOT_ACCEPTED,
            ),
        },
    )
    def post(self, request, app_key):
        raw, parts = uploads.read_parts(request._request)
        payload = contract.read_json(raw)
        sent_id = contract.read_id(payload)
        identity = replacing.read(self.application, sent_id, payload)

        if contract.is_trapped(payload):
            answer = _nothing_stored() | _about_earlier(identity, stays=False)
            return Response(answer, status=201)

        if note := replacing.late_note(identity):
            return self._late(note, identity)

        if existing := Report.objects.filter(pk=identity.pk).first():
            return self._repeat(
                existing,
                payload,
                identity,
                lambda wanted: self._clean_pictures(wanted, parts),
            )

        data = contract.read_report(payload, self.application.accepts_kinds)
        cleaned = self._clean_pictures(data.pictures, parts)
        try:
            report, receipt, earlier_receipt = self._store(
                request, identity, data, cleaned
            )
        except replacing.TooLate as late:
            return self._late(late.note, identity)
        if receipt is None:
            # Two copies of the same report raced, and the other one won.
            return self._repeat(report, payload, identity, lambda _: cleaned)
        about = _about_earlier(identity, report.earlier_stayed, earlier_receipt)
        return Response(_answer(report, receipt) | about, status=201)

    def _late(self, note, identity):
        """This version was already replaced. The answer describes the newest one."""
        newest = replacing.drop_late(note, identity)
        answer = _answer(newest) if newest else {**_nothing_stored(), "receipt": None}
        stays = replacing.earlier_stays(identity)
        return Response(answer | _about_earlier(identity, stays), status=200)

    def _repeat(self, report, payload, identity, clean):
        kept = repeats.differs(report, payload, clean)
        answer = _answer(report, earlier_version_kept=kept)
        # No new secrets here: they would end the ones the first answer gave.
        stays = replacing.earlier_stays(identity, report)
        return Response(answer | _about_earlier(identity, stays), status=200)

    def _clean_pictures(self, wanted, parts):
        """Every picture is checked before anything is stored."""
        total, uploaded = 0, []
        for picture in wanted:
            sent = parts.get(picture.part, [])
            if len(sent) != 1:
                raise ApiError(
                    Code.INVALID_REQUEST,
                    "Send exactly one file part for each picture.",
                    picture=picture.part,
                )
            if sent[0].data is None:
                raise ApiError(Code.PICTURE_TOO_LARGE, picture=picture.part)
            total += len(sent[0].data)
            uploaded.append(sent[0])
        if total > limits.MAX_PICTURES_BYTES:
            raise ApiError(Code.REPORT_TOO_LARGE)
        cleaned = []
        for picture, sent in zip(wanted, uploaded, strict=True):
            cleaned.append(pictures.clean(sent.data, picture.part))
            sent.data = b""  # The original is not needed any more.
        return cleaned

    def _store(self, request, identity, data, cleaned):
        """The report, its receipt, and a new receipt for an earlier version that
        stays. All or nothing: rows are rolled back, and files removed. Without a
        receipt it is the one already stored."""
        user_agent = request.headers.get("User-Agent", "")[:512]
        stored = []
        receipt, receipt_hash = receipts.new()
        earlier_receipt = None
        try:
            with transaction.atomic():
                replacing.one_at_a_time(identity)
                if note := replacing.late_note(identity):
                    raise replacing.TooLate(note)
                report = Report(
                    id=identity.pk,
                    application=self.application,
                    kind=data.kind,
                    message=data.message,
                    page_url=data.page_url,
                    route=data.page_route,
                    page_title=data.page_title,
                    language=data.language,
                    release=data.release,
                    environment=environments.environment_of(
                        self.application, self.origin
                    ),
                    pull_request=self.preview_number,
                    browser=browser_family(user_agent),
                    os=os_family(user_agent),
                    reporter=data.person,
                    details=data.details,
                    user_agent=user_agent,
                    ip_hash=self.ip_hash,
                    receipt_hash=receipt_hash,
                    set_aside=network.reason_to_set_aside(
                        self.application, self.ip_hash, data.message
                    ),
                )
                if not repeats.insert_once(report):
                    return Report.objects.get(pk=identity.pk), None, None
                if stay := replacing.replace(
                    self.application, identity.older, identity.pk
                ):
                    earlier_receipt = receipts.renew(stay[0])
                    report.earlier_stayed = True
                    # Not a change that belongs in the history.
                    Report.objects.filter(pk=identity.pk).update(earlier_stayed=True)
                by_part = {}
                for position, (wanted, clean) in enumerate(
                    zip(data.pictures, cleaned, strict=True), start=1
                ):
                    by_part[wanted.part] = pictures.store(
                        report, position, wanted, clean, stored
                    )
                Spot.objects.bulk_create(
                    Spot(
                        report=report,
                        position=position,
                        what=spot.what,
                        under=spot.under,
                        hook=spot.hook,
                        picture=by_part.get(spot.picture),
                    )
                    for position, spot in enumerate(data.spots, start=1)
                )
                if not self._goes_directly(report, bool(cleaned)):
                    deliveries.tell_moderators(report)
        except BaseException:
            for file in stored:
                discard(file.storage, file.name)
            raise
        return report, receipt, earlier_receipt

    def _goes_directly(self, report, has_pictures):
        """Only queues the comment. GitHub is never called while a person waits."""
        if not direct.is_allowed(report, has_pictures=has_pictures):
            return False
        try:
            publishing.begin(report, direct=True)
        except publishing.PublishError:
            return False
        direct.count(report)
        return True


class ConfigView(ApplicationView):
    throttle_classes = (network.LookupThrottle,)

    @extend_schema(
        operation_id="get_config",
        summary="What this application accepts",
        description="Cacheable for 60 seconds. The widget works without it.",
        parameters=[APP_KEY],
        responses={200: ConfigSerializer, **_refusals(*COMMON)},
    )
    def get(self, request, app_key):
        accepted = self.application.accepts_kinds
        preview = None
        if self.preview_number is not None:
            directly = direct.publishes_directly(self.application, self.preview_number)
            preview = {
                "number": self.preview_number,
                "publishes": "directly" if directly else "after_review",
            }
        return Response(
            {
                "name": self.application.name,
                "kinds": [kind for kind in Report.Kind.values if kind in accepted],
                "limits": limits.public_limits(),
                "preview": preview,
            },
            # The answer depends on the website that asks.
            headers={"Cache-Control": "public, max-age=60", "Vary": "Origin"},
        )


class PreviewView(ApplicationView):
    throttle_classes = (network.LookupThrottle,)

    @extend_schema(
        operation_id="get_preview",
        summary="Preview details",
        description="The pull request behind the preview that asks.",
        parameters=[APP_KEY],
        responses={
            200: PreviewSerializer,
            **_refusals(*COMMON, Code.PREVIEW_UNKNOWN, Code.GITHUB_UNAVAILABLE),
        },
    )
    def get(self, request, app_key):
        repo = self.application.github_repo
        if self.preview_number is None or not repo:
            raise ApiError(Code.PREVIEW_UNKNOWN)
        try:
            details = github.pull_request(repo, self.preview_number)
        except github.GitHubUnavailable:
            raise ApiError(Code.GITHUB_UNAVAILABLE, retry_after=60) from None
        if details is None:
            raise ApiError(Code.PREVIEW_UNKNOWN)
        return Response(details)


# --- pictures ------------------------------------------------------------------


def _picture_response(picture, *, cache_control):
    try:
        handle = picture.file.open("rb")
    except (FileNotFoundError, ValueError):
        raise Http404 from None
    response = FileResponse(handle, content_type=picture.mime)
    response["Cache-Control"] = cache_control
    response["X-Content-Type-Options"] = "nosniff"
    response["Content-Security-Policy"] = "default-src 'none'; sandbox"
    response["Content-Disposition"] = "inline"
    return response


@require_safe
@staff_member_required(login_url=settings.LOGIN_URL)
def private_picture(request, pk):
    """For moderators of the report's application, and never cached."""
    picture = (
        Picture.objects.select_related("report__application").filter(pk=pk).first()
    )
    if picture is None or not picture.report.application.is_moderated_by(request.user):
        raise Http404
    response = _picture_response(picture, cache_control="private, no-store")
    response["Cross-Origin-Resource-Policy"] = "same-origin"
    return response


@require_safe
def public_picture(request, token, extension):
    picture = Picture.objects.filter(
        public_token=token, extension=extension, published=True
    ).first()
    if picture is None:
        raise Http404
    return _picture_response(picture, cache_control="public, max-age=3600")
