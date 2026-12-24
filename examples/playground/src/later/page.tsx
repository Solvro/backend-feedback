import { useState } from "react";
import { clearFeedback, FeedbackLater, openFeedback } from "../../../next/app/later/feedback-later";

/** An application that loads the widget later, beside itself. */
export function Later() {
  const [answers, setAnswers] = useState(0);
  const [shown, setShown] = useState(true);
  const [failed, setFailed] = useState(false);
  return (
    <main>
      <h1>Analiza matematyczna</h1>
      <button className="press" onClick={() => setAnswers(answers + 1)}>
        Odpowiedzi: {answers}
      </button>
      <button className="press quiet" onClick={() => setFailed(!openFeedback("question"))}>
        Zadaj pytanie
      </button>
      <button
        className="press quiet"
        onClick={() => {
          clearFeedback();
          setShown(false);
        }}
      >
        Zabierz przycisk
      </button>
      {failed && <a href="mailto:kn@example.com">Napisz do nas</a>}
      {shown && <FeedbackLater />}
    </main>
  );
}
