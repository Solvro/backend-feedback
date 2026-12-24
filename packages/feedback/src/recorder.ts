/** An error as it happened. It stays in memory; cleaning happens in details.ts. */
export interface RecordedError {
  time: string;
  message: string;
  stack?: string;
}

export interface Recorder {
  readonly errors: readonly RecordedError[];
  /** How many older errors were forgotten. */
  readonly dropped: number;
  destroy(): void;
}

/** The parts of the page the recorder touches; tests supply their own. */
export interface RecorderEnvironment {
  console: Pick<Console, "error">;
  target: Pick<EventTarget, "addEventListener" | "removeEventListener">;
}

export const MAX_ERRORS = 20;

function text(value: unknown): string {
  if (value instanceof Error) return `${value.name}: ${value.message}`;
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return typeof value;
  }
}

/** Remember the last errors of the page. The page keeps logging them exactly as before. */
export function recordErrors(
  { console: target, target: page }: RecorderEnvironment = { console, target: window },
): Recorder {
  const errors: RecordedError[] = [];
  let dropped = 0;
  let active = true;

  function add(message: () => string, cause: unknown) {
    try {
      errors.push({
        time: new Date().toISOString(),
        message: message().slice(0, 2000),
        stack: cause instanceof Error ? cause.stack?.slice(0, 4000) : undefined,
      });
      if (errors.length > MAX_ERRORS) {
        errors.shift();
        dropped++;
      }
    } catch {
      /* Remembering an error must never cause another one. */
    }
  }

  const original = target.error;
  const wrapped: Console["error"] = function (this: unknown, ...values: unknown[]) {
    if (active)
      add(
        () => values.map(text).join(" "),
        values.find((value) => value instanceof Error),
      );
    return original.apply(this as Console, values);
  };
  target.error = wrapped;

  const onError = (event: Event) => {
    const { message, error } = event as ErrorEvent;
    // A picture or script that failed to load is an error event without a message.
    if (message || error) add(() => (error ? text(error) : message), error);
  };
  const onRejection = (event: Event) => {
    const { reason } = event as PromiseRejectionEvent;
    add(() => text(reason), reason);
  };
  page.addEventListener("error", onError);
  page.addEventListener("unhandledrejection", onRejection);

  return {
    errors,
    get dropped() {
      return dropped;
    },
    destroy() {
      active = false;
      // Another tool may have wrapped the console after us; then its chain stays intact.
      if (target.error === wrapped) target.error = original;
      page.removeEventListener("error", onError);
      page.removeEventListener("unhandledrejection", onRejection);
      errors.length = 0;
    },
  };
}
