import re
import uuid
from typing import ClassVar
from urllib.parse import urlsplit

from django.conf import settings
from django.core.exceptions import ValidationError
from django.core.validators import MaxValueValidator, MinValueValidator, RegexValidator
from django.db import models
from django.utils.text import slugify

from . import routes

PREVIEW_PLACEHOLDER = "{pr}"
ANY_ORIGIN = "*"


class ReportKind(models.TextChoices):
    BUG = "bug", "Błąd"
    IDEA = "idea", "Pomysł"
    QUESTION = "question", "Pytanie"


def default_kinds():
    return list(ReportKind.values)


def normalize_origin(value):
    """Return `scheme://host[:port]` in lower case, or None when it is not an origin."""
    if not isinstance(value, str):
        return None
    value = value.strip().lower()
    try:
        parts = urlsplit(value)
        port = parts.port
    except ValueError:
        return None
    if parts.scheme not in ("http", "https") or not parts.hostname:
        return None
    if parts.path not in ("", "/") or parts.query or parts.fragment or parts.username:
        return None
    host = parts.hostname
    if ":" in host:
        host = f"[{host}]"
    return f"{parts.scheme}://{host}" + (f":{port}" if port else "")


class Application(models.Model):
    """A website whose users can send reports."""

    class PrMode(models.TextChoices):
        AUTO = "auto", "Od razu jako komentarz w pull requeście"
        MODERATED = (
            "moderated",
            "Jako komentarz w pull requeście, po decyzji moderatora",
        )
        OFF = "off", "Tak jak z każdej innej strony"

    id = models.UUIDField(
        primary_key=True,
        default=uuid.uuid4,
        editable=False,
        verbose_name="klucz aplikacji",
        help_text="Publiczny klucz, który wysyła widżet.",
    )
    name = models.CharField("nazwa", max_length=255, unique=True)
    code = models.SlugField(
        "kod",
        max_length=64,
        unique=True,
        help_text="Krótki identyfikator, np. testownik. Powstaje z nazwy.",
    )
    is_active = models.BooleanField(
        "przyjmuje zgłoszenia",
        default=True,
        help_text="Wyłącz, aby od razu przestać przyjmować zgłoszenia.",
    )
    accepts_kinds = models.JSONField(
        "rodzaje zgłoszeń",
        default=default_kinds,
        help_text="Tylko te rodzaje zobaczy osoba zgłaszająca.",
    )

    allowed_origins = models.JSONField(
        "adresy aplikacji",
        default=list,
        blank=True,
        help_text="Strony, które mogą wysyłać zgłoszenia, np. "
        "https://testownik.solvro.pl. Znak * dopuszcza każdą stronę.",
    )
    preview_origin_pattern = models.CharField(
        "adres podglądów",
        max_length=255,
        blank=True,
        help_text="Adres wdrożeń pull requestów, z {pr} w miejscu numeru, np. "
        "https://testownik-pr-{pr}.solvro.pl.",
    )
    pr_mode = models.CharField(
        "zgłoszenia z podglądów",
        max_length=16,
        choices=PrMode.choices,
        default=PrMode.MODERATED,
        help_text="Od razu trafiają tylko zgłoszenia bez obrazów, adresów, e-maili "
        "i długich numerów, i tylko do otwartego pull requesta. Pozostałe czekają "
        "na moderatora.",
    )
    page_routes = models.JSONField(
        "szablony stron",
        default=list,
        blank=True,
        help_text="Adresy stron, które wolno pokazać na GitHubie, np. "
        "/quiz/[quizId]. Pozostałych nie będzie w publicznym tekście.",
    )

    github_repo = models.CharField(
        "repozytorium GitHub",
        max_length=140,
        blank=True,
        validators=[
            RegexValidator(
                r"^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$",
                "Wpisz repozytorium jako właściciel/nazwa, bez adresu strony.",
            )
        ],
        help_text="Właściciel/nazwa, np. Solvro/web-testownik.",
    )
    github_labels = models.JSONField(
        "etykiety na GitHubie",
        default=list,
        blank=True,
        help_text="Dodawane do każdego zgłoszenia na GitHubie.",
    )
    discord_channel_id = models.CharField(
        "kanał na Discordzie",
        max_length=32,
        blank=True,
        validators=[
            RegexValidator(r"^[0-9]{5,32}$", "Wpisz numer kanału, same cyfry.")
        ],
        help_text="Numer kanału na powiadomienia dla moderatorów. W Discordzie: "
        "tryb dewelopera, potem „Kopiuj ID kanału”.",
    )
    moderators = models.ManyToManyField(
        settings.AUTH_USER_MODEL,
        blank=True,
        related_name="moderated_applications",
        verbose_name="moderatorzy",
        help_text="Widzą zgłoszenia tej aplikacji i decydują o nich.",
    )
    retention_days = models.PositiveIntegerField(
        "czas przechowywania danych (dni)",
        default=90,
        validators=[MinValueValidator(1), MaxValueValidator(365)],
        help_text="Po tylu dniach usługa usuwa treść, obrazy, dane osoby i dane "
        "techniczne. Zostaje to, co jest na GitHubie.",
    )

    created_at = models.DateTimeField("dodano", auto_now_add=True)
    updated_at = models.DateTimeField("zmieniono", auto_now=True)

    class Meta:
        ordering: ClassVar[list[str]] = ["name"]
        verbose_name = "aplikacja"
        verbose_name_plural = "aplikacje"

    def __str__(self):
        return self.name

    def save(self, *args, **kwargs):
        if not self.code:
            self.code = slugify(self.name)
        super().save(*args, **kwargs)

    def clean(self):
        errors = {}

        origins = self.allowed_origins
        if not isinstance(origins, list):
            errors["allowed_origins"] = "Wpisz listę adresów."
        else:
            cleaned = []
            for origin in origins:
                normalized = (
                    ANY_ORIGIN if origin == ANY_ORIGIN else normalize_origin(origin)
                )
                if normalized is None:
                    errors["allowed_origins"] = (
                        f"„{origin}” nie jest adresem aplikacji. Wpisz sam początek, "
                        "np. https://testownik.solvro.pl, bez dalszej ścieżki."
                    )
                    break
                if normalized not in cleaned:
                    cleaned.append(normalized)
            else:
                self.allowed_origins = cleaned

        pattern = (self.preview_origin_pattern or "").strip().lower()
        if pattern:
            sample = pattern.replace(PREVIEW_PLACEHOLDER, "1")
            if (
                pattern.count(PREVIEW_PLACEHOLDER) != 1
                or normalize_origin(sample) is None
            ):
                errors["preview_origin_pattern"] = (
                    "Wpisz adres z dokładnie jednym {pr}, np. "
                    "https://testownik-pr-{pr}.solvro.pl."
                )
            else:
                pattern = pattern.rstrip("/")
        self.preview_origin_pattern = pattern

        kinds = self.accepts_kinds
        if not isinstance(kinds, list) or any(
            k not in ReportKind.values for k in kinds
        ):
            errors["accepts_kinds"] = "Wybierz z listy."
        elif not kinds:
            errors["accepts_kinds"] = "Wybierz co najmniej jeden rodzaj."

        templates = self.page_routes
        if not isinstance(templates, list):
            errors["page_routes"] = "Wpisz listę szablonów."
        else:
            wrong = [
                f"„{template}” {reason}."
                for template in templates
                if (reason := routes.problem(template))
            ]
            if wrong:
                errors["page_routes"] = wrong
            else:
                self.page_routes = list(dict.fromkeys(templates))

        labels = self.github_labels
        if not isinstance(labels, list) or any(
            not isinstance(label, str) or not label.strip() or len(label) > 50
            for label in labels
        ):
            errors["github_labels"] = "Etykieta może mieć najwyżej 50 znaków."

        if errors:
            raise ValidationError(errors)

    # --- origin rules -------------------------------------------------------

    def preview_pull_request(self, origin):
        """The pull request number when `origin` is one of this app's previews."""
        normalized = normalize_origin(origin)
        if not normalized or not self.preview_origin_pattern:
            return None
        pattern = re.escape(self.preview_origin_pattern).replace(
            re.escape(PREVIEW_PLACEHOLDER), "(?P<pr>[1-9][0-9]{0,8})"
        )
        match = re.fullmatch(pattern, normalized)
        return int(match["pr"]) if match else None

    def allows_origin(self, origin):
        """Whether a request with this `Origin` header (None when absent) may submit."""
        if ANY_ORIGIN in self.allowed_origins:
            return True
        normalized = normalize_origin(origin)
        if not normalized:
            return False
        return (
            normalized in self.allowed_origins
            or self.preview_pull_request(normalized) is not None
        )

    def shows_previews(self, origin):
        """The pull request a preview belongs to, unless previews are off."""
        if self.pr_mode == self.PrMode.OFF:
            return None
        return self.preview_pull_request(origin)

    def is_moderated_by(self, user):
        if not user.is_active:
            return False
        return user.is_superuser or self.moderators.filter(pk=user.pk).exists()
