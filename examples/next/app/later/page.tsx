"use client";

import { openFeedback } from "./feedback-later";

export default function Page() {
  return (
    <button onClick={() => openFeedback("question") || location.assign("mailto:kn@example.com")}>
      Zadaj pytanie
    </button>
  );
}
