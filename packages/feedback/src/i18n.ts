import { core } from "./locales/core.ts";
import type { FeedbackLocale } from "./types.ts";
import type { UiMessage } from "./locales/ui.ts";

export type CoreMessage = keyof (typeof core)["pl"];
export type Message = CoreMessage | UiMessage;
/** A message with one text per plural form: `<key>.one`, `<key>.few` and `<key>.many`. */
export type CountedMessage = Message extends infer Key
  ? Key extends `${infer Base}.one`
    ? Base
    : never
  : never;

const dictionaries: Record<FeedbackLocale, Record<string, string>> = {
  pl: { ...core.pl },
  en: { ...core.en },
};
let locale: FeedbackLocale = "pl";

/** One widget language per page. Anything but English is Polish. */
export function setLocale(value: FeedbackLocale | undefined): FeedbackLocale {
  return (locale = value === "en" ? "en" : "pl");
}
export const getLocale = (): FeedbackLocale => locale;

/** The interface's texts arrive with the lazily loaded part of the widget. */
export function addMessages(messages: Record<FeedbackLocale, Record<string, string>>): void {
  Object.assign(dictionaries.pl, messages.pl);
  Object.assign(dictionaries.en, messages.en);
}

export type Values = Record<string, string | number>;

/** A missing text falls back to the key, never to the other language. */
export function t(key: Message, values?: Values): string {
  return (dictionaries[locale][key] ?? key).replace(/\{(\w+)\}/g, (match, name: string) =>
    values && name in values ? String(values[name]) : match,
  );
}
