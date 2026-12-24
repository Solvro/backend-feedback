/**
 * A copy of the visible page, built from nothing. Only what this file writes gets into it, so a
 * covered value never exists in the copy: not as text, not as an attribute, not under a block.
 *
 * Every box is placed where the browser measured it. Each copied box is a one-cell grid and its
 * children all start in that cell, moved into place by margins. That keeps the page's painting
 * order without repeating its layout. Lines of text keep their flow, so that a cover of
 * a fixed size does not reveal how long the text under it was, but break where the page does.
 */
import { COVER } from "./color.ts";
import { familiesOf } from "./fonts.ts";
import {
  clipOf,
  concealsText,
  containsPaint,
  hidesBehind,
  isBare,
  isClipped,
  isGone,
  mustCover,
  skipsContent,
} from "./hiding.ts";
import { fetchAsDataUrl, readImage } from "./images.ts";
import {
  boxesOfText,
  breaksIn,
  isBelow,
  keepsBreaks,
  keepsSpaces,
  settleLines,
  spotOf,
  unbroken,
  type Lines,
} from "./lines.ts";
import { transformOf } from "./matrix.ts";
import type { Pace } from "./pace.ts";
import { isInlineDisplay, readPseudo, type Pseudo } from "./pseudo.ts";
import { outside, touches, type Area, type Drawn, type Scan, type TextPlan } from "./scan.ts";
import { findSensitive } from "./sensitive.ts";
import { copySvg } from "./svg.ts";
import {
  drawnChildren,
  insidePrivate,
  isField,
  isInputButton,
  isNativeField,
  isPrivate,
  isVisible,
} from "./tree.ts";

const MISSING = "repeating-linear-gradient(135deg,#c6ccda 0 10px,#d3d8e3 10px 20px)";

export interface CopyResult {
  /** Content of the picture, ready to be put into an SVG. */
  root: HTMLElement;
  families: Set<string>;
  hidden: number;
  missing: number;
  /** Blocks of lines that were covered as a whole. */
  whole: number;
  drawn: Drawn;
}

export interface CopyInput {
  host: Element;
  scan: Scan;
  area: Area;
  scale: number;
  pace: Pace;
  /** What the browser itself puts behind the page. */
  pageColour: string;
  /** "Nie można pokazać" */
  missingLabel: string;
}

const INHERITED = [
  "color",
  "font-family",
  "font-size",
  "font-weight",
  "font-style",
  "font-stretch",
  "font-variant-caps",
  "font-variant-numeric",
  "font-variant-ligatures",
  "font-feature-settings",
  "font-variation-settings",
  "letter-spacing",
  "word-spacing",
  "line-height",
  "text-align",
  "text-indent",
  "text-transform",
  "text-shadow",
  "white-space",
  "word-break",
  "overflow-wrap",
  "tab-size",
  "direction",
  "visibility",
  "-webkit-text-fill-color",
  "-webkit-font-smoothing",
];

const SIDES = ["top", "right", "bottom", "left"] as const;
const PAINT = [
  "background-color",
  "background-size",
  "background-position",
  "background-repeat",
  "background-origin",
  "background-clip",
  "border-top-left-radius",
  "border-top-right-radius",
  "border-bottom-left-radius",
  "border-bottom-right-radius",
  "box-shadow",
  "opacity",
  "mix-blend-mode",
  "filter",
  "clip-path",
  "isolation",
];
const CORNERS = PAINT.filter((name) => name.endsWith("radius"));
const MASK = ["mask-size", "mask-position", "mask-repeat", "mask-mode", "mask-composite"];
const LINE = [
  "text-decoration-line",
  "text-decoration-style",
  "text-decoration-color",
  "text-decoration-thickness",
];

/** More than all covers in one line can take. */
const ROOM = 2000;

type Style = CSSStyleDeclaration;
type Inherited = Record<string, string>;

/** From the window to coordinates in which the current box is not transformed. */
interface Frame {
  back: DOMMatrix | undefined;
}

/** A box that children are added to. */
interface Parent {
  node: HTMLElement;
  element: Element;
  /** Upper left corner of the padding box, in the frame's coordinates. */
  x: number;
  y: number;
  frame: Frame;
  inherited: Inherited;
  display: string;
  clips: boolean;
  /** Its opacity, clip or mask changes everything in it, also what is placed elsewhere. */
  affects: boolean;
  /** Holds absolutely, or also fixed, placed descendants. */
  holds: "none" | "absolute" | "fixed";
  above: Parent | undefined;
}

const number = (value: string) => Number.parseFloat(value) || 0;

const readInherited = (style: Style): Inherited =>
  Object.fromEntries(INHERITED.map((name) => [name, style.getPropertyValue(name)]));

export async function copyPage(input: CopyInput): Promise<CopyResult> {
  return new Copier(input).run();
}

class Copier {
  private readonly input: CopyInput;
  private readonly families = new Set<string>();
  private readonly initial: Record<string, string> = {};
  private readonly inlineOnly = new Map<Element, boolean>();
  private readonly pictures: Promise<void>[] = [];
  private readonly topLayer: { element: Element; hide: boolean; show: boolean }[] = [];
  /** Masks that could not be read; what they were on is known only when all is copied. */
  private readonly unmasked: (() => void)[] = [];
  private hidden = 0;
  private missing = 0;
  /** Every block of lines, and the one that text goes into now. */
  private readonly blocks: Lines[] = [];
  private whole = 0;
  private readonly drawn: Drawn = new Map();
  private lines: Lines | undefined;

  constructor(input: CopyInput) {
    this.input = input;
  }

  async run(): Promise<CopyResult> {
    const { area, host } = this.input;
    const page = document.documentElement;
    const probe = document.createElement("div");
    probe.style.cssText = "all:initial;display:none";
    (host.shadowRoot ?? host).append(probe);
    const initial = getComputedStyle(probe);
    for (const name of [...INHERITED, ...PAINT, ...MASK, ...LINE])
      this.initial[name] = initial.getPropertyValue(name);
    probe.remove();

    const root = document.createElement("div");
    Object.assign(root.style, {
      display: "grid",
      position: "relative",
      overflow: "hidden",
      justifyContent: "left",
      alignContent: "start",
      width: `${area.right - area.left}px`,
      height: `${area.bottom - area.top}px`,
    });
    const parent: Parent = {
      node: root,
      element: page,
      x: area.left,
      y: area.top,
      frame: { back: undefined },
      inherited: Object.fromEntries(INHERITED.map((name) => [name, this.initial[name]!])),
      display: "grid",
      clips: false,
      affects: false,
      holds: "fixed",
      above: undefined,
    };
    await this.element(page, parent, false, false);
    // Modal dialogs and popovers are drawn above everything else, in the order they opened.
    for (const { element, hide, show } of this.topLayer) {
      const behind = getComputedStyle(element, "::backdrop");
      if (element.matches(":modal")) {
        const veil = this.box(
          parent,
          area.left,
          area.top,
          area.right - area.left,
          area.bottom - area.top,
        );
        veil.style.position = "relative";
        veil.style.zIndex = "2147483647";
        if (hidesBehind(behind)) {
          veil.style.background = this.input.pageColour;
          const colour = this.cover(veil, "100%", "100%");
          colour.style.cssText = "display:block;width:100%;height:100%";
          colour.style.background = behind.backgroundColor;
        } else {
          veil.style.backgroundColor = behind.backgroundColor;
          if (behind.opacity !== "1") veil.style.opacity = behind.opacity;
        }
      }
      await this.element(element, parent, hide, show, true);
    }
    await Promise.all(this.pictures);
    for (const cover of this.unmasked) cover();
    for (const lines of await settleLines(root, host, this.blocks, area, this.input.pace))
      this.giveUp(lines);
    const { families, hidden, missing, whole, drawn } = this;
    return { root, families, hidden, missing, whole, drawn };
  }

