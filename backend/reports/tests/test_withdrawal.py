import re
from datetime import timedelta
from unittest.mock import patch

import requests
from django.core.cache import cache
from django.test import override_settings
from django.urls import reverse
from django.utils.html import escape

from reports import (
    deliveries,
    limits,
    publishing,
    receipts,
    retention,
    withdrawal,
    worker,
)
from reports.models import Delivery, Report
from reports.receipt_texts import STATES, TEXTS
from users.models import User

from .base import (
    ORIGIN,
    PREVIEW_ORIGIN,
    FakeGitHub,
    ServiceTestCase,
    age,
    picture_bytes,
)
from .test_retention import PLANTED, everything

Status = Report.Status


@override_settings(GITHUB_TOKEN="t0ken", GITHUB_API_URL="http://127.0.0.1:9")
class WithdrawalTestCase(ServiceTestCase):
    def setUp(self):
        super().setUp()
        self.app.discord_channel_id = "123456789"
        self.app.save()

    def plant(self, origin=ORIGIN, **over):
        """A report with something private in it; returns it with its secret."""
        payload = self.payload(
            message="plant-message",
            person={"name": "plant-name"},
            details={"values": {"x": "plant-value"}},
            spots=[{"what": "plant-spot", "picture": "p1"}],
            pictures=[{"part": "p1", "origin": "page", "hidden": 0}],
            **over,
        )
        answer = self.send(payload, {"p1": picture_bytes()}, origin=origin)
        self.assertEqual(answer.status_code, 201, answer.content)
        report = self.report_of(payload)
        report.pictures.update(ticked=True)
        return report, answer.json()["receipt"]

    def publish(self, report):
        publishing.begin(report)
        while worker.run_next():
            pass
        report.refresh_from_db()
        self.assertEqual(report.status, Status.PUBLISHED)

    def post(self, secret, *, browser=None, **data):
        headers = {"Accept-Language": browser} if browser else {}
        with self.captureOnCommitCallbacks(execute=True):
            return self.client.post("/r", {"secret": secret, **data}, headers=headers)

    def withdraw(self, secret):
        return self.post(secret, withdraw="1", sure="yes")

    def pass_time(self, **delta):
        for job in Delivery.objects.all():
            job.run_after -= timedelta(**delta)
            job.save()

    def assertNothingLeft(self):
        self.assertEqual(PLANTED.findall(everything()), [])
        self.assertEqual(self.files(), [])


class ReceiptPageTests(WithdrawalTestCase):
    def test_the_secret_is_stored_only_as_a_hash_and_reaches_no_log(self):
        with self.assertLogs(level="DEBUG") as logs:
            _, secret = self.plant()
            page = self.post(secret)
            self.post("wrong" + secret)
        self.assertNotIn(secret, everything())
        self.assertNotIn(secret, " ".join(logs.output))
        self.assertEqual(page["Cache-Control"].count("no-store"), 1)
        self.assertEqual(page["Referrer-Policy"], "no-referrer")
        self.assertEqual(page.cookies, {})

    def test_it_shows_the_number_and_state_and_nothing_private(self):
        report, secret = self.plant()
        page = self.post(secret)
        self.assertContains(page, report.number)
        self.assertContains(page, "Czeka na decyzję")
        self.assertNotRegex(page.content.decode(), PLANTED)
        with FakeGitHub():
            self.publish(report)
        self.assertContains(self.post(secret), report.github_url)

    def test_nobody_learns_that_they_were_taken_for_spam(self):
        _, secret = self.plant()
        pages = set()
        for status in (Status.REJECTED, Status.SPAM):
            Report.objects.update(status=status)
            pages.add(self.post(secret).content)
        self.assertEqual(len(pages), 1)
        # Neither does anybody learn that a report was set aside.
        Report.objects.update(status=Status.NEW)
        before = self.post(secret).content
        Report.objects.update(set_aside="address")
        self.assertEqual(self.post(secret).content, before)

    def test_every_state_has_words(self):
        _, secret = self.plant()
        for status in Status:
            Report.objects.update(status=status)
            self.assertEqual(self.post(secret).status_code, 200, status)

    def test_wrong_secrets_all_get_the_same_answer_and_then_wait(self):
        report, secret = self.plant()
        guesses = ["", "x", secret[:-1], secret + "x", str(report.pk), report.number]
        answers = {self.withdraw(guess).content for guess in guesses}
        answers.add(self.post("x").content)
        self.assertEqual(len(answers), 1)
        for _ in range(limits.WRONG_RECEIPTS - len(guesses) - 1):
            self.assertEqual(self.post("x").status_code, 404)
        slowed = self.post("x")
        self.assertEqual((slowed.status_code, slowed["Retry-After"]), (429, "600"))
        # A right one does not stand out while its sender has to wait.
        self.assertEqual(self.post(secret).content, slowed.content)
        self.assertTrue(Report.objects.exists())
        cache.clear()
        self.assertEqual(self.post(secret).status_code, 200)

    def test_opening_the_link_changes_nothing(self):
        self.plant()
        before = everything()
        page = self.client.get("/r")
        self.assertEqual(page.status_code, 200)
        self.assertEqual(everything(), before)

    def test_withdrawing_needs_a_confirmation(self):
        report, secret = self.plant()
        response = self.post(secret, withdraw="1")
        self.assertEqual(response.status_code, 422)
        self.assertTrue(Report.objects.filter(pk=report.pk).exists())


