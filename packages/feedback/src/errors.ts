/** Every code from the service. `code` never changes meaning once released. */
export const SERVICE_CODES = [
  "invalid_request",
  "message_empty",
  "message_too_long",
  "too_many_pictures",
  "picture_invalid",
  "picture_too_large",
  "report_too_large",
  "origin_not_allowed",
  "app_paused",
  "kind_not_accepted",
  "app_unknown",
  "preview_unknown",
  "rate_limited",
  "github_unavailable",
  "busy",
  "server_error",
] as const;

/** What can go wrong in the browser. */
export const BROWSER_CODES = [
  "offline",
  "unreachable",
  "timed_out",
  "unexpected_answer",
  "interface_failed",
  "capture_failed",
  "picture_unreadable",
  "draft_not_saved",
] as const;

export type ServiceCode = (typeof SERVICE_CODES)[number];
export type BrowserCode = (typeof BROWSER_CODES)[number];
export type ErrorCode = ServiceCode | BrowserCode;

export class FeedbackError extends Error {
  /** An `ErrorCode`, or one invented by a newer service. */
  readonly code: string;
  readonly status: number | undefined;
  /** `part` of the picture that is to blame. */
  readonly picture: string | undefined;
  /** Seconds. */
  readonly retryAfter: number | undefined;

  constructor(
    code: string,
    more: { status?: number; picture?: string; retryAfter?: number; detail?: string } = {},
  ) {
    super(more.detail ?? code);
    this.name = "FeedbackError";
    this.code = code;
    this.status = more.status;
    this.picture = more.picture;
    this.retryAfter = more.retryAfter;
  }
}
