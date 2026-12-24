from typing import ClassVar

from django import forms
from django.conf import settings
from django.contrib import admin, messages
from django.utils.html import format_html
from unfold.admin import ModelAdmin
from unfold.widgets import (
    UnfoldAdminCheckboxSelectMultipleWidget,
    UnfoldAdminTextareaWidget,
    UnfoldAdminTextInputWidget,
)

from . import checks
from .models import Application, ReportKind, default_kinds
from .snippets import plain_setup, react_setup


class LinesField(forms.CharField):
    """A list of strings edited as one value per line (or comma separated)."""

    def __init__(self, *args, separator="\n", **kwargs):
        self.separator = separator
        kwargs.setdefault("required", False)
        super().__init__(*args, **kwargs)

    def prepare_value(self, value):
        if isinstance(value, list):
            joiner = ", " if self.separator == "," else "\n"
            return joiner.join(str(v) for v in value)
        return value

    def to_python(self, value):
        text = super().to_python(value) or ""
        parts = text.replace("\r", "").replace(",", "\n").split("\n")
        return [part.strip() for part in parts if part.strip()]

    def has_changed(self, initial, data):
        return (initial or []) != self.to_python(data)


class ApplicationForm(forms.ModelForm):
    allowed_origins = LinesField(
        label="Adresy aplikacji",
        widget=UnfoldAdminTextareaWidget(attrs={"rows": 4}),
        help_text=Application._meta.get_field("allowed_origins").help_text
        + " Jeden w wierszu.",
    )
    github_labels = LinesField(
        separator=",",
        widget=UnfoldAdminTextInputWidget,
        label="Etykiety na GitHubie",
        help_text="Oddzielone przecinkami. Dodawane do każdego zgłoszenia na GitHubie.",
    )
    accepts_kinds = forms.MultipleChoiceField(
        label="Rodzaje zgłoszeń",
        choices=ReportKind.choices,
        initial=default_kinds,
        widget=UnfoldAdminCheckboxSelectMultipleWidget,
        help_text=Application._meta.get_field("accepts_kinds").help_text,
    )

    page_routes = LinesField(
        label="Szablony stron",
        widget=UnfoldAdminTextareaWidget(attrs={"rows": 6}),
        help_text=Application._meta.get_field("page_routes").help_text
        + " Jeden w wierszu.",
    )

    class Meta:
        model = Application
        fields = "__all__"


@admin.register(Application)
class ApplicationAdmin(ModelAdmin):
    form = ApplicationForm
    list_display = (
        "name",
        "code",
        "is_active",
        "github_repo",
        "pr_mode",
        "updated_at",
    )
    list_filter = ("is_active", "pr_mode")
    search_fields = ("name", "code", "github_repo")
    readonly_fields = ("id", "embed_snippet", "created_at", "updated_at")
    prepopulated_fields: ClassVar[dict] = {"code": ("name",)}
    fieldsets = (
        (None, {"fields": ("name", "code", "is_active", "accepts_kinds")}),
        (
            "Skąd przychodzą zgłoszenia",
            {"fields": ("allowed_origins", "preview_origin_pattern", "pr_mode")},
        ),
        (
            "Dokąd trafiają",
            {
                "fields": (
                    "github_repo",
                    "github_labels",
                    "page_routes",
                    "discord_channel_id",
                )
            },
        ),
        ("Moderacja", {"fields": ("moderators", "retention_days")}),
        ("Widżet", {"fields": ("id", "embed_snippet")}),
        ("Daty", {"fields": ("created_at", "updated_at")}),
    )

    def formfield_for_manytomany(self, db_field, request, **kwargs):
        # Plain checkboxes work on a phone and with a screen reader.
        kwargs["widget"] = UnfoldAdminCheckboxSelectMultipleWidget
        return super().formfield_for_manytomany(db_field, request, **kwargs)

    @admin.display(description="Kod dla strony")
    def embed_snippet(self, obj):
        if not obj or obj._state.adding:
            return "Zapisz aplikację, aby dostać klucz."
        return format_html(
            '<pre style="white-space:pre-wrap">{}</pre><p>React:</p>'
            '<pre style="white-space:pre-wrap">{}</pre>',
            plain_setup(settings.PUBLIC_BASE_URL, obj.id),
            react_setup(settings.PUBLIC_BASE_URL, obj.id),
        )

    # The setup is checked once everything is saved, moderators included.
    def _explain(self, request, application):
        for problem in checks.problems(application):
            messages.warning(request, problem)

    def response_add(self, request, obj, post_url_continue=None):
        response = super().response_add(request, obj, post_url_continue)
        self._explain(request, obj)
        return response

    def response_change(self, request, obj):
        response = super().response_change(request, obj)
        self._explain(request, obj)
        return response

    # Moderators may look at the applications they moderate; only superusers
    # change them.
    def get_queryset(self, request):
        qs = super().get_queryset(request)
        if request.user.is_superuser:
            return qs
        return qs.filter(moderators=request.user)

    def has_module_permission(self, request):
        return request.user.is_active

    def has_view_permission(self, request, obj=None):
        if request.user.is_superuser:
            return True
        return obj is None or obj.is_moderated_by(request.user)

    def has_add_permission(self, request):
        return request.user.is_superuser

    def has_change_permission(self, request, obj=None):
        return request.user.is_superuser

    def has_delete_permission(self, request, obj=None):
        return request.user.is_superuser
