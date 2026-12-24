import { FeedbackProvider, useFeedback } from "@solvro/feedback/react";
import type {
  FeedbackActions,
  FeedbackLocale,
  FeedbackOptions,
  FeedbackPerson,
} from "@solvro/feedback/react";
import { createMock, SITUATIONS, type MockService, type Situation } from "@solvro/feedback/mock";
import { useState } from "react";

const search = new URLSearchParams(location.search);
const ada: FeedbackPerson = {
  id: "u-42",
  name: "Ada Kowalska",
  email: "ada.kowalska@uczelnia.example",
};
const ewa: FeedbackPerson = { id: "u-43", name: "Ewa Nowak", email: "ewa.nowak@uczelnia.example" };
const people: Record<string, FeedbackPerson | null | undefined> = {
  ada,
  ewa,
  nobody: null,
  unknown: undefined,
};

declare global {
  interface Window {
    /** For browser tests: what the mock received and what the host was told. */
    playground: {
      mock: MockService;
      sent: string[];
      errors: string[];
      setPerson(name: string): void;
      setOptions(options: Partial<FeedbackOptions>): void;
      remove(): void;
      /** What `useFeedback` gives, for buttons a test adds to the page. */
      open?: FeedbackActions["open"];
    };
  }
}

const mock = createMock((search.get("situation") ?? "works") as Situation, {
  delay: Number(search.get("delay") ?? 250),
});
/** `?service=…&app=…` sends to a real service instead of the mock, see ../service. */
const service = search.get("service");
const target = service ? { service, app: search.get("app") ?? "" } : mock.options;
const sent: string[] = [];
const errors: string[] = [];

export function Demo() {
  const [situation, setSituation] = useState((search.get("situation") ?? "works") as Situation);
  const [person, setPerson] = useState(search.get("person") ?? "ada");
  const [shown, setShown] = useState(true);
  const [extra, setExtra] = useState<Partial<FeedbackOptions>>({});
  window.playground = {
    mock,
    sent,
    errors,
    setPerson,
    setOptions: setExtra,
    remove: () => setShown(false),
  };
  if (!shown) return <button>Następne pytanie</button>;

  return (
    <FeedbackProvider
      {...target}
      release="2026.12.1"
      language={search.get("lang") as FeedbackLocale}
      person={people[person]}
      route="/quiz/[quizId]"
      details={
        search.get("details") === "off"
          ? false
          : { values: () => ({ quiz: "Analiza matematyczna", pytanie: 7, offline: false }) }
      }
      onSent={({ number }) => void sent.push(number)}
      onError={({ code }) => void errors.push(code)}
      {...extra}
    >
      <header className="top">
        <b>Testownik</b>
        <nav>
          <a href="#quizy">Quizy</a>
          <a href="#oceny">Oceny</a>
          <a href="#grupy">Grupy</a>
        </nav>
        <span className="who">{people[person]?.name ?? "Zaloguj się"}</span>
      </header>
      <main>
        <h1>Analiza matematyczna</h1>
        <p className="soft">Pytanie 7 z 40, termin 24.12.2026</p>
        <div className="bar" role="img" aria-label="Postęp: 62 procent" />
        <div className="columns">
          <section className="card">
            <h2>Która funkcja jest ciągła w punkcie zero?</h2>
            <ul className="answers">
              {["f(x) = 1 / x", "f(x) = |x|", "f(x) = sgn(x)", "f(x) = [x]"].map((text, index) => (
                <li key={text}>
                  <label>
                    <input type="radio" name="answer" defaultChecked={index === 1} /> {text}
                  </label>
                </li>
              ))}
            </ul>
            <div className="row">
              <button className="press" data-testid="finish-quiz">
                Zakończ
              </button>
              <button className="press quiet">Następne pytanie</button>
            </div>
          </section>
          <aside className="card">
            <h2>Autor quizu</h2>
            <p>
              Jan Wiśniewski, <b>jan.wisniewski@</b>uczelnia.example
            </p>
            <p>Telefon do starosty: 600 100 200</p>
            <label>
              Twoja notatka
              <input defaultValue="Powtórzyć granice" />
            </label>
          </aside>
        </div>
        <section className="card" style={{ marginTop: 20 }}>
          <h2>Ustawienia makiety</h2>
          <div className="controls">
            <label>
              Sytuacja
              <select
                value={situation}
                onChange={(event) => {
                  const next = event.target.value as Situation;
                  mock.become(next);
                  setSituation(next);
                }}
              >
                {SITUATIONS.map((name) => (
                  <option key={name}>{name}</option>
                ))}
              </select>
            </label>
            <label>
              Zalogowana osoba
              <select value={person} onChange={(event) => setPerson(event.target.value)}>
                {Object.keys(people).map((name) => (
                  <option key={name}>{name}</option>
                ))}
              </select>
            </label>
            <Own />
          </div>
        </section>
      </main>
    </FeedbackProvider>
  );
}

function Own() {
  const { open, clear } = useFeedback();
  window.playground.open = open;
  return (
    <div className="row">
      <button className="press quiet" onClick={() => open({ kind: "question" })}>
        Zadaj pytanie
      </button>
      <button className="press quiet" onClick={clear}>
        Wyczyść dane formularza
      </button>
    </div>
  );
}
