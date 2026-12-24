from unittest.mock import patch

from django.db import IntegrityError
from django.test import Client, TestCase, override_settings
from django.urls import reverse

from .models import User

SOLVRO_AUTH = {
    "KEYCLOAK_URL": "https://auth.example",
    "REALM": "solvro",
    "CLIENT_ID": "cid",
    "CLIENT_SECRET": "secret",
}


# The real one is slow on purpose, and these tests check many passwords.
FAST = override_settings(
    PASSWORD_HASHERS=["django.contrib.auth.hashers.MD5PasswordHasher"]
)


class IndexPageTests(TestCase):
    def test_index_renders(self):
        r = self.client.get(reverse("index"))
        self.assertEqual(r.status_code, 200)
        self.assertContains(r, "Solvro Feedback")


class RegisterTests(TestCase):
    def test_register_creates_inactive_user(self):
        r = self.client.post(
            reverse("admin_register"),
            {
                "email": "alice@example.com",
                "first_name": "Alice",
                "last_name": "A",
                "password1": "SuperSafePass!23",
                "password2": "SuperSafePass!23",
            },
        )
        self.assertEqual(r.status_code, 302)
        user = User.objects.get(email="alice@example.com")
        self.assertFalse(user.is_active)
        self.assertEqual(user.email, "alice@example.com")


@FAST
class LoginTests(TestCase):
    def setUp(self):
        self.user = User.objects.create_user(
            email="carol@example.com", password="right", is_active=True
        )

    def sign_in(self, password="right", email="carol@example.com", **extra):
        form = {"username": email, "password": password}
        return self.client.post(reverse("admin:login"), form, **extra)

    def is_signed_in(self):
        return "_auth_user_id" in self.client.session

    def test_a_right_password(self):
        self.assertEqual(self.sign_in(email="Carol@Example.com").status_code, 302)
        self.assertTrue(self.is_signed_in())

    def test_waiting_is_told_only_to_who_knows_the_password(self):
        User.objects.update(is_active=False)
        self.assertContains(self.sign_in(), "Konto czeka na zatwierdzenie")
        for form in ({"password": "x"}, {"email": "nobody@example.com"}):
            answer = self.sign_in(**form)
            self.assertContains(answer, "Nieprawidłowy adres")
            self.assertNotContains(answer, "zatwierdzenie")
        self.assertFalse(self.is_signed_in())

    def test_guessing_one_account_stops(self):
        for _ in range(10):
            self.assertContains(self.sign_in("wrong"), "Nieprawidłowy adres")
        for password in ("wrong", "right"):
            self.assertContains(self.sign_in(password), "Za dużo prób")
        # Neither the owner elsewhere nor a colleague behind the same address.
        User.objects.create_user(
            email="dan@example.com", password="right", is_active=True
        )
        self.assertEqual(self.sign_in(email="dan@example.com").status_code, 302)
        self.client.logout()
        self.assertEqual(self.sign_in(REMOTE_ADDR="198.51.100.9").status_code, 302)

    def test_guessing_many_accounts_or_from_many_addresses_stops(self):
        for i in range(60):
            self.sign_in("wrong", email=f"a{i}@example.com")
        self.assertContains(self.sign_in(), "Za dużo prób")
        for i in range(100):
            self.sign_in("wrong", REMOTE_ADDR=f"198.51.100.{i}")
        self.assertContains(self.sign_in(REMOTE_ADDR="203.0.113.1"), "Za dużo prób")

    def test_the_button_appears_only_when_it_works(self):
        for page in ("admin:login", "admin_register"):
            self.assertNotContains(self.client.get(reverse(page)), "Solvro Auth")
        answer = self.client.get(reverse("solvro_login"), follow=True)
        self.assertContains(answer, "nie jest skonfigurowane")
        with self.settings(SOLVRO_AUTH=SOLVRO_AUTH):
            for page in ("admin:login", "admin_register"):
                self.assertContains(self.client.get(reverse(page)), "Dalej przez")


