from django.contrib.auth.models import AbstractUser, BaseUserManager
from django.core.validators import RegexValidator
from django.db import models


class UserManager(BaseUserManager):
    """Manager for a User model that uses email as the natural identifier."""

    use_in_migrations = True

    def _create_user(self, email, password, **extra_fields):
        if not email:
            raise ValueError("Email is required.")
        email = self.normalize_email(email).lower()
        user = self.model(email=email, **extra_fields)
        user.set_password(password)
        user.save(using=self._db)
        return user

    def create_user(self, email, password=None, **extra_fields):
        # Admin-only app: every account is staff.
        extra_fields["is_staff"] = True
        extra_fields.setdefault("is_superuser", False)
        return self._create_user(email, password, **extra_fields)

    def create_superuser(self, email, password=None, **extra_fields):
        extra_fields.setdefault("is_staff", True)
        extra_fields.setdefault("is_superuser", True)
        extra_fields.setdefault("is_active", True)
        if extra_fields.get("is_staff") is not True:
            raise ValueError("Superuser must have is_staff=True.")
        if extra_fields.get("is_superuser") is not True:
            raise ValueError("Superuser must have is_superuser=True.")
        return self._create_user(email, password, **extra_fields)


class User(AbstractUser):
    """User identified by email; the legacy `username` column is removed."""

    username = None
    email = models.EmailField("adres e-mail", unique=True)
    is_active = models.BooleanField(
        "zatwierdzone",
        default=False,
        help_text="Tylko zatwierdzone konto może się zalogować do panelu.",
    )
    # This whole app is admin-only, so every account is staff. The flag is
    # hidden from the UI; gate access with is_active (approval) and per-app
    # object permissions instead.
    is_staff = models.BooleanField(default=True, editable=False)
    # Links a moderator's Discord account to this user, so that button clicks on
    # the moderation message can be attributed (and authorised) per application.
    discord_id = models.CharField(
        "numer konta na Discordzie",
        max_length=32,
        blank=True,
        null=True,
        unique=True,
        validators=[RegexValidator(r"^[0-9]{5,32}$", "Wpisz numer konta, same cyfry.")],
        help_text="W Discordzie: tryb dewelopera, potem „Kopiuj ID użytkownika”.",
    )

    # The person's unchanging id in Solvro Auth, see accounts.py.
    solvro_id = models.CharField(
        "tożsamość w Solvro Auth",
        max_length=255,
        blank=True,
        null=True,
        unique=True,
        editable=False,
    )

    USERNAME_FIELD = "email"
    REQUIRED_FIELDS = ()

    objects = UserManager()

    class Meta:
        verbose_name = "konto"
        verbose_name_plural = "konta"

    def __str__(self):
        return self.email

    def save(self, *args, **kwargs):
        # Blank must be stored as NULL, or the unique constraint would allow
        # only one user without a Discord account.
        self.discord_id = self.discord_id or None
        self.solvro_id = self.solvro_id or None
        super().save(*args, **kwargs)
