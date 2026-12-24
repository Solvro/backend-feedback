"""Who an account belongs to.

A confirmed sign-in through Solvro Auth takes an account over: its password stops
working, and from then on only that Solvro Auth identity opens it.

An address typed into the registration form proves nothing, so the password that
came with it must not survive the arrival of the person who owns the address.
"""

from django.conf import settings
from django.db import transaction

from .models import User

ANOTHER_IDENTITY = (
    "Konto z tym adresem należy do innej tożsamości w Solvro Auth. "
    "Administrator może je odłączyć, jeśli adres zmienił właściciela."
)


def solvro_is_configured():
    return bool(settings.SOLVRO_AUTH["CLIENT_ID"])


def sign_in_options(request):
    """For the templates."""
    return {"solvro": solvro_is_configured()}


class NotYours(Exception):
    """The message is written for the person who signs in."""


@transaction.atomic
def take_over(email, *, identity="", first_name="", last_name=""):
    """The account of a person whose address Solvro Auth has confirmed.

    `identity` never changes in Solvro Auth, while an address may.
    """
    users = User.objects.select_for_update()
    user = users.filter(solvro_id=identity).first() if identity else None
    if user is None:
        fresh = User(email=email, is_active=False)
        fresh.set_unusable_password()
        # Two tabs may arrive at once; the second one finds the account of the first.
        User.objects.bulk_create([fresh], ignore_conflicts=True)
        user = users.get(email=email)
        if user.solvro_id:
            raise NotYours(ANOTHER_IDENTITY)
        user.solvro_id = identity or None
    elif user.email != email and not User.objects.filter(email=email).exists():
        user.email = email
    user.first_name = first_name[:150] or user.first_name
    user.last_name = last_name[:150] or user.last_name
    if user.has_usable_password():
        # This also ends every session that was opened with the password.
        user.set_unusable_password()
    user.save()
    return user
