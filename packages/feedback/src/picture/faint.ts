/**
 * Text that nobody sees because it has the colour of what is behind it. What is behind can be
 * a parent, a gradient, a photo or another box, and all of it can be partly transparent. So this
 * looks at the finished picture: where a word was drawn, are there letters to be seen?
 * If not, more contrast would bring them out, and they have to be covered.
 */
import { isClose, readColour, type Colour } from "./color.ts";
import { isClipped } from "./hiding.ts";
import { boxesOfText, onStage } from "./lines.ts";
import type { Pace } from "./pace.ts";
import { withCover, type Area, type Drawn, type TextPlan } from "./scan.ts";

const LETTER = /[\p{L}\p{N}]/u;
/** Less of this colour than that in a text is no text to a reader, whatever is behind. */
const LEAST_ALPHA = 0.1;
/** Letters take at least this share of the middle of a line, and no more than that. */
const LEAST_INK = 0.015;
const MOST_INK = 0.8;

interface Look {
  /** Undefined when the browser paints the letters with something else, such as a gradient. */
  colour: Colour | undefined;
  /** Of the letters, together with everything around them: 0 to 1. */
  alpha: number;
}

interface Input {
  root: HTMLElement;
  drawn: Drawn;
  /** The finished picture, `scale` times larger than the copy. */
  picture: CanvasRenderingContext2D;
  scale: number;
  host: Element;
  area: Area;
  pace: Pace;
}

/** Add the hidden words to the plans. Returns whether there were any: then this picture must not
 * be used, and a new one has to be made from the plans. */
export function coverFaint({ root, drawn, picture, scale, host, area, pace }: Input) {
  const { width, height } = picture.canvas;
  return onStage(root, host, area, async (stage, inside) => {
    const { data } = picture.getImageData(0, 0, width, height);
    const looks = new Map<Element, Look>();
    const found = new Map<TextPlan, { start: number; end: number }[]>();

    /** Can no letters be told apart in this part of a line? */
    const isFlat = (box: DOMRect, { colour, alpha }: Look): boolean => {
      const [left, right] = [box.left, box.right].map((x) => Math.round((x - area.left) * scale));
      const [top, bottom] = [box.top, box.bottom].map((y) => Math.round((y - area.top) * scale));
      const pixels: Colour[] = [];
      for (let y = Math.max(0, top!); y < Math.min(height, bottom!); y++)
        for (let x = Math.max(0, left!); x < Math.min(width, right!); x++) {
          const at = (y * width + x) * 4;
          pixels.push(data.subarray(at, at + 3));
        }
      if (!pixels.length) return false;
      if (alpha < LEAST_ALPHA) return true;
      const usual = [0, 1, 2].map(
        (part) => pixels.map((pixel) => pixel[part]!).sort((a, b) => a - b)[pixels.length >> 1]!,
      );
      const share = (to: Colour) =>
        pixels.filter((pixel) => isClose(pixel, to)).length / pixels.length;
      return (
        share(usual) > 1 - LEAST_INK ||
        (colour !== undefined && alpha > 0.95 && share(colour) > MOST_INK)
      );
    };

    for (const [copy, { plan, start }] of drawn) {
      if (pace.due()) await pace.rest();
      const parent = copy.parentElement;
      if (!parent || !root.contains(copy)) continue;
      const look = lookOf(parent, looks);
      if (look.alpha < 0.004) continue;
      for (const { start: from, end, boxes } of wordsOf(copy)) {
        const hidden = boxes.some(
          (box) => isFlat(box, look) && isOnTop(stage, inside, parent, box),
        );
        if (!hidden) continue;
        const list = found.get(plan) ?? [];
        found.set(plan, [...list, { start: start + from, end: start + end }]);
      }
    }
    for (const [plan, words] of found) cover(plan, words);
    return found.size > 0;
  });
}

