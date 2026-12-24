import type { ReactNode } from "react";
import { Feedback } from "./feedback";

export default function Around({ children }: { children: ReactNode }) {
  return <Feedback>{children}</Feedback>;
}
