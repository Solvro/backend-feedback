import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  type ReactElement,
  type ReactNode,
} from "react";
import { startFeedback, type Feedback, type FeedbackOptions } from "./index.ts";

export type * from "./types.ts";

export interface FeedbackProviderProps extends FeedbackOptions {
  children?: ReactNode;
}

export type FeedbackActions = Pick<Feedback, "open" | "close" | "clear">;

const FeedbackContext = createContext<FeedbackActions | null>(null);

/** Puts the feedback button on the page and gives `useFeedback` to everything inside. */
export function FeedbackProvider({ children, ...options }: FeedbackProviderProps): ReactElement {
  const feedback = useRef<Feedback | null>(null);
  const latest = useRef(options);
  latest.current = options;

  // Another service or application means another widget; other changes only update it.
  useEffect(() => {
    const started = startFeedback(latest.current);
    feedback.current = started;
    return () => {
      feedback.current = null;
      started.destroy();
    };
  }, [options.service, options.app]);

  // Inline callbacks change on every render, so compare what can be compared.
  const { person } = options;
  const known = useRef<string>(undefined);
  const settings = JSON.stringify([
    options.release,
    options.language,
    options.theme,
    person === undefined ? "?" : person,
    typeof options.route === "string" ? options.route : null,
    Boolean(options.details),
    options.button,
    options.simulate,
  ]);
  useEffect(() => {
    if (known.current !== undefined && known.current !== settings)
      feedback.current?.update(latest.current);
    known.current = settings;
  }, [settings]);

  const actions = useMemo<FeedbackActions>(
    () => ({
      open: (wanted) => {
        // Callbacks may have changed since the last visible update.
        feedback.current?.update(latest.current);
        feedback.current?.open(wanted);
      },
      close: () => feedback.current?.close(),
      clear: () => feedback.current?.clear(),
    }),
    [],
  );
  return <FeedbackContext.Provider value={actions}>{children}</FeedbackContext.Provider>;
}

/** Open the form from your own button, or clear the widget's data when someone signs out. */
export function useFeedback(): FeedbackActions {
  const actions = useContext(FeedbackContext);
  if (!actions) throw new Error("useFeedback needs a <FeedbackProvider> above it");
  return actions;
}
