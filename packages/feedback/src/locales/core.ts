/** Texts needed before the form is loaded. Keep them few: they count towards the 5 kB. */
export const core = {
  pl: {
    "button.label": "Zgłoś uwagę",
    "button.retry": "Spróbuj ponownie",
    "button.dismiss": "Zamknij",
    "error.interface_failed": "Nie udało się otworzyć formularza. Sprawdź połączenie.",
    "error.interface_failed.again":
      "Formularz nadal się nie otwiera. Pomaga odświeżenie strony albo wyłączenie blokera reklam.",
  },
  en: {
    "button.label": "Send feedback",
    "button.retry": "Try again",
    "button.dismiss": "Close",
    "error.interface_failed": "The form could not be opened. Check your connection.",
    "error.interface_failed.again":
      "The form still does not open. Reloading the page or turning off an ad blocker may help.",
  },
} as const;
