import { createContext, domToCanvas } from "modern-screenshot";
import { t } from "../i18n.ts";
import type { FeedbackPerson, ReportSpot } from "../types.ts";
import { pageColour } from "./color.ts";
import { copyPage } from "./copy.ts";
import { coverFaint } from "./faint.ts";
import { fontRulesFor } from "./fonts.ts";
import { nextTask, Pace } from "./pace.ts";
import { scanPage } from "./scan.ts";
import { describeSpot } from "./spot.ts";

const TIME_LIMIT = 8000;
export const MAX_SIDE = 1920;
/** Four of them still fit in one report. */
const PNG_LIMIT = 3.5 * 1024 * 1024;
const SVG = "http://www.w3.org/2000/svg";

export interface CaptureInput {
  /** Our own element, never in the picture. */
  host: Element;
  person: FeedbackPerson | null | undefined;
  /** Gets an outline. */
  target?: Element;
  signal: AbortSignal;
}

export interface CapturedPage {
  blob: Blob;
  hidden: number;
  missing: number;
  /** To be safe more was covered than personal data: paragraphs whose lines could not be
   * repeated, or text that can hardly be told from what is behind it. */
  cautious: boolean;
}

const visibleArea = () => ({
  left: 0,
  top: 0,
  right: document.documentElement.clientWidth || innerWidth,
  bottom: innerHeight,
});

/** What the person pointed at, in words. */
export const describeTarget = (
  target: Element,
  { host, person, signal }: CaptureInput,
): Promise<Omit<ReportSpot, "picture">> =>
  describeSpot(target, host, person, visibleArea(), new Pace(signal));

/**
 * A picture of the visible part of the page. Any failure on the way, also while covering,
 * rejects: there is no picture rather than one that shows too much.
 */
export async function capturePage({
  host,
  person,
  target,
  signal,
}: CaptureInput): Promise<CapturedPage> {
  const limit = AbortSignal.timeout(TIME_LIMIT);
  const stop = AbortSignal.any([signal, limit]);
  const stopped = new Promise<never>((_, reject) => {
    stop.addEventListener("abort", () => reject(stop.reason));
  });
  return Promise.race([draw(host, person, target, stop), stopped]);
}

async function draw(
  host: Element,
  person: FeedbackPerson | null | undefined,
  target: Element | undefined,
  signal: AbortSignal,
): Promise<CapturedPage> {
  const area = visibleArea();
  const { right: width, bottom: height } = area;
  const scale = Math.min(devicePixelRatio || 1, MAX_SIDE / Math.max(width, height));
  const pace = new Pace(signal);
  const page = document.documentElement;

  const scan = await scanPage(page, host, person, area, pace);
  const outline = target?.isConnected ? target.getBoundingClientRect() : undefined;
  const paint = async () => {
    const copy = await copyPage({
      host,
      scan,
      area,
      scale,
      pace,
      pageColour: pageColour(),
      missingLabel: t("mask.missing"),
    });
    const fonts = await fontRulesFor(copy.families);
    await pace.rest();

    const svg = document.createElementNS(SVG, "svg");
    svg.setAttribute("width", String(width));
    svg.setAttribute("height", String(height));
    svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
    if (fonts) {
      const style = document.createElementNS(SVG, "style");
      style.textContent = fonts;
      svg.append(style);
    }
    const fill = document.createElementNS(SVG, "rect");
    fill.setAttribute("width", "100%");
    fill.setAttribute("height", "100%");
    fill.setAttribute("fill", pageColour());
    const content = document.createElementNS(SVG, "foreignObject");
    content.setAttribute("width", "100%");
    content.setAttribute("height", "100%");
    content.append(copy.root);
    svg.append(fill, content);

    // The library gets the finished, covered copy. It never sees the page.
    const drawing = await createContext(svg, { width, height, scale, timeout: TIME_LIMIT });
    // Outside Chromium, fonts and pictures inside a drawing appear only after a first attempt.
    if (!("userAgentData" in navigator)) drawing.drawImageCount = 2;
    const canvas = await domToCanvas(drawing);
    signal.throwIfAborted();
    await nextTask();

    const context = canvas.getContext("2d");
    // The background is solid, so a clear pixel means that nothing was drawn.
    if (!context?.getImageData(0, 0, 1, 1).data[3]) throw Error("Nothing was drawn");
    return { copy, canvas, context };
  };

  let { copy, canvas, context } = await paint();
  let faint = false;
  // Covers move what is next to them, so the new picture is looked at again.
  while (await coverFaint({ ...copy, picture: context, scale, host, area, pace })) {
    faint = true;
    ({ copy, canvas, context } = await paint());
  }
  if (outline) drawOutline(context, outline, scale, width, height);
  await nextTask();

  const save = (type: string) =>
    new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, 0.9));
  let blob = await save("image/png");
  // Letters stay sharp as PNG; a page full of photos would be too large to send.
  if (blob && blob.size > PNG_LIMIT) blob = await save("image/jpeg");
  if (!blob?.size) throw Error("Empty picture");
  signal.throwIfAborted();
  const { hidden, missing, whole } = copy;
  return { blob, hidden, missing, cautious: scan.concealed || faint || whole > 0 };
}

/** Two lines, light and dark, so that the outline shows on any background. */
function drawOutline(
  context: CanvasRenderingContext2D,
  box: DOMRect,
  scale: number,
  width: number,
  height: number,
) {
  const gap = 5;
  const left = Math.max(3, box.left - gap);
  const top = Math.max(3, box.top - gap);
  const right = Math.min(width - 3, box.right + gap);
  const bottom = Math.min(height - 3, box.bottom + gap);
  context.scale(scale, scale);
  for (const [colour, line] of [
    ["#ffffff", 7],
    ["#d6246e", 3.5],
  ] as const) {
    context.strokeStyle = colour;
    context.lineWidth = line;
    context.strokeRect(left, top, Math.max(1, right - left), Math.max(1, bottom - top));
  }
  context.setTransform(1, 0, 0, 1, 0, 0);
}
