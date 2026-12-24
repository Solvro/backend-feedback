/**
 * How a page hides something without marking it for us. What nobody can see is left out of the
 * copy. What the copy could show more clearly than the page does is covered: a cover too many
 * is a nuisance, a value too many cannot be taken back.
 */
import { transformOf } from "./matrix.ts";
import { drawnChildren, drawnParent } from "./tree.ts";

type Style = CSSStyleDeclaration;

const valueOf = (style: Style, name: string): string => {
  const value = style.getPropertyValue(name) || style.getPropertyValue(`-webkit-${name}`);
  return value === "none" ? "" : value;
};

/** The old `clip` property as distances from the upper left corner of the box. */
export function clipOf(style: Style, width: number, height: number) {
  const found = /^rect\((.+)\)$/.exec(style.clip);
  if (!found || !/absolute|fixed/.test(style.position)) return undefined;
  const [top, right, bottom, left] = found[1]!.split(/[\s,]+/).map((side) => parseFloat(side));
  const or = (value: number | undefined, other: number) =>
    value === undefined || Number.isNaN(value) ? other : value;
  return {
    top: or(top, 0),
    right: or(right, width),
    bottom: or(bottom, height),
    left: or(left, 0),
  };
}

/** Is it, or a card it is a side of, turned so that its hidden back faces the person? */
function isTurnedAway(element: Element, style: Style): boolean {
  if (valueOf(style, "backface-visibility") !== "hidden") return false;
  let matrix = transformOf(style, element) ?? new DOMMatrix();
  for (let at = drawnParent(element); at; at = drawnParent(at)) {
    const around = getComputedStyle(at);
    if (around.transformStyle !== "preserve-3d") break;
    matrix = (transformOf(around, at) ?? new DOMMatrix()).multiply(matrix);
  }
  return matrix.m33 < 0;
}

const isClear = (style: Style) => Number(style.opacity) < 0.05;
const isClippedAway = (style: Style) => {
  const clip = clipOf(style, Infinity, Infinity);
  return Boolean(clip && (clip.right <= clip.left || clip.bottom <= clip.top));
};

/** Nobody sees anything of this element, so the copy does not have it. */
export function isGone(element: Element, style: Style): boolean {
  if (style.display === "none") return true;
  if (style.display === "contents") return false;
  return (
    isClear(style) ||
    isClippedAway(style) ||
    // Inside something skipped, such as closed details or `hidden="until-found"`.
    !element.checkVisibility() ||
    isTurnedAway(element, style)
  );
}
export const isPseudoGone = (style: Style): boolean => isClear(style) || isClippedAway(style);

/** Does the element itself show, but nothing in it? */
export const skipsContent = (style: Style): boolean =>
  style.getPropertyValue("content-visibility") === "hidden";

/** Does it cut off what hangs out, like `overflow`? */
export const containsPaint = (style: Style): boolean =>
  /paint|strict|content/.test(style.contain) ||
  style.getPropertyValue("content-visibility") === "auto";

/** Effects that the copy may draw weaker than the page. */
export function mayShowMore(style: Style): boolean {
  const clip = valueOf(style, "clip-path");
  return (
    /blur\(|url\(/.test(valueOf(style, "filter")) ||
    clip.includes("url(") ||
    Boolean(clip && /^rect/.test(style.clip)) ||
    Boolean(valueOf(style, "mask-border-source") || valueOf(style, "mask-box-image-source")) ||
    Boolean(valueOf(style, "object-view-box")) ||
    /^url\(/.test(style.content)
  );
}

const MEDIA =
  "img,svg,picture,canvas,video,iframe,object,embed,input,textarea,select,meter,progress,[data-feedback-hide]";

/** Only colours and shapes: blurring them hides nothing. */
export function isBare(element: Element): boolean {
  if (element.matches(MEDIA) || element.shadowRoot || element.localName.includes("-")) return false;
  if (getComputedStyle(element).backgroundImage.includes("url(")) return false;
  for (const name of ["::before", "::after"])
    if (/["(]/.test(getComputedStyle(element, name).content.replace('""', ""))) return false;
  return drawnChildren(element).every((child) =>
    child instanceof Element ? isBare(child) : !(child instanceof Text && /\S/.test(child.data)),
  );
}

export const mustCover = (element: Element, style: Style): boolean =>
  mayShowMore(style) && !isBare(element);

/** A pane that hides what is behind it by an effect; harmless changes of colour do not. */
export const hidesBehind = (style: Style): boolean =>
  style.visibility === "visible" &&
  /\S/.test(
    valueOf(style, "backdrop-filter").replace(
      /(?:saturate|grayscale|sepia|hue-rotate)\([^)]*\)/g,
      "",
    ),
  );

const isTransparent = (colour: string) => /^transparent$|[,/] ?0\)$/.test(colour);

/** Are the letters filled with the background? */
export const isClipped = (style: Style): boolean =>
  `${style.backgroundClip}${valueOf(style, "background-clip")}`.includes("text");

/** Letters that the page draws as something else, or not so that anyone could read them. */
export function concealsText(style: Style): boolean {
  if (valueOf(style, "text-security")) return true;
  if (/text-?security|password|redact/i.test(style.fontFamily)) return true;
  const colour = style.getPropertyValue("-webkit-text-fill-color") || style.color;
  if (isClipped(style)) return false;
  if (isTransparent(colour)) return style.textShadow !== "none";
  return colour === style.backgroundColor;
}

/** For words about a place: leave a text out as soon as anything could hide it. */
export const mayHideText = (style: Style): boolean =>
  isClear(style) ||
  mayShowMore(style) ||
  concealsText(style) ||
  ["mask-image", "clip-path", "filter"].some((name) => valueOf(style, name)) ||
  style.clip.startsWith("rect") ||
  style.visibility !== "visible" ||
  isTransparent(style.getPropertyValue("-webkit-text-fill-color") || style.color) ||
  parseFloat(style.fontSize) === 0;

/** Content of a style sheet that lies over a text and hides it. */
export const isPane = (style: Style, over: DOMRect): boolean =>
  /absolute|fixed/.test(style.position) &&
  parseFloat(style.width) >= over.width / 2 &&
  parseFloat(style.height) >= over.height / 2 &&
  (!isTransparent(style.backgroundColor) || style.backgroundImage !== "none" || hidesBehind(style));
