import secrets
import uuid
from typing import ClassVar
from urllib.parse import urlsplit

from django.conf import settings
from django.core.files.storage import storages
from django.db import models, transaction
from django.db.models.signals import post_delete
from django.dispatch import receiver
from django.utils import timezone
from simple_history.models import HistoricalRecords

from applications import routes
from applications.models import Application, ReportKind

from .numbers import new_number
from .storage import discard


def private_storage():
    """Report files never get a public URL; swap the backend through STORAGES."""
    return storages["private"]


# Never copied to the change history, so deleting them from the report is enough.
PRIVATE_FIELDS = (
    "message",
    "page_url",
    "page_title",
    "route",
    "language",
    "reporter",
    "details",
    "user_agent",
    "ip_hash",
)
# A moderator's version may still hold what they were going to remove. What was
# published is in the copy.
DRAFT_FIELDS = ("public_title", "public_body")


class Report(models.Model):
    """One submission. What may become public is decided in rendering.py."""

    Kind = ReportKind

    class Status(models.TextChoices):
        NEW = "new", "Nowe"
        ACCEPTED = "accepted", "Przyjęte"
        PUBLISHING = "publishing", "W trakcie publikacji"
        PUBLISHED = "published", "Opublikowane"
        RESOLVED = "resolved", "Rozwiązane"
        REJECTED = "rejected", "Odrzucone"
        SPAM = "spam", "Spam"
        DUPLICATE = "duplicate", "Duplikat"
        # The text is gone here and not yet on GitHub, see withdrawal.py.
        WITHDRAWN = "withdrawn", "Wycofane"

    class Environment(models.TextChoices):
        PRODUCTION = "production", "Produkcja"
        PREVIEW = "preview", "Podgląd pull requesta"
        DEVELOPMENT = "development", "Komputer programisty"

    class SetAside(models.TextChoices):
        ADDRESS = "address", "Bardzo dużo zgłoszeń z jednej sieci"
        APPLICATION = "application", "Bardzo dużo zgłoszeń do aplikacji"
        LINKS = "links", "Dużo linków w tekście"

    class RouteState(models.TextChoices):
        MISSING = "missing", "Strona nie podała szablonu adresu"
        INVALID = "invalid", "Szablon jest niepoprawny lub nie pasuje do adresu"
        UNREGISTERED = "unregistered", "Szablonu nie ma na liście aplikacji"
        REGISTERED = "registered", "Szablon jest na liście aplikacji"

    # Made from the id it was sent with, so a repeat is recognised. See replacing.py.
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    number = models.CharField(
        "numer", max_length=16, unique=True, default=new_number, editable=False
    )
    application = models.ForeignKey(
        Application,
        verbose_name="aplikacja",
        on_delete=models.CASCADE,
        related_name="reports",
    )
    kind = models.CharField(
        "rodzaj", max_length=16, choices=Kind.choices, default=Kind.BUG
    )

    # --- the text: the reporter's, and a moderator's version for GitHub -----
    message = models.TextField(blank=True)
    public_title = models.CharField(max_length=200, blank=True)
    public_body = models.TextField(blank=True)

    # --- context that may be published ---------------------------------------
    release = models.CharField(max_length=64, blank=True)
    environment = models.CharField(
        "skąd",
        max_length=16,
        choices=Environment.choices,
        default=Environment.PRODUCTION,
    )
    pull_request = models.PositiveIntegerField(null=True, blank=True)
    browser = models.CharField(max_length=32, blank=True)
    os = models.CharField(max_length=32, blank=True)

    # --- private (never published) -------------------------------------------
    page_url = models.CharField(max_length=2048, blank=True)
    page_title = models.CharField(max_length=300, blank=True)
    # As the website sent it. It can be a real path, so it is private until it
    # is found on the application's list.
    route = models.CharField(max_length=2048, blank=True)
    language = models.CharField(max_length=16, blank=True)
    reporter = models.JSONField(default=dict, blank=True)
    details = models.JSONField(default=dict, blank=True)
    user_agent = models.CharField(max_length=512, blank=True)
    ip_hash = models.CharField(max_length=64, blank=True)

    # Whoever knows the secret may withdraw the report. See receipts.py.
    receipt_hash = models.CharField(max_length=64, blank=True, db_index=True)
    # An earlier version was already handled when this one came.
    earlier_stayed = models.BooleanField(default=False, editable=False)

    # --- workflow --------------------------------------------------------------
    status = models.CharField(
        "status",
        max_length=16,
        choices=Status.choices,
        default=Status.NEW,
        db_index=True,
    )
    # Unusual reports wait apart from the others. They are never refused, and
    # the reporter is not told.
    set_aside = models.CharField(
        max_length=16, choices=SetAside.choices, blank=True, db_index=True
    )
    status_changed_at = models.DateTimeField(null=True, blank=True)
    moderated_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="moderated_reports",
    )
    published_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="published_reports",
    )
    published_at = models.DateTimeField(null=True, blank=True)
    github_url = models.URLField(max_length=500, blank=True)
    github_number = models.PositiveIntegerField(null=True, blank=True)
    # Where our text may still be after somebody gave up publishing it, see
    # publishing.give_up: {"repo", "pull_request", "since"}.
    maybe_left = models.JSONField(default=list, blank=True, editable=False)
    # The time of the last change on GitHub we know about, see webhook.py.
    github_changed_at = models.DateTimeField(null=True, blank=True)
    discord_message_id = models.CharField(max_length=32, blank=True)
    duplicate_of = models.ForeignKey(
        "self",
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="duplicates",
    )
    # When the private data was deleted, see retention.py.
    purged_at = models.DateTimeField(null=True, blank=True, db_index=True)
    created_at = models.DateTimeField("data", auto_now_add=True, db_index=True)
    updated_at = models.DateTimeField(auto_now=True)

    history = HistoricalRecords(
        excluded_fields=[*PRIVATE_FIELDS, *DRAFT_FIELDS, "receipt_hash"],
        cascade_delete_history=True,
    )

    class Meta:
        ordering: ClassVar[list[str]] = ["-created_at"]
        verbose_name = "zgłoszenie"
        verbose_name_plural = "zgłoszenia"
        indexes: ClassVar[list] = [
            models.Index(fields=["application", "status", "-created_at"]),
            models.Index(fields=["ip_hash", "created_at"]),
        ]

    def __str__(self):
        # Also what the admin log stores, so it must not contain anybody's text.
        return self.number

    @property
    def is_public(self):
        return self.status in (self.Status.PUBLISHED, self.Status.RESOLVED)

    @property
    def is_pull_request_comment(self):
        """A report from a preview build is published as a comment on its PR."""
        return self.environment == self.Environment.PREVIEW and bool(self.pull_request)

    @property
    def raw_path(self):
        """Private: whoever has the path of an unlisted page can open it."""
        return urlsplit(self.page_url).path if self.page_url else ""

    @property
    def route_state(self):
        if not self.route:
            return self.RouteState.MISSING
        if not routes.is_valid(self.route) or not routes.fits(
            self.route, self.raw_path
        ):
            return self.RouteState.INVALID
        if self.route not in self.application.page_routes:
            return self.RouteState.UNREGISTERED
        return self.RouteState.REGISTERED

    @property
    def public_route(self):
        """The template to publish, or "" when the page stays private."""
        registered = self.route_state == self.RouteState.REGISTERED
        return self.route if registered else ""


