import { t, type Message } from "../i18n.ts";
import type { FeedbackPerson, ReportSpot } from "../types.ts";
import { isClose, over, pageColour, readColour, type Colour } from "./color.ts";
import { isGone, isPane, mayHideText, skipsContent } from "./hiding.ts";
import type { Pace } from "./pace.ts";
import { scanPage, type Area, type Scan } from "./scan.ts";
import { coverText } from "./sensitive.ts";
import {
  drawnChildren,
  drawnParent,
  insidePrivate,
  isField,
  isInputButton,
  isPrivate,
} from "./tree.ts";

const HOOKS = ["data-feedback-name", "data-testid", "data-test-id", "data-test", "data-cy"];
const KINDS: [string, Message][] = [
  ["button,[role=button],input[type=button],input[type=submit],summary,[role=tab]", "what.button"],
  ["[role=menuitem],[role=menu]", "what.menu"],
  ["a[href],[role=link]", "what.link"],
  [
    "input[type=checkbox],input[type=radio],[role=checkbox],[role=radio],[role=switch]",
    "what.choice",
  ],
  ["select,[role=combobox],[role=listbox]", "what.list"],
  ["input,textarea,[contenteditable],[role=textbox],[role=searchbox]", "what.field"],
  ["h1,h2,h3,h4,h5,h6,[role=heading]", "what.heading"],
  ["img,svg,canvas,picture,[role=img]", "what.picture"],
  ["video,audio", "what.video"],
  ["table,[role=table],[role=grid]", "what.table"],
  ["li,[role=listitem],tr,[role=row]", "what.item"],
  ["dialog,[role=dialog],[role=alertdialog]", "what.dialog"],
  ["p,span,label,td,th,dt,dd,strong,em,b,i,small,blockquote,pre,code", "what.text"],
];

const tidy = (text: string) => text.replace(/\s+/g, " ").trim();
const cut = (text: string, length: number) =>
  text.length > length ? `${text.slice(0, length - 1).trimEnd()}…` : text;

/** Finds the words of an element that a person can read, covered like in the picture. */
class Words {
  private readonly scan: Scan;
  private readonly host: Element;

  constructor(scan: Scan, host: Element) {
    this.scan = scan;
    this.host = host;
  }

  /** Without values of fields, private parts and whatever the page may be hiding. */
  of(element: Element, limit = 400): string {
    if (isUnsure(element)) return "";
    let text = "";
    const read = (node: Node) => {
      if (text.length > limit) return;
      if (node instanceof Text) text += this.shown(node);
      else if (
        node instanceof Element &&
        !isPrivate(node) &&
        !isField(node) &&
        !/^(SCRIPT|STYLE|TEMPLATE|NOSCRIPT)$/i.test(node.tagName)
      ) {
        const style = getComputedStyle(node);
        if (!(node instanceof SVGElement) && isGone(node, style)) return;
        if (mayHideText(style) || skipsContent(style)) return;
        for (const child of drawnChildren(node)) read(child);
        text += " ";
      }
    };
    if (!skipsContent(getComputedStyle(element)))
      for (const child of drawnChildren(element)) read(child);
    return tidy(text);
  }

  cover = (text: string) => coverText(text, this.scan.person, t("mask.hidden"));

  private shown(node: Text): string {
    const range = document.createRange();
    range.selectNodeContents(node);
    const box = [...range.getClientRects()].find(({ width, height }) => width && height);
    const parent = drawnParent(node);
    if (!box || !parent || this.blendsIn(parent, box)) return "";
    const plan = this.scan.texts.get(node);
    // Not on the screen, for example a heading further up.
    if (!plan) return this.cover(node.data);
    if (plan.data !== node.data || !this.isOnTop(node, parent, box)) return "";
    let text = "";
    let at = 0;
    for (const { start, end, first } of plan.covers) {
      text += plan.data.slice(at, start) + (first ? t("mask.hidden") : "");
      at = end;
    }
    return text + plan.data.slice(at);
  }

  /** Does anything behind the text have its colour? The picture that would show it is not drawn
   * yet, so one end of a gradient is enough to leave the text out. */
  private blendsIn(parent: Element, box: DOMRect): boolean {
    const style = getComputedStyle(parent);
    const drawing = parent instanceof SVGElement;
    const text = readColour(
      drawing ? style.fill : style.getPropertyValue("-webkit-text-fill-color") || style.color,
    );
    const around: Element[] = [];
    for (let at: Element | null = parent; at; at = drawnParent(at)) around.push(at);
    const all = (parent.getRootNode() as Document | ShadowRoot).elementsFromPoint(
      box.left + Math.min(box.width / 2, 8),
      box.top + box.height / 2,
    );
    // Boxes that only lie behind the text, and then everything it is in.
    const behind = all.slice(all.indexOf(parent) + 1).filter((at) => !around.includes(at));
    const layers: CSSStyleDeclaration[] = [];
    for (const at of [...(all.includes(parent) ? behind : []), ...around]) {
      const { before, after } = this.scan.pseudos.get(at) ?? {};
      for (const layer of [before?.style, after?.style, getComputedStyle(at)])
        if (layer) layers.push(layer);
      if (readColour(layers.at(-1)!.backgroundColor)[3] === 255) break;
    }
    // Every colour that can be there: a gradient or a shadow may have reached the text or not.
    let colours: Colour[] = [
      readColour(pageColour()),
      ...behind
        .filter((at) => at instanceof SVGElement)
        .map((at) => readColour(getComputedStyle(at).fill)),
    ];
    for (const layer of layers.reverse()) {
      const { backgroundColor, backgroundImage, boxShadow } = layer;
      const more = [backgroundImage, boxShadow.includes("inset") ? boxShadow : ""];
      const plain = colours.map((colour) => over(readColour(backgroundColor), colour));
      const shades = more.join(" ").match(/[a-z]+\([^()]*\)/g) ?? [];
      colours = [
        ...plain,
        ...shades.flatMap((shade) => plain.map((colour) => over(readColour(shade), colour))),
      ].slice(0, 100);
    }
    const opacity = around.reduce((all, at) => all * Number(getComputedStyle(at).opacity), 1);
    return colours.some((colour) => isClose(over(text, colour, opacity), colour));
  }

