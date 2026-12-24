from django.db import DatabaseError, connection
from django.http import HttpResponse
from django.shortcuts import render
from django.views import defaults
from django.views.decorators.csrf import csrf_exempt
from django.views.decorators.http import require_safe

from applications.snippets import plain_setup, react_setup
from reports import limits
from reports.errors import Code, json_error


@require_safe
def index(request):
    service_url = request.build_absolute_uri("/").rstrip("/")
    return render(
        request,
        "index.html",
        {
            "service_url": service_url,
            "plain_setup": plain_setup(service_url, "<klucz aplikacji>"),
            "react_setup": react_setup(service_url, "<klucz aplikacji>"),
            "pictures": limits.MAX_PICTURES,
            "picture_mb": limits.MAX_PICTURE_BYTES // limits.MB,
            "pictures_mb": limits.MAX_PICTURES_BYTES // limits.MB,
        },
    )


@require_safe
def health(request):
    """For the container's health check: the service and its database answer."""
    try:
        with connection.cursor() as cursor:
            cursor.execute("SELECT 1")
    except DatabaseError:
        return HttpResponse("database", status=503, content_type="text/plain")
    return HttpResponse("ok", content_type="text/plain")


@csrf_exempt
def unknown_api_address(request):
    return json_error(Code.INVALID_REQUEST)


def _is_api(request):
    return request.path_info.startswith("/api/")


def bad_request(request, exception):
    if _is_api(request):
        return json_error(Code.INVALID_REQUEST)
    return defaults.bad_request(request, exception)


def forbidden(request, exception):
    if _is_api(request):
        return json_error(Code.INVALID_REQUEST)
    return defaults.permission_denied(request, exception)


def not_found(request, exception):
    if _is_api(request):
        return json_error(Code.INVALID_REQUEST)
    # Django's own page repeats the address; ours says nothing about it.
    return render(request, "404.html", status=404)


def server_error(request):
    if _is_api(request):
        return json_error(Code.SERVER_ERROR)
    return defaults.server_error(request)