def language_of(page):
    return re.search(r'<html lang="(\w+)">', page.content.decode()).group(1)


def forms(page):
    """The hidden fields and named buttons of each form, as a browser sends them."""
    found = []
    for form in re.findall(r"(?s)<form.*?</form>", page.content.decode()):
        fields = re.findall(
            r'<(?:input type="hidden"|button type="submit") name="(\w+)" value="([^"]*)"',
            form,
        )
        found.append(dict(fields))
    return found


class LanguageTests(WithdrawalTestCase):
    def test_both_languages_say_the_same_things(self):
        polish, english = TEXTS["pl"], TEXTS["en"]
        self.assertEqual(set(polish), set(english))
        for name in polish:
            self.assertNotEqual(polish[name], english[name], name)
            holes = [re.findall(r"{\w+}", t[name]) for t in (polish, english)]
            self.assertEqual(*holes, name)
        shown = set(Status) - {Status.WITHDRAWN}
        for states in STATES.values():
            self.assertEqual(set(states), shown)
            self.assertEqual(states[Status.SPAM], states[Status.REJECTED])

    def test_choice_then_report_then_browser(self):
        for chosen, stored, browser, expected in (
            (None, None, None, "pl"),
            (None, None, "en-GB,en;q=0.9,pl;q=0.8", "en"),
            (None, None, "de,pl;q=0.5", "pl"),
            (None, None, "de", "en"),
            (None, None, "en;q=0,pl", "pl"),
            (None, None, "%%%", "pl"),
            (None, "pl", "en", "pl"),
            (None, "en", "pl", "en"),
            (None, "en-GB", "pl", "en"),
            (None, "uk", "pl", "pl"),
            ("en", "pl", "pl", "en"),
            ("pl", "en", "en", "pl"),
            ("xx", "en", "pl", "en"),
        ):
            with self.subTest(chosen=chosen, stored=stored, browser=browser):
                _, secret = self.plant(**({"language": stored} if stored else {}))
                data = {"language": chosen} if chosen else {}
                page = self.post(secret, browser=browser, **data)
                self.assertEqual(language_of(page), expected)
                self.assertContains(page, escape(STATES[expected][Status.NEW]))

    def test_the_first_page_follows_the_browser_and_the_report_wins_later(self):
        page = self.client.get("/r", headers={"Accept-Language": "en"})
        self.assertEqual(language_of(page), "en")
        switch, ask = forms(page)
        self.assertEqual(switch, {"again": "ask", "language": "pl"})
        # Nobody chose English, so the report may still say otherwise.
        self.assertEqual(ask, {})
        page = self.client.post("/r", {"again": "ask", "language": "en"})
        self.assertEqual(forms(page)[1], {"language": "en"})

    def test_every_page_can_be_switched_and_says_the_same(self):
        """Switching must not lose the page, withdraw anything or cost a guess."""
        _, secret = self.plant(language="en")
        for step, title in (("unknown", "unknown_title"), ("wait", "wait_title")):
            with self.subTest(step=step):
                if step == "wait":
                    for _ in range(limits.WRONG_RECEIPTS):
                        page = self.post("x")
                    page = self.post("x")
                else:
                    page = self.post("x")
                self.assertContains(
                    page, TEXTS["pl"][title], status_code=page.status_code
                )
                for language in ("en", "pl", "en"):
                    page = self.client.post("/r", forms(page)[0])
                    self.assertEqual(language_of(page), language)
                    self.assertContains(page, TEXTS[language][title])
        cache.clear()

        page = self.post(secret)
        self.assertEqual(language_of(page), "en")
        page = self.client.post("/r", forms(page)[0])
        self.assertContains(page, "Czeka na decyzję")
        self.assertTrue(Report.objects.exists())
        # The rest stays in the language of the page.
        page = self.client.post("/r", forms(page)[1])
        self.assertContains(page, TEXTS["pl"]["unsure"], status_code=422)
        page = self.client.post("/r", {**forms(page)[1], "sure": "yes"})
        self.assertContains(page, TEXTS["pl"]["gone_private"])
        self.assertFalse(Report.objects.exists())
        for language in ("en", "pl") * limits.WRONG_RECEIPTS:
            page = self.client.post("/r", forms(page)[0])
            self.assertContains(page, TEXTS[language]["gone_private"])

    def test_checking_again_says_when_the_text_is_gone_from_github(self):
        report, secret = self.plant(language="en")
        with FakeGitHub():
            self.publish(report)
            page = self.post(secret)
            self.assertContains(page, TEXTS["en"]["issue_goes"])
            page = self.client.post("/r", {**forms(page)[1], "sure": "yes"})
            self.assertContains(page, TEXTS["en"]["removing"])
            page = self.client.post("/r", forms(page)[1])
            self.assertContains(page, TEXTS["en"]["removing"])
            worker.run_next()
        self.assertFalse(Report.objects.exists())
        page = self.client.post("/r", forms(page)[1])
        self.assertContains(page, TEXTS["en"]["gone_public"])
        self.assertNotContains(page, report.number)

    def test_only_our_proof_for_this_secret_says_that_it_is_gone(self):
        report, secret = self.plant()
        proof = receipts.proof_of("other", receipts.PUBLIC)
        for wrong in ("", "x", proof, proof + "x"):
            self.assertEqual(self.post("x", proof=wrong).status_code, 404)
        # And it does not hide a report that is still here.
        own = receipts.proof_of(secret, receipts.PUBLIC)
        self.assertContains(self.post(secret, proof=own), report.number)


