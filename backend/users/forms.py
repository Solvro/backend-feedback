from django import forms
from django.contrib.auth.forms import UserCreationForm
from django.contrib.auth.hashers import make_password
from unfold.forms import AuthenticationForm
from unfold.widgets import (
    UnfoldAdminEmailInputWidget,
    UnfoldAdminPasswordWidget,
    UnfoldAdminTextInputWidget,
)

from reports import attempts, network

from .accounts import solvro_is_configured
from .models import User

WAITING = "Konto czeka na zatwierdzenie przez administratora."
TOO_MANY = "Za dużo prób. Spróbuj ponownie za kilkanaście minut."
WRONG = "Nieprawidłowy adres e-mail lub hasło."
NO_PASSWORD = "Po logowaniu przez Solvro Auth hasło do konta przestaje działać."


class LoginForm(AuthenticationForm):
    """Signing in to the panel with a password."""

    def clean(self):
        email = (self.cleaned_data.get("username") or "").lower()
        password = self.cleaned_data.get("password") or ""
        if not email or not password:
            return self.cleaned_data
        address = network.address_hash(self.request)
        keys = {
            f"login:{address}:{email}": 10,
            f"login:{address}": 60,
            f"login:{email}": 100,
        }
        if any(attempts.spent(key, limit) for key, limit in keys.items()):
            raise forms.ValidationError(TOO_MANY, code="too_many")
        user = User.objects.filter(email=email).first()
        if user is None:
            make_password(password)  # Takes as long as checking one.
        if user is None or not user.check_password(password):
            for key in keys:
                attempts.add(key)
            hint = f"{WRONG} {NO_PASSWORD}" if solvro_is_configured() else WRONG
            raise forms.ValidationError(hint, code="invalid_login")
        # Only somebody who knows the password learns this.
        if not user.is_active:
            raise forms.ValidationError(WAITING, code="inactive")
        self.confirm_login_allowed(user)
        self.user_cache = user
        return self.cleaned_data


class RegisterForm(UserCreationForm):
    email = forms.EmailField(
        label="Adres e-mail", required=True, widget=UnfoldAdminEmailInputWidget
    )
    first_name = forms.CharField(
        label="Imię", max_length=150, required=True, widget=UnfoldAdminTextInputWidget
    )
    last_name = forms.CharField(
        label="Nazwisko",
        max_length=150,
        required=True,
        widget=UnfoldAdminTextInputWidget,
    )

    class Meta:
        model = User
        fields = ("email", "first_name", "last_name", "password1", "password2")

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self.fields["password1"].widget = UnfoldAdminPasswordWidget(
            attrs={"autocomplete": "new-password"}
        )
        self.fields["password2"].widget = UnfoldAdminPasswordWidget(
            attrs={"autocomplete": "new-password"}
        )

    def clean_email(self):
        email = self.cleaned_data["email"].lower()
        if User.objects.filter(email__iexact=email).exists():
            raise forms.ValidationError("Konto z tym adresem już istnieje.")
        return email

    def save(self, commit=True):
        user = super().save(commit=False)
        user.email = self.cleaned_data["email"]
        user.first_name = self.cleaned_data["first_name"]
        user.last_name = self.cleaned_data["last_name"]
        user.is_active = False
        if commit:
            user.save()
        return user
