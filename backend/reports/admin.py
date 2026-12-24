import uuid

from django.contrib import admin, messages
from django.db.models import Q
from django.http import Http404, JsonResponse
from django.shortcuts import redirect, render
from django.template.response import TemplateResponse
from django.urls import path, reverse
from django.utils.text import Truncator
from unfold.admin import ModelAdmin
from unfold.decorators import display

from . import deliveries, replacing, review, workflow
from .models import Delivery, Report

Status = Report.Status

STATUS_COLORS = {
    Status.NEW: "info",
    Status.ACCEPTED: "primary",
    Status.PUBLISHING: "warning",
    Status.PUBLISHED: "success",
    Status.RESOLVED: "success",
    Status.REJECTED: "danger",
    Status.SPAM: "danger",
    Status.DUPLICATE: "warning",
    Status.WITHDRAWN: "danger",
}


class QueueFilter(admin.SimpleListFilter):
    """Opens on what waits for a decision."""

    title = "kolejka"
    parameter_name = "queue"

    def lookups(self, request, model_admin):
        return (
            ("aside", "Odłożone"),
            ("stuck", "Wymagają sprawdzenia"),
            ("all", "Wszystkie"),
        )

    def choices(self, changelist):
        yield {
            "selected": self.value() is None,
            "query_string": changelist.get_query_string(remove=[self.parameter_name]),
            "display": "Do decyzji",
        }
        yield from list(super().choices(changelist))[1:]

    def queryset(self, request, queryset):
        value = self.value()
        if value == "aside":
            return queryset.filter(status=Status.NEW).exclude(set_aside="")
        if value == "stuck":
            return queryset.filter(
                Q(deliveries__state=Delivery.State.NEEDS_LOOK)
                | (~Q(maybe_left=[]) & ~Q(status=Status.WITHDRAWN))
            ).distinct()
        if value is None and not self._looks_for_something(request):
            return queryset.filter(
                Q(status=Status.NEW, set_aside="")
                # After the retention time there is nothing left to publish.
                | Q(status=Status.ACCEPTED, purged_at=None)
                # A person asked for something only a moderator can finish.
                | Q(
                    status=Status.WITHDRAWN,
                    deliveries__state=Delivery.State.NEEDS_LOOK,
                )
            ).distinct()
        return queryset

    @staticmethod
    def _looks_for_something(request):
        return bool(request.GET.get("q") or request.GET.get("status__exact"))


