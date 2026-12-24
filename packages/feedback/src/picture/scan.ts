import type { FeedbackPerson } from "../types.ts";
import { concealsText, isGone, skipsContent } from "./hiding.ts";
import type { Pace } from "./pace.ts";
import { pseudoConceals, readPseudo, type Pseudo } from "./pseudo.ts";
import {
  BREAK,
  findPerson,
  findSensitive,
  LINE,
  mergeRanges,
  personPatterns,
  type SensitiveRange,
} from "./sensitive.ts";
import { drawnChildren, isField, isNativeField, isPrivate, isVisible } from "./tree.ts";

export interface TextPlan {
  /** The text that was checked. If it is different by the time it is drawn, all of it is covered. */
  data: string;
  /** Parts to cover, as offsets in `data`. */
  covers: { start: number; end: number; first: boolean }[];
}

/** Every text of the copy, with its plan and where in the original it begins. */
export type Drawn = Map<Text, { plan: TextPlan; start: number }>;

/** Which text of the page has to be covered. Only what is on the screen is looked at. */
export interface Scan {
  /** Some text is covered because the page hides it by its colour. */
  concealed: boolean;
  texts: Map<Text, TextPlan>;
  /** What style sheets add before and after the elements that were looked at. */
  pseudos: Map<Element, { before?: Pseudo; after?: Pseudo }>;
  /** Elements with a part outside their own box, such as a menu, inside the window. */
  keep: Set<Element>;
  person: RegExp[];
  /** Plans for the values of fields and buttons, made when they are drawn. */
  values: Map<Element, TextPlan>;
}

/** A piece of text that the browser draws. */
interface Segment {
  /** Missing for content of a style sheet. */
  node?: Text;
  data: string;
  plan: TextPlan;
  /** Numbers may be shown. */
  visible: boolean;
  /** There is a drawn space before the text, in a node of its own. */
  spaced: boolean;
  /** The line or paragraph the text belongs to. */
  block: object;
  /** Grows with every line break and rule on the page. */
  line: number;
  boxes?: DOMRect[];
}

