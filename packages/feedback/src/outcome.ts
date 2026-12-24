import type { FeedbackConfig, FeedbackPreview } from "./types.ts";

/**
 * Whether the service keeps this text for a moderator although the application publishes
 * directly. It looks for more than we do, so it may hold back a text we call direct, but never
 * publish one we call reviewed.
 */
export const waitsForModerator = (message: string): boolean =>
  /:\/\/|\bwww\.|\w@\w|\d{5}/i.test(message);

/** What happens to a report once it is sent. "unknown": the service has not told us its rules. */
export type Outcome = "unknown" | "reviewed" | "picture" | "text" | "direct";

export function outcomeOf(report: {
  config: Pick<FeedbackConfig, "preview">;
  /** Whether `config` came from the service. */
  known: boolean;
  preview?: Pick<FeedbackPreview, "open">;
  pictures: readonly unknown[];
  message: string;
}): Outcome {
  if (!report.known) return "unknown";
  if (report.config.preview?.publishes !== "directly" || report.preview?.open === false)
    return "reviewed";
  if (report.pictures.length) return "picture";
  return waitsForModerator(report.message) ? "text" : "direct";
}