def picture_path(picture, filename):
    return f"pictures/{uuid.uuid4().hex}.{picture.extension}"


def new_public_token():
    return secrets.token_hex(24)


class Picture(models.Model):
    """A file made from the pixels of an uploaded picture."""

    class Origin(models.TextChoices):
        PAGE = "page", "Zrzut strony"
        FILE = "file", "Plik wybrany przez osobę"

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    report = models.ForeignKey(
        Report, on_delete=models.CASCADE, related_name="pictures"
    )
    position = models.PositiveSmallIntegerField()
    origin = models.CharField(max_length=8, choices=Origin.choices)
    hidden = models.PositiveIntegerField(default=0)
    file = models.FileField(
        storage=private_storage, upload_to=picture_path, max_length=120
    )
    mime = models.CharField(max_length=16)
    extension = models.CharField(max_length=4)
    width = models.PositiveIntegerField()
    height = models.PositiveIntegerField()
    size = models.PositiveIntegerField()

    # Chosen by a moderator for the public text.
    ticked = models.BooleanField(default=False)
    # The public address works only while this is set, whatever the token.
    published = models.BooleanField(default=False)
    public_token = models.CharField(
        max_length=64, unique=True, default=new_public_token, editable=False
    )

    class Meta:
        ordering: ClassVar[list[str]] = ["position"]
        constraints: ClassVar[list] = [
            models.UniqueConstraint(
                fields=["report", "position"], name="picture_position"
            )
        ]

    def __str__(self):
        return f"{self.report_id}/{self.position}"

    @property
    def public_url(self):
        return f"{settings.PUBLIC_BASE_URL}/p/{self.public_token}.{self.extension}"


@receiver(post_delete, sender=Picture)
def delete_picture_file(sender, instance, **kwargs):
    storage, name = instance.file.storage, instance.file.name
    if name:
        transaction.on_commit(lambda: discard(storage, name))