  /** These lines could not be put where the page has them, so nobody knows what they show. */
  private giveUp({ node, area, origin }: Lines) {
    // A block around it was given up already.
    if (!node.isConnected && !node.parentNode) return;
    const left = Math.min(...area.map((box) => box.x));
    const top = Math.min(...area.map((box) => box.y));
    node.replaceChildren();
    node.style.cssText = `display:block;grid-area:1/1;place-self:start;justify-self:left;position:relative;visibility:visible;border-radius:3px;margin:${round(top - origin.y)}px 0 0 ${round(left - origin.x)}px;width:${round(Math.max(...area.map((box) => box.right)) - left)}px;height:${round(Math.max(...area.map((box) => box.bottom)) - top)}px`;
    node.style.background = COVER;
    this.hidden++;
    this.whole++;
  }

  // Boxes ---------------------------------------------------------------------------------

  /** An empty box at a place in the parent's coordinates. */
  private box(parent: Parent, x: number, y: number, width: number, height: number): HTMLElement {
    const node = document.createElement("div");
    const { style } = node;
    style.display = "block";
    style.boxSizing = "border-box";
    style.gridArea = "1/1";
    style.placeSelf = "start";
    style.justifySelf = "left";
    style.width = `${round(width)}px`;
    style.height = `${round(height)}px`;
    style.marginLeft = `${round(x - parent.x)}px`;
    style.marginTop = `${round(y - parent.y)}px`;
    parent.node.append(node);
    return node;
  }

  /** Write what differs from the copied parent, and remember which fonts are used. */
  private inherit(node: HTMLElement, style: Style, from: Inherited): Inherited {
    const own = readInherited(style);
    for (const name of INHERITED)
      if (own[name] !== from[name]) node.style.setProperty(name, own[name]!);
    // Browsers draw "monospace" smaller unless a size is written down, even the usual one.
    if (node.style.fontFamily) node.style.fontSize = own["font-size"]!;
    // "visibility" is inherited, but a visible child of a hidden box is drawn.
    for (const family of familiesOf(own["font-family"]!)) this.families.add(family);
    return own;
  }

  private paint(node: HTMLElement, style: Style, element?: Element) {
    for (const name of PAINT) {
      const value = style.getPropertyValue(name);
      // A clip from `place` stays; the two together get a cover.
      if (name === "clip-path" && node.style.clipPath) continue;
      if (value && value !== this.initial[name] && !value.includes("url("))
        node.style.setProperty(name, value);
    }
    if (!isClipped(style)) this.background(node, style, element);
    else if (CSS.supports("-moz-appearance", "none")) {
      // In a drawing, Firefox leaves out letters filled with a background. One colour of it will do.
      const { backgroundImage, backgroundColor } = style;
      const [colour] = /[a-z]+\([^()]*\)/.exec(backgroundImage) ?? [backgroundColor];
      node.style.background = "none";
      node.style.color = colour;
      node.style.setProperty("-webkit-text-fill-color", colour);
    } else {
      node.style.setProperty("-webkit-background-clip", "text");
      this.background(node, style, element);
    }
    for (const side of SIDES) {
      const width = style.getPropertyValue(`border-${side}-width`);
      if (!number(width)) continue;
      const line = style.getPropertyValue(`border-${side}-style`);
      // The browser draws its own plain buttons and fields with a thin line instead.
      const plain = style.appearance !== "none" && /inset|outset/.test(line);
      node.style.setProperty(
        `border-${side}`,
        plain
          ? `${width} solid #8f8f9d`
          : `${width} ${line} ${style.getPropertyValue(`border-${side}-color`)}`,
      );
    }
    if (style.outlineStyle !== "none" && number(style.outlineWidth)) {
      node.style.outline = `${style.outlineWidth} ${style.outlineStyle} ${style.outlineColor}`;
      node.style.outlineOffset = style.outlineOffset;
    }
    if (style.textDecorationLine !== "none")
      for (const name of LINE) {
        const value = style.getPropertyValue(name);
        if (value !== this.initial[name]) node.style.setProperty(name, value);
      }
  }

  /** Pictures in styles become part of the copy; one that cannot be read turns grey. */
  private background(node: HTMLElement, style: Style, element?: Element) {
    const image = style.backgroundImage;
    const mask =
      style.getPropertyValue("mask-image") || style.getPropertyValue("-webkit-mask-image");
    if (image && image !== "none")
      this.withFiles(image, (value) => {
        if (value) node.style.backgroundImage = value;
        else {
          node.style.background = MISSING;
          this.missing++;
        }
      });
    if (mask && mask !== "none") {
      for (const name of MASK) {
        const value = style.getPropertyValue(name);
        if (value && value !== this.initial[name]) node.style.setProperty(name, value);
      }
      this.withFiles(mask, (value) => {
        if (value) {
          node.style.setProperty("-webkit-mask-image", value);
          node.style.setProperty("mask-image", value);
          return;
        }
        // Without its mask, an icon would be a solid square, and hidden content would show.
        const icon = !element || isBare(element);
        this.unmasked.push(() => {
          node.replaceChildren();
          node.style.background = icon ? "none" : COVER;
          if (!icon) this.count(element.getBoundingClientRect());
        });
      });
    }
  }

