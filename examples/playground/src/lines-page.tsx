import { useEffect } from "react";
import { capturePage } from "../../../packages/feedback/src/picture/capture.ts";
import { addMessages } from "../../../packages/feedback/src/i18n.ts";
import { ui } from "../../../packages/feedback/src/locales/ui.ts";
import { FONTS, LINES, ODD_LINES, ORDINARY, person } from "./lines.ts";

/** One row of something drawn: a line of text, or covers standing in it. */
export interface Row {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

declare global {
  interface Window {
    lines: {
      take(): Promise<{ picture: string; hidden: number }>;
      /** Rows drawn in every box, in a picture given as base64. */
      rows(picture: string): Promise<Record<string, Row[]>>;
    };
  }
}

addMessages(ui);
const boxes = () => [...document.querySelectorAll<HTMLElement>("[data-lines]")];

async function rows(picture: string) {
  const bytes = Uint8Array.from(atob(picture), (letter) => letter.charCodeAt(0));
  const image = await createImageBitmap(new Blob([bytes]));
  const canvas = document.createElement("canvas");
  canvas.width = image.width;
  canvas.height = image.height;
  const context = canvas.getContext("2d", { willReadFrequently: true })!;
  context.drawImage(image, 0, 0);
  const scale = image.width / document.documentElement.clientWidth;
  const found: Record<string, Row[]> = {};
  for (const box of boxes()) {
    const { left, top, width, height } = box.getBoundingClientRect();
    const [x, y, w, h] = [left, top, width, height].map((side) => Math.round(side * scale)) as [
      number,
      number,
      number,
      number,
    ];
    const { data } = context.getImageData(x, y, w, h);
    const list: Row[] = [];
    let row: Row | undefined;
    for (let line = 0; line < h; line++) {
      let first = -1;
      let last = -1;
      for (let at = 0; at < w; at++)
        // The boxes are white. Thin grey letters are paler on Linux than on macOS.
        if (data[(line * w + at) * 4]! < 200) {
          if (first < 0) first = at;
          last = at;
        }
      if (first < 0) row = undefined;
      else if (row) {
        row.bottom = line / scale;
        row.left = Math.min(row.left, first / scale);
        row.right = Math.max(row.right, last / scale);
      } else
        list.push(
          (row = {
            top: line / scale,
            bottom: line / scale,
            left: first / scale,
            right: last / scale,
          }),
        );
    }
    // Dots and tails of letters are not rows of their own.
    found[box.dataset.lines!] = list.filter((one) => one.bottom - one.top >= 5);
  }
  return found;
}

/** Text that only just fits, in several fonts; see `lines.ts`. */
export function Lines() {
  useEffect(() => {
    window.lines = {
      rows,
      async take() {
        const { blob, hidden } = await capturePage({
          host: document.querySelector("#host")!,
          person,
          signal: new AbortController().signal,
        });
        let letters = "";
        for (const byte of new Uint8Array(await blob.arrayBuffer()))
          letters += String.fromCharCode(byte);
        return { picture: btoa(letters), hidden };
      },
    };
  }, []);
  const search = new URLSearchParams(location.search);
  const ordinary = search.get("ordinary");
  const shown = ordinary
    ? ORDINARY[ordinary]!.html.map((html, index) => [String(index), { html }] as const)
    : Object.entries(search.has("odd") ? ODD_LINES : LINES);
  const font = FONTS[search.get("font") ?? "Montserrat"]!;
  return (
    <main
      style={{
        maxWidth: "none",
        padding: 8,
        display: "grid",
        gridTemplateColumns: ordinary ? "repeat(6, 200px)" : "repeat(4, 300px)",
        gap: 8,
        background: "#ccc",
        color: "#000",
        ...font,
      }}
    >
      <div id="host" style={{ position: "absolute" }} />
      {shown.map(([name, { html }]) => (
        <div
          key={name}
          data-lines={name}
          style={{ height: ordinary ? 142 : 150, background: "#fff", overflow: "hidden" }}
          dangerouslySetInnerHTML={{ __html: html }}
        />
      ))}
    </main>
  );
}
