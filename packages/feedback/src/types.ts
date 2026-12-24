import type { ErrorCode } from "./errors.ts";

export type FeedbackKind = "bug" | "idea" | "question";
export type FeedbackLocale = "pl" | "en";
export type FeedbackTheme = "auto" | "light" | "dark";

/** The signed-in person, as the application knows them. */
export interface FeedbackPerson {
  id?: string;
  name?: string;
  email?: string;
}

export type FeedbackValue = string | number | boolean;

export interface FeedbackDetailsOptions {
  /** Up to 20 named values that help with debugging. Called only when the person looks at the
   * technical details or adds them to a report. */
  values?: () => Record<string, FeedbackValue | null | undefined>;
}

export interface FeedbackButtonOptions {
  /** Text on the button. Defaults to "Zgłoś uwagę" or "Send feedback". */
  label?: string;
  /** The lower corner the button sits in. Defaults to "right". */
  side?: "left" | "right";
}

export interface FeedbackOptions {
  /** Address of the Solvro Feedback service, for example `https://feedback.example.com`. */
  service: string;
  /** The application's public key. An empty one turns the widget off: nothing appears, and
   * `open()` does nothing. */
  app: string;
  /** Version of the application: letters, digits and `. _ + -`, up to 64. */
  release?: string;
  /** Language of the form. Defaults to Polish. */
  language?: FeedbackLocale;
  /** "auto" follows a `dark` or `light` class or a `data-theme` on `<html>`, then the system. */
  theme?: FeedbackTheme;
  /**
   * Who is signed in. Leave it `undefined` while that is not known yet, and pass `null` when
   * nobody is signed in. A draft stays when somebody signs in, and goes when they sign out or
   * somebody else signs in.
   */
  person?: FeedbackPerson | null;
  /** Template of the current page, such as `/quiz/[quizId]`. Never a real path. */
  route?: string | null | (() => string | null | undefined);
  /** Offer to add technical details. Off unless you turn it on; the person still decides. */
  details?: boolean | FeedbackDetailsOptions;
  /** The floating button. `false` hides it: open the form with `open()` instead. */
  button?: false | FeedbackButtonOptions;
  /** A report was accepted. */
  onSent?: (result: FeedbackSent) => void;
  /** Something failed. Only the code is given, never the content of the report. */
  onError?: (error: { code: FeedbackErrorCode }) => void;
  /** Replaces `window.fetch` for the service's requests, for example with the mock. */
  fetch?: typeof fetch;
  /** Makes a failure inside the browser happen on purpose. Meant for the mock. */
  simulate?: BrowserFailure;
}

/** One of our codes. A newer service may add others, so treat an unknown one as a failure. */
export type FeedbackErrorCode = ErrorCode | (string & {});

/**
 * What the application learns about a sent report. The rest of the service's answer concerns
 * only the person, and the form tells them: the private links, and that an earlier version
 * stays. The address on GitHub is almost never known yet, so it would only mislead.
 */
export interface FeedbackSent {
  number: string;
  /** "publishing": it becomes a public comment without a moderator. */
  state: "received" | "publishing";
}

export type BrowserFailure =
  "interface_failed" | "capture_failed" | "picture_unreadable" | "draft_not_saved";

export interface Feedback {
  /** Open the form, optionally with a kind already chosen. */
  open(options?: { kind?: FeedbackKind }): void;
  /** Close the form. The text stays as a draft. */
  close(): void;
  /** Change some settings, for example the signed-in person, the route or the language. */
  update(options: Partial<FeedbackOptions>): void;
  /** Delete everything the widget keeps in this browser. Call it when the person signs out. */
  clear(): void;
  /** Remove the widget and leave the page as it was. */
  destroy(): void;
}

/** What `GET /config` answers. */
export interface FeedbackConfig {
  name: string;
  kinds: FeedbackKind[];
  limits: FeedbackLimits;
  preview: null | { number: number; publishes: "directly" | "after_review" };
}

export interface FeedbackLimits {
  message_length: number;
  pictures: number;
  picture_bytes: number;
  pictures_bytes: number;
  picture_pixels: number;
  picture_side: number;
  spots: number;
}

/** What `GET /preview` answers. */
export interface FeedbackPreview {
  number: number;
  title: string;
  url: string;
  open: boolean;
}

export interface ReportSpot {
  what: string;
  under?: string;
  hook?: string;
  picture?: string;
}

export interface ReportDetails {
  browser?: string;
  system?: string;
  language?: string;
  window?: { width: number; height: number };
  pixel_density?: number;
  online?: boolean;
  errors?: { time: string; message: string; place?: string }[];
  errors_dropped?: number;
  values?: Record<string, FeedbackValue>;
  values_missing?: boolean;
}

/** The JSON part of a report. */
export interface Report {
  id: string;
  /** Earlier versions that were on their way when the person changed something, newest first. */
  replaces?: string[];
  /** A secret of this report, the same in every version. Without it nothing gets replaced. */
  correction_key: string;
  kind: FeedbackKind;
  message: string;
  language: FeedbackLocale;
  release?: string;
  page: { url: string; route?: string; title?: string };
  pictures?: { part: string; origin: "page" | "file"; hidden: number }[];
  spots?: ReportSpot[];
  person?: FeedbackPerson;
  details?: ReportDetails;
  trap?: string;
}
