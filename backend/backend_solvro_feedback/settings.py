"""
Django settings for backend_solvro_feedback project.

For more information on this file, see
https://docs.djangoproject.com/en/6.1/topics/settings/
"""

import logging
import os
import re
from pathlib import Path

import dotenv
from django.templatetags.static import static
from django.urls import reverse_lazy
from django.utils.csp import CSP

dotenv.load_dotenv()

logger = logging.getLogger(__name__)

BASE_DIR = Path(__file__).resolve().parent.parent


def _env_bool(key, default=False):
    return os.getenv(key, str(default)).lower() in ("1", "true", "yes", "on")


def _env_list(key, default=""):
    return [item.strip() for item in os.getenv(key, default).split(",") if item.strip()]


SECRET_KEY = os.getenv(
    "SECRET_KEY", "django-insecure-qsefl3kuze=wi@%cu=&1=5w1!5-d^b!&tpj7()71n!(f(+4sm("
)
DEBUG = _env_bool("DEBUG", False)
ALLOWED_HOSTS = _env_list("ALLOWED_HOSTS", "localhost,127.0.0.1")
CSRF_TRUSTED_ORIGINS = _env_list("CSRF_TRUSTED_ORIGINS")

# The API is called from other sites' pages. CORS is open for it; what decides
# whether a submission is accepted is the per-application Origin allowlist.
CORS_ALLOW_ALL_ORIGINS = True
CORS_URLS_REGEX = r"^/api/.*$"

# The widget reads this when it is told to wait.
CORS_EXPOSE_HEADERS = ["Retry-After"]

# Text fields of one request. Pictures are files with limits of their own, see
# reports/limits.py.
DATA_UPLOAD_MAX_MEMORY_SIZE = 1024 * 1024
DATA_UPLOAD_MAX_NUMBER_FILES = 20

REST_FRAMEWORK = {
    "DEFAULT_SCHEMA_CLASS": "drf_spectacular.openapi.AutoSchema",
    "DEFAULT_AUTHENTICATION_CLASSES": [],
    "DEFAULT_PERMISSION_CLASSES": [],
    "DEFAULT_RENDERER_CLASSES": ["rest_framework.renderers.JSONRenderer"],
    "DEFAULT_PARSER_CLASSES": ["rest_framework.parsers.JSONParser"],
    "EXCEPTION_HANDLER": "reports.errors.exception_handler",
    "DEFAULT_THROTTLE_RATES": {
        # Config and preview lookups, per client address. A campus shares one.
        "lookup_ip": os.getenv("THROTTLE_LOOKUP_IP", "1200/min"),
    },
}

SPECTACULAR_SETTINGS = {
    "TITLE": "Solvro Feedback API",
    "DESCRIPTION": (
        "Public API used by the @solvro/feedback widget to send reports. "
        "Reports are stored privately and published to GitHub after a moderator "
        "approves them, or as a comment in the pull request of a preview when the "
        "application allows that."
    ),
    "VERSION": "1.0.0",
    "SERVE_INCLUDE_SCHEMA": False,
    "SWAGGER_UI_DIST": "SIDECAR",
    # Only for reading: a request sent from here would come from the wrong website.
    "SWAGGER_UI_SETTINGS": {"supportedSubmitMethods": []},
    "POSTPROCESSING_HOOKS": [
        "drf_spectacular.hooks.postprocess_schema_enums",
        "reports.schema.describe_parts",
    ],
    "ENUM_NAME_OVERRIDES": {
        "ReportKind": "applications.models.ReportKind",
        "ErrorCode": "reports.errors.Code",
        "PictureOrigin": "reports.models.Picture.Origin",
        "ReportState": ["received", "publishing"],
        "PreviewPublishes": ["directly", "after_review"],
    },
}

INSTALLED_APPS = [
    "unfold",
    "unfold.contrib.forms",
    "unfold.contrib.simple_history",
    "django.contrib.admin",
    "django.contrib.auth",
    "django.contrib.contenttypes",
    "django.contrib.sessions",
    "django.contrib.messages",
    "django.contrib.staticfiles",
    "corsheaders",
    "rest_framework",
    "drf_spectacular",
    "drf_spectacular_sidecar",
    "simple_history",
    "users",
    "applications",
    "reports",
]

