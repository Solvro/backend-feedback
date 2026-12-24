import type { FeedbackPerson } from "../types.ts";

export type SensitiveKind = "email" | "digits" | "person";
export interface SensitiveRange {
  start: number;
  end: number;
  kind: SensitiveKind;
}

/** Stands between texts that do not belong together; no pattern reaches across it. */
export const BREAK = "\u0001";
/** Stands for a line break inside one text. A value may continue after it. */
export const LINE = "\u0002";

const INVISIBLE = /[\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u2064\ufeff\p{M}]/u;
const EDGE = "\\s\\u0001\\u0002@<>()\\[\\]{},;:\"'„”“«»|";
/** Around "@", even another paragraph can hold the other half. */
const NEAR = "[\\s\\u0001\\u0002]{0,3}";
const EMAILS = [
  // Inside another address the sign is written "%40".
  new RegExp(`(?<![^${EDGE}])[^${EDGE}]+(?:@|%(?:25)*40)[^${EDGE}]+`, "gu"),
  new RegExp(
    // The end of the line above belongs to it when it looks like a part of an address.
    `(?<![\\w.+-])(?:(?=[\\w-]{0,64}[.+\\d])[\\w.+-]{1,64}${LINE})?[\\w.+-]+` +
      `${NEAR}(?:@|%(?:25)*40|\\(at\\)|\\[at\\]|\\(malpa\\)|\\[malpa\\])${NEAR}` +
      `[\\w-]+(?:(?:${LINE}\\.|\\.${LINE}|\\.)[\\w-]+)(?:\\.[\\w-]+)*`,
    "gu",
  ),
];
/** 24.12.2026 and 2026-12-24 stay readable. */
const DATES =
  /(?<![\p{Nd}.])(?:0?[1-9]|[12]\d|3[01])\.(?:0?[1-9]|1[0-2])\.(?:19|20)\d\d(?!\p{Nd})|(?<!\p{Nd}|\p{Nd}-)(?:19|20)\d\d-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])(?!\p{Nd}|-\p{Nd})/gu;
const DIGITS = [
  /[+(]*\p{Nd}(?:[\s\u0002()\-\u2010-\u2015\u2212]*\p{Nd}){4,}/gu,
  /(?<!\p{Nd})\+?(?:\d{2}[./])?\d{3}[./]\d{2,3}[./]\d{2,3}(?!\p{Nd})/gu,
  // An index in two halves: 261.847, but not a part of 1.261.847 or 261.847,50.
  /(?<!\p{Nd}|\p{Nd}[.,])\p{Nd}{3}\.\u0002?\p{Nd}{3}(?!\p{Nd}|[.,]\p{Nd})/gu,
];

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");

/** Grades ("5 4 3 5 4") and page numbers ("9 10 11") are no secret. */
function isSeries(digits: string): boolean {
  const groups = digits.split(/[\s\u0002]+/);
  return (
    groups.every((group) => /^\p{Nd}$/u.test(group)) ||
    (groups.length > 2 &&
      groups.every((group, index) => !index || Number(group) === Number(groups[index - 1]) + 1))
  );
}

/** Lower case, without diacritics, invisible characters and repeated spaces, and where each letter
 * came from. */
function fold(text: string): { text: string; at: number[] } {
  const at: number[] = [];
  let folded = "";
  let index = 0;
  for (const letter of text) {
    const again = /\s/.test(letter) && /\s$/.test(folded);
    if (!again && !INVISIBLE.test(letter)) {
      const plain = letter.normalize("NFKD").toLowerCase().replace(/\p{M}/gu, "").replace("ł", "l");
      for (let step = 0; step < plain.length; step++) at.push(index);
      folded += plain;
    }
    index += letter.length;
  }
  at.push(index);
  return { text: folded, at };
}

/** For comparing: lower case, without diacritics and invisible characters. */
export const foldText = (text: string): string => fold(text).text;

/** What the signed-in person's name, email and ID consist of. */
export function personWords(person: FeedbackPerson | null | undefined): string[] {
  if (!person) return [];
  const { id, name = "", email } = person;
  const words = name.split(/[\s\-–]+/).filter((part) => part.length > 1);
  if (email) words.push(email);
  // Often used as the name of the account.
  const account = email?.split("@")[0] ?? "";
  if (account.length > 2) words.push(account);
  if (id) words.push(id);
  return words.map((word) => fold(word.trim()).text).filter(Boolean);
}

/** Patterns for the signed-in person's own name, email and ID. */
export const personPatterns = (person: FeedbackPerson | null | undefined): RegExp[] =>
  personWords(person).map(
    (word) => new RegExp(`(?<![\\p{L}\\p{Nd}])${escape(word)}(?![\\p{L}\\p{Nd}])`, "gu"),
  );

/** Only the signed-in person's own data. */
export const findPerson = (text: string, person: readonly RegExp[]): SensitiveRange[] =>
  person.length ? find(text, person, true) : [];

/** Everything in the text that must be covered. */
export const findSensitive = (text: string, person: readonly RegExp[] = []): SensitiveRange[] =>
  find(text, person, false);

function find(text: string, person: readonly RegExp[], personOnly: boolean): SensitiveRange[] {
  const folded = fold(text);
  const found: SensitiveRange[] = [];
  const search = (source: string, patterns: readonly RegExp[], kind: SensitiveKind) => {
    for (const pattern of patterns)
      for (const match of source.matchAll(pattern)) {
        if (kind === "digits" && isSeries(match[0])) continue;
        const last = match.index + match[0].length - 1;
        found.push({ start: folded.at[match.index]!, end: folded.at[last + 1]!, kind });
      }
  };
  search(folded.text, person, "person");
  if (personOnly) return found;
  search(folded.text, EMAILS, "email");
  const withoutDates = folded.text.replace(DATES, (date) => BREAK.repeat(date.length));
  search(withoutDates, DIGITS, "digits");

  return mergeRanges(found, text);
}

/** In order and without overlaps. A name and a surname next to each other become one cover. */
export function mergeRanges(found: SensitiveRange[], text: string): SensitiveRange[] {
  found.sort((a, b) => a.start - b.start || b.end - a.end);
  const merged: SensitiveRange[] = [];
  for (const range of found) {
    const last = merged.at(-1);
    const near =
      last &&
      last.kind !== "digits" &&
      range.kind !== "digits" &&
      /^[ \t\n\u00a0-]{0,3}$/.test(text.slice(last.end, range.start));
    if (!last || (range.start >= last.end && !near)) merged.push({ ...range });
    else if (range.end > last.end || last.kind === "digits") {
      last.end = Math.max(last.end, range.end);
      // A visible number may be shown, an email or a name may not.
      if (last.kind === "digits") last.kind = range.kind;
    }
  }
  return merged;
}

/** The same rules for a short text in words, such as the name of a button. */
export function coverText(text: string, person: readonly RegExp[], cover: string): string {
  let result = "";
  let at = 0;
  for (const { start, end } of findSensitive(text, person)) {
    result += text.slice(at, start) + cover;
    at = end;
  }
  return result + text.slice(at);
}
