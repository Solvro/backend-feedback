from django.contrib import admin, messages
from django.contrib.auth.admin import UserAdmin as DjangoUserAdmin
from django.contrib.auth.models import Group
from unfold.admin import ModelAdmin
from unfold.forms import (
    AdminPasswordChangeForm,
    UserChangeForm,
    UserCreationForm,
)

from .forms import LoginForm
from .models import User

# Groups and single permissions would do nothing here: a person moderates chosen
# applications or administers everything. So the panel does not offer them.
admin.site.unregister(Group)
admin.site.login_form = LoginForm


@admin.register(User)
class UserAdmin(DjangoUserAdmin, ModelAdmin):
    add_form = UserCreationForm
    form = UserChangeForm
    change_password_form = AdminPasswordChangeForm

    ordering = ("email",)
    list_display = (
        "email",
        "first_name",
        "last_name",
        "discord_id",
        "confirmed",
        "is_active",
        "is_superuser",
    )
    list_filter = ("is_active", "is_superuser")
    search_fields = ("email", "first_name", "last_name", "discord_id")
    filter_horizontal = ()
    readonly_fields = ("last_login", "date_joined", "confirmed")

    fieldsets = (
        (None, {"fields": ("email", "confirmed", "password")}),
        ("Osoba", {"fields": ("first_name", "last_name", "discord_id")}),
        (
            "Uprawnienia",
            {
                "fields": ("is_active", "is_superuser"),
                "description": "Moderatorów wybiera się przy każdej aplikacji.",
            },
        ),
        ("Daty", {"fields": ("last_login", "date_joined")}),
    )
    add_fieldsets = (
        (
            None,
            {
                "classes": ("wide",),
                "fields": ("email", "password1", "password2"),
            },
        ),
    )
    actions = ("approve_users", "unlink_solvro")

    def _may(self, request, obj=None):
        return request.user.is_active and request.user.is_superuser

    has_module_permission = has_add_permission = _may
    has_view_permission = has_change_permission = has_delete_permission = _may

    @admin.display(description="adres potwierdzony", boolean=True)
    def confirmed(self, user):
        """Through Solvro Auth. Anybody can type any address into our form."""
        return bool(user.solvro_id)

    @admin.action(description="Zatwierdź wybrane konta")
    def approve_users(self, request, queryset):
        waiting = queryset.filter(is_active=False)
        typed = list(waiting.filter(solvro_id=None).values_list("email", flat=True))
        updated = waiting.update(is_active=True)
        messages.success(request, f"Zatwierdzone konta: {updated}.")
        if typed:
            messages.warning(
                request,
                "Nikt nie potwierdził tych adresów, a wpisać je mógł każdy: "
                f"{', '.join(typed)}. Upewnij się, że te osoby same założyły konta. "
                "Jeśli nie, wyłącz konta.",
            )

    @admin.action(description="Odłącz od Solvro Auth (adres ma nowego właściciela)")
    def unlink_solvro(self, request, queryset):
        # The next person with this address gets the account, so approve it anew.
        linked = queryset.exclude(solvro_id=None).exclude(pk=request.user.pk)
        updated = linked.update(solvro_id=None, is_active=False)
        messages.success(
            request, f"Odłączone konta: {updated}. Czekają na ponowne zatwierdzenie."
        )
