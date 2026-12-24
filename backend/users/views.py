import secrets
from urllib.parse import urlencode

import requests
from django.conf import settings
from django.contrib import messages
from django.contrib.auth import login
from django.shortcuts import redirect, render
from django.urls import reverse, reverse_lazy
from django.utils.http import url_has_allowed_host_and_scheme
from django.views.decorators.http import require_http_methods, require_safe

from reports import attempts, network

from . import accounts
from .forms import TOO_MANY, WAITING, RegisterForm

OAUTH_TIMEOUT = 5
# New accounts from one address in a quarter of an hour.
REGISTRATIONS = 20
SOLVRO_STATE_SESSION_KEY = "solvro_oauth_state"
SOLVRO_NEXT_SESSION_KEY = "solvro_oauth_next"


def _safe_next(request, fallback="/admin/"):
    """Where to go after signing in: an address on this website, or the panel."""
    next_url = request.GET.get("next", "")
    if next_url.startswith("/") and url_has_allowed_host_and_scheme(
        next_url,
        allowed_hosts={request.get_host()},
        require_https=request.is_secure(),
    ):
        return next_url
    return fallback


@require_http_methods(["GET", "POST"])
def register(request):
    if request.user.is_authenticated:
        return redirect("/admin/")

    if request.method == "POST":
        form = RegisterForm(request.POST)
        key = f"register:{network.address_hash(request)}"
        if attempts.spent(key, REGISTRATIONS):
            form.add_error(None, TOO_MANY)
        elif form.is_valid():
            attempts.add(key)
            form.save()
            messages.success(
                request,
                "Konto założone. Zalogujesz się, gdy zatwierdzi je administrator.",
            )
            return redirect(reverse_lazy("admin:login"))
    else:
        form = RegisterForm()
    return render(request, "admin/register.html", {"form": form})


@require_safe
def solvro_login(request):
    if not accounts.solvro_is_configured():
        messages.error(request, "Logowanie przez Solvro Auth nie jest skonfigurowane.")
        return redirect("admin:login")
    state = secrets.token_urlsafe(32)
    request.session[SOLVRO_STATE_SESSION_KEY] = state
    request.session[SOLVRO_NEXT_SESSION_KEY] = _safe_next(request)

    cfg = settings.SOLVRO_AUTH
    auth_url = (
        f"{cfg['KEYCLOAK_URL']}/realms/{cfg['REALM']}/protocol/openid-connect/auth"
    )
    params = {
        "client_id": cfg["CLIENT_ID"],
        "redirect_uri": request.build_absolute_uri(reverse("solvro_callback")),
        "response_type": "code",
        "scope": "openid email profile",
        "state": state,
    }
    return redirect(f"{auth_url}?{urlencode(params)}")


@require_safe
def solvro_callback(request):
    code = request.GET.get("code")
    state = request.GET.get("state")
    expected_state = request.session.pop(SOLVRO_STATE_SESSION_KEY, None)
    next_url = request.session.pop(SOLVRO_NEXT_SESSION_KEY, "/admin/")
    login_url = reverse_lazy("admin:login")

    if not code or not state or not expected_state or state != expected_state:
        messages.error(
            request, "Logowanie przez Solvro Auth się nie udało. Spróbuj ponownie."
        )
        return redirect(login_url)

    cfg = settings.SOLVRO_AUTH
    token_url = (
        f"{cfg['KEYCLOAK_URL']}/realms/{cfg['REALM']}/protocol/openid-connect/token"
    )
    try:
        token_response = requests.post(
            token_url,
            data={
                "grant_type": "authorization_code",
                "code": code,
                "redirect_uri": request.build_absolute_uri(reverse("solvro_callback")),
                "client_id": cfg["CLIENT_ID"],
                "client_secret": cfg["CLIENT_SECRET"],
            },
            timeout=OAUTH_TIMEOUT,
        )
        token_response.raise_for_status()
        access_token = token_response.json().get("access_token")
        if not access_token:
            raise ValueError("missing access_token")

        userinfo_url = (
            f"{cfg['KEYCLOAK_URL']}/realms/{cfg['REALM']}"
            "/protocol/openid-connect/userinfo"
        )
        userinfo_response = requests.get(
            userinfo_url,
            headers={"Authorization": f"Bearer {access_token}"},
            timeout=OAUTH_TIMEOUT,
        )
        userinfo_response.raise_for_status()
        userinfo = userinfo_response.json()
    except (requests.RequestException, ValueError):
        messages.error(
            request, "Solvro Auth nie odpowiada. Spróbuj ponownie za chwilę."
        )
        return redirect(login_url)

    if not isinstance(userinfo, dict):
        userinfo = {}
    email = str(userinfo.get("email") or "").lower()
    if not email:
        messages.error(request, "Solvro Auth nie podał adresu e-mail.")
        return redirect(login_url)
    # Anybody can type somebody else's address into an unverified account.
    if userinfo.get("email_verified") is not True:
        messages.error(
            request,
            "Adres e-mail w Solvro Auth nie jest potwierdzony. "
            "Potwierdź go tam i zaloguj się ponownie.",
        )
        return redirect(login_url)

    try:
        user = accounts.take_over(
            email,
            identity=str(userinfo.get("sub") or "")[:255],
            first_name=str(userinfo.get("given_name") or ""),
            last_name=str(userinfo.get("family_name") or ""),
        )
    except accounts.NotYours as refusal:
        messages.error(request, str(refusal))
        return redirect(login_url)
    if not user.is_active:
        messages.warning(request, WAITING)
        return redirect(login_url)

    login(request, user, backend="django.contrib.auth.backends.ModelBackend")
    return redirect(next_url)