class WithdrawTests(WithdrawalTestCase):
    def test_a_report_that_never_left_is_deleted_at_once(self):
        for status in (Status.NEW, Status.REJECTED, Status.SPAM, Status.ACCEPTED):
            with self.subTest(status=status):
                _, secret = self.plant()
                Report.objects.update(status=status)
                self.assertContains(self.withdraw(secret), "Zgłoszenie wycofane")
                self.assertFalse(Report.objects.exists())
                self.assertNothingLeft()
                self.assertEqual(self.withdraw(secret).status_code, 404)

    def test_a_report_still_waiting_for_the_worker_is_never_sent(self):
        report, secret = self.plant()
        publishing.begin(report)
        self.withdraw(secret)
        self.assertFalse(Report.objects.exists())
        with FakeGitHub() as github:
            while worker.run_next():
                pass
        self.assertEqual(github.created, [])

    def test_published_text_leaves_github_too(self):
        for origin in (ORIGIN, PREVIEW_ORIGIN):
            with self.subTest(origin=origin), FakeGitHub() as github:
                report, secret = self.plant(origin)
                self.publish(report)
                address = re.search(r"/p/\w+\.\w+", report.published_copy.body).group()
                self.assertEqual(self.client.get(address).status_code, 200)

                page = self.withdraw(secret)
                self.assertContains(page, "Usuwamy jeszcze tekst z GitHuba")
                self.assertContains(page, "historia zmian")
                # Everything of ours is gone before GitHub was even asked.
                self.assertEqual(github.changes, [])
                self.assertEqual(self.client.get(address).status_code, 404)
                self.assertNothingLeft()

                worker.run_next()
                self.assertEqual(len(github.changes), 1)
                self.assertNotRegex(str(github._texts()), PLANTED)
                self.assertFalse(Report.objects.exists())
                self.assertEqual(self.post(secret).status_code, 404)
        self.assertEqual(github.comments[12], [])

    def test_an_issue_is_emptied_and_closed(self):
        report, secret = self.plant()
        with FakeGitHub() as github:
            self.publish(report)
            self.withdraw(secret)
            worker.run_next()
        (issue,) = github.issues
        self.assertEqual((issue["state"], issue["title"]), ("closed", withdrawal.TITLE))
        self.assertTrue(issue["body"].endswith(report.number))

    def test_after_the_retention_time_the_person_can_still_withdraw(self):
        report, secret = self.plant()
        with FakeGitHub() as github:
            self.publish(report)
            age(report, days=100)
            retention.purge()
            self.withdraw(secret)
            worker.run_next()
        self.assertEqual(len(github.changes), 1)
        self.assertFalse(Report.objects.exists())

    def test_a_text_that_may_be_on_its_way_is_looked_for_later(self):
        """The worker is waiting for GitHub's answer while the person withdraws."""
        for lost in (False, True):
            for origin in (ORIGIN, PREVIEW_ORIGIN):
                with self.subTest(lost=lost, origin=origin), FakeGitHub() as github:
                    report, secret = self.plant(origin)
                    publishing.begin(report)
                    post = github.post

                    def slow(*args, post=post, secret=secret, lost=lost, **kwargs):
                        self.withdraw(secret)
                        answer = post(*args, **kwargs)
                        if lost:
                            raise requests.ReadTimeout
                        return answer

                    with patch("reports.github.requests.post", side_effect=slow):
                        while worker.run_next():
                            pass
                    self.assertEqual(len(github.created), 1)
                    report.refresh_from_db()
                    self.assertEqual(report.status, Status.WITHDRAWN)
                    self.assertNothingLeft()
                    # Not before the other request has surely ended.
                    self.pass_time(minutes=4)
                    self.assertFalse(worker.run_next())
                    self.pass_time(minutes=2)
                    self.assertTrue(worker.run_next())
                    self.assertNotRegex(str(github._texts()), PLANTED)
                    self.assertFalse(Report.objects.exists())

    def test_a_worker_that_has_not_sent_yet_sends_nothing(self):
        report, secret = self.plant()
        publishing.begin(report)
        job = deliveries.claim()
        self.withdraw(secret)
        with FakeGitHub() as github:
            worker.run(job)
            self.pass_time(minutes=6)
            worker.run_next()
        self.assertEqual(github.created, [])
        self.assertFalse(Report.objects.exists())

    def test_a_repeated_attempt_does_no_harm(self):
        for origin in (ORIGIN, PREVIEW_ORIGIN):
            with (
                self.subTest(origin=origin),
                FakeGitHub(on_change=["lost", 502]) as github,
            ):
                report, secret = self.plant(origin)
                self.publish(report)
                self.withdraw(secret)
                worker.run_next()
                self.assertTrue(Report.objects.exists())
                self.assertEqual(self.post(secret).status_code, 200)
                for _ in range(2):
                    self.pass_time(minutes=10)
                    worker.run_next()
                self.assertFalse(Report.objects.exists())
                self.assertNotRegex(str(github._texts()), PLANTED)