/** The colour of the letters and how much of it is left. */
function lookOf(element: Element, looks: Map<Element, Look>): Look {
  let look = looks.get(element);
  if (!look) {
    const style = getComputedStyle(element);
    let clipped = false;
    for (let at: Element | null = element; at && !clipped; at = at.parentElement)
      clipped = isClipped(getComputedStyle(at));
    const drawing = element instanceof SVGElement;
    const colour = readColour(
      drawing ? style.fill : style.getPropertyValue("-webkit-text-fill-color") || style.color,
    );
    const own = drawing && style.fill === "none" ? 0 : colour[3]! / 255;
    // Letters painted with a gradient, a pattern or a background have no colour to compare with.
    const painted = (clipped && own < 1) || style.fill.startsWith("url");
    look = {
      colour: painted ? undefined : colour,
      alpha:
        (painted ? 1 : own) * opacityOf(element) * (drawing ? Number(style.fillOpacity) || 0 : 1),
    };
    looks.set(element, look);
  }
  return look;
}

function opacityOf(element: Element): number {
  let opacity = 1;
  for (let at: Element | null = element; at; at = at.parentElement)
    opacity *= Number(getComputedStyle(at).opacity);
  return opacity;
}

interface Word {
  start: number;
  end: number;
  boxes: DOMRect[];
}

/** The words of a text and where they are. */
function wordsOf(text: Text): Word[] {
  if (!LETTER.test(text.data)) return [];
  const words = [...text.data.matchAll(/\S+/g)].map(({ 0: { length }, index }) => ({
    start: index,
    end: index + length,
    boxes: boxesOfText(text, index, index + length),
  }));
  const width = (boxes: DOMRect[]) =>
    Math.max(...boxes.map(({ right }) => right)) - Math.min(...boxes.map(({ left }) => left));
  const { length } = text.data;
  const all = boxesOfText(text);
  const ends = [...boxesOfText(text, 0, 1), ...boxesOfText(text, length - 1)];
  // WebKit forgets that the words of a line with straight edges are spread, except when it is
  // asked for a whole text.
  if (Math.abs(width(all) - width([...words.flatMap(({ boxes }) => boxes), ...ends])) > 2)
    return [{ start: 0, end: length, boxes: all.flatMap((box) => partsOf(box, 1)) }];
  return words
    .filter(({ start, end }) => LETTER.test(text.data.slice(start, end)))
    .map((word) => ({
      ...word,
      boxes: word.boxes.flatMap((box) => partsOf(box, word.end - word.start)),
    }));
}

/** The middle of the line, where every letter has something, in pieces of two letters or more:
 * a text may be hidden by one end of a gradient only. */
function partsOf(box: DOMRect, letters: number): DOMRect[] {
  const { x, y, width, height } = box;
  if (!width || !height) return [];
  const upright = letters > 1 && height > width;
  const [length, thick] = upright ? [height, width] : [width, height];
  const count = Math.max(1, Math.floor(length / Math.max(1.5 * thick, (2.5 * length) / letters)));
  const step = length / count;
  // A thin letter may stand a little beside its box.
  const more = step < 8 ? 2 : 0;
  return Array.from({ length: count }, (_, index) =>
    upright
      ? new DOMRect(x + width * 0.25, y + index * step, width * 0.5, step)
      : new DOMRect(x + index * step - more, y + height * 0.32, step + 2 * more, height * 0.44),
  );
}

/** Is the text itself at this place, and not cut off or under something solid? What only seems to
 * be under something gets one cover too many. */
function isOnTop(stage: HTMLElement, inside: ShadowRoot, element: Element, box: DOMRect): boolean {
  stage.style.pointerEvents = "auto";
  const all = inside
    .elementsFromPoint(box.x + box.width / 2, box.y + box.height / 2)
    // Chromium and WebKit also name what is around the stage.
    .filter((at) => inside.contains(at));
  stage.style.pointerEvents = "none";
  const at = all.indexOf(element);
  return (
    at >= 0 &&
    !all
      .slice(0, at)
      .some(
        (above) =>
          readColour(getComputedStyle(above).backgroundColor)[3] === 255 && opacityOf(above) === 1,
      )
  );
}

/** Hidden words next to each other get one cover, so that nobody can count them. */
function cover(plan: TextPlan, words: { start: number; end: number }[]) {
  const { data } = plan;
  words.sort((a, b) => a.start - b.start);
  for (const [index, { start, end }] of words.entries()) {
    const next = words[index + 1]?.start ?? data.length;
    const before = data.slice(0, start);
    plan.covers = withCover(plan.covers, {
      start: LETTER.test(before) ? start : 0,
      end: LETTER.test(data.slice(end, next)) ? end : next,
      first: true,
    });
  }
}
