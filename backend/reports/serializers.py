"""The public API as described in `openapi.json`.

Requests are read by `contract.py`, which knows which code each problem gets.
These classes describe the same rules for people and generators.
"""

from drf_spectacular.utils import extend_schema_field
from rest_framework import serializers

from applications.models import ReportKind

from . import limits
from .errors import Code
from .models import Picture


class PageSerializer(serializers.Serializer):
    url = serializers.CharField(
        help_text="Private. The http(s) address without query, fragment, user name "
        "and password. The service removes them again and does not store them.",
        max_length=limits.MAX_URL_LENGTH,
    )
    route = serializers.CharField(
        required=False,
        max_length=limits.MAX_ROUTE_LENGTH,
        help_text="Template such as `/quiz/[quizId]`. Published only when it is "
        "registered for the application; a wrong one never refuses the report.",
    )
    title = serializers.CharField(
        required=False,
        max_length=limits.MAX_PAGE_TITLE_LENGTH,
        help_text="Private. Longer titles are cut.",
    )


class PictureInputSerializer(serializers.Serializer):
    part = serializers.CharField(
        max_length=64, help_text="Name of the multipart file part."
    )
    origin = serializers.ChoiceField(
        Picture.Origin.choices,
        help_text="`page`: made by the widget. `file`: chosen by the person.",
    )
    hidden = serializers.IntegerField(
        required=False, default=0, min_value=0, help_text="How many places are covered."
    )


class SpotSerializer(serializers.Serializer):
    what = serializers.CharField(
        required=False,
        max_length=limits.MAX_SPOT_TEXT,
        help_text="Kind of element and its visible name.",
    )
    under = serializers.CharField(
        required=False, max_length=limits.MAX_SPOT_TEXT, help_text="Nearest heading."
    )
    hook = serializers.CharField(
        required=False,
        max_length=limits.MAX_SPOT_HOOK,
        help_text="The developer's own test or feedback name for the element.",
    )
    picture = serializers.CharField(
        required=False, allow_null=True, help_text="`part` of the picture showing it."
    )


class PersonSerializer(serializers.Serializer):
    id = serializers.CharField(required=False, max_length=200)
    name = serializers.CharField(required=False, max_length=200)
    email = serializers.CharField(required=False, max_length=254)


class WindowSerializer(serializers.Serializer):
    width = serializers.IntegerField(min_value=0)
    height = serializers.IntegerField(min_value=0)


class DetailErrorSerializer(serializers.Serializer):
    time = serializers.CharField(required=False, help_text="ISO 8601.")
    message = serializers.CharField(max_length=limits.MAX_ERROR_MESSAGE)
    place = serializers.CharField(
        required=False,
        max_length=limits.MAX_VALUE_TEXT,
        help_text="Place in the code, e.g. `quiz.js:120:8`.",
    )


class DetailsSerializer(serializers.Serializer):
    browser = serializers.CharField(
        required=False, max_length=60, help_text="Family and major version."
    )
    system = serializers.CharField(
        required=False, max_length=60, help_text="Family and major version."
    )
    language = serializers.CharField(required=False, max_length=16)
    window = WindowSerializer(required=False)
    pixel_density = serializers.FloatField(required=False)
    online = serializers.BooleanField(required=False)
    errors = DetailErrorSerializer(many=True, required=False)
    errors_dropped = serializers.IntegerField(
        required=False, min_value=0, help_text="How many older errors were left out."
    )
    values = serializers.DictField(
        required=False,
        help_text=f"At most {limits.MAX_DETAIL_VALUES} named values from the host, "
        "each a number, a boolean, or text up to "
        f"{limits.MAX_VALUE_TEXT} characters. Nested data is dropped.",
    )
    values_missing = serializers.BooleanField(
        required=False, help_text="True when the host's function failed."
    )


@extend_schema_field(
    {
        "oneOf": [
            {"type": "string", "format": "uuid"},
            {
                "type": "array",
                "items": {"type": "string", "format": "uuid"},
                "maxItems": limits.MAX_REPLACED,
            },
        ]
    }
)
class ReplacesField(serializers.JSONField):
    pass