class ByHandTests(WithdrawalTestCase):
    def setUp(self):
        super().setUp()
        self.moderator = User.objects.create_user(
            email="mod@example.com", is_active=True
        )
        self.app.moderators.add(self.moderator)
        self.client.force_login(self.moderator)

    def decide(self, report, decision):
        address = reverse("admin:reports_report_change", args=[report.pk])
        return self.client.post(address, {"decision": decision}, follow=True)

    def refused(self, *, change=None, spoil=None):
        report, secret = self.plant()
        with FakeGitHub(on_change=[change] if change else []) as github:
            self.publish(report)
            if spoil:
                spoil(github)
            self.withdraw(secret)
            worker.run_next()
        report.refresh_from_db()
        return report, secret, github

    def test_without_permission_a_moderator_gets_it_and_the_page_says_so(self):
        report, secret, _ = self.refused(change=403)
        self.assertContains(self.post(secret), "Zajmie się tym moderator")
        self.assertNothingLeft()
        # It is on the list that opens first.
        listed = self.client.get(reverse("admin:reports_report_changelist"))
        self.assertContains(listed, report.number)
        page = self.client.get(reverse("admin:reports_report_change", args=[report.pk]))
        self.assertContains(page, report.github_url)
        self.assertNotContains(page, 'value="reopen"')
        self.assertNotContains(page, 'value="publish"')

        answer = self.decide(report, "removed")
        self.assertContains(answer, "całkowicie usunięte")
        self.assertFalse(Report.objects.exists())

    def test_trying_again_after_the_permission_was_granted(self):
        report, _, github = self.refused(change=403)
        self.decide(report, "remove_again")
        with (
            patch("reports.github.requests.get", side_effect=github.get),
            patch("reports.github.requests.patch", side_effect=github.patch),
        ):
            worker.run_next()
        self.assertFalse(Report.objects.exists())

    def test_a_text_that_is_not_ours_is_never_touched(self):
        def foreign(github):
            github.issues[0]["user"] = {"id": 1}

        def edited(github):
            github.issues[0]["body"] += "\n\nMore from a maintainer"

        for spoil in (foreign, edited):
            with self.subTest(spoil=spoil.__name__):
                report, _, github = self.refused(spoil=spoil)
                self.assertEqual(github.changes, [])
                self.assertEqual(report.status, Status.WITHDRAWN)
                report.delete()

    def test_only_a_withdrawn_report_that_waits_can_be_confirmed(self):
        report, secret = self.plant()
        self.decide(report, "removed")
        self.assertTrue(Report.objects.filter(pk=report.pk).exists())
        with FakeGitHub():
            self.publish(report)
        self.withdraw(secret)
        self.decide(report, "removed")
        self.assertTrue(Report.objects.filter(pk=report.pk).exists())
        for decision in ("reopen", "publish", "unresolve", "reject"):
            self.decide(report, decision)
            report.refresh_from_db()
            self.assertEqual(report.status, Status.WITHDRAWN)

    def test_giving_up_ends_with_a_moderator(self):
        report, secret = self.plant()
        with FakeGitHub(on_change=[502] * deliveries.MAX_ATTEMPTS):
            self.publish(report)
            self.withdraw(secret)
            for _ in range(deliveries.MAX_ATTEMPTS):
                self.assertTrue(worker.run_next())
                self.pass_time(days=1)
            self.assertFalse(worker.run_next())
        self.assertEqual(
            report.deliveries.get(kind="withdraw").state, Delivery.State.NEEDS_LOOK
        )


class ReceiptTests(WithdrawalTestCase):
    def test_secrets_are_long_and_different(self):
        found = {receipts.new()[0] for _ in range(50)}
        self.assertEqual(len(found), 50)
        self.assertGreaterEqual(min(map(len, found)) * 6, 128)
