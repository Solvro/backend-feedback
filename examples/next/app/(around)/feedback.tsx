"use client";

import { FeedbackProvider } from "@solvro/feedback/react";
import { createMock } from "@solvro/feedback/mock";
import { routeTemplate } from "@solvro/feedback/route";
import { useParams, usePathname } from "next/navigation";
import type { ReactNode } from "react";

// The mock stands in for the service, so this example runs without one.
const mock = createMock("works");

export function Feedback({ children }: { children: ReactNode }) {
  const path = usePathname();
  const params = useParams<Record<string, string | string[]>>();
  return (
    <FeedbackProvider {...mock.options} person={null} route={routeTemplate(path, params)}>
      {children}
    </FeedbackProvider>
  );
}
