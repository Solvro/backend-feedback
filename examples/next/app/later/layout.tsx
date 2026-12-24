import type { ReactNode } from "react";
import { FeedbackLater } from "./feedback-later";

export default function Later({ children }: { children: ReactNode }) {
  return (
    <>
      {children}
      <FeedbackLater />
    </>
  );
}