class ReportInputSerializer(serializers.Serializer):
    id = serializers.UUIDField(
        help_text="Made by the widget. The same id again, with the same "
        "`correction_key`, stores nothing new and gets the same answer."
    )
    replaces = ReplacesField(
        required=False,
        help_text="Earlier versions of this report whose sending was stopped: one "
        f"`id` or a list of at most {limits.MAX_REPLACED}, newest first. Needs "
        "`correction_key`. See `replaced` in the answer. A wrong id is no error.",
    )
    correction_key = serializers.RegexField(
        r"^[A-Za-z0-9_-]{43}$",
        required=False,
        help_text="A secret of 32 random bytes in base64url, the same in every version "
        "of one report. An earlier version is replaced only when it was sent with the "
        "same key. The service keeps only its hash. Do not log it.",
    )
    kind = serializers.ChoiceField(ReportKind.choices)
    message = serializers.CharField(
        max_length=limits.MAX_MESSAGE_LENGTH,
        help_text="Plain text, counted in Unicode characters after trimming.",
    )
    language = serializers.CharField(required=False, max_length=16)
    release = serializers.CharField(
        required=False,
        max_length=limits.MAX_RELEASE_LENGTH,
        help_text="Letters, digits and `. _ + -`. Anything else is dropped.",
    )
    page = PageSerializer()
    pictures = PictureInputSerializer(
        many=True, required=False, help_text="In the order shown to the person."
    )
    spots = SpotSerializer(many=True, required=False, help_text="Private.")
    person = PersonSerializer(
        required=False, help_text="Private. Only when the person switched it on."
    )
    details = DetailsSerializer(
        required=False,
        help_text="Private. Only when the person switched it on. At most 16 KB; the "
        "oldest errors are dropped first. Anything not listed is not stored.",
    )
    trap = serializers.CharField(
        required=False,
        allow_blank=True,
        help_text="Hidden field. When filled, the answer looks like success and "
        "nothing is stored.",
    )


class ReportFormSerializer(serializers.Serializer):
    report = ReportInputSerializer(
        help_text=f"JSON, at most {limits.MAX_REPORT_JSON_BYTES} bytes."
    )


class ReportAnswerSerializer(serializers.Serializer):
    number = serializers.CharField(help_text="For example `SF-7K3QM2XA9D`. Public.")
    state = serializers.ChoiceField(
        ["received", "publishing"],
        help_text="`received`: a moderator looks first. `publishing`: accepted for "
        "direct publishing and waiting in the queue.",
    )
    public_url = serializers.URLField(
        allow_null=True, help_text="Set when a repeat finds the report published."
    )
    receipt = serializers.CharField(
        allow_null=True,
        help_text="A secret for the link `/r#<receipt>` of this service, where the "
        "person sees the state and can withdraw the report. Only in the first "
        "answer; null in a repeat. Do not store or log it.",
    )
    earlier_version_kept = serializers.BooleanField(
        help_text="True only in a repeat whose text, kind, pictures, pointed places or "
        "personal data differ from the stored report. The earlier version stays, and "
        "this one was not saved.",
    )
    replaced = serializers.BooleanField(
        required=False,
        help_text="Only when `replaces` was sent. True: no earlier version stays. What "
        "was stored is deleted with its files, and what arrives within 30 days is "
        "dropped. False: a moderator already acted on an earlier version, or it was "
        "published, so it stays. An unknown id, a wrong key and another application's "
        "report make no difference.",
    )
    earlier_receipt = serializers.CharField(
        required=False,
        allow_null=True,
        help_text="Only when `replaced` is false: a new `receipt` for the newest "
        "earlier version that stays. Its previous one stops working. Null in a "
        "repeat. Do not store or log it.",
    )


class LimitsSerializer(serializers.Serializer):
    message_length = serializers.IntegerField()
    pictures = serializers.IntegerField(help_text="Pictures in one report.")
    picture_bytes = serializers.IntegerField(help_text="Bytes of one picture.")
    pictures_bytes = serializers.IntegerField(help_text="Bytes of all pictures.")
    picture_pixels = serializers.IntegerField(help_text="Width times height.")
    picture_side = serializers.IntegerField(help_text="Longer side, in pixels.")
    spots = serializers.IntegerField()


class PreviewModeSerializer(serializers.Serializer):
    number = serializers.IntegerField(help_text="Pull request number.")
    publishes = serializers.ChoiceField(
        ["directly", "after_review"],
        help_text="`directly`: as a comment, without a moderator. A report with a "
        "picture, a web or email address, or 5 digits in a row still waits for one. "
        "`after_review` also when the pull request is closed.",
    )


class ConfigSerializer(serializers.Serializer):
    name = serializers.CharField()
    kinds = serializers.ListField(
        child=serializers.ChoiceField(ReportKind.choices), min_length=1
    )
    limits = LimitsSerializer()
    preview = PreviewModeSerializer(allow_null=True)


class PreviewSerializer(serializers.Serializer):
    number = serializers.IntegerField()
    title = serializers.CharField()
    url = serializers.URLField()
    open = serializers.BooleanField()


class ErrorSerializer(serializers.Serializer):
    code = serializers.ChoiceField(Code.choices)
    detail = serializers.CharField(
        help_text="For developers, in English. Do not show it to people."
    )
    picture = serializers.CharField(
        allow_null=True, help_text="`part` of the picture that is to blame."
    )
    retry_after = serializers.IntegerField(
        allow_null=True, help_text="Seconds; equals the `Retry-After` header."
    )
