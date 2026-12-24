"""
WSGI config for backend_solvro_feedback project.

It exposes the WSGI callable as a module-level variable named ``application``.

For more information on this file, see
https://docs.djangoproject.com/en/6.0/howto/deployment/wsgi/
"""

import os

from django.core.wsgi import get_wsgi_application

from backend_solvro_feedback import preflight

os.environ.setdefault("DJANGO_SETTINGS_MODULE", "backend_solvro_feedback.settings")

application = get_wsgi_application()
preflight.require()
