import { cleanRelease, pageAddress } from "./client.ts";
import { coverText, foldText, personPatterns, personWords } from "./picture/sensitive.ts";
import type { FeedbackOptions, FeedbackPerson, Report } from "./types.ts";

/** Stands for what was taken out. It may be part of an address. */
export const GONE = "*";

const LONG_ID = /^(?=(?:\D*\d){4})[\w-]{16,}$/;
const SHORT_ID = /^(?=(?:\D*\d){2})(?=.*[a-z])[a-z\d]{8,}$/i;

/** Longer names without their last vowel, because Polish changes it: Kowalska, Kowalskiej. */
const stems = (person: FeedbackPerson | null | undefined, shortest: number) =>
  personWords(person)
    .filter((word) => word.length >= shortest)
    .map((word) => (word.length > 4 ? word.replace(/[aeiouy]$/, "") : word));

/** One part of a path: an account, a person or a single quiz, and not the name of a page. */
function isPersonal(part: string, words: string[], patterns: RegExp[]): boolean {
  let text = part;
  try {
    text = decodeURIComponent(part);
  } catch {
    /* Not encoded, or not well. */
  }
  const folded = foldText(text);
  return (
    /^\d+$/.test(text) ||
    /\d{5}/.test(text) ||
    SHORT_ID.test(text) ||
    LONG_ID.test(text) ||
    // Names are often joined to one word there.
    words.some((word) => folded.includes(word)) ||
    coverText(text, patterns, "") !== text
  );
}

export function cleanAddress(address: string, person: FeedbackPerson | null | undefined): string {
  const url = new URL(pageAddress(address));
  const words = stems(person, 3);
  const patterns = personPatterns(person);
  url.pathname = url.pathname
    .split("/")
    .map((part) => (part && isPersonal(part, words, patterns) ? GONE : part))
    .join("/");
  return url.href;
}

export function cleanTitle(title: string, person: FeedbackPerson | null | undefined): string {
  const words = stems(person, 4);
  return coverText(title, personPatterns(person), GONE)
    .split(/(\s+)/)
    .map((word) =>
      LONG_ID.test(word) || words.some((name) => foldText(word).includes(name)) ? GONE : word,
    )
    .join("");
}

/**
 * Where the person is. Only the template can ever become public. Unless they agreed to say who
 * they are, the address and the title must not say it for them.
 */
export function describePage(options: FeedbackOptions, sharePerson: boolean): Report["page"] {
  let route: string | null | undefined;
  try {
    route = typeof options.route === "function" ? options.route() : options.route;
  } catch {
    route = undefined;
  }
  const { person } = options;
  const { href } = location;
  const title = sharePerson ? document.title : cleanTitle(document.title, person);
  return {
    url: sharePerson ? pageAddress(href) : cleanAddress(href, person),
    ...(route ? { route: route.slice(0, 200) } : {}),
    ...(title ? { title: title.slice(0, 300) } : {}),
  };
}

export { cleanRelease };
