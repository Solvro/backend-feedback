import type { CSSProperties } from "react";

export const person = { id: "u-42", name: "Ada Kowalska", email: "ada.kowalska@uczelnia.example" };

export const FONTS: Record<string, CSSProperties> = {
  Montserrat: { font: '500 14.4px/1.7 "Montserrat Variable"' },
  "Montserrat, wide": { font: '700 13px/1.8 "Montserrat Variable"', letterSpacing: "0.31px" },
  serif: { font: "15.3px/1.6 Georgia, serif" },
  system: { font: "14px/1.7 system-ui, sans-serif", letterSpacing: "-0.011em" },
  mono: { font: "12.6px/1.8 monospace", wordSpacing: "0.7px" },
};

const LONG =
  "Rozpoznawanie i przetwarzanie obrazów w systemach wbudowanych, laboratorium prowadzi zespół z budynku obok";
const EMAIL = "jan.nowak@uczelnia.example";

/** `covers`: something in the text has to be covered, so only the lines can be compared. */
export const LINES: Record<string, { html: string; covers?: number }> = {
  // The width of these is exactly the width of the text, down to a fraction of a pixel.
  "as wide as the text": {
    html: `<div style="width:max-content">Psychologia uczenia się</div><div style="width:max-content">Rozpoznawanie i przetwarzanie obrazów</div>`,
  },
  "a flexible row": {
    html: `<div style="display:flex"><div><p style="margin:0">Psychologia uczenia się</p><small>PUS</small></div></div>`,
  },
  "a small box in a line": {
    html: `<span style="display:inline-block">Analiza i bazy danych</span> <span style="display:inline-block">Teoria grafów</span>`,
  },
  "a table": {
    html: `<table style="border-spacing:0"><tr><td>Sztuczna inteligencja i</td><td>dalej tutaj</td></tr></table>`,
  },
  "an email at the end": {
    html: `<div style="width:max-content">Pytania: ${EMAIL}</div><div style="width:max-content">Dyżur w sali 12</div>`,
    covers: 1,
  },
  "a name at the end": {
    html: `<div style="width:max-content">Autorka quizu to Ada Kowalska</div><div style="width:max-content">Ostatnia zmiana wczoraj</div>`,
    covers: 1,
  },
  "a name in the middle": {
    html: `<div style="width:max-content">Quiz Ada Kowalska wczoraj</div>`,
    covers: 1,
  },
  "a paragraph": { html: `<p style="margin:0;width:231.37px">${LONG}</p>` },
  "a paragraph with an email": {
    html: `<p style="margin:0;width:231.37px">Zapisy na laboratorium prowadzi ${EMAIL} do końca tygodnia, potem sekretariat w budynku obok</p>`,
    covers: 1,
  },
  "balanced lines": { html: `<p style="margin:0;width:260px;text-wrap:balance">${LONG}</p>` },
  "lines in the middle": {
    html: `<p style="margin:0;width:247.6px;text-align:center">${LONG}</p>`,
  },
  "lines at the right": { html: `<p style="margin:0;width:247.6px;text-align:right">${LONG}</p>` },
  "straight edges": { html: `<p style="margin:0;width:247.6px;text-align:justify">${LONG}</p>` },
  "marked words": {
    html: `<p style="margin:0;width:231.37px">Rozpoznawanie <b>i przetwarzanie obrazów</b> w <code style="padding:0 6px;font-size:.9em">systemach wbudowanych</code>, laboratorium <i>prowadzi zespół</i> z budynku</p>`,
  },
  "around a picture": {
    html: `<div style="width:280px"><div style="float:left;width:80px;height:40px"></div>${LONG}</div>`,
  },
  "an indented start": {
    html: `<p style="margin:0;width:231.37px;text-indent:30px">${LONG}</p>`,
  },
  "written line by line": {
    html: `<div style="white-space:pre-line;width:max-content">Pierwszy wiersz\nDrugi, trochę dłuższy wiersz\nTrzeci</div>`,
  },
  "kept spaces": {
    html: `<div style="white-space:pre-wrap;width:200.4px">Rozpoznawanie   i przetwarzanie obrazów\n  w systemach wbudowanych</div>`,
  },
  "made smaller": {
    html: `<div style="transform:scale(.83);transform-origin:0 0;width:max-content">Rozpoznawanie i przetwarzanie obrazów</div>`,
  },
  "cut off": {
    html: `<div style="width:150.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">Rozpoznawanie i przetwarzanie</div>`,
  },
};

