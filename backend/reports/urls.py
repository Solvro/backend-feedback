from django.urls import path

from .views import ConfigView, PreviewView, ReportCreateView

urlpatterns = [
    path(
        "apps/<str:app_key>/reports", ReportCreateView.as_view(), name="report-create"
    ),
    path("apps/<str:app_key>/config", ConfigView.as_view(), name="app-config"),
    path("apps/<str:app_key>/preview", PreviewView.as_view(), name="app-preview"),
]
