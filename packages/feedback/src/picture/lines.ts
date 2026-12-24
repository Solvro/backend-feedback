/**
 * Where the page breaks its lines. A copy that breaks them by itself differs after the smallest
 * rounding of a width, so every break is written down, and afterwards every line is compared
 * with the page.
 */
import type { Pace } from "./pace.ts";
import type { Area } from "./scan.ts";

/** Upper left corner and size of something in a line, without the transforms around it. */
export interface Spot {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** From the window to coordinates in which the box around the text is not transformed. */
export function spotOf(box: DOMRect, back: DOMMatrix | undefined): Spot {
  let { x, y, width, height } = box;
  if (back) {
    const middle = back.transformPoint(new DOMPoint(x + width / 2, y + height / 2));
    // Exact without a turn; with one, only the middle is right, and that is what counts.
    width *= Math.hypot(back.a, back.b);
    height *= Math.hypot(back.c, back.d);
    x = middle.x - width / 2;
    y = middle.y - height / 2;
  }
  return { x, y, width, height };
}

const middleOf = ({ y, height }: Spot) => y + height / 2;
const onSameLine = (a: Spot, b: Spot, share: number) =>
  Math.abs(middleOf(a) - middleOf(b)) <= Math.min(a.height, b.height) * share;

/** Does `next` begin a line under `last`? Raised text or a high box is no new line. */
export const isBelow = (last: Spot, next: Spot, rightToLeft: boolean): boolean =>
  !onSameLine(last, next, 0.5) &&
  middleOf(next) > middleOf(last) &&
  (rightToLeft ? next.x + next.width > last.x + 1 : next.x < last.x + last.width - 1);

const range = document.createRange();

/** What is drawn of a part of a text, without the empty boxes at breaks. */
export function boxesOfText(node: Text, start = 0, end = node.data.length): DOMRect[] {
  const read = (to: number) => {
    range.setStart(node, start);
    range.setEnd(node, to);
    return [...range.getClientRects()].filter(({ width }) => width > 0);
  };
  const boxes = read(end);
  if (!start || boxes.length < 2) return boxes;
  // Chromium counts the hyphen that ends a line to the letter that begins the next one.
  const [hyphen, letter] = end === start + 1 ? boxes : read(start + 1);
  return hyphen && letter && isBelow(hyphen, letter, false) ? boxes.slice(1) : boxes;
}

/** Offsets at which the browser begins a new line inside a text. */
export function breaksIn(node: Text, back: DOMMatrix | undefined): number[] {
  const { data } = node;
  const boxes = boxesOfText(node).map((box) => spotOf(box, back));
  if (boxes.length < 2 || boxes.every((box) => onSameLine(box, boxes[0]!, 0.3))) return [];
  const breaks: number[] = [];
  /** The next letter that is drawn, and its place. Spaces at a break are not. */
  const letter = (at: number, end: number): { at: number; spot: Spot } | undefined => {
    for (; at < end; at++) {
      const [box] = boxesOfText(node, at, at + 1);
      if (box && /\S/.test(data[at]!)) return { at, spot: spotOf(box, back) };
    }
    return undefined;
  };
  type Letter = NonNullable<ReturnType<typeof letter>>;
  // Halves with the same line at both ends have no break inside.
  const search = (first: Letter, last: Letter): void => {
    if (first.at >= last.at || onSameLine(first.spot, last.spot, 0.3)) return;
    const half = (first.at + last.at + 1) >> 1;
    const middle = letter(half, last.at) ?? last;
    if (middle !== last) {
      search(first, middle);
      search(middle, last);
      return;
    }
    // Nothing is drawn in the second half, so look at the letter before it.
    let at = half - 1;
    while (at > first.at && letter(at, at + 1) === undefined) at--;
    if (at <= first.at) breaks.push(last.at);
    else {
      const before = letter(at, at + 1)!;
      search(first, before);
      search(before, last);
    }
  };
  const first = letter(0, data.length);
  let end = data.length - 1;
  while (end > 0 && letter(end, end + 1) === undefined) end--;
  const last = letter(end, end + 1);
  if (first && last) search(first, last);
  return breaks;
}

/** Does the page keep line breaks of the source, and spaces? */
export const keepsSpaces = (whiteSpace: string) =>
  /^(pre|pre-wrap|break-spaces|preserve\b.*)$/.test(whiteSpace) &&
  !/^preserve-breaks/.test(whiteSpace);
export const keepsBreaks = (whiteSpace: string) =>
  keepsSpaces(whiteSpace) || /^(pre-line|preserve-breaks)/.test(whiteSpace);
/** The same treatment of spaces, but nothing breaks by itself. */
export const unbroken = (whiteSpace: string) => (keepsSpaces(whiteSpace) ? "pre" : "nowrap");

// Comparing -----------------------------------------------------------------------------------

/** Text in the copy and the same text on the page. */
interface Piece {
  copy: Text;
  /** Boxes of the original, from its first letter on: a space may stand in the line above. */
  boxes: DOMRect[];
  /** A cover in its line moved it, because covers all have the same width. */
  moved: boolean;
}

/** One block of lines in the copy. */
export interface Lines {
  node: HTMLElement;
  above: Lines | undefined;
  back: DOMMatrix | undefined;
  /** The box around the block, in the same coordinates as `area`. */
  origin: { x: number; y: number };
  /** What the block takes on the page. */
  area: DOMRect[];
  rightToLeft: boolean;
  /** The place after the last thing in the present line. Missing at its beginning. */
  last: Spot | undefined;
  /** Where lines begin, when that is known. */
  edge: number | undefined;
  /** Where lines end, when words are spread over the whole width. */
  end: number | undefined;
  /** Which end of a line keeps its place when a cover in it is wider or narrower than the value. */
  fixed: "left" | "right" | "none";
  /** What comes next in the present line is moved by a cover before it. */
  covered: boolean;
  pieces: Piece[];
  /** The first piece of the present line. */
  row: number;
  shift: { x: number; y: number };
}

const TOLERANCE = 0.35;

/** How far the copy is from the page: the first letters, and whether the rest agrees. */
function compare({ copy, boxes, moved }: Piece) {
  const drawn = boxesOfText(copy, copy.data.search(/\S/));
  if (!drawn.length || !boxes.length) return undefined;
  const middle = (box: DOMRect) => box.top + box.height / 2;
  const [one, page] = [drawn[0]!, boxes[0]!];
  const limit = Math.max(3, page.height * TOLERANCE);
  const last = [drawn.at(-1)!, boxes.at(-1)!] as const;
  const y = middle(one) - middle(page);
  const x = moved ? 0 : one.left - page.left;
  return {
    x,
    y,
    moved,
    wrong:
      Math.abs(y) > limit ||
      Math.abs(x) > Math.max(6, page.height * 0.6) ||
      Math.abs(middle(last[0]) - middle(last[1])) > limit,
  };
}

/**
 * Lay the copy out in this document, move every block of lines to where the page has it, and
 * give back the ones that still differ. They have to be covered.
 */
export async function settleLines(
  root: HTMLElement,
  host: Element,
  all: Lines[],
  area: Area,
  pace: Pace,
): Promise<Lines[]> {
  return onStage(root, host, area, async () => {
    const moves: [Lines, { x: number; y: number }][] = [];
    for (const lines of all) {
      if (pace.due()) await pace.rest();
      const found = lines.pieces.map(compare).filter((one) => one !== undefined);
      if (!found.length) continue;
      const off = { x: found.find(({ moved }) => !moved)?.x ?? 0, y: found[0]!.y };
      const m = lines.back;
      moves.push([
        lines,
        m ? { x: m.a * off.x + m.c * off.y, y: m.b * off.x + m.d * off.y } : { x: off.x, y: off.y },
      ]);
    }
    for (const [lines, { x, y }] of moves) {
      // A block around it was moved before, and took this one along.
      let [byX, byY] = [0, 0];
      for (let { above } = lines; above; { above } = above) {
        byX += above.shift.x;
        byY += above.shift.y;
      }
      lines.shift = { x: -x - byX, y: -y - byY };
      const { style } = lines.node;
      const move = (side: "marginLeft" | "marginTop", by: number) => {
        if (Math.abs(by) > 0.05)
          style[side] = `${((Number.parseFloat(style[side]) || 0) + by).toFixed(2)}px`;
      };
      move("marginLeft", lines.shift.x);
      move("marginTop", lines.shift.y);
    }
    const wrong: Lines[] = [];
    for (const lines of all) {
      if (pace.due()) await pace.rest();
      if (lines.pieces.some((piece) => compare(piece)?.wrong)) wrong.push(lines);
    }
    return wrong;
  });
}

/** Lay the copy out in this document for a moment, where nobody sees it. */
export async function onStage<Result>(
  root: HTMLElement,
  host: Element,
  area: Area,
  task: (stage: HTMLElement, inside: ShadowRoot) => Promise<Result>,
): Promise<Result> {
  const stage = document.createElement("div");
  stage.style.cssText = `all:initial;position:fixed;left:${area.left}px;top:${area.top}px;width:${area.right - area.left}px;height:${area.bottom - area.top}px;overflow:hidden;opacity:0;pointer-events:none;z-index:-1`;
  stage.setAttribute("aria-hidden", "true");
  // Styles of the page and of the form do not reach into a root of its own.
  const inside = stage.attachShadow({ mode: "closed" });
  inside.append(root);
  (host.shadowRoot ?? host).append(stage);
  try {
    return await task(stage, inside);
  } finally {
    root.remove();
    stage.remove();
  }
}