class Spot(models.Model):
    """A place the person pointed at, in words. Private."""

    report = models.ForeignKey(Report, on_delete=models.CASCADE, related_name="spots")
    position = models.PositiveSmallIntegerField()
    what = models.CharField(max_length=200, blank=True)
    under = models.CharField(max_length=200, blank=True)
    hook = models.CharField(max_length=100, blank=True)
    picture = models.ForeignKey(
        Picture, null=True, blank=True, on_delete=models.SET_NULL, related_name="spots"
    )

    class Meta:
        ordering: ClassVar[list[str]] = ["position"]

    def __str__(self):
        return f"{self.report_id}/{self.position}"


class PublishedCopy(models.Model):
    """Exactly what GitHub was sent. Saved before sending, never rendered again."""

    report = models.OneToOneField(
        Report, on_delete=models.CASCADE, related_name="published_copy"
    )
    repo = models.CharField(max_length=140)
    pull_request = models.PositiveIntegerField(null=True, blank=True)
    # Empty for a comment, which has no title.
    title = models.CharField(max_length=256, blank=True)
    body = models.TextField()
    labels = models.JSONField(default=list, blank=True)
    # Positions of the pictures that were included, in order.
    pictures = models.JSONField(default=list, blank=True)
    # Where the report goes back to when GitHub refuses, and who asked.
    previous_status = models.CharField(max_length=16)
    # Published without a moderator, see direct.py.
    direct = models.BooleanField(default=False)
    requested_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="+",
    )
    # Set just before a request that creates something. From then on GitHub may
    # have saved the text, whether or not it answered.
    maybe_sent = models.BooleanField(default=False)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        verbose_name_plural = "published copies"

    def __str__(self):
        return f"{self.report_id}"

    @property
    def since(self):
        return self.created_at


class Delivery(models.Model):
    """One message to GitHub or Discord, waiting, sent or stuck."""

    class Kind(models.TextChoices):
        PUBLISH = "publish", "Publikacja na GitHubie"
        DISCORD = "discord", "Wiadomość na Discordzie"
        WITHDRAW = "withdraw", "Usunięcie z GitHuba"

    class State(models.TextChoices):
        QUEUED = "queued", "Czeka"
        RUNNING = "running", "W trakcie"
        DONE = "done", "Wysłane"
        FAILED = "failed", "Nie wysłano"
        NEEDS_LOOK = "needs_look", "Wymaga sprawdzenia"

    report = models.ForeignKey(
        Report, on_delete=models.CASCADE, related_name="deliveries"
    )
    kind = models.CharField(max_length=16, choices=Kind.choices)
    state = models.CharField(max_length=16, choices=State.choices, default=State.QUEUED)
    attempts = models.PositiveSmallIntegerField(default=0)
    run_after = models.DateTimeField(default=timezone.now)
    # Whoever knows the lease owns the job until the time runs out.
    lease = models.UUIDField(null=True, blank=True, editable=False)
    lease_until = models.DateTimeField(null=True, blank=True)
    # Written by us for moderators, never a quote of an answer or of a report.
    last_error = models.CharField(max_length=300, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering: ClassVar[list[str]] = ["-pk"]
        verbose_name_plural = "deliveries"
        indexes: ClassVar[list] = [models.Index(fields=["state", "run_after"])]
        constraints: ClassVar[list] = [
            models.UniqueConstraint(
                fields=["report", "kind"],
                condition=models.Q(state__in=["queued", "running", "needs_look"]),
                name="one_open_delivery_of_a_kind",
            )
        ]

    def __str__(self):
        return f"{self.kind} {self.report_id}"


class AddressSalt(models.Model):
    """The random part of this week's address hashes. Only one row is kept."""

    week = models.DateField(primary_key=True)
    salt = models.CharField(max_length=64)

    def __str__(self):
        return str(self.week)


class ReplacedReport(models.Model):
    """The id of a report whose corrected version we have, see replacing.py."""

    application = models.ForeignKey(Application, on_delete=models.CASCADE)
    old_id = models.UUIDField(unique=True)
    new_id = models.UUIDField()
    created_at = models.DateTimeField(auto_now_add=True, db_index=True)

    def __str__(self):
        return f"{self.old_id}"


class AddressMinute(models.Model):
    """How many requests one address made in one minute. Kept for two hours."""

    ip_hash = models.CharField(max_length=64)
    minute = models.DateTimeField(db_index=True)
    count = models.PositiveIntegerField(default=0)

    class Meta:
        constraints: ClassVar[list] = [
            models.UniqueConstraint(
                fields=["ip_hash", "minute"], name="one_count_per_address_minute"
            )
        ]

    def __str__(self):
        return str(self.minute)
