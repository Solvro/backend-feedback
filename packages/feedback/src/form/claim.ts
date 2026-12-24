import { markOf } from "../draft.ts";

/** Waiting longer than a reload takes, for the page before it to let go of the draft. */
const CLAIM_TIME = 1_000;

/**
 * Whether no other tab has this draft. A window opened from this one, or a duplicate of the tab,
 * begins with a copy of everything stored here, also of the id and the key. Whoever claims a key
 * first has it until `held` ends or the page is left.
 */
export function claimDraft(correctionKey: string, held: AbortSignal): Promise<boolean> {
  return new Promise((resolve) => {
    const hold = () =>
      new Promise<void>((release) => {
        resolve(true);
        if (held.aborted) release();
        held.addEventListener("abort", () => release());
      });
    const options = { signal: AbortSignal.timeout(CLAIM_TIME) };
    // Without a secure connection there are no locks. The service then still tells two texts apart.
    if (!navigator.locks) return resolve(true);
    navigator.locks
      .request(`solvro-feedback:${markOf(correctionKey)}`, options, hold)
      .catch((error: Error) => resolve(!/^(Timeout|Abort)Error$/.test(error.name)));
  });
}

const SENT = "solvro-feedback-sent";
const MOST_SENT = 20;
const sentKeys = (): string[] => {
  try {
    const marks: unknown = JSON.parse(localStorage.getItem(SENT) ?? "[]");
    return Array.isArray(marks) ? (marks as string[]) : [];
  } catch {
    return [];
  }
};

/**
 * Somebody was thanked for the report with this key. A copy of its draft may still wait in another
 * tab, long after this page has let go of the key, and must not replace the report any more.
 */
export function rememberSent(correctionKey: string): void {
  try {
    const marks = [markOf(correctionKey), ...sentKeys()].slice(0, MOST_SENT);
    localStorage.setItem(SENT, JSON.stringify(marks));
  } catch {
    /* Without storage there was no draft to copy either. */
  }
}
export const wasSent = (correctionKey: string): boolean =>
  sentKeys().includes(markOf(correctionKey));
