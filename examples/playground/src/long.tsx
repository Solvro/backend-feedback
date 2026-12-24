import { startFeedback } from "@solvro/feedback";
import { createMock } from "@solvro/feedback/mock";
import { useEffect } from "react";

const words =
  "granica ciąg funkcja pochodna całka szereg zbieżność dowód twierdzenie założenie wykres punkt".split(
    " ",
  );
const sentence = (seed: number) =>
  Array.from({ length: 14 }, (_, index) => words[(seed * 7 + index * 5) % words.length]).join(" ");

/** The longest page of the playground: 1,500 questions, about 20,000 elements. */
export function Long() {
  useEffect(() => {
    const widget = startFeedback(createMock("works").options);
    return () => widget.destroy();
  }, []);
  return (
    <main>
      <h1>Wszystkie pytania</h1>
      {Array.from({ length: 1500 }, (_, index) => (
        <section className="card" key={index} style={{ marginBottom: 12 }}>
          <h2>Pytanie {index + 1}</h2>
          <p>{sentence(index)}</p>
          <ul className="answers">
            {[1, 2, 3].map((answer) => (
              <li key={answer}>
                <label>
                  <input type="checkbox" /> <span>{sentence(index + answer)}</span>
                </label>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </main>
  );
}