  /** Is the text itself where it is drawn, and not something above it? */
  private isOnTop(node: Text, parent: Element, box: DOMRect): boolean {
    const x = box.left + Math.min(box.width / 2, 8);
    const root = node.getRootNode() as Document | ShadowRoot;
    const [top] = root
      .elementsFromPoint(x, box.top + box.height / 2)
      .filter((element) => element !== this.host);
    if (!top?.contains(parent)) return false;
    for (let at: Element | null = parent; at; at = drawnParent(at)) {
      const { before, after } = this.scan.pseudos.get(at) ?? {};
      if ([before, after].some((pane) => pane && isPane(pane.style, box))) return false;
    }
    return true;
  }
}

/** Is it, or anything around it, private, hidden or changed by an effect? */
function isUnsure(element: Element): boolean {
  if (insidePrivate(element)) return true;
  for (let at: Element | null = element; at; at = drawnParent(at)) {
    const style = getComputedStyle(at);
    if (mayHideText(style) || (at !== element && skipsContent(style))) return true;
    if (!(at instanceof SVGElement) && isGone(at, style)) return true;
  }
  return false;
}

function byIds(element: Element, ids: string | null, words: Words): string {
  const root = element.getRootNode() as Document | ShadowRoot;
  return tidy(
    (ids ?? "")
      .split(/\s+/)
      .map((id) => {
        const named = id && root.getElementById(id);
        return named ? words.of(named) : "";
      })
      .join(" "),
  );
}

/** The name people see. Never the value of a field. */
function nameOf(element: Element, words: Words): string {
  const labelled = byIds(element, element.getAttribute("aria-labelledby"), words);
  if (labelled) return labelled;
  const label = tidy(element.getAttribute("aria-label") ?? "");
  if (label) return words.cover(label);
  if (isInputButton(element)) return isUnsure(element) ? "" : words.cover(element.value);
  const labels = (element as HTMLInputElement).labels;
  if (labels?.length) return words.of(labels[0]!);
  if (isField(element)) return words.cover(tidy(element.getAttribute("placeholder") ?? ""));
  if (element instanceof HTMLImageElement) return words.cover(tidy(element.alt));
  if (element instanceof SVGElement)
    return words.cover(tidy(element.querySelector("title")?.textContent ?? ""));
  return words.of(element);
}

export function kindOf(element: Element): Message {
  return KINDS.find(([selector]) => element.matches(selector))?.[1] ?? "what.part";
}

/** The nearest heading before the element, in the closest container that has one. */
function headingOf(element: Element, words: Words): string {
  const selector = "h1,h2,h3,h4,h5,h6,[role=heading]";
  for (let at: Element | null = element; at; at = drawnParent(at)) {
    let heading: Element | undefined;
    for (const candidate of at.querySelectorAll(selector)) {
      if (candidate.contains(element)) continue;
      const before = candidate.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING;
      if (
        (before || at.contains(candidate)) &&
        !insidePrivate(candidate) &&
        candidate.getClientRects().length
      ) {
        if (before) heading = candidate;
      }
    }
    if (heading) return words.of(heading);
  }
  return "";
}

/** In words: "przycisk „Zakończ”". The same rules apply as in the picture. */
export async function describeSpot(
  element: Element,
  host: Element,
  person: FeedbackPerson | null | undefined,
  area: Area,
  pace: Pace,
): Promise<Omit<ReportSpot, "picture">> {
  const scan = await scanPage(document.documentElement, host, person, area, pace);
  const words = new Words(scan, host);
  const kind = t(kindOf(element));
  const secret = isUnsure(element);
  const name = secret ? "" : cut(nameOf(element, words), 80);
  const under = secret ? "" : cut(headingOf(element, words), 200);
  let hook: string | undefined;
  for (let at: Element | null = element; at && !hook; at = drawnParent(at))
    hook = HOOKS.map((attribute) => at!.getAttribute(attribute)).find(Boolean) ?? undefined;
  return {
    what: name ? t("what.named", { kind, name }) : kind,
    ...(under ? { under } : {}),
    ...(hook ? { hook: cut(words.cover(hook), 100) } : {}),
  };
}