MIDDLEWARE = [
    "django.middleware.security.SecurityMiddleware",
    "django.middleware.csp.ContentSecurityPolicyMiddleware",
    "backend_solvro_feedback.middleware.panel_policy",
    "whitenoise.middleware.WhiteNoiseMiddleware",
    "corsheaders.middleware.CorsMiddleware",
    # After CORS, so that the widget can read the refusal.
    "backend_solvro_feedback.middleware.limit_bodies",
    "django.contrib.sessions.middleware.SessionMiddleware",
    "django.middleware.common.CommonMiddleware",
    "django.middleware.csrf.CsrfViewMiddleware",
    "django.contrib.auth.middleware.AuthenticationMiddleware",
    "django.contrib.messages.middleware.MessageMiddleware",
    "django.middleware.clickjacking.XFrameOptionsMiddleware",
    "simple_history.middleware.HistoryRequestMiddleware",
]

# Every page gets everything from this service and runs no inline code.
SECURE_CSP = {
    "default-src": [CSP.NONE],
    "script-src": [CSP.SELF],
    "style-src": [CSP.SELF],
    # Swagger UI draws its small icons from data: addresses.
    "img-src": [CSP.SELF, "data:"],
    "connect-src": [CSP.SELF],
    "form-action": [CSP.SELF],
    "base-uri": [CSP.NONE],
    "frame-ancestors": [CSP.NONE],
}
# Unfold sets its colours in a <style> element, and Alpine evaluates attributes.
# Inline scripts and other hosts stay forbidden there too.
PANEL_CSP = {
    **SECURE_CSP,
    "script-src": [CSP.SELF, CSP.UNSAFE_EVAL],
    "style-src": [CSP.SELF, CSP.UNSAFE_INLINE],
    "font-src": [CSP.SELF],
}

AUTHENTICATION_BACKENDS = [
    "django.contrib.auth.backends.ModelBackend",
]

AUTH_USER_MODEL = "users.User"

ROOT_URLCONF = "backend_solvro_feedback.urls"

TEMPLATES = [
    {
        "BACKEND": "django.template.backends.django.DjangoTemplates",
        "DIRS": [BASE_DIR / "templates"],
        "APP_DIRS": True,
        "OPTIONS": {
            "context_processors": [
                "django.template.context_processors.request",
                "django.contrib.auth.context_processors.auth",
                "django.contrib.messages.context_processors.messages",
                "users.accounts.sign_in_options",
            ],
        },
    },
]

WSGI_APPLICATION = "backend_solvro_feedback.wsgi.application"

DATABASES = {
    "default": {
        "ENGINE": os.getenv("DB_ENGINE", "django.db.backends.sqlite3"),
        "NAME": os.getenv("DB_NAME", BASE_DIR / "db.sqlite3"),
        "USER": os.getenv("DB_USER", ""),
        "PASSWORD": os.getenv("DB_PASSWORD", ""),
        "HOST": os.getenv("DB_HOST", ""),
        "PORT": os.getenv("DB_PORT", ""),
    }
}

if DATABASES["default"]["ENGINE"].endswith("sqlite3"):
    # The web process and the worker write at the same time: wait for each other.
    # Deleted text is overwritten in the file, not only marked as free.
    DATABASES["default"]["OPTIONS"] = {
        "timeout": 20,
        "transaction_mode": "IMMEDIATE",
        "init_command": "PRAGMA secure_delete=ON;",
    }

if DATABASES["default"]["ENGINE"].endswith("postgresql"):
    # Values travel apart from the statement. PostgreSQL writes failed statements to
    # its log, and with this they contain no words from a report.
    DATABASES["default"]["OPTIONS"] = {"server_side_binding": True}

# The cache holds counters of read-only calls and answers from GitHub. Limits on
# reports are counted in the database. With several processes use the database
# cache (run `manage.py createcachetable`).
if os.getenv("CACHE_BACKEND", "locmem") == "db":
    CACHES = {
        "default": {
            "BACKEND": "django.core.cache.backends.db.DatabaseCache",
            "LOCATION": "django_cache",
        }
    }