  private withFiles(value: string, use: (value: string | undefined) => void) {
    const addresses = [...value.matchAll(/url\((["']?)(.*?)\1\)/g)].map((match) => match[2]!);
    if (addresses.every((address) => address.startsWith("data:"))) return use(value);
    this.pictures.push(
      (async () => {
        let result = value;
        for (const address of addresses) {
          const data = address.startsWith("#") ? undefined : await fetchAsDataUrl(address);
          if (!data) return use(undefined);
          result = result.replace(address, data);
        }
        use(result);
      })(),
    );
  }

  /** A solid block over a value. Its size says nothing about the value. */
  private cover(parent: HTMLElement, width: string, height: string): HTMLElement {
    const node = document.createElement("div");
    const { style } = node;
    style.display = "inline-block";
    style.width = width;
    style.height = height;
    style.background = COVER;
    style.borderRadius = "3px";
    style.gridArea = "1/1";
    parent.append(node);
    return node;
  }

  private fillGrey(node: HTMLElement, width: number, height: number) {
    this.missing++;
    node.style.background = MISSING;
    node.style.overflow = "hidden";
    if (width < 90 || height < 24) return;
    node.style.display = "flex";
    node.style.alignItems = "center";
    node.style.justifyContent = "center";
    const label = document.createElement("span");
    label.textContent = this.input.missingLabel;
    label.style.cssText =
      "font:600 13px/20px system-ui,sans-serif;color:#28324f;background:#eef0f5;padding:2px 8px;border-radius:4px;letter-spacing:0;text-transform:none;white-space:nowrap;visibility:visible";
    node.append(label);
  }

  // Elements ------------------------------------------------------------------------------

  /** Copy one element that has its own box. */
  private async element(
    element: Element,
    into: Parent,
    hide: boolean,
    show: boolean,
    top = false,
  ): Promise<void> {
    const { pace, host, area, scan } = this.input;
    if (pace.due()) await pace.rest();
    if (element === host) return;
    const style = getComputedStyle(element);
    if (isGone(element, style)) return;
    const secret = hide || isPrivate(element) || mustCover(element, style);
    const open = show || isVisible(element);
    if (style.display === "contents") return this.children(element, style, into, secret, open);
    if (!top && isTopLayer(element)) {
      this.topLayer.push({ element, hide: secret, show: open });
      return;
    }
    if (element !== document.documentElement && outside(element, style, area, scan.keep)) return;

    const parent = top ? into : placeFor(style.position, into);
    const at = measure(element, style, parent.frame);
    if (!at) return;
    const { x, y, width, height, own, seen } = at;

    if (secret) {
      const block = this.box(parent, x, y, width, height);
      this.place(block, style, parent, own);
      if (width && height) this.solid(block, style, seen);
      return;
    }

    const pane = hidesBehind(style) ? this.box(parent, x, y, width, height) : undefined;
    const node = this.box(parent, x, y, width, height);
    this.place(node, style, parent, own);
    if (pane) {
      this.place(pane, style, parent, own);
      this.opaque(pane, style);
      for (const { style } of [pane, node]) {
        style.position = "relative";
        style.zIndex ||= "0";
      }
    }
    await this.fill(element, node, style, at, parent, open);
  }

  /** What a page blurs behind a pane is not in the picture at all. */
  private opaque(node: HTMLElement, style: Style) {
    node.style.background = this.input.pageColour;
    for (const corner of CORNERS) node.style.setProperty(corner, style.getPropertyValue(corner));
    node.style.visibility = "visible";
  }

  private solid(node: HTMLElement, style: Style, seen: DOMRect) {
    this.opaque(node, style);
    node.style.background = COVER;
    this.count(seen);
  }

  private count(seen: Area) {
    if (touches(seen, this.input.area)) this.hidden++;
  }

  /** Painting order and transforms. */
  private place(node: HTMLElement, style: Style, parent: Parent, own: DOMMatrix | undefined) {
    const { position, zIndex } = style;
    if (position !== "static") {
      node.style.position = "relative";
      if (zIndex !== "auto") node.style.zIndex = zIndex;
      if (position === "fixed" || position === "sticky") node.style.isolation = "isolate";
    } else if (zIndex !== "auto" && /flex|grid/.test(parent.display)) node.style.zIndex = zIndex;
    if (own) {
      node.style.transform = own.toString();
      node.style.transformOrigin = style.transformOrigin;
    }
    const clip = clipOf(style, number(node.style.width), number(node.style.height));
    if (clip) {
      const { top, right, bottom, left } = clip;
      node.style.clipPath = `polygon(${left}px ${top}px,${right}px ${top}px,${right}px ${bottom}px,${left}px ${bottom}px)`;
    }
    if (
      /transform|opacity|filter|perspective/.test(style.willChange) ||
      /paint|layout|strict|content/.test(style.contain)
    )
      node.style.isolation = "isolate";
  }

  /** Give a copied box its look and content. */
  private async fill(
    element: Element,
    node: HTMLElement,
    style: Style,
    at: Place,
    parent: Parent,
    show: boolean,
  ): Promise<void> {
    const { width, height, seen, frame } = at;
    const inherited = this.inherit(node, style, parent.inherited);
    const hiddenBox = style.visibility !== "visible";

    if (element instanceof SVGSVGElement) {
      this.paint(node, style, element);
      const svg = await copySvg(element, {
        ...this.input,
        families: this.families,
        cover: COVER,
        drawn: this.drawn,
        onHidden: () => this.count(seen),
        onMissing: () => this.missing++,
      });
      svg.style.cssText = `display:block;width:100%;height:100%;overflow:${style.overflow}`;
      node.append(svg);
      return;
    }
    if (!hiddenBox && (await this.replaced(element, node, style, width, height))) return;

    this.paint(node, style, element);
    const border = (side: (typeof SIDES)[number]) =>
      number(style.getPropertyValue(`border-${side}-width`));
    const contained = containsPaint(style);
    const clipsX = contained || style.overflowX !== "visible";
    const clipsY = contained || style.overflowY !== "visible";
    const page = element === document.documentElement || element === document.body;
    if ((clipsX || clipsY) && !page) node.style.overflow = "hidden";

    if (skipsContent(style)) return;
    if (isInputButton(element))
      return this.value(element, node, style, element.value, seen, "button");

    // An editor or a list made of elements is copied like the rest of the page when it is
    // visible: something in it can still be private.
    if (isNativeField(element) || (isField(element) && !show)) {
      const shown = show && !concealsText(style) ? visibleValue(element) : undefined;
      if (shown === undefined) {
        node.style.display = "grid";
        const gap = Math.min(3, height / 8);
        const block = this.cover(node, "auto", "auto");
        block.style.display = "block";
        block.style.margin = `${gap}px`;
        block.style.visibility = "visible";
        this.count(seen);
      } else
        this.value(
          element,
          node,
          style,
          shown,
          seen,
          element instanceof HTMLTextAreaElement ? "lines" : "line",
        );
      return;
    }

    const here: Parent = {
      node,
      element,
      x: at.x + border("left"),
      y: at.y + border("top"),
      frame,
      inherited,
      display: style.display,
      clips: (clipsX || clipsY) && !page,
      affects:
        !page &&
        (Number(style.opacity) < 1 ||
          Boolean(node.style.clipPath) ||
          Boolean(style.getPropertyValue("mask-image").replace("none", ""))),
      holds:
        style.transform !== "none" ||
        style.filter !== "none" ||
        style.translate !== "none" ||
        style.scale !== "none" ||
        style.rotate !== "none" ||
        /paint|layout|strict|content/.test(style.contain)
          ? "fixed"
          : style.position === "static"
            ? "none"
            : "absolute",
      above: parent,
    };
    await this.children(element, style, here, false, show);
  }

  /** Children of a box: lines of text, and boxes placed where they were measured. */
  private async children(
    element: Element,
    style: Style,
    here: Parent,
    hide: boolean,
    show: boolean,
  ): Promise<void> {
    here.node.style.display = "grid";
    here.node.style.alignContent = "start";
    here.node.style.justifyContent = "left";
    const flexible = /flex|grid/.test(style.display);
    let line: Node[] = [];
    const before = this.pseudo(element, "::before", hide);
    const after = this.pseudo(element, "::after", hide);
    const children = drawnChildren(element);
    const flowing =
      !flexible && style.display !== "contents" && children.some((child) => this.flows(child));

    const flush = async (last: boolean) => {
      const nodes = line;
      line = [];
      if (nodes.length && nodes.every(isBox)) {
        // No text to flow around: every box goes where the browser put it.
        for (const node of nodes)
          if (node instanceof Element) await this.element(node, here, hide, show);
        nodes.length = 0;
      }
      const first = !nodes.length || nodes[0] === children.find((child) => this.flows(child));
      const lead = first && before?.flows && flowing ? before : undefined;
      const tail = last && after?.flows && flowing ? after : undefined;
      if (
        nodes.some((node) => node instanceof Element || /\S/.test((node as Text).data)) ||
        lead ||
        tail
      )
        await this.line(
          element,
          style,
          here,
          nodes,
          hide,
          show,
          children.length === nodes.length,
          lead,
          tail,
        );
    };

    if (before && !(before.flows && flowing))
      this.placePseudo(before, element, style, here, "start");
    if (style.display.includes("list-item")) this.marker(element, style, here);
    for (const child of children) {
      const flows = this.flows(child);
      if (flows && !flexible) {
        line.push(child);
        continue;
      }
      if (child instanceof Text) {
        // A text directly in a flex or grid container is an item of its own.
        line.push(child);
        await flush(false);
      } else if (child instanceof Element) {
        const out = /absolute|fixed/.test(getComputedStyle(child).position);
        if (!out) await flush(false);
        await this.element(child, here, hide, show);
      }
    }
    await flush(true);
    if (after && !(after.flows && flowing)) this.placePseudo(after, element, style, here, "end");
  }

  /** Is this part of a line of text, together with everything in it? */
  private flows(node: Node): boolean {
    if (node instanceof Text) return true;
    if (!(node instanceof Element)) return false;
    let known = this.inlineOnly.get(node);
    if (known === undefined) {
      const { display, position, float } = getComputedStyle(node);
      known =
        display === "none"
          ? false
          : position === "absolute" || position === "fixed" || float !== "none"
            ? false
            : display === "inline"
              ? node instanceof SVGElement || node.shadowRoot
                ? true
                : drawnChildren(node).every(
                    (child) =>
                      child.nodeType === Node.COMMENT_NODE ||
                      this.flows(child) ||
                      (child instanceof Element && getComputedStyle(child).display === "none"),
                  )
              : isInlineDisplay(display);
      this.inlineOnly.set(node, known);
    }
    return known;
  }

  // Lines of text -------------------------------------------------------------------------

  private async line(
    element: Element,
    style: Style,
    here: Parent,
    nodes: Node[],
    hide: boolean,
    show: boolean,
    alone: boolean,
    lead: Pseudo | undefined,
    tail: Pseudo | undefined,
  ): Promise<void> {
    const { area } = this.input;
    const range = document.createRange();
    if (nodes.length) {
      range.setStartBefore(nodes[0]!);
      const last = nodes.at(-1)!;
      // Slotted nodes of one line may have different parents.
      if (last.parentNode === nodes[0]!.parentNode) range.setEndAfter(last);
      else range.setEndAfter(nodes[0]!);
    }
    const boxes = nodes.length
      ? [...range.getClientRects()].filter((box) => box.width || box.height)
      : [];
    if (!boxes.length && !lead && !tail) return;
    if (boxes.length && !boxes.some((box) => touches(box, area))) return;

    const pad = (side: string) => number(style.getPropertyValue(`padding-${side}`));
    const inside = () => insideWidth(element, style);
    const flexible = /flex|grid|contents/.test(style.display);
    const centred =
      element instanceof HTMLButtonElement ||
      (style.display === "table-cell" && !/top|baseline/.test(style.verticalAlign)) ||
      (style.alignContent !== "normal" && style.display !== "inline");
    const measured = Boolean(boxes.length) && (flexible || centred || !alone);

    const scrollX = element === document.documentElement ? 0 : element.scrollLeft;
    const scrollY = element === document.documentElement ? 0 : element.scrollTop;
    let x = here.x + pad("left") - scrollX;
    let y = here.y + pad("top") - scrollY;
    let width: number;
    const { back } = here.frame;
    const local = boxes.map((box) => {
      const { x, y, width, height } = spotOf(box, back);
      return new DOMRect(x, y, width, height);
    });
    if (measured) {
      const top = Math.min(...local.map((box) => box.top));
      const height = local.find((box) => box.top === top)!.height;
      const spacing = number(style.lineHeight);
      y = top - (nodes[0] instanceof Text && spacing ? (spacing - height) / 2 : 0);
      if (flexible) {
        x = Math.min(...local.map((box) => box.left));
        width = Math.max(...local.map((box) => box.right)) - x;
      } else width = inside();
    } else width = inside();

    const line = this.box(here, x, y, Math.max(0, width), 0);
    line.style.height = "auto";
    line.style.whiteSpace = unbroken(style.whiteSpace);
    if (flexible) line.style.textIndent = "0";
    let inherited = here.inherited;
    if (style.display === "contents") inherited = this.inherit(line, style, inherited);
    if (style.textOverflow === "ellipsis" && style.overflowX !== "visible") {
      line.style.overflow = "hidden";
      line.style.textOverflow = "ellipsis";
    }
    const clamp = style.getPropertyValue("-webkit-line-clamp");
    if (clamp && clamp !== "none") {
      line.style.cssText += `;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:${clamp};overflow:hidden`;
    }
    const into: Parent = { ...here, node: line, inherited };
    const rightToLeft = style.direction === "rtl";
    const justified = style.textAlign === "justify";
    // Around a picture, lines begin somewhere else than at the edge of the box. A line in the
    // middle or at the right is left alone: its place would tell how long a covered value is.
    const fromEdge =
      !rightToLeft && (justified || /^(-webkit-)?(left|start|auto)$/.test(style.textAlign));
    // In a line from right to left, a cover may even change sides with the text next to it.
    const fixed =
      rightToLeft || /center$/.test(style.textAlign)
        ? "none"
        : /(right|end)$/.test(style.textAlign)
          ? "right"
          : "left";
    if (fixed !== "left" && !rightToLeft && !line.style.overflow) {
      // With a cover in it a line can be too long for the box, and such a line begins at the left.
      line.style.width = `${round(width + (fixed === "right" ? ROOM : 2 * ROOM))}px`;
      line.style.marginLeft = `${round(x - here.x - ROOM)}px`;
    }
    const block: Lines = {
      node: line,
      above: this.lines,
      back,
      origin: { x: here.x, y: here.y },
      area: local,
      rightToLeft,
      last: undefined,
      edge: fromEdge ? x : undefined,
      end: justified && !flexible ? x + width : undefined,
      fixed,
      covered: false,
      pieces: [],
      row: 0,
      shift: { x: 0, y: 0 },
    };
    this.lines = block;
    this.blocks.push(block);
    if (lead) this.flowPseudo(lead, line);
    else if (local[0] && !flexible && !style.textIndent.includes("%"))
      this.indent(line, local[0].left - number(style.textIndent));
    for (const node of nodes) await this.flowing(node, into, hide, show);
    if (tail) this.flowPseudo(tail, line);
    if (block.end !== undefined && line.querySelector("br")) {
      this.fillLine(line);
      line.style.setProperty("text-align-last", "justify");
    }
    this.lines = block.above;
  }

  /** Space before a line that begins further to the right than the others. */
  private indent(into: HTMLElement, x: number) {
    const edge = this.lines?.edge;
    if (edge !== undefined && x - edge > 1) this.gap(into, x - edge);
  }

  private gap(into: HTMLElement, width: number) {
    const gap = document.createElement("span");
    gap.style.cssText = `display:inline-block;width:${round(width)}px`;
    into.append(gap);
  }

  /** The last line of a paragraph with straight edges is not spread. */
  private fillLine(into: HTMLElement) {
    const { last, end } = this.lines ?? {};
    if (last && end !== undefined && end - last.x - last.width > 2)
      this.gap(into, end - last.x - last.width - 1);
  }

  private newLine(into: HTMLElement, x: number) {
    this.break(into);
    this.indent(into, x);
  }

  private break(into: HTMLElement) {
    into.append(document.createElement("br"));
    this.startRow();
  }

  private startRow() {
    if (!this.lines) return;
    this.lines.covered = false;
    this.lines.row = this.lines.pieces.length;
  }

  /** Before something in a line is copied: did the page begin a new line for it? */
  private enter(box: DOMRect | undefined, into: Parent, margin = 0) {
    const { lines } = this;
    if (!lines || !box) return;
    const spot = spotOf(box, into.frame.back);
    if (lines.last && isBelow(lines.last, spot, lines.rightToLeft)) {
      this.newLine(into.node, spot.x - margin);
      lines.last = undefined;
    }
  }

  /** After it: what comes next is compared with its end. */
  private leave(box: DOMRect | undefined, into: Parent) {
    if (this.lines && box) this.lines.last = spotOf(box, into.frame.back);
  }

  /** Copy a text or an inline element into a line. */
  private async flowing(node: Node, into: Parent, hide: boolean, show: boolean): Promise<void> {
    const { pace, host } = this.input;
    if (pace.due()) await pace.rest();
    if (node instanceof Text) return this.text(node, into, hide);
    if (!(node instanceof Element) || node === host) return;
    const style = getComputedStyle(node);
    if (style.display === "none") return;
    if (node instanceof HTMLBRElement) {
      this.fillLine(into.node);
      this.break(into.node);
      if (this.lines) this.lines.last = undefined;
      return;
    }
    if (node.tagName === "WBR") {
      into.node.append("\u200b");
      return;
    }
    const seen = node.getBoundingClientRect();
    const parts = [...node.getClientRects()].filter(({ width }) => width > 0);
    if (parts.length) this.enter(parts[0], into, number(style.marginLeft));
    if (isGone(node, style)) {
      // It still takes its place in the line.
      const gap = document.createElement("span");
      gap.style.cssText = `display:inline-block;width:${node.getClientRects().length === 1 ? round(seen.width) : 0}px`;
      into.node.append(gap);
      this.leave(parts.at(-1), into);
      return;
    }
    const secret = hide || isPrivate(node) || mustCover(node, style);
    const open = show || isVisible(node);
    const replacedInline =
      node instanceof SVGElement ||
      node instanceof HTMLImageElement ||
      isEmbedded(node) ||
      isNativeField(node) ||
      isInputButton(node) ||
      (isField(node) && !open) ||
      isMark(node);

    if (style.display === "inline" && !replacedInline) {
      if (secret) {
        if (!node.getClientRects().length) return;
        this.inlineCover(into.node);
        this.count(seen);
        let above = parts[0];
        for (const part of parts) {
          // One more in every line it takes.
          if (above && isBelow(spotOf(above, undefined), spotOf(part, undefined), false)) {
            this.newLine(into.node, spotOf(part, into.frame.back).x);
            this.inlineCover(into.node);
          }
          above = part;
        }
        this.leave(parts.at(-1), into);
        return;
      }
      const span = document.createElement("span");
      span.style.display = "inline";
      into.node.append(span);
      const inherited = this.inherit(span, style, into.inherited);
      if (span.style.whiteSpace) span.style.whiteSpace = unbroken(style.whiteSpace);
      this.paint(span, style, node);
      this.spacing(span, style);
      if (style.verticalAlign !== "baseline") span.style.verticalAlign = style.verticalAlign;
      if (style.position === "relative") {
        span.style.position = "relative";
        if (style.zIndex !== "auto") span.style.zIndex = style.zIndex;
      }
      const inside: Parent = { ...into, node: span, element: node, inherited, display: "inline" };
      const before = this.pseudo(node, "::before", false);
      const after = this.pseudo(node, "::after", false);
      if (before?.flows) this.flowPseudo(before, span);
      for (const child of drawnChildren(node)) await this.flowing(child, inside, false, open);
      if (after?.flows) this.flowPseudo(after, span);
      return;
    }

    // A box in a line: placed by the line, copied like any other box inside.
    const at = measure(node, style, into.frame);
    if (!at) return;
    const box = document.createElement("span");
    Object.assign(box.style, {
      display: "inline-block",
      boxSizing: "border-box",
      width: `${round(at.width)}px`,
      height: `${round(at.height)}px`,
      textIndent: "0",
      // Without a baseline of its own the box stands on its lower edge, which we can measure.
      contain: "layout",
      verticalAlign:
        style.verticalAlign === "baseline" ? standing(node, into, style) : style.verticalAlign,
    });
    for (const side of SIDES) {
      const margin = style.getPropertyValue(`margin-${side}`);
      if (number(margin)) box.style.setProperty(`margin-${side}`, margin);
    }
    into.node.append(box);
    this.leave(seen, into);
    if (secret) {
      if (at.width && at.height) this.solid(box, style, seen);
      return;
    }
    this.place(box, style, into, at.own);
    if (hidesBehind(style)) this.opaque(box, style);
    const inner = document.createElement("div");
    inner.style.cssText = "display:block;box-sizing:border-box;width:100%;height:100%";
    box.append(inner);
    await this.fill(node, inner, style, at, into, open);
  }

  private spacing(node: HTMLElement, style: Style) {
    for (const kind of ["margin", "padding"])
      for (const side of SIDES) {
        const value = style.getPropertyValue(`${kind}-${side}`);
        if (number(value)) node.style.setProperty(`${kind}-${side}`, value);
      }
  }

  /** The only place where text of the page enters the copy. */
  private text(node: Text, into: Parent, hide: boolean) {
    const plan = this.input.scan.texts.get(node);
    const { data } = node;
    const { lines } = this;
    const { back } = into.frame;
    const mode = into.inherited["white-space"]!;
    if (!/\S/.test(data)) {
      into.node.append(data);
      if (lines && data.includes("\n") && keepsBreaks(mode)) {
        if (!keepsSpaces(mode)) into.node.append(document.createElement("br"));
        lines.last = undefined;
      }
      return;
    }
    const boxes = boxesOfText(node);
    // What is under the window or cut off a long page needs no exact lines.
    const near = boxes.some((box) => touches(box, this.input.area));
    // A space in front may still stand at the end of the line above; the first letter decides.
    const first = keepsSpaces(mode) ? 0 : data.search(/\S/);
    this.enter(first ? boxesOfText(node, first, first + 1)[0] : boxes[0], into);
    const breaks = near ? breaksIn(node, back) : [];
    const whole = { data, covers: [{ start: 0, end: data.length, first: true }] };
    // Not checked, or changed since: then nobody knows what it says.
    const known = !hide && plan && plan.data === data;
    this.covered(known ? plan : whole, into.node, (start, end) => rectOf(node, start, end), {
      node,
      breaks,
      back,
      mode,
    });
    this.leave(boxes.at(-1), into);
    if (lines && keepsBreaks(mode) && /\n[^\S\n]*$/.test(data)) lines.last = undefined;
  }

  private covered(
    plan: TextPlan,
    into: HTMLElement,
    where: (start: number, end: number) => Area,
    text?: { node: Text; breaks: number[]; back: DOMMatrix | undefined; mode: string },
  ) {
    const { data, covers } = plan;
    const { lines } = this;
    const breaks = text?.breaks ?? [];
    const written = text && keepsBreaks(text.mode);
    let at = 0;
    const write = (start: number, end: number) => {
      const part = data.slice(start, end);
      if (!part) return;
      // Written breaks that keep no spaces: each becomes a break of the copy.
      if (written && !keepsSpaces(text.mode) && part.includes("\n")) {
        const next = start + part.indexOf("\n");
        write(start, next);
        this.break(into);
        write(next + 1, end);
        return;
      }
      const copy = document.createTextNode(part);
      into.append(copy);
      this.drawn.set(copy, { plan, start });
      if (text && lines && /\S/.test(part)) {
        const boxes = boxesOfText(text.node, start + part.search(/\S/), end);
        if (boxes.some((box) => touches(box, this.input.area)))
          lines.pieces.push({ copy, boxes, moved: lines.covered });
      }
    };
    /** Everything up to `end`, broken where the page breaks it. */
    const goOn = (end: number, write: (start: number, end: number) => void, hides = false) => {
      for (const next of breaks)
        if (next >= at && next < end) {
          write(at, next);
          at = next;
          // The break is in the text itself and was copied with it.
          if (written && !hides && /\n[^\S\n]*$/.test(data.slice(0, next))) {
            this.startRow();
            continue;
          }
          const hyphen =
            data[next - 1] === "\u00ad" ||
            (/\p{L}{2}/u.test(data.slice(next - 1, next + 1)) && this.hyphenates(text!.node));
          if (hyphen && !hides) into.append("-");
          const [box] = boxesOfText(text!.node, next, next + 1);
          this.newLine(into, box ? spotOf(box, text!.back).x : 0);
        }
      write(at, end);
      at = end;
    };
    for (const { start, end, first } of covers) {
      goOn(start, write);
      // A value split across elements gets one block, where it starts, and one more in every
      // line it goes on to.
      if (first) this.count(where(start, end));
      let begin = first;
      const hide = (from: number, to: number) => {
        if (begin && to > from) this.inlineCover(into);
        begin = true;
      };
      goOn(end, hide, true);
    }
    goOn(data.length, write);
  }

  private hyphenates = ({ parentElement }: Text) =>
    Boolean(parentElement && getComputedStyle(parentElement).hyphens === "auto");

  private inlineCover(into: HTMLElement) {
    const block = this.cover(into, "5em", "1em");
    block.style.verticalAlign = "-0.15em";
    block.style.visibility = "visible";
    const { lines } = this;
    if (!lines) return;
    lines.covered = lines.fixed !== "right";
    if (lines.fixed !== "left")
      for (const piece of lines.pieces.slice(lines.row)) piece.moved = true;
  }

  // Things that are not text --------------------------------------------------------------

  /** Pictures, embedded pages and marks. Returns whether the box is done. */
  private async replaced(
    element: Element,
    node: HTMLElement,
    style: Style,
    width: number,
    height: number,
  ): Promise<boolean> {
    if (isMark(element)) {
      this.mark(element, node, style, width, height);
      return true;
    }
    if (element instanceof HTMLImageElement) {
      if (!element.complete || !element.naturalWidth) return true;
      this.paint(node, style);
      this.spacingInside(node, style);
      const image = document.createElement("img");
      image.alt = "";
      image.style.cssText = `display:block;width:100%;height:100%;object-fit:${style.objectFit};object-position:${style.objectPosition}`;
      if (style.borderTopLeftRadius !== "0px") node.style.overflow = "hidden";
      this.pictures.push(
        readImage(element, width, height, this.input.scale).then((data) => {
          if (data) {
            image.src = data;
            node.append(image);
          } else this.fillGrey(node, width, height);
        }),
      );
      return true;
    }
    if (isEmbedded(element) || isClosed(element)) {
      this.fillGrey(node, width, height);
      return true;
    }
    return false;
  }

  /** Checkboxes and radio buttons stay visible. */
  private mark(
    element: HTMLInputElement,
    node: HTMLElement,
    style: Style,
    width: number,
    height: number,
  ) {
    this.paint(node, style);
    if (style.appearance === "none") return;
    const { checked, indeterminate, disabled, type } = element;
    const size = Math.min(width, height);
    const dark = isDark(style);
    const accent =
      style.accentColor === "auto" ? (dark ? "#99c8ff" : "#0075ff") : style.accentColor;
    const base = dark ? "#3b3b3b" : "#fff";
    const on = checked || indeterminate;
    const dot = type === "radio";
    node.style.boxSizing = "border-box";
    node.style.borderRadius = dot ? "50%" : `${Math.max(2, size * 0.18)}px`;
    node.style.border = `1px solid ${on ? accent : dark ? "#858585" : "#767676"}`;
    node.style.background = !on
      ? base
      : dot
        ? `radial-gradient(circle closest-side,${accent} 58%,${base} 68%)`
        : accent;
    if (disabled) node.style.opacity = "0.5";
    if (dot || !on) return;
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 12 12");
    svg.style.cssText = "display:block;width:100%;height:100%";
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("d", indeterminate ? "M2.5 6h7" : "M2.5 6.2 5 8.700 9.500 3.500");
    path.setAttribute("fill", "none");
    path.setAttribute("stroke", dark && style.accentColor === "auto" ? "#1c1c1c" : "#fff");
    path.setAttribute("stroke-width", "2");
    svg.append(path);
    node.append(svg);
  }

  /** The value of a field that the developer marked as harmless, or the words on a button. */
  private value(
    element: Element,
    node: HTMLElement,
    style: Style,
    value: string,
    seen: DOMRect,
    kind: "line" | "lines" | "button",
  ) {
    const lines = kind === "lines";
    node.style.display = "flex";
    node.style.alignItems = lines ? "flex-start" : "center";
    for (const side of SIDES)
      node.style.setProperty(`padding-${side}`, style.getPropertyValue(`padding-${side}`));
    node.style.overflow = "hidden";
    const text = document.createElement("span");
    text.style.cssText = `display:block;flex:1;min-width:0;white-space:${lines ? "pre-wrap" : "pre"}`;
    node.append(text);
    const { person, values } = this.input.scan;
    let plan = values.get(element);
    if (plan?.data !== value) {
      const found = concealsText(style)
        ? [{ start: 0, end: value.length, kind: "person" }]
        : findSensitive(value, person);
      const covers = found
        .filter(({ kind: what }) => kind === "button" || what !== "digits")
        .map((range) => ({ ...range, first: true }));
      values.set(element, (plan = { data: value, covers }));
    }
    this.covered(plan, text, () => seen);
  }

  // Content from style sheets ----------------------------------------------------------------

  private marker(element: Element, style: Style, here: Parent) {
    const type = style.listStyleType;
    if (type === "none" || style.listStylePosition === "inside") return;
    const list = element.parentElement;
    let label = { disc: "•", circle: "◦", square: "▪" }[type];
    if (type.startsWith("disclosure")) label = type.endsWith("open") ? "▾" : "▸";
    if (!label && list instanceof HTMLOListElement) {
      let index = list.start || 1;
      for (const item of list.children) {
        if (item instanceof HTMLLIElement && item.hasAttribute("value")) index = item.value;
        if (item === element) break;
        if (item instanceof HTMLLIElement) index++;
      }
      if (type.includes("alpha") || type.includes("latin")) {
        label = `${String.fromCharCode((type.startsWith("upper") ? 64 : 96) + (((index - 1) % 26) + 1))}.`;
      } else label = `${index}.`;
    }
    if (!label) return;
    const size = number(style.fontSize);
    const node = this.box(
      here,
      here.x - size * 3.5,
      here.y + number(style.paddingTop),
      size * 3,
      0,
    );
    node.style.height = "auto";
    node.style.textAlign = "right";
    node.style.whiteSpace = "pre";
    const colour = getComputedStyle(element, "::marker").color;
    if (colour) node.style.color = colour;
    if (findSensitive(label, this.input.scan.person).length) {
      this.inlineCover(node);
      this.count(element.getBoundingClientRect());
    } else node.textContent = label;
  }

  private pseudo(element: Element, name: "::before" | "::after", hide: boolean) {
    const known = this.input.scan.pseudos.get(element);
    // Not looked at, so all of its text gets covered.
    const found = known
      ? known[name === "::before" ? "before" : "after"]
      : readPseudo(element, name);
    if (!found || !hide) return found;
    // Its colours and pictures belong to what is private, too.
    return found.text ? { ...found, plan: undefined, secret: true } : undefined;
  }

  private pseudoLook(node: HTMLElement, { style, text, plan, secret }: Pseudo) {
    for (const name of INHERITED) node.style.setProperty(name, style.getPropertyValue(name));
    for (const family of familiesOf(style.fontFamily)) this.families.add(family);
    if (!secret) this.paint(node, style);
    if (!text) return;
    if (!/\S/.test(text)) node.append(text);
    else
      this.covered(
        plan ?? { data: text, covers: [{ start: 0, end: text.length, first: true }] },
        node,
        () => this.input.area,
      );
  }

  private flowPseudo(pseudo: Pseudo, into: HTMLElement) {
    const node = document.createElement("span");
    const { style } = pseudo;
    node.style.display = style.display === "inline" ? "inline" : "inline-block";
    if (style.display !== "inline") {
      node.style.boxSizing = style.boxSizing;
      node.style.width = style.width;
      node.style.height = style.height;
    }
    this.spacing(node, style);
    node.style.verticalAlign = style.verticalAlign;
    this.pseudoLook(node, pseudo);
    node.style.whiteSpace = unbroken(style.whiteSpace);
    if (style.transform !== "none") node.style.transform = style.transform;
    into.append(node);
  }

  /** The browser does not tell where such content is, except for placed content. */
  private placePseudo(
    pseudo: Pseudo,
    element: Element,
    parentStyle: Style,
    here: Parent,
    side: "start" | "end",
  ) {
    const { style, text } = pseudo;
    const placed = style.position === "absolute" || style.position === "fixed";
    const extra = (names: string[]) =>
      names.reduce((sum, name) => sum + number(style.getPropertyValue(name)), 0);
    const inner = style.boxSizing === "border-box";
    const width =
      number(style.width) +
      (inner
        ? 0
        : extra(["padding-left", "padding-right", "border-left-width", "border-right-width"]));
    const height =
      number(style.height) +
      (inner
        ? 0
        : extra(["padding-top", "padding-bottom", "border-top-width", "border-bottom-width"]));
    const look =
      style.backgroundColor !== "rgba(0, 0, 0, 0)" ||
      style.backgroundImage !== "none" ||
      style.borderTopWidth !== "0px" ||
      style.borderBottomWidth !== "0px" ||
      style.boxShadow !== "none" ||
      style.maskImage !== "none" ||
      hidesBehind(style);
    if (!text && !(look && width && height)) return;
    let parent = here;
    let x = here.x;
    let y = here.y;
    if (placed) {
      while (parent.holds === "none" && parent.above) parent = parent.above;
      x = parent.x + number(style.left) + number(style.marginLeft);
      y = parent.y + number(style.top) + number(style.marginTop);
    } else {
      const pad = (name: string) => number(parentStyle.getPropertyValue(`padding-${name}`));
      const row =
        /flex|grid/.test(parentStyle.display) && !parentStyle.flexDirection.startsWith("column");
      const end = side === "end";
      const insideWidth = element.clientWidth - pad("left") - pad("right");
      const insideHeight = element.clientHeight - pad("top") - pad("bottom");
      x += pad("left") + number(style.marginLeft) + (end && row ? insideWidth - width : 0);
      y += pad("top") + number(style.marginTop);
      if (row && parentStyle.alignItems === "center") y += (insideHeight - height) / 2;
      else if (end && !row) y += insideHeight - height;
    }
    const pane = hidesBehind(style) ? this.box(parent, x, y, width, height) : undefined;
    const node = this.box(parent, x, y, width, height);
    this.spacingInside(node, style);
    if (pane) {
      this.opaque(pane, style);
      pane.style.position = "relative";
      if (style.zIndex !== "auto") pane.style.zIndex = style.zIndex;
    }
    if (placed || style.position === "relative") {
      node.style.position = "relative";
      if (style.zIndex !== "auto") node.style.zIndex = style.zIndex;
    }
    if (text) node.style.whiteSpace = "nowrap";
    if (/flex|grid/.test(style.display)) {
      node.style.display = "flex";
      node.style.alignItems = style.alignItems;
      node.style.justifyContent = style.justifyContent;
    }
    this.pseudoLook(node, pseudo);
    const own = transformOf(style, undefined, width, height);
    if (own) {
      node.style.transform = own.toString();
      node.style.transformOrigin = style.transformOrigin;
    }
  }

  private spacingInside(node: HTMLElement, style: Style) {
    for (const side of SIDES) {
      const value = style.getPropertyValue(`padding-${side}`);
      if (number(value)) node.style.setProperty(`padding-${side}`, value);
    }
  }
}

interface Place {
  /** Upper left corner without transforms, and the size. */
  x: number;
  y: number;
  width: number;
  height: number;
  frame: Frame;
  own: DOMMatrix | undefined;
  /** Where it is in the window. */
  seen: DOMRect;
}

/** Where a box would be without the transforms on and around it. */
function measure(element: Element, style: Style, around: Frame): Place | undefined {
  const seen = element.getBoundingClientRect();
  const own = transformOf(style, element);
  let { width, height } = seen;
  if ((own || around.back) && element instanceof HTMLElement) {
    width = element.offsetWidth;
    height = element.offsetHeight;
  }
  let middle = new DOMPoint(seen.left + seen.width / 2, seen.top + seen.height / 2);
  if (around.back) middle = around.back.transformPoint(middle);
  if (!own)
    return {
      x: middle.x - width / 2,
      y: middle.y - height / 2,
      width,
      height,
      frame: around,
      own,
      seen,
    };

  const [originX = 0, originY = 0] = style.transformOrigin.split(" ").map(number);
  const moved = own.transformPoint(new DOMPoint(width / 2 - originX, height / 2 - originY));
  const x = middle.x - moved.x - originX;
  const y = middle.y - moved.y - originY;
  // A box turned on its edge or scaled to nothing shows nothing.
  if (Math.abs(own.m11 * own.m22 - own.m12 * own.m21) < 1e-6) return undefined;
  const inverse = new DOMMatrix()
    .translate(x + originX, y + originY)
    .multiply(own)
    .translate(-x - originX, -y - originY)
    .inverse();
  return {
    x,
    y,
    width,
    height,
    frame: { back: around.back ? inverse.multiply(around.back) : inverse },
    own,
    seen,
  };
}

/** Between the paddings, with fractions, which `clientWidth` does not have. */
function insideWidth(element: Element, style: Style): number {
  const sum = (names: string[]) =>
    names.reduce((all, name) => all + number(style.getPropertyValue(name)), 0);
  const padding = sum(["padding-left", "padding-right"]);
  const borders = sum(["border-left-width", "border-right-width"]);
  let width = Number.parseFloat(style.width);
  if (!width || !(element instanceof HTMLElement))
    return (element.clientWidth || element.getBoundingClientRect().width) - padding;
  if (style.boxSizing === "border-box") width -= padding + borders;
  // A scroll bar takes its place from the text; in some browsers the width is without it.
  const bar = element.offsetWidth - element.clientWidth - borders;
  if (bar > 3) width = Math.min(width, element.clientWidth - padding);
  return width;
}

/** A box inside a line, or nothing visible between two of them. */
function isBox(node: Node): boolean {
  if (node instanceof Text) return !/\S/.test(node.data);
  if (!(node instanceof Element) || node.tagName === "BR") return false;
  return (
    getComputedStyle(node).display !== "inline" ||
    node instanceof SVGElement ||
    node instanceof HTMLImageElement ||
    isEmbedded(node) ||
    isField(node) ||
    isMark(node)
  );
}

/** Which of the browser's own colours apply to an element. */
const isDark = ({ colorScheme }: Style): boolean =>
  colorScheme.includes("dark") &&
  (!colorScheme.includes("light") || matchMedia("(prefers-color-scheme: dark)").matches);

const round = (value: number) => Math.round(value * 100) / 100;

function rectOf(node: Text, start: number, end: number): DOMRect {
  const range = document.createRange();
  range.setStart(node, start);
  range.setEnd(node, end);
  return range.getBoundingClientRect();
}

/** Placed boxes escape the clipping of parents that do not hold them. */
function placeFor(position: string, parent: Parent): Parent {
  if (position !== "absolute" && position !== "fixed") return parent;
  let clipped = false;
  let at = parent;
  while (at.above && (at.holds === "none" || (position === "fixed" && at.holds !== "fixed"))) {
    // Rather cut off than shown without what hides it.
    if (at.affects) return parent;
    clipped ||= at.clips;
    at = at.above;
  }
  return clipped ? at : parent;
}

function isTopLayer(element: Element): boolean {
  try {
    return element.matches(":modal, :popover-open");
  } catch {
    return false;
  }
}

const isMark = (element: Element): element is HTMLInputElement =>
  element instanceof HTMLInputElement && (element.type === "checkbox" || element.type === "radio");

/** What is inside cannot be read from here. */
const isEmbedded = (element: Element): boolean =>
  /^(IFRAME|FRAME|OBJECT|EMBED|VIDEO|AUDIO|CANVAS|PORTAL|FENCEDFRAME|MATH)$/i.test(
    element.tagName,
  ) ||
  (element instanceof HTMLInputElement && element.type === "image");

/** A web component that keeps its content to itself. */
const isClosed = (element: Element): boolean =>
  element.tagName.includes("-") &&
  !element.shadowRoot &&
  Boolean(customElements.get(element.localName)) &&
  !drawnChildren(element).some((child) =>
    child instanceof Element
      ? child.getClientRects().length > 0
      : /\S/.test((child as Text).data ?? "") && child instanceof Text,
  );

/** A field's value for people; undefined keeps it covered. */
function visibleValue(element: Element): string | undefined {
  if (element instanceof HTMLSelectElement) {
    const [option] = element.selectedOptions;
    return option && insidePrivate(option) ? undefined : (option?.label ?? "");
  }
  if (element instanceof HTMLTextAreaElement) return element.value;
  if (element instanceof HTMLInputElement)
    return /^(text|search|number|date|time|datetime-local|month|week|url|tel)$/.test(element.type)
      ? element.value
      : undefined;
  return undefined;
}

/** Keep a box in a line at the height at which the browser drew it, next to the text there. */
function standing(node: Element, into: Parent, style: Style): string {
  const text = [...(node.parentNode?.childNodes ?? [])].find(
    (child): child is Text => child instanceof Text && /\S/.test(child.data),
  );
  if (!text || into.frame.back) return "middle";
  const seen = node.getBoundingClientRect();
  const range = document.createRange();
  range.selectNodeContents(text);
  const line = [...range.getClientRects()].find(
    (box) => box.top < seen.bottom && box.bottom > seen.top,
  );
  if (!line) return "middle";
  // The baseline lies about a fifth of the text's height above its lower edge.
  const baseline = line.bottom - line.height * 0.21;
  return `${round(baseline - seen.bottom - number(style.marginBottom))}px`;
}
