/** Solid covers: readable as "hidden" on light and on dark pages. */
export const COVER = "#5f6f99";

/** Red, green, blue and alpha from 0 to 255. */
export type Colour = ArrayLike<number>;

const known = new Map<string, Colour>();
let context: OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D | undefined;

/** Any colour of a style sheet, read by the browser itself. */
export function readColour(css: string): Colour {
  let colour = known.get(css);
  if (!colour) {
    if (!context) {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 1;
      context = canvas.getContext("2d", { willReadFrequently: true })!;
    }
    context.clearRect(0, 0, 1, 1);
    context.fillStyle = css;
    context.fillRect(0, 0, 1, 1);
    known.set(css, (colour = context.getImageData(0, 0, 1, 1).data));
  }
  return colour;
}

/** So close that a person looking at the picture may overlook the difference. */
const CLOSE = 20;
export const isClose = (a: Colour, b: Colour): boolean =>
  Math.abs(a[0]! - b[0]!) <= CLOSE &&
  Math.abs(a[1]! - b[1]!) <= CLOSE &&
  Math.abs(a[2]! - b[2]!) <= CLOSE;

/** What a colour that may be partly clear looks like over a solid one. */
export function over(top: Colour, under: Colour, opacity = 1): Colour {
  const alpha = (top[3]! / 255) * opacity;
  return [0, 1, 2].map((part) => top[part]! * alpha + under[part]! * (1 - alpha));
}

/** The colour the browser itself puts behind the page. */
export function pageColour(): string {
  const page = document.documentElement;
  for (const element of [page, document.body]) {
    const colour = element && getComputedStyle(element).backgroundColor;
    if (colour && !/^(transparent|rgba\(.*, 0\))$/.test(colour)) return colour;
  }
  const { colorScheme } = getComputedStyle(page);
  const dark =
    colorScheme.includes("dark") &&
    (!colorScheme.includes("light") || matchMedia("(prefers-color-scheme: dark)").matches);
  return dark ? "#121212" : "#fff";
}
