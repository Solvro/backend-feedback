/**
 * The script-tag build. Settings come from the tag's `data-*` attributes; everything else is
 * available as `window.SolvroFeedback` once the "solvro-feedback" event was dispatched.
 */
import { startFeedback } from "./index.ts";
import { routeTemplate } from "./route.ts";
import type { Feedback, FeedbackLocale, FeedbackPerson, FeedbackTheme } from "./types.ts";

export interface SolvroFeedbackGlobal {
  start: typeof startFeedback;
  routeTemplate: typeof routeTemplate;
  /** The widget started by the tag itself, when it has `data-service` and `data-app`. */
  widget?: Feedback;
  /** Tell the tag's widget who is signed in, or `null` for nobody. Without this it cannot offer
   * to add an email, cover the person's name in pictures, or delete a draft on sign-out. */
  setPerson(person: FeedbackPerson | null): void;
}

declare global {
  interface Window {
    SolvroFeedback?: SolvroFeedbackGlobal;
  }
}

const api: SolvroFeedbackGlobal = {
  start: startFeedback,
  routeTemplate,
  setPerson: (person) => api.widget?.update({ person }),
};
window.SolvroFeedback = api;

const { service, app, release, language, theme, side, label, details, route } =
  document.querySelector<HTMLScriptElement>("script[data-service][data-app]")?.dataset ?? {};
if (service)
  api.widget = startFeedback({
    service,
    app: app!,
    release,
    route,
    language: language as FeedbackLocale | undefined,
    theme: theme as FeedbackTheme | undefined,
    details: details !== undefined,
    button: { label, side: side as "left" | undefined },
  });
dispatchEvent(new CustomEvent("solvro-feedback", { detail: api }));