else:
    CACHES = {
        "default": {"BACKEND": "django.core.cache.backends.locmem.LocMemCache"},
    }

AUTH_PASSWORD_VALIDATORS = [
    {
        "NAME": "django.contrib.auth.password_validation.UserAttributeSimilarityValidator"
    },
    {"NAME": "django.contrib.auth.password_validation.MinimumLengthValidator"},
    {"NAME": "django.contrib.auth.password_validation.CommonPasswordValidator"},
    {"NAME": "django.contrib.auth.password_validation.NumericPasswordValidator"},
]

LANGUAGE_CODE = "pl"
LOCALE_PATHS = [BASE_DIR / "locale"]
TIME_ZONE = "Europe/Warsaw"
USE_I18N = True
USE_TZ = True

STATIC_URL = "static/"
STATICFILES_DIRS = [BASE_DIR / "static"]
STATIC_ROOT = BASE_DIR / "staticfiles"

# Report files (screenshots, attached images) are private: this storage has no
# public URL, and files are served only through views that check access.
# Replace the "private" backend with an S3 bucket in production.
PRIVATE_MEDIA_ROOT = Path(os.getenv("PRIVATE_MEDIA_ROOT", BASE_DIR / "media"))
STORAGES = {
    "default": {"BACKEND": "django.core.files.storage.FileSystemStorage"},
    "staticfiles": {
        "BACKEND": "django.contrib.staticfiles.storage.StaticFilesStorage",
    },
    "private": {"BACKEND": "reports.storage.PrivateFileSystemStorage"},
}

DEFAULT_AUTO_FIELD = "django.db.models.BigAutoField"

LOGIN_URL = reverse_lazy("admin:login")
LOGIN_REDIRECT_URL = "/admin/"
LOGOUT_REDIRECT_URL = "/"

SOLVRO_AUTH = {
    "KEYCLOAK_URL": os.getenv("SOLVRO_KEYCLOAK_URL", "https://auth.solvro.pl"),
    "REALM": os.getenv("SOLVRO_REALM", "solvro"),
    "CLIENT_ID": os.getenv("SOLVRO_AUTH_CLIENT_ID", ""),
    "CLIENT_SECRET": os.getenv("SOLVRO_AUTH_CLIENT_SECRET", ""),
}

# --- Feedback ---------------------------------------------------------------

# Where this service is reachable from the internet. Links to published images
# (which GitHub fetches) are built from it.
PUBLIC_BASE_URL = os.getenv("PUBLIC_BASE_URL", "http://127.0.0.1:8100").rstrip("/")

# How many reverse proxies sit in front of the app and append to
# X-Forwarded-For. 0 trusts only the socket address.
NUM_PROXIES_TEXT = os.getenv("NUM_PROXIES", "").strip()
# Nothing else is a number here; preflight.py says so before a real start.
NUM_PROXIES = int(NUM_PROXIES_TEXT) if re.fullmatch("[0-9]", NUM_PROXIES_TEXT) else 0

if PUBLIC_BASE_URL.startswith("https://"):
    SESSION_COOKIE_SECURE = True
    CSRF_COOKIE_SECURE = True
if NUM_PROXIES:
    # The proxy in front must always set this header itself.
    SECURE_PROXY_SSL_HEADER = ("HTTP_X_FORWARDED_PROTO", "https")

# A file the worker touches while it runs, for the container's health check.
WORKER_HEARTBEAT = os.getenv("WORKER_HEARTBEAT", "")

# Access to GitHub, for publishing approved reports (issues and pull request
# comments) and for pull request lookups. A GitHub App is preferred; without one
# the token of an account is used. Either needs "Issues" and "Pull requests" read
# and write on the target repositories. Without both nothing can be published;
# lookups of public repositories still work anonymously.
GITHUB_APP_ID = os.getenv("GITHUB_APP_ID", "")
# The .pem file as text; line breaks may be written as \n.
GITHUB_APP_PRIVATE_KEY = os.getenv("GITHUB_APP_PRIVATE_KEY", "")
GITHUB_TOKEN = os.getenv("GITHUB_TOKEN", "")
# Another address is only useful for tests against a local fake.
GITHUB_API_URL = os.getenv("GITHUB_API_URL", "https://api.github.com").rstrip("/")

