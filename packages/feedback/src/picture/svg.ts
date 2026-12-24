import { familiesOf } from "./fonts.ts";
import type { Pace } from "./pace.ts";
import type { Drawn, Scan } from "./scan.ts";
import { insidePrivate, isPrivate } from "./tree.ts";

const SVG = "http://www.w3.org/2000/svg";
const BLOCKS = "██████";

const TAGS = new Set(
  "svg g defs symbol use path rect circle ellipse line polyline polygon text tspan textPath a image clipPath mask pattern marker linearGradient radialGradient stop switch".split(
    " ",
  ),
);
const ATTRIBUTES = new Set(
  "viewBox preserveAspectRatio x y x1 y1 x2 y2 cx cy r rx ry fx fy fr dx dy d points width height transform rotate pathLength offset gradientUnits gradientTransform spreadMethod patternUnits patternContentUnits patternTransform clipPathUnits maskUnits maskContentUnits markerUnits markerWidth markerHeight refX refY orient startOffset method spacing systemLanguage requiredExtensions".split(
    " ",
  ),
);
const LOOK = [
  "fill",
  "fill-opacity",
  "fill-rule",
  "stroke",
  "stroke-width",
  "stroke-opacity",
  "stroke-dasharray",
  "stroke-dashoffset",
  "stroke-linecap",
  "stroke-linejoin",
  "opacity",
  "visibility",
  "display",
  "transform",
  "transform-origin",
  "transform-box",
  "paint-order",
  "clip-path",
  "clip-rule",
  "mask",
  "marker-start",
  "marker-mid",
  "marker-end",
  "stop-color",
  "stop-opacity",
  "vector-effect",
];
const TEXT_LOOK = [
  "font-family",
  "font-size",
  "font-weight",
  "font-style",
  "letter-spacing",
  "text-anchor",
  "dominant-baseline",
  "alignment-baseline",
  "baseline-shift",
  "white-space",
];
const DEFAULTS: Record<string, string> = {
  "fill-opacity": "1",
  "fill-rule": "nonzero",
  stroke: "none",
  "stroke-opacity": "1",
  "stroke-dasharray": "none",
  "stroke-dashoffset": "0px",
  "stroke-linecap": "butt",
  "stroke-linejoin": "miter",
  opacity: "1",
  visibility: "visible",
  display: "inline",
  transform: "none",
  "transform-box": "view-box",
  "paint-order": "normal",
  "clip-path": "none",
  "clip-rule": "nonzero",
  mask: "none",
  "marker-start": "none",
  "marker-mid": "none",
  "marker-end": "none",
  "vector-effect": "none",
  "stop-opacity": "1",
};

interface SvgInput {
  scan: Scan;
  pace: Pace;
  families: Set<string>;
  cover: string;
  drawn: Drawn;
  onHidden(): void;
  onMissing(): void;
}