@admin.register(Report)
class ReportAdmin(ModelAdmin):
    """The list of reports. One report opens on the review page."""

    list_display = (
        "number",
        "text_display",
        "application",
        "kind_display",
        "status_display",
        "created_at",
    )
    list_filter = (
        QueueFilter,
        ("application", admin.RelatedOnlyFieldListFilter),
        "status",
        "kind",
        "environment",
    )
    list_filter_submit = False
    search_fields = ("number", "message", "public_title")
    search_help_text = "Numer albo fragment treści"
    list_select_related = ("application",)
    list_per_page = 50
    actions = ("reject_selected", "mark_selected_as_spam")

    # --- access: a moderator sees the reports of the applications they moderate

    def get_queryset(self, request):
        qs = super().get_queryset(request)
        if request.user.is_superuser:
            return qs
        # A subquery, because a join would repeat rows.
        mine = request.user.moderated_applications.values("pk")
        return qs.filter(application__in=mine)

    def _moderates(self, request, obj=None):
        user = request.user
        if not user.is_active:
            return False
        if user.is_superuser:
            return True
        if obj is None:
            return user.moderated_applications.exists()
        return obj.application.is_moderated_by(user)

    def has_module_permission(self, request):
        return self._moderates(request)

    def has_view_permission(self, request, obj=None):
        return self._moderates(request, obj)

    def has_change_permission(self, request, obj=None):
        return self._moderates(request, obj)

    def has_add_permission(self, request):
        return False

    def has_delete_permission(self, request, obj=None):
        return request.user.is_active and request.user.is_superuser

    # --- list ------------------------------------------------------------------

    @display(description="Treść")
    def text_display(self, obj):
        text = obj.public_title or obj.message
        return Truncator(text).chars(80) if text else "(usunięta)"

    @display(description="Rodzaj", ordering="kind", label=True)
    def kind_display(self, obj):
        return obj.get_kind_display()

    @display(description="Status", ordering="status", label=STATUS_COLORS)
    def status_display(self, obj):
        return obj.status, obj.get_status_display()

    def _decide_selected(self, request, queryset, work, done):
        changed = 0
        for report in queryset:
            try:
                work(report, actor=request.user)
            except workflow.InvalidTransition as error:
                self.message_user(request, f"{report}: {error}", messages.ERROR)
            else:
                changed += 1
        if changed:
            self.message_user(request, f"{done}: {changed}.", messages.SUCCESS)

    @admin.action(description="Odrzuć wybrane")
    def reject_selected(self, request, queryset):
        self._decide_selected(request, queryset, workflow.reject, "Odrzucono")

    @admin.action(description="Oznacz wybrane jako spam")
    def mark_selected_as_spam(self, request, queryset):
        self._decide_selected(
            request, queryset, workflow.mark_spam, "Oznaczono jako spam"
        )

    def changelist_view(self, request, extra_context=None):
        if deliveries.is_stalled():
            self.message_user(
                request,
                "Wiadomości do GitHuba i Discorda czekają dłużej niż zwykle. "
                "Sprawdź, czy działa proces „work”.",
                messages.WARNING,
            )
        return super().changelist_view(
            request, {"title": "Zgłoszenia", **(extra_context or {})}
        )

    # --- one report ---------------------------------------------------------------

    def get_urls(self):
        preview = path(
            "<uuid:pk>/preview/",
            self.admin_site.admin_view(self.preview_view),
            name="reports_report_preview",
        )
        return [preview, *super().get_urls()]

    def _report(self, request, pk):
        """The report, if this person moderates its application. Otherwise 404."""
        report = self.get_object(request, pk)
        if report is None or not self.has_change_permission(request, report):
            raise Http404
        return report

    def _gone(self, request, object_id):
        """Links in Discord messages outlive reports. The page says where the newer
        version is only to those who may see it, and otherwise always the same."""
        try:
            newer = replacing.newest_instead_of(uuid.UUID(object_id))
        except ValueError:
            newer = None
        if newer and not self.has_change_permission(request, newer):
            newer = None
        return render(request, "admin/gone.html", {"newer": newer}, status=404)

    def change_view(self, request, object_id, form_url="", extra_context=None):
        try:
            report = self._report(request, object_id)
        except Http404:
            return self._gone(request, object_id)
        unused, status = None, 200
        if request.method == "POST":
            try:
                done = review.decide(report, request.POST, request.user)
            except review.Problem as problem:
                self.message_user(request, problem.message, messages.ERROR)
                report = self._report(request, object_id)
                unused, status = request.POST, 422
            else:
                self.message_user(request, done, messages.SUCCESS)
                if not Report.objects.filter(pk=object_id).exists():
                    return redirect("admin:reports_report_changelist")
                return redirect(
                    reverse("admin:reports_report_change", args=[report.pk])
                )
        context = {
            **self.admin_site.each_context(request),
            **review.context(report, request.user, data=unused),
            "opts": self.opts,
            "title": report.number,
        }
        return TemplateResponse(request, "admin/review.html", context, status=status)

    def history_view(self, request, object_id, extra_context=None):
        """The history is a part of the review page."""
        report = self._report(request, object_id)
        address = reverse("admin:reports_report_change", args=[report.pk])
        return redirect(f"{address}#historia")

    def preview_view(self, request, pk):
        """What GitHub would get for the form as it is now. Saves nothing."""
        report = self._report(request, pk)
        if request.method != "POST" or not review.can_edit(report):
            raise Http404
        try:
            shown = review.preview(report, review.read_draft(report, request.POST))
        except review.Problem as problem:
            return JsonResponse({"problem": problem.message}, status=422)
        return JsonResponse(
            {
                "title": shown.title,
                "body": shown.body,
                "html": shown.html,
                "warning": shown.warning,
                "fingerprint": shown.fingerprint,
            }
        )
