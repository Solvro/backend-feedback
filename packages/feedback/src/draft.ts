import type { FeedbackKind, FeedbackPerson } from "./types.ts";

/**
 * A draft lives in `sessionStorage`: it survives a reload of the same tab and ends with it.
 * It holds the text, the kind and what the service needs to know this report again, never
 * pictures, the person or details.
 */
export interface Draft {
  /** Whose draft it is; see `ownerOf`. */
  owner: string;
  id: string;
  /** See `replaces` and `correction_key` in the report. */
  replaces: string[];
  key: string;
  /** A mark of what was sent with this id, if anything was. */
  tried?: string;
  kind: FeedbackKind;
  message: string;
  /** How many pictures the person has to add again after a reload. */
  pictures: number;
}

const key = (app: string) => `solvro-feedback:${app}`;

/** `undefined`: the application does not know yet. "-": nobody is signed in. A mark is enough
 * to tell people apart, so neither the name nor the email is stored. */
export function ownerOf(person: FeedbackPerson | null | undefined): string | undefined {
  if (person === undefined) return undefined;
  const id = person && (person.id ?? person.email ?? person.name);
  return id ? markOf(id) : NOBODY;
}

export const NOBODY = "-";

/** Tells texts apart without holding them. */
export function markOf(text: string): string {
  let mark = 5381;
  for (const letter of text) mark = (mark * 33) ^ (letter.codePointAt(0) ?? 0);
  return (mark >>> 0).toString(36);
}

export function readDraft(app: string): Draft | undefined {
  try {
    const draft = JSON.parse(sessionStorage.getItem(key(app)) ?? "null") as Draft | null;
    return typeof draft?.message === "string" && Array.isArray(draft.replaces) ? draft : undefined;
  } catch {
    return undefined;
  }
}

/** Returns whether the text is really there: a reload must bring it back. */
export function writeDraft(app: string, draft: Draft): boolean {
  try {
    const text = JSON.stringify(draft);
    sessionStorage.setItem(key(app), text);
    return sessionStorage.getItem(key(app)) === text;
  } catch {
    return false;
  }
}

export function clearDraft(app: string): void {
  try {
    sessionStorage.removeItem(key(app));
  } catch {
    /* Nothing could be stored, so there is nothing to clear. */
  }
}
