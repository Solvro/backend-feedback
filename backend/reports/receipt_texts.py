"""What the page behind the private link says, in both languages of the widget.

Say only what is true at that moment: people decide here whether to trust that
their text is gone.
"""

from .models import Report

Status = Report.Status

DEFAULT = "pl"
NAMES = {"pl": "Polski", "en": "English"}

TEXTS = {
    "pl": {
        "pages": "Strony",
        "theme": "Zmień motyw",
        "title": "Twoje zgłoszenie",
        "ask": "Otwórz link z potwierdzenia, które pokazaliśmy po wysłaniu "
        "zgłoszenia, albo wklej jego część po znaku #.",
        "code": "Kod z linku",
        "show": "Pokaż zgłoszenie",
        "unknown_title": "Nie ma takiego zgłoszenia",
        "unknown": "Link jest niepełny albo zgłoszenie zostało już wycofane.",
        "enter_again": "Wpisz kod jeszcze raz",
        "wait_title": "Za dużo prób",
        "wait": "Z tej sieci przyszło dużo nieprawidłowych kodów. Otwórz link "
        "ponownie za około {minutes} minut.",
        "see_github": "Zobacz na GitHubie",
        "maybe_left": "Publikowanie przerwano i nie wiemy na pewno, czy nasz tekst "
        "nie został na GitHubie. Gdy wycofasz zgłoszenie, poszukamy go tam "
        "i usuniemy.",
        "withdraw": "Wycofaj zgłoszenie",
        "what_goes": "Usuniemy z naszej usługi treść, obrazy i wszystkie dane, które "
        "wysłano ze zgłoszeniem. Nie da się tego cofnąć.",
        "comment_goes": "Usuniemy też komentarz z GitHuba.",
        "issue_goes": "Wątek na GitHubie zamkniemy, a jego treść zastąpimy "
        "informacją o wycofaniu.",
        "or_by_hand": "Jeśli nie uda się to automatycznie, zrobi to moderator.",
        "github_keeps": "Na GitHubie może zostać historia zmian, a u innych osób "
        "kopie i wysłane wcześniej powiadomienia e-mail. Tych nie możemy usunąć.",
        "backups_keep": "W kopiach zapasowych naszej usługi dane mogą zostać jeszcze "
        "przez pewien czas.",
        "sure": "Chcę na stałe usunąć to zgłoszenie",
        "unsure": "Zaznacz to pole, aby wycofać zgłoszenie.",
        "withdrawn_title": "Zgłoszenie wycofane",
        "withdrawn": "Zgłoszenie {number} i jego obrazy są już usunięte z naszej "
        "usługi.",
        "removing": "Usuwamy jeszcze tekst z GitHuba. Zwykle trwa to kilka minut.",
        "by_hand": "Nie udało się automatycznie usunąć tekstu z GitHuba. Zajmie się "
        "tym moderator. Do tego czasu tekst może być tam widoczny.",
        "check_again": "Sprawdź ponownie",
        "gone_private": "Usunęliśmy je razem z obrazami. Nie było go na GitHubie.",
        "gone_public": "Usunęliśmy je razem z obrazami, a nasz tekst zniknął też "
        "z GitHuba. Jeśli zgłoszenie miało tam własny wątek, może po nim zostać "
        "pusty, zamknięty wątek.",
    },
    "en": {
        "pages": "Pages",
        "theme": "Change the theme",
        "title": "Your report",
        "ask": "Open the link from the confirmation we showed after you sent the "
        "report, or paste the part of it that follows the # sign.",
        "code": "Code from the link",
        "show": "Show the report",
        "unknown_title": "There is no such report",
        "unknown": "The link is incomplete, or the report has already been withdrawn.",
        "enter_again": "Enter the code again",
        "wait_title": "Too many attempts",
        "wait": "Many wrong codes came from this network. Open the link again in "
        "about {minutes} minutes.",
        "see_github": "See it on GitHub",
        "maybe_left": "Publishing was stopped, and we do not know for sure whether our "
        "text stayed on GitHub. If you withdraw the report, we will look for it there "
        "and remove it.",
        "withdraw": "Withdraw the report",
        "what_goes": "We will delete the text, the pictures and all data sent with the "
        "report from our service. This cannot be undone.",
        "comment_goes": "We will also delete the comment from GitHub.",
        "issue_goes": "We will close the issue on GitHub and replace its text with "
        "a note that the report was withdrawn.",
        "or_by_hand": "If this does not work automatically, a moderator will do it.",
        "github_keeps": "GitHub may keep the history of edits, and other people may "
        "have copies or notification emails sent earlier. We cannot delete those.",
        "backups_keep": "The data may stay in our service's backups for some time.",
        "sure": "I want to delete this report permanently",
        "unsure": "Tick this box to withdraw the report.",
        "withdrawn_title": "Report withdrawn",
        "withdrawn": "Report {number} and its pictures are already deleted from our "
        "service.",
        "removing": "We are still removing the text from GitHub. This usually takes "
        "a few minutes.",
        "by_hand": "We could not remove the text from GitHub automatically. "
        "A moderator will take care of it. Until then the text may be visible there.",
        "check_again": "Check again",
        "gone_private": "We have deleted it together with its pictures. It was never "
        "on GitHub.",
        "gone_public": "We have deleted it together with its pictures, and our text is "
        "gone from GitHub too. If the report had its own issue there, an empty, "
        "closed issue may remain.",
    },
}

# Nobody is told that a moderator took their report for spam: `SPAM` and
# `REJECTED` have to look the same.
STATES = {
    "pl": {
        Status.NEW: "Otrzymane. Czeka na decyzję moderatora.",
        Status.ACCEPTED: "Przyjęte przez moderatora.",
        Status.PUBLISHING: "Przyjęte. Wkrótce pojawi się na GitHubie.",
        Status.PUBLISHED: "Opublikowane na GitHubie.",
        Status.RESOLVED: "Rozwiązane.",
        Status.REJECTED: "Zamknięte bez publikacji na GitHubie.",
        Status.SPAM: "Zamknięte bez publikacji na GitHubie.",
        Status.DUPLICATE: "Połączone z innym zgłoszeniem o tym samym.",
    },
    "en": {
        Status.NEW: "Received. Waiting for a moderator's decision.",
        Status.ACCEPTED: "Accepted by a moderator.",
        Status.PUBLISHING: "Accepted. It will appear on GitHub soon.",
        Status.PUBLISHED: "Published on GitHub.",
        Status.RESOLVED: "Resolved.",
        Status.REJECTED: "Closed without publishing on GitHub.",
        Status.SPAM: "Closed without publishing on GitHub.",
        Status.DUPLICATE: "Merged with another report about the same thing.",
    },
}