class UserModelTests(TestCase):
    def test_email_is_unique_and_lowercased(self):
        u = User.objects.create_user(email="Foo@Example.com", password="x")
        self.assertEqual(u.email, "foo@example.com")
        with self.assertRaises(IntegrityError):
            User.objects.create_user(email="foo@example.com", password="x")


@FAST
@override_settings(SOLVRO_AUTH=SOLVRO_AUTH)
class SolvroAuthTests(TestCase):
    def test_login_redirects_to_keycloak_with_state(self):
        with self.settings(SOLVRO_AUTH=SOLVRO_AUTH):
            r = self.client.get(reverse("solvro_login"))
        self.assertEqual(r.status_code, 302)
        self.assertIn("auth.example", r["Location"])
        self.assertIn("state=", r["Location"])

    def test_callback_rejects_state_mismatch(self):
        session = self.client.session
        session["solvro_oauth_state"] = "expected"
        session.save()
        r = self.client.get(reverse("solvro_callback"), {"code": "x", "state": "wrong"})
        self.assertEqual(r.status_code, 302)
        self.assertFalse(User.objects.exists())

    def sign_in(self, userinfo, next_url="/admin/"):
        """Come back from Solvro Auth, which says `userinfo` about the person."""
        session = self.client.session
        session["solvro_oauth_state"] = "s"
        session["solvro_oauth_next"] = next_url
        session.save()
        with (
            patch("users.views.requests.post") as token,
            patch("users.views.requests.get") as answer,
        ):
            token.return_value.json.return_value = {"access_token": "tok"}
            answer.return_value.json.return_value = userinfo
            return self.client.get(
                reverse("solvro_callback"), {"code": "x", "state": "s"}
            )

    def is_signed_in(self):
        return "_auth_user_id" in self.client.session

    def test_an_unknown_person_waits_for_approval(self):
        self.sign_in(
            {"email": "Bob@example.com", "email_verified": True, "given_name": "Bob"}
        )
        user = User.objects.get(email="bob@example.com")
        self.assertFalse(user.is_active)
        self.assertFalse(user.has_usable_password())
        self.assertFalse(self.is_signed_in())

    def test_an_approved_person_signs_in(self):
        User.objects.create_user(email="carol@example.com", is_active=True)
        response = self.sign_in(
            {"email": "carol@example.com", "email_verified": True},
            next_url="/admin/reports/report/",
        )
        self.assertRedirects(
            response, "/admin/reports/report/", fetch_redirect_response=False
        )
        self.assertTrue(self.is_signed_in())

    def person(self, identity="s-1", email="victim@example.com", **claims):
        return {"sub": identity, "email": email, "email_verified": True, **claims}

    def with_password(self, client=None):
        """Whether the password from the registration form opens the panel."""
        client = client or Client()
        client.post(
            reverse("admin:login"),
            {"username": "victim@example.com", "password": "SuperSafePass!23"},
        )
        return client.get("/admin/").status_code == 200

    def register(self):
        return self.client.post(
            reverse("admin_register"),
            {
                "email": "victim@example.com",
                "first_name": "Not",
                "last_name": "Them",
                "password1": "SuperSafePass!23",
                "password2": "SuperSafePass!23",
            },
        )

    def test_somebody_registered_the_address_first(self):
        self.register()
        self.sign_in(self.person(given_name="Real", family_name="Person"))
        User.objects.update(is_active=True)
        self.assertFalse(self.with_password())
        self.sign_in(self.person())
        self.assertTrue(self.is_signed_in())
        user = User.objects.get()
        self.assertEqual((user.first_name, user.last_name), ("Real", "Person"))

    def test_the_first_password_was_already_in_use(self):
        """Approved too early: the open session ends as well."""
        self.register()
        User.objects.update(is_active=True)
        other = Client()
        self.assertTrue(self.with_password(other))
        self.sign_in(self.person())
        self.assertNotEqual(other.get("/admin/").status_code, 200)
        self.assertFalse(self.with_password())

    def test_the_address_registered_after_its_owner_came(self):
        self.sign_in(self.person())
        self.assertContains(self.register(), "już istnieje")
        User.objects.update(is_active=True)
        self.assertFalse(self.with_password())

    def test_a_password_set_later_ends_with_the_next_sign_in(self):
        self.sign_in(self.person())
        user = User.objects.get()
        user.set_password("SuperSafePass!23")
        user.is_active = True
        user.save()
        self.sign_in(self.person())
        self.assertFalse(self.with_password())

    def test_the_account_follows_the_person_and_not_the_address(self):
        self.sign_in(self.person())
        User.objects.update(is_active=True)
        self.sign_in(self.person(email="married@example.com"))
        self.assertTrue(self.is_signed_in())
        self.assertEqual(User.objects.get().email, "married@example.com")
        # The old address now belongs to somebody else, who starts from zero.
        self.client.logout()
        self.sign_in(self.person("s-2"))
        self.assertFalse(self.is_signed_in())
        self.assertFalse(User.objects.get(email="victim@example.com").is_active)

    def test_an_address_with_a_new_owner_opens_nothing(self):
        self.sign_in(self.person())
        User.objects.update(is_active=True)
        self.sign_in(self.person("s-2"))
        self.assertFalse(self.is_signed_in())
        self.sign_in(self.person(""))
        self.assertFalse(self.is_signed_in())
        self.assertEqual(User.objects.get().solvro_id, "s-1")

    def test_a_new_address_that_another_account_has(self):
        User.objects.create_user(email="taken@example.com")
        self.sign_in(self.person())
        User.objects.update(is_active=True)
        self.sign_in(self.person(email="taken@example.com"))
        self.assertTrue(self.is_signed_in())
        self.assertEqual(User.objects.get(solvro_id="s-1").email, "victim@example.com")

    def test_the_panel_warns_about_addresses_nobody_confirmed(self):
        self.register()
        self.sign_in(self.person("s-3", "real@example.com"))
        admin = User.objects.create_superuser(email="root@example.com")
        self.client.force_login(admin)
        waiting = User.objects.filter(is_active=False)
        address = reverse("admin:users_user_changelist")
        chosen = {"_selected_action": [user.pk for user in waiting]}
        answer = self.client.post(
            address, {"action": "approve_users", **chosen}, follow=True
        )
        self.assertContains(answer, "Zatwierdzone konta: 2")
        self.assertContains(answer, "każdy: victim@example.com. Upewnij")
        self.client.post(address, {"action": "unlink_solvro", **chosen})
        user = User.objects.get(email="real@example.com")
        self.assertEqual((user.solvro_id, user.is_active), (None, False))

    def test_an_unverified_address_links_and_creates_nothing(self):
        User.objects.create_user(email="carol@example.com", is_active=True)
        for claim in ({}, {"email_verified": False}, {"email_verified": "true"}):
            for email in ("carol@example.com", "new@example.com"):
                with self.subTest(claim=claim, email=email):
                    self.sign_in({"email": email, **claim})
                    self.assertFalse(self.is_signed_in())
        self.assertEqual(User.objects.count(), 1)

    def test_the_return_address_stays_on_this_site(self):
        for address in (
            "https://evil.example/",
            "//evil.example/",
            "///evil.example/",
            "/\\evil.example/",
            "\\\\evil.example",
            "/\t/evil.example/",
            "javascript:alert(1)",
            "http:evil.example",
            "",
        ):
            with self.subTest(address=address):
                self.client.get(reverse("solvro_login"), {"next": address})
                self.assertEqual(self.client.session["solvro_oauth_next"], "/admin/")
        good = "/admin/reports/report/?status=new"
        self.client.get(reverse("solvro_login"), {"next": good})
        self.assertEqual(self.client.session["solvro_oauth_next"], good)

    def test_the_password_form_does_not_leave_this_site_either(self):
        User.objects.create_user(
            email="carol@example.com", password="pw", is_active=True
        )
        form = {"username": "carol@example.com", "password": "pw"}
        for address in ("//evil.example/", "https://evil.example/"):
            response = self.client.post(
                reverse("admin:login"), {**form, "next": address}
            )
            self.assertEqual(response.status_code, 302)
            self.assertNotIn("evil", response["Location"])
