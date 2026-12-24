"""URL configuration for backend_solvro_feedback project."""

from django.contrib import admin
from django.urls import include, path, re_path
from drf_spectacular.utils import extend_schema
from drf_spectacular.views import SpectacularAPIView, SpectacularSwaggerSplitView

from backend_solvro_feedback.views import health, index, unknown_api_address
from reports.interactions import discord_interactions
from reports.receipt_page import receipt
from reports.views import private_picture, public_picture
from reports.webhook import github_webhook
from users.views import register, solvro_callback, solvro_login


@extend_schema(exclude=True)
class HiddenSpectacularAPIView(SpectacularAPIView):
    pass


urlpatterns = [
    path("", index, name="index"),
    path("health/", health, name="health"),
    path("admin/register/", register, name="admin_register"),
    path("admin/auth/solvro/login/", solvro_login, name="solvro_login"),
    path("admin/auth/solvro/callback/", solvro_callback, name="solvro_callback"),
    path(
        "admin/reports/picture/<uuid:pk>",
        private_picture,
        name="private_picture",
    ),
    path("admin/", admin.site.urls),
    path("api/v1/", include("reports.urls")),
    # Everything else under /api/ gets an answer in the shape of the contract.
    re_path(r"^api/", unknown_api_address),
    re_path(
        r"^p/(?P<token>[a-f0-9]{48})\.(?P<extension>png|jpg)$",
        public_picture,
        name="public_picture",
    ),
    path("r", receipt, name="receipt"),
    path("hooks/discord/", discord_interactions, name="discord_interactions"),
    path("hooks/github/", github_webhook, name="github_webhook"),
    path("schema/", HiddenSpectacularAPIView.as_view(), name="schema"),
    path(
        "docs/",
        SpectacularSwaggerSplitView.as_view(template_name="api.html"),
        name="api-docs",
    ),
]

# Errors outside the views: a wrong host, a broken middleware, an unknown page.
handler400 = "backend_solvro_feedback.views.bad_request"
handler403 = "backend_solvro_feedback.views.forbidden"
handler404 = "backend_solvro_feedback.views.not_found"
handler500 = "backend_solvro_feedback.views.server_error"
