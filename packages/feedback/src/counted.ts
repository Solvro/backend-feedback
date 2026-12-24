import { getLocale, t, type CountedMessage, type Message, type Values } from "./i18n.ts";
import type { FeedbackLocale } from "./types.ts";

/* Only the form needs these, so they stay out of the part loaded before it opens. */

export const hasMessage = (key: string): key is Message => t(key as Message) !== key;

/** Polish has three plural forms (1 miejsce, 2 miejsca, 5 miejsc). */
export function pluralForm(count: number, language: FeedbackLocale): "one" | "few" | "many" {
  const form = new Intl.PluralRules(language).select(count);
  return form === "one" || form === "few" ? form : "many";
}

/** A counted message; `{count}` is always available to the text. */
export function tn(key: CountedMessage, count: number, values?: Values): string {
  return t(`${key}.${pluralForm(count, getLocale())}` as Message, { count, ...values });
}
