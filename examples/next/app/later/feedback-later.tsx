"use client";

import type { Feedback, FeedbackKind } from "@solvro/feedback";
import { routeTemplate } from "@solvro/feedback/route";
import { useSession } from "@/lib/session";
import { useParams, usePathname } from "next/navigation";
import { useEffect, useRef } from "react";

const app = process.env.NEXT_PUBLIC_FEEDBACK_APP;
let widget: Feedback | undefined;

/** For your own buttons. `false`: the widget is not there, so offer another way. */
export function openFeedback(kind?: FeedbackKind): boolean {
  widget?.open({ kind });
  return Boolean(widget);
}

/** Call it when the person signs out. */
export function clearFeedback() {
  widget?.clear();
}

/** Put it once, beside your application and not around it. */
export function FeedbackLater() {
  const { user, loading } = useSession();
  const person = loading ? undefined : user;
  const route = routeTemplate(usePathname(), useParams());
  const latest = useRef({ person, route });

  useEffect(() => {
    latest.current = { person, route };
    widget?.update(latest.current);
  }, [person, route]);

  useEffect(() => {
    if (!app) return;
    let left = false;
    import("@solvro/feedback")
      .then(({ startFeedback }) => {
        if (left) return;
        widget = startFeedback({
          service: "https://feedback.example.com",
          app,
          release: process.env.NEXT_PUBLIC_RELEASE,
          ...latest.current,
        });
      })
      // Without a network or with a blocked file there is no button, and that is all.
      .catch((error: unknown) => console.warn("Feedback did not load", error));
    return () => {
      left = true;
      widget?.destroy();
      widget = undefined;
    };
  }, []);

  return null;
}
