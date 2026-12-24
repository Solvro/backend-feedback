import { fetchAsDataUrl } from "./images.ts";

const files = new Map<string, Promise<string | undefined>>();
const sheets = new Map<string, Promise<CSSRuleList | undefined>>();

const plain = (value: string) => value.replace(/["']/g, "").trim().toLowerCase();

/** Rules of a style sheet; one from another website is read again as text. */
async function rulesOf(sheet: CSSStyleSheet): Promise<CSSRuleList | undefined> {
  try {
    return sheet.cssRules;
  } catch {
    const { href } = sheet;
    if (!href) return undefined;
    let rules = sheets.get(href);
    if (!rules) {
      rules = (async () => {
        try {
          const response = await fetch(href, { signal: AbortSignal.timeout(2500) });
          const copy = new CSSStyleSheet();
          copy.replaceSync(
            (await response.text()).replace(
              /url\((["']?)(?!data:)([^"')]+)\1\)/g,
              (_, _quote, url: string) => `url("${new URL(url, href).href}")`,
            ),
          );
          return copy.cssRules;
        } catch {
          return undefined;
        }
      })();
      sheets.set(href, rules);
    }
    return rules;
  }
}

async function fontFaces(): Promise<{ rule: CSSFontFaceRule; base: string }[]> {
  const found: { rule: CSSFontFaceRule; base: string }[] = [];
  const read = async (sheet: CSSStyleSheet, rules: CSSRuleList | undefined): Promise<void> => {
    for (const rule of rules ?? []) {
      if (rule instanceof CSSFontFaceRule)
        found.push({ rule, base: sheet.href ?? document.baseURI });
      else if (rule instanceof CSSImportRule && rule.styleSheet)
        await read(rule.styleSheet, await rulesOf(rule.styleSheet));
      else if ("cssRules" in rule) await read(sheet, rule.cssRules as CSSRuleList);
    }
  };
  for (const sheet of [...document.styleSheets, ...document.adoptedStyleSheets])
    await read(sheet, await rulesOf(sheet));
  return found;
}

/** What tells two faces of one page apart. */
export interface Face {
  family: string;
  weight: string;
  style: string;
  /** First and last character of every part. */
  range: [number, number][];
}

/** `U+26`, `U+0-7F` and `U+4??` as numbers; no range means every character. */
function readRange(text: string): [number, number][] {
  const parts = [...text.matchAll(/U\+([\da-f]*)(\?*)(?:-([\da-f]+))?/gi)];
  if (!parts.length) return [[0, 0x10ffff]];
  return parts.map(([, digits = "", open = "", last]) => [
    parseInt(digits + open.replaceAll("?", "0"), 16),
    parseInt(last ?? digits + open.replaceAll("?", "f"), 16),
  ]);
}

const WEIGHTS: Record<string, string> = { "": "400", normal: "400", bold: "700" };

export const describeFace = (
  family: string,
  weight: string,
  style: string,
  range: string,
): Face => ({
  family: plain(family),
  weight: WEIGHTS[weight] ?? weight,
  style: style || "normal",
  range: readRange(range),
});

export const isSameFace = (one: Face, other: Face): boolean =>
  one.family === other.family &&
  one.weight === other.weight &&
  one.style === other.style &&
  one.range.length === other.range.length &&
  one.range.every(([first, last], index) => {
    const [otherFirst, otherLast] = other.range[index]!;
    return first === otherFirst && last === otherLast;
  });

/** `@font-face` rules, with the files inside, for what the page has loaded of these families. */
export async function fontRulesFor(families: ReadonlySet<string>): Promise<string> {
  const loaded: Face[] = [];
  for (const { status, family, weight, style, unicodeRange } of document.fonts)
    if (status === "loaded" && families.has(plain(family)))
      loaded.push(describeFace(family, weight, style, unicodeRange));
  if (!loaded.length) return "";

  const parts = (await fontFaces()).map(async ({ rule, base }) => {
    const read = (name: string) => rule.style.getPropertyValue(name);
    const face = describeFace(
      read("font-family"),
      read("font-weight"),
      read("font-style"),
      read("unicode-range"),
    );
    if (!families.has(face.family)) return "";
    // A face for some characters only is left out unless the page uses it: a large family has
    // over a hundred. One for the whole alphabet comes along even without a match.
    if (read("unicode-range") && !loaded.some((other) => isSameFace(face, other))) return "";
    const url = /url\((["']?)([^"')]+)\1\)/.exec(read("src"))?.[2];
    if (!url) return "";
    const address = url.startsWith("data:") ? url : new URL(url, base).href;
    let file = files.get(address);
    if (!file) files.set(address, (file = fetchAsDataUrl(address)));
    const data = await file;
    if (!data) {
      files.delete(address);
      return "";
    }
    const rest = ["font-weight", "font-style", "font-stretch", "unicode-range"]
      .map((name) => [name, read(name)])
      .filter(([, value]) => value)
      .map(([name, value]) => `${name}:${value};`)
      .join("");
    return `@font-face{font-family:${read("font-family")};${rest}src:url("${data}")}`;
  });
  return (await Promise.all(parts)).join("");
}

export const familiesOf = (value: string): string[] => value.split(",").map(plain);