export interface Area {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export const touches = (a: Area, b: Area): boolean =>
  a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;

const INLINE = /^(inline|contents|ruby|math)/;

/** Boxes placed away from their parents keep those parents in the picture. */
async function findPlaced(root: Element, host: Element, area: Area, pace: Pace) {
  const keep = new Set<Element>();
  const visit = async (element: Element, path: Element[]): Promise<void> => {
    if (pace.due()) await pace.rest();
    if (element === host) return;
    const { position } = getComputedStyle(element);
    if (
      (position === "fixed" || position === "absolute") &&
      touches(element.getBoundingClientRect(), area)
    )
      for (const parent of path) keep.add(parent);
    const inside = [...path, element];
    for (const child of drawnChildren(element))
      if (child instanceof Element && !(child instanceof SVGElement)) await visit(child, inside);
  };
  await visit(root, []);
  return keep;
}

/** The box of an element together with what scrolls or hangs out of it. */
export function reach(element: Element): Area {
  const box = element.getBoundingClientRect();
  return {
    left: box.left,
    top: box.top,
    right: Math.max(box.right, box.left + element.scrollWidth),
    bottom: Math.max(box.bottom, box.top + element.scrollHeight),
  };
}

/** Is there nothing of this element to see in the window? */
export function outside(
  element: Element,
  style: CSSStyleDeclaration,
  area: Area,
  keep: Set<Element>,
) {
  if (style.display === "contents" || keep.has(element)) return false;
  if (style.display === "inline")
    return !touches(element.getBoundingClientRect(), area) && !element.firstElementChild;
  return !touches(reach(element), area);
}

function boxesOf(segment: Segment): DOMRect[] {
  if (!segment.boxes) {
    const range = document.createRange();
    if (segment.node) range.selectNodeContents(segment.node);
    segment.boxes = segment.node
      ? [...range.getClientRects()].filter(({ width }) => width > 0)
      : [];
  }
  return segment.boxes;
}

/** The box of a text in one line. Mixed directions give several boxes next to each other. */
function lineOf(boxes: DOMRect[]): DOMRect | undefined {
  if (boxes.length < 2) return boxes[0];
  const top = Math.max(...boxes.map((box) => box.top));
  const bottom = Math.min(...boxes.map((box) => box.bottom));
  if (bottom <= top) return undefined;
  const left = Math.min(...boxes.map((box) => box.left));
  return new DOMRect(left, top, Math.max(...boxes.map((box) => box.right)) - left, bottom - top);
}

/** What stands between two texts side by side, whatever elements they are in. */
function between(a: DOMRect | undefined, b: DOMRect | undefined): string {
  if (!a || !b) return BREAK;
  const height = Math.min(a.height, b.height);
  const shared = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
  const gap = Math.abs(b.left - a.right);
  if (shared <= height / 2 || gap >= height * 0.6) return BREAK;
  return gap < height * 0.3 ? "" : " ";
}

/** The same in the order of the page's source. */
function joint(before: Segment, after: Segment): string {
  if (before.block === after.block) {
    if (before.line !== after.line) return LINE;
    return after.spaced ? " " : "";
  }
  return between(boxesOf(before).at(-1), boxesOf(after)[0]);
}

/** One long text to search, and where each segment begins in it. */
interface Joined {
  segments: Segment[];
  starts: number[];
  text: string;
}

async function join(
  segments: Segment[],
  glue: (before: Segment, after: Segment) => string,
  pace: Pace,
): Promise<Joined> {
  const starts: number[] = [];
  let text = "";
  for (const [index, segment] of segments.entries()) {
    if (pace.due()) await pace.rest();
    if (index) text += glue(segments[index - 1]!, segment);
    starts.push(text.length);
    text += segment.data;
  }
  return { segments, starts, text };
}

/** Texts of one line each, in the order in which people see them: columns placed side by side,
 * rows from right to left and changed orders read differently than the source does. */
async function asSeen(all: Segment[], area: Area, pace: Pace): Promise<Segment[]> {
  const lines: { middle: number; height: number; parts: Segment[] }[] = [];
  const seen: { segment: Segment; box: DOMRect }[] = [];
  for (const segment of all) {
    if (pace.due()) await pace.rest();
    const box = lineOf(boxesOf(segment));
    if (box && touches(box, area)) seen.push({ segment, box });
  }
  seen.sort((a, b) => a.box.top + a.box.bottom - b.box.top - b.box.bottom);
  for (const { segment, box } of seen) {
    const middle = (box.top + box.bottom) / 2;
    const line = lines.at(-1);
    if (line && middle - line.middle < Math.min(line.height, box.height) / 2)
      line.parts.push(segment);
    else lines.push({ middle, height: box.height, parts: [segment] });
  }
  return lines.flatMap(({ parts }) =>
    parts.sort((a, b) => lineOf(boxesOf(a))!.left - lineOf(boxesOf(b))!.left),
  );
}

export async function scanPage(
  root: Element,
  host: Element,
  person: FeedbackPerson | null | undefined,
  area: Area,
  pace: Pace,
): Promise<Scan> {
  const keep = await findPlaced(root, host, area, pace);
  const segments: Segment[] = [];
  const texts: Scan["texts"] = new Map();
  const pseudos: Scan["pseudos"] = new Map();
  let space: Text | undefined;
  let line = 0;
  let anyConcealed = false;

  const add = (
    data: string,
    concealed: boolean,
    more: Pick<Segment, "node" | "visible" | "block">,
  ) => {
    const plan: TextPlan = {
      data,
      covers: concealed ? [{ start: 0, end: data.length, first: true }] : [],
    };
    if (/\S/.test(data)) {
      anyConcealed ||= concealed;
      const spaced = Boolean(space);
      segments.push({ data, plan, spaced, line, ...more });
      space = undefined;
    }
    return plan;
  };

  const visit = async (
    node: Node,
    block: Element,
    visible: boolean,
    around: CSSStyleDeclaration | undefined,
  ): Promise<void> => {
    if (pace.due()) await pace.rest();
    if (node instanceof Text) {
      if (/\S/.test(node.data))
        texts.set(
          node,
          add(node.data, Boolean(around && concealsText(around)), { node, visible, block }),
        );
      else if (!space && node.parentElement) {
        const range = document.createRange();
        range.selectNodeContents(node);
        if ([...range.getClientRects()].some(({ width }) => width > 0)) space = node;
      }
      return;
    }
    // Values of fields and private elements are covered whole, so their text does not matter.
    if (!(node instanceof Element) || node === host || isPrivate(node)) return;
    const open = visible || isVisible(node);
    if (isNativeField(node) || (isField(node) && !open)) return;
    if (/^[BH]R$/.test(node.tagName)) line++;
    const style = getComputedStyle(node);
    const svg = node instanceof SVGElement;
    if (svg ? style.display === "none" : isGone(node, style)) return;
    if (!svg && outside(node, style, area, keep)) return;
    const inside = svg
      ? /^text$/i.test(node.tagName)
        ? node
        : block
      : INLINE.test(style.display)
        ? block
        : node;
    const pseudo = (name: "::before" | "::after") => {
      const found = svg || skipsContent(style) ? undefined : readPseudo(node, name);
      if (found)
        found.plan = add(found.text, pseudoConceals(found), {
          visible: open,
          block: found.flows ? inside : found,
        });
      return found;
    };
    const before = pseudo("::before");
    if (!skipsContent(style))
      for (const child of drawnChildren(node)) await visit(child, inside, open, style);
    const after = pseudo("::after");
    if (!svg) pseudos.set(node, { before, after });
  };
  await visit(root, root, false, undefined);

  const patterns = personPatterns(person);
  // As written, so that `jan@` + `<b>uczelnia.example</b>` is still an address.
  const source = await join(segments, joint, pace);
  const found = await findInPieces(source.text, patterns, pace);
  // Once more one by one: "Ada" and "Kowalska" in two boxes with a small gap have no space.
  for (const [index, { data }] of segments.entries()) {
    if (pace.due()) await pace.rest();
    for (const { start, end, kind } of findPerson(data, patterns))
      found.push({
        start: start + source.starts[index]!,
        end: end + source.starts[index]!,
        kind,
      });
  }
  plan(source, mergeRanges(found, source.text));
  const seen = await join(
    await asSeen(segments, area, pace),
    (a, b) => between(lineOf(boxesOf(a)), lineOf(boxesOf(b))),
    pace,
  );
  plan(seen, await findInPieces(seen.text, patterns, pace));
  return {
    concealed: anyConcealed,
    texts,
    pseudos,
    keep,
    person: patterns,
    values: new Map(),
  };
}

/** Turn places in the joined text into covers of its segments. */
function plan({ segments, starts }: Joined, found: SensitiveRange[]) {
  let index = 0;
  for (const { start, end, kind } of found) {
    while (index + 1 < segments.length && starts[index + 1]! <= start) index++;
    const parts: [TextPlan, number, number][] = [];
    for (let at = index; at < segments.length && starts[at]! < end; at++) {
      const { data, plan, visible } = segments[at]!;
      if (kind === "digits" && visible) continue;
      const from = Math.max(0, start - starts[at]!);
      const to = Math.min(data.length, end - starts[at]!);
      if (to > from) parts.push([plan, from, to]);
    }
    // Found before, in the other order.
    const known = ([{ covers }, from, to]: (typeof parts)[number]) =>
      covers.some((cover) => cover.start <= from && cover.end >= to);
    if (parts.every(known)) continue;
    for (const [number, [plan, from, to]] of parts.entries())
      plan.covers = withCover(plan.covers, { start: from, end: to, first: !number });
  }
}

export function withCover(covers: TextPlan["covers"], next: TextPlan["covers"][number]) {
  const apart = covers.filter(({ start, end }) => end < next.start || start > next.end);
  for (const cover of covers)
    if (!apart.includes(cover))
      next = {
        start: Math.min(next.start, cover.start),
        end: Math.max(next.end, cover.end),
        first: next.first || cover.first,
      };
  return [...apart, next].sort((a, b) => a.start - b.start);
}

/** Only here nothing can continue on the other side: an address may break around these. */
const PARAGRAPH = new RegExp(`(?<![@.]\\s*)${BREAK}(?!\\s*[@.])`, "g");

/** A long page has a lot of text; search it piece by piece, cut only between paragraphs. */
async function findInPieces(text: string, patterns: RegExp[], pace: Pace) {
  const found: SensitiveRange[] = [];
  let start = 0;
  while (start < text.length) {
    PARAGRAPH.lastIndex = start + 2000;
    const end = PARAGRAPH.exec(text)?.index ?? text.length;
    for (const range of findSensitive(text.slice(start, end), patterns))
      found.push({ ...range, start: range.start + start, end: range.end + start });
    start = end;
    if (pace.due()) await pace.rest();
  }
  return found;
}