# Signs GitHub's calls that say an issue was closed. Without it they are refused.
GITHUB_WEBHOOK_SECRET = os.getenv("GITHUB_WEBHOOK_SECRET", "")

# The bot that tells moderators about new reports. It needs to see the channels
# and write in them.
DISCORD_BOT_TOKEN = os.getenv("DISCORD_BOT_TOKEN", "")
# Proves that a pressed button comes from Discord. Without it there are no buttons.
DISCORD_PUBLIC_KEY = os.getenv("DISCORD_PUBLIC_KEY", "")
DISCORD_API_URL = os.getenv("DISCORD_API_URL", "https://discord.com/api/v10").rstrip(
    "/"
)

# Private data must not end up in the log: outside development an error is
# logged without its text.
LOGGING = {
    "version": 1,
    "disable_existing_loggers": False,
    "formatters": {
        "plain": {
            "()": "logging.Formatter" if DEBUG else "reports.logs.PrivateFormatter",
            "format": "{asctime} {levelname} {name}: {message}",
            "style": "{",
        }
    },
    "handlers": {"console": {"class": "logging.StreamHandler", "formatter": "plain"}},
    "root": {"handlers": ["console"], "level": "INFO"},
}

UNFOLD = {
    "SITE_TITLE": "Solvro Feedback",
    "SITE_HEADER": "Solvro Feedback",
    "SITE_SUBHEADER": "Panel",
    "SITE_URL": "/",
    "SITE_ICON": lambda r: static("img/logo_solvro_mono.svg"),
    "SITE_LOGO": {
        "light": lambda r: static("img/solvro-wordmark-light.png"),
        "dark": lambda r: static("img/solvro-wordmark-dark.png"),
    },
    "SITE_FAVICONS": [
        {
            "rel": "icon",
            "type": "image/svg+xml",
            "href": lambda r: static("img/logo_solvro_mono.svg"),
        },
    ],
    "SHOW_HISTORY": True,
    "SHOW_VIEW_ON_SITE": False,
    "THEME": None,
    "STYLES": [lambda r: static("panel/panel.css")],
    "BORDER_RADIUS": "8px",
    "SIDEBAR": {
        "show_search": True,
        "show_all_applications": False,
        "navigation": [
            {
                "title": "Panel",
                "items": [
                    {
                        "title": "Start",
                        "icon": "dashboard",
                        "link": reverse_lazy("admin:index"),
                    },
                ],
            },
            {
                "title": "Moderacja",
                "items": [
                    {
                        "title": "Zgłoszenia",
                        "icon": "rate_review",
                        "link": reverse_lazy("admin:reports_report_changelist"),
                    },
                    {
                        "title": "Aplikacje",
                        "icon": "apps",
                        "link": reverse_lazy(
                            "admin:applications_application_changelist"
                        ),
                    },
                ],
            },
            {
                "title": "Dostęp",
                "items": [
                    {
                        "title": "Konta",
                        "icon": "person",
                        "link": reverse_lazy("admin:users_user_changelist"),
                        "permission": lambda r: r.user.is_superuser,
                    },
                ],
            },
        ],
    },
    "COLORS": {
        "base": {
            "50": "248 250 252",
            "100": "241 245 249",
            "200": "226 232 240",
            "300": "203 213 225",
            "400": "148 163 184",
            "500": "100 116 139",
            "600": "71 85 105",
            "700": "51 65 85",
            "800": "30 41 59",
            "900": "15 23 42",
            "950": "8 12 28",
        },
        "primary": {
            "50": "239 246 255",
            "100": "219 234 254",
            "200": "191 219 254",
            "300": "147 197 253",
            "400": "96 165 250",
            "500": "64 140 255",
            "600": "37 99 235",
            "700": "29 78 216",
            "800": "21 41 89",
            "900": "17 33 71",
            "950": "10 20 45",
        },
    },
}
