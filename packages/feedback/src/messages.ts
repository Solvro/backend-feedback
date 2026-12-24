import { hasMessage, tn } from "./counted.ts";
import { t, type Message } from "./i18n.ts";

/** Seconds as people say them: "za około 10 minut". */
export function waitInWords(seconds: number | undefined): string {
  if (!seconds) return t("when.later");
  const minutes = Math.ceil(seconds / 60);
  if (minutes <= 1) return t("when.minute");
  if (minutes < 60) return tn("when.minutes", minutes);
  return tn("when.hours", Math.round(minutes / 60));
}

export interface Problem {
  code: string;
  status?: number;
  retryAfter?: number;
  /** How many characters the text is over the limit. */
  over?: number;
  limit?: number;
  /** Name of the file that could not be opened. */
  name?: string;
  /** The same thing went wrong just before. */
  again?: boolean;
}

/** What happened and what to do next, always in the language of the interface. */
export function describeProblem(problem: Problem): string {
  const { code, status, again } = problem;
  if (code === "message_too_long" && problem.over)
    return tn("error.message_too_long", problem.over);
  // Here the form itself is open; a part of it could not be loaded.
  if (code === "interface_failed") return t("error.interface_failed_part");
  const repeated = `error.${code}.again`;
  const key = again && hasMessage(repeated) ? repeated : `error.${code}`;
  const known: Message = hasMessage(key)
    ? key
    : status && status < 500
      ? "error.other.refused"
      : "error.other.failed";
  return t(known, {
    when: waitInWords(problem.retryAfter),
    limit: problem.limit ?? "",
    name: problem.name ?? "",
  });
}
