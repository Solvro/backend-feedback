import { startFeedback } from "@solvro/feedback";
import { createMock, type Situation } from "@solvro/feedback/mock";
import { useEffect, useRef } from "react";

/**
 * Every kind of value that a picture must not show. `?set=b` gives other values in the same
 * places, so that two pictures can be compared.
 */
const search = new URLSearchParams(location.search);
const b = search.get("set") === "b";
export const values = {
  text: b ? "qqq" : "sekret-tekst",
  email: b ? "x@y.pl" : "tajny@adres.example.com",
  number: b ? "7" : "918273",
  date: b ? "2001-02-03" : "1999-08-07",
  password: b ? "p" : "haslo-tajne",
  long: b ? "krótko" : "długi sekret\nw dwóch wierszach",
  option: b ? "Opcja B" : "Opcja tajna",
  editor: b ? "inne" : "sekret w edytorze",
  readonly: b ? "r" : "tylko-do-odczytu",
  disabled: b ? "d" : "wylaczone-pole",
  mail: b ? ["ola@", "b.pl"] : ["bardzo.dlugi.adres@", "poczta.example.com"],
  phone: b ? "71 000 00 00" : "+48 600 100 200",
  index: b ? "111222" : "266123",
  secret: b ? "Inny opis" : "Opis prywatny",
  component: b ? "z@z.pl" : "komponent@sekret.example",
  drawing: b ? "555444" : "987654321",
  person: b ? ["Ewa", "Nowak"] : ["Ada", "Kowalska"],
  combobox: b ? "Matematyka" : "Kierunek tajny",
};

declare global {
  interface Window {
    fields: { mock: ReturnType<typeof createMock>; values: typeof values };
  }
}

function WebPart() {
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!customElements.get("demo-card"))
      customElements.define(
        "demo-card",
        class extends HTMLElement {
          constructor() {
            super();
            this.attachShadow({ mode: "open" }).innerHTML =
              `<style>:host{display:block;padding:12px;border:1px solid #8aa}p{margin:0;height:48px;white-space:nowrap}</style><p>Kontakt: ${values.component}</p><slot></slot>`;
          }
        },
      );
    if (!customElements.get("demo-closed"))
      customElements.define(
        "demo-closed",
        class extends HTMLElement {
          constructor() {
            super();
            this.attachShadow({ mode: "closed" }).innerHTML = `<p>${values.secret}</p>`;
          }
        },
      );
  }, []);
  return (
    <>
      <demo-card ref={ref}>
        <span data-check="slot">Treść ze slotu</span>
      </demo-card>
      <demo-closed style={{ display: "block", height: 60 }} />
    </>
  );
}

declare module "react" {
  namespace JSX {
    interface IntrinsicElements {
      "demo-card": React.HTMLAttributes<HTMLElement> & { ref?: React.Ref<HTMLElement> };
      "demo-closed": React.HTMLAttributes<HTMLElement>;
    }
  }
}

export function Fields() {
  useEffect(() => {
    const mock = createMock((search.get("situation") ?? "works") as Situation, { delay: 20 });
    window.fields = { mock, values };
    const [first, last] = values.person;
    const widget = startFeedback({
      ...mock.options,
      person: { id: "u-42", name: `${first} ${last}`, email: "ja@example.com" },
    });
    return () => widget.destroy();
  }, []);
  return (
    <main style={{ paddingTop: 12, paddingBottom: 12, maxWidth: 1200 }}>
      <h1 data-check="title">Dane na stronie</h1>
      <div style={{ display: "grid", gap: 10, gridTemplateColumns: "repeat(auto-fit, 220px)" }}>
        <input defaultValue={values.text} aria-label="Tekst" />
        <input type="email" defaultValue={values.email} aria-label="E-mail" />
        <input type="number" defaultValue={values.number} aria-label="Liczba" />
        <input type="date" defaultValue={values.date} aria-label="Data" />
        <input type="password" defaultValue={values.password} aria-label="Hasło" />
        <textarea defaultValue={values.long} aria-label="Długi tekst" style={{ height: 60 }} />
        <select aria-label="Lista">
          <option>{values.option}</option>
        </select>
        <div
          className="editor"
          contentEditable
          suppressContentEditableWarning
          role="textbox"
          aria-label="Edytor"
        >
          {values.editor}
        </div>
        <input readOnly defaultValue={values.readonly} aria-label="Do odczytu" />
        <input disabled defaultValue={values.disabled} aria-label="Wyłączone" />
        <button role="combobox" aria-expanded="false" aria-controls="none" style={{ width: 220 }}>
          {values.combobox}
        </button>
        <input
          data-feedback-visible
          defaultValue="Widoczna 12345"
          aria-label="Jawne"
          data-check="shown"
        />
      </div>
      <div
        style={{
          display: "grid",
          gap: 10,
          gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))",
          marginTop: 10,
        }}
      >
        {/* Lines of a fixed height, so that both sets of values give the same page. */}
        <div className="lines">
          <p>
            Adres: {values.mail[0]}
            <b>{values.mail[1]}</b>
          </p>
          <p style={{ display: "flex" }}>
            <span>{values.mail[0]}</span>
            <span>{values.mail[1]}</span>
          </p>
          <p>
            Numer indeksu: <span>{values.index}</span>
          </p>
          <p>Telefon: {values.phone}</p>
          <p data-check="date">Termin: 24.12.2026 i 2026-12-24</p>
          <p>
            Witaj, <b>{values.person[0]}</b> <i>{values.person[1]}</i>
          </p>
          <p data-check="visible" data-feedback-visible>
            Kod kursu 12345
          </p>
          <p data-feedback-visible>
            <span data-feedback-hide>{values.secret}</span>
          </p>
          <label>
            <input type="checkbox" defaultChecked /> Zgoda
          </label>
        </div>
        <div>
          <div data-feedback-hide style={{ height: 40 }}>
            <span data-feedback-visible>{values.secret}</span>
          </div>
          <WebPart />
          <svg viewBox="0 0 280 60" width="280" height="60" role="img" aria-label="Wykres">
            <rect x="0" y="10" width="40" height="40" fill="#408cff" />
            <text x="50" y="35" fontSize="16" fill="currentColor">
              Nr {values.drawing}
            </text>
          </svg>
          <iframe
            title="Ramka"
            srcDoc={`<p>${values.secret}</p>`}
            style={{ width: 260, height: 60, border: 0 }}
          />
          <img src="/photo.svg" alt="" width="160" height="90" />
        </div>
      </div>
    </main>
  );
}