/** Copy a drawing from a list of known shapes and attributes; its text follows the page's rules. */
export async function copySvg(source: SVGSVGElement, input: SvgInput): Promise<SVGElement> {
  const { scan, pace, families, cover } = input;
  const names = new Map<string, string>();
  const wanted: string[] = [];
  const rename = (id: string) => {
    let name = names.get(id);
    if (!name) {
      names.set(id, (name = `r${Math.random().toString(36).slice(2, 10)}`));
      wanted.push(id);
    }
    return name;
  };
  const references = (value: string) =>
    value.replace(/url\(["']?[^"')]*?#([^"')]+)["']?\)/g, (_, id: string) => `url(#${rename(id)})`);

  const block = (element: SVGGraphicsElement, colour: string): SVGElement | undefined => {
    if (/^(tspan|textPath)$/.test(element.localName)) return coverText();
    const box = element.getBBox();
    if (!box.width || !box.height) return undefined;
    const rect = document.createElementNS(SVG, "rect");
    for (const side of ["x", "y", "width", "height"] as const)
      rect.setAttribute(side, String(box[side]));
    const transform = element.getAttribute("transform");
    if (transform) rect.setAttribute("transform", transform);
    rect.style.fill = colour;
    return rect;
  };

  const coverText = () => {
    const span = document.createElementNS(SVG, "tspan");
    span.style.fill = cover;
    span.style.letterSpacing = "0";
    span.textContent = BLOCKS;
    return span;
  };

  /** Filters are not copied. A shadow may be missing, but a blur must not. */
  const isBlurred = (element: Element) =>
    /blur\(|url\(/.test(getComputedStyle(element).filter) &&
    (/^(text|tspan|image|use)$/.test(element.localName) ||
      Boolean(element.querySelector("text,image,use,foreignObject")));

  const copy = async (element: Element): Promise<SVGElement | undefined> => {
    if (pace.due()) await pace.rest();
    const name = element.localName;
    if (element !== source && (isPrivate(element) || isBlurred(element))) {
      input.onHidden();
      return element instanceof SVGGraphicsElement ? block(element, cover) : undefined;
    }
    if (name === "foreignObject") {
      input.onMissing();
      return block(element as SVGGraphicsElement, "#c6ccda");
    }
    if (!TAGS.has(name)) return undefined;
    const style = getComputedStyle(element);
    if (style.display === "none" && !element.closest("defs,symbol,clipPath,mask,pattern,marker"))
      return undefined;

    const result = document.createElementNS(SVG, name === "a" ? "g" : name);
    for (const { name: attribute, value } of element.attributes)
      if (ATTRIBUTES.has(attribute)) result.setAttribute(attribute, value);
    if (element.id && element !== source) result.id = rename(element.id);
    const text = name === "text" || name === "tspan" || name === "textPath";
    for (const property of text ? [...LOOK, ...TEXT_LOOK] : LOOK) {
      if (element === source && /^(display|transform|opacity|visibility)/.test(property)) continue;
      const value = style.getPropertyValue(property);
      if (value && value !== DEFAULTS[property])
        result.style.setProperty(property, references(value));
    }
    if (result.style.transform) result.removeAttribute("transform");
    if (text) for (const family of familiesOf(style.fontFamily)) families.add(family);

    if (name === "use" || name === "textPath") {
      const href = element.getAttribute("href") ?? element.getAttribute("xlink:href") ?? "";
      if (!href.startsWith("#")) return undefined;
      result.setAttribute("href", `#${rename(href.slice(1))}`);
    }
    if (name === "image") {
      const href = element.getAttribute("href") ?? element.getAttribute("xlink:href") ?? "";
      if (!href.startsWith("data:image/")) {
        input.onMissing();
        return block(element as SVGGraphicsElement, "#c6ccda");
      }
      result.setAttribute("href", href);
    }

    for (const child of element.childNodes) {
      if (child instanceof Element) {
        const copied = await copy(child);
        if (copied) result.append(copied);
      } else if (child instanceof Text && text) copyText(child, result);
    }
    return result;
  };

  const copyText = (node: Text, into: SVGElement) => {
    const plan = scan.texts.get(node);
    if (!/\S/.test(node.data)) {
      into.append(node.data);
      return;
    }
    const covers =
      plan?.data === node.data ? plan.covers : [{ start: 0, end: node.data.length, first: true }];
    let at = 0;
    const write = (end?: number) => {
      const part = document.createTextNode(node.data.slice(at, end));
      into.append(part);
      if (plan) input.drawn.set(part, { plan, start: at });
    };
    for (const { start, end, first } of covers) {
      write(start);
      if (first) {
        into.append(coverText());
        input.onHidden();
      }
      at = end;
    }
    write();
  };

  const result = (await copy(source))!;
  // Shapes that are used here but drawn elsewhere on the page come along.
  const defs = document.createElementNS(SVG, "defs");
  const root = source.getRootNode() as Document | ShadowRoot;
  for (let index = 0; index < wanted.length; index++) {
    const id = wanted[index]!;
    if (result.querySelector(`#${names.get(id)}`) || defs.querySelector(`#${names.get(id)}`))
      continue;
    const element = root.getElementById(id) ?? document.getElementById(id);
    // Marked where it is drawn first, it is as private here.
    const secret = element && !isPrivate(element) && insidePrivate(element);
    if (secret) input.onHidden();
    const copied =
      element instanceof SVGElement && !secret
        ? await copy(element)
        : element instanceof SVGGraphicsElement
          ? block(element, cover)
          : undefined;
    if (copied && secret) copied.id = names.get(id)!;
    if (copied) defs.append(copied);
  }
  if (defs.childNodes.length) result.prepend(defs);
  return result;
}
