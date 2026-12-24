import { useEffect } from "react";
import { capturePage, describeTarget } from "../../../packages/feedback/src/picture/capture.ts";
import { addMessages } from "../../../packages/feedback/src/i18n.ts";
import { ui } from "../../../packages/feedback/src/locales/ui.ts";
import { READABLE, SECRETS, WAYS, type Group } from "./ways.ts";

interface Drawn {
  picture: string;
  /** Everything the finished drawing was made from. */
  source: string;
  hidden: number;
  /** What pointing at each element would say. */
  words: string;
}

declare global {
  interface Window {
    ways: {
      compare(group: Group, name: string): Promise<{ same: boolean } & Record<"a" | "b", Drawn>>;
      read(name: string): Promise<Drawn>;
    };
  }
}

addMessages(ui);
let source = "";
const serialize = XMLSerializer.prototype.serializeToString;
XMLSerializer.prototype.serializeToString = function (node) {
  const text = serialize.call(this, node);
  // A drawing in which hidden text turns up is thrown away, and a new one is begun.
  source = text.includes("<foreignObject") ? text : source + text;
  return text;
};

async function draw(html: string, then?: (root: HTMLElement) => void): Promise<Drawn> {
  const root = document.querySelector<HTMLElement>("#way")!;
  root.innerHTML = html;
  then?.(root);
  await Promise.all(
    [...root.querySelectorAll("img")].map((image) => image.decode().catch(() => {})),
  );
  const input = {
    host: document.querySelector("#host")!,
    person: null,
    signal: new AbortController().signal,
  };
  let words = "";
  for (const element of root.querySelectorAll("*"))
    words += `${JSON.stringify(await describeTarget(element, input))}\n`;
  source = "";
  const { blob, hidden } = await capturePage(input);
  const image = await createImageBitmap(blob);
  const canvas = new OffscreenCanvas(image.width, image.height);
  const context = canvas.getContext("2d")!;
  context.drawImage(image, 0, 0);
  const { data } = context.getImageData(0, 0, image.width, image.height);
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", data));
  root.replaceChildren();
  return { picture: hash.join(), source, hidden, words };
}

/** One case of `ways.ts` at a time; the test asks for them. */
export function Ways() {
  useEffect(() => {
    window.ways = {
      async compare(group, name) {
        const { html, then } = WAYS[group][name]!;
        const both = [];
        for (const set of ["a", "b"] as const)
          both.push(await draw(html(SECRETS[set]), (root) => then?.(root, SECRETS[set])));
        const [a, b] = both as [Drawn, Drawn];
        return { same: a.picture === b.picture, a, b };
      },
      read: (name) => draw(READABLE[name]!.html),
    };
  }, []);
  return (
    <main style={{ font: "16px/1.5 monospace", padding: 20 }}>
      <h1 style={{ fontSize: 20 }}>Początek:</h1>
      <div id="host" />
      <div id="way" />
      <p>Koniec strony</p>
    </main>
  );
}
