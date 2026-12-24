import type { Recorder } from "./recorder.ts";
import type { FeedbackKind, FeedbackOptions } from "./types.ts";

/** What the always-present part of the widget offers to the lazily loaded form. */
export interface Shell {
  /** The current settings; read them again whenever they matter. */
  readonly options: FeedbackOptions;
  /** Our element in the page. Nothing inside it ever gets into a picture. */
  readonly host: HTMLElement;
  /** The themed container inside the shadow root. */
  readonly root: HTMLElement;
  readonly recorder: Recorder | undefined;
  /** Tell the host application about a failure: only the code. */
  report(code: string): void;
  /** The button in the corner of the page. */
  readonly button: HTMLElement;
  /** Take the button away, or show it again. */
  hide(hidden: boolean): void;
}

/** The same, with what the form adds for its own parts. */
export interface FormShell extends Shell {
  /** The form is above a native modal dialog, which cannot be pointed at from there. */
  readonly lifted: boolean;
  /** The form was opened or closed. */
  shown(open: boolean): void;
}

/** Where the form was opened from: what the event went through, and what had focus. */
export type Origin = readonly [path: EventTarget[] | undefined, active: Element | null];

export interface FormHandle {
  open(options?: { kind?: FeedbackKind }, from?: Origin): void;
  close(): void;
  /** Settings changed. */
  refresh(): void;
  /** Forget text, pictures and choices. */
  clear(): void;
  destroy(): void;
}