const WORDS =
  "Rozpoznawanie i przetwarzanie obrazów w systemach wbudowanych laboratorium prowadzi zespół z budynku obok potem sekretariat a do końca tygodnia zapisy na zajęcia ważne".split(
    " ",
  );
const PHONE = "123 456 789";
/** Thirty ordinary paragraphs of different widths and words. */
export const HOW_MANY = 30;
const paragraphs = (style: string, middle = "", change = (text: string) => text) =>
  Array.from({ length: HOW_MANY }, (_, index) => {
    const words = Array.from(
      { length: 13 },
      (_, at) => WORDS[(index * 7 + at * 5 + ((at * at * index) % 11)) % WORDS.length]!,
    );
    if (middle) words.splice(6, 0, middle);
    return `<p style="margin:0;width:${(120 + index * 2.61).toFixed(2)}px;${style}">${change(words.join(" "))}</p>`;
  });

/** Paragraphs in which nothing but the value in the middle needs a cover. */
export const ORDINARY: Record<string, { html: string[]; covers?: number; inFirefox?: number }> = {
  "divided words": { html: paragraphs("hyphens:auto") },
  "divided words, straight edges": { html: paragraphs("hyphens:auto;text-align:justify") },
  "divided words and an email": { html: paragraphs("hyphens:auto", EMAIL), covers: 1 },
  "divided words at the right, and a number": {
    html: paragraphs("hyphens:auto;text-align:right", PHONE),
    covers: 1,
  },
  "marked places to divide": {
    html: paragraphs("", "", (text) => text.replace(/(\S{4})(\S{4})/g, "$1&shy;$2")),
  },
  "a number, at the right": { html: paragraphs("text-align:right", PHONE), covers: 1 },
  "a number, in the middle": { html: paragraphs("text-align:center", PHONE), covers: 1 },
  "two values, at the right": {
    html: paragraphs("text-align:right", `${PHONE} oraz ${EMAIL}`),
    covers: 2,
  },
  "a number, from right to left": { html: paragraphs("direction:rtl", PHONE), covers: 1 },
  "a number, straight edges": { html: paragraphs("text-align:justify", PHONE), covers: 1 },
  "a link, straight edges": {
    html: paragraphs("text-align:justify", '<a href="#">zobacz</a>'),
    // Behind a link at the end of a line Firefox leaves room for a space that is not there.
    // It cannot be repeated, so these paragraphs are covered whole.
    inFirefox: 2,
  },
  "small, thin and pale": {
    html: paragraphs("font-size:11px;font-weight:300;color:#777", PHONE),
    covers: 1,
  },
  "straight edges in a font of a typewriter": {
    html: paragraphs("font-family:monospace;text-align:justify", PHONE),
    covers: 1,
  },
};

const STAFF = `Zapisy na laboratorium prowadzi ${EMAIL} do końca tygodnia, a potem Ada Kowalska w budynku obok`;

/**
 * Lines the copy may not be able to repeat. Then it covers all of them: text in another place
 * would stand where the page shows something else.
 */
export const ODD_LINES: Record<string, { html: string }> = {
  columns: { html: `<p style="margin:0;width:280px;columns:2;column-gap:12px">${STAFF}</p>` },
  "a large first letter": {
    html: `<style>.odd-letter::first-letter{font-size:3.2em;float:left;line-height:1}</style><p class="odd-letter" style="margin:0;width:260px">${STAFF}</p>`,
  },
  "a larger first line": {
    html: `<style>.odd-line::first-line{font-size:1.5em}</style><p class="odd-line" style="margin:0;width:290px">${STAFF}</p>`,
  },
  "from top to bottom": {
    html: `<p style="margin:0;writing-mode:vertical-rl;height:140px">${STAFF}</p>`,
  },
  "cut after two lines": {
    html: `<p style="margin:0;width:231.37px;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden">${STAFF}</p>`,
  },
  "words above words": {
    html: `<p style="margin:0;width:260px"><ruby>Rozpoznawanie<rt>nauka</rt></ruby> i przetwarzanie obrazów, prowadzi <ruby>${EMAIL}<rt>adres</rt></ruby> od jutra</p>`,
  },
  "around a circle": {
    html: `<div style="width:290px"><div style="float:left;width:100px;height:100px;shape-outside:circle()"></div>${STAFF}</div>`,
  },
  "turned around": {
    html: `<p style="margin:10px 20px;width:231.37px;transform:rotate(4deg)">${STAFF}</p>`,
  },
};
