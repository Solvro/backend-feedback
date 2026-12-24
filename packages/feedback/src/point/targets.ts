import { drawnChildren, drawnParent } from "../picture/tree.ts";

/** Things people name when they describe a page. */
const MEANINGFUL =
  "button,a[href],input,select,textarea,summary,label,h1,h2,h3,h4,h5,h6,p,li,img,svg,canvas,video,iframe,table,tr,td,th,figure,form,fieldset,nav,header,footer,main,section,article,aside,dialog,pre,blockquote,dl,dt,dd,ul,ol,[role],[data-testid],[data-feedback-name]";
/** The smallest part worth pointing at inside these is the thing itself. */
const WHOLE =
  "button,a[href],select,svg,[role=button],[role=link],[role=menuitem],[role=tab],label";

/** Visible, and large enough to be seen. */
function shown(element: Element): boolean {
  const box = element.getBoundingClientRect();
  if (box.width < 4 || box.height < 4) return false;
  const style = getComputedStyle(element);
  return style.visibility === "visible" && style.opacity !== "0";
}

/** What is under a point of the page, below our own layer and inside open web components. */
export function elementAt(x: number, y: number, host: Element): Element | undefined {
  let found = document.elementsFromPoint(x, y).find((element) => element !== host);
  while (found?.shadowRoot) {
    const inner = found.shadowRoot.elementFromPoint(x, y);
    if (!inner || inner === found) break;
    found = inner;
  }
  if (!found || found === document.documentElement || found === document.body) return undefined;
  for (let at: Element | null = found; at; at = drawnParent(at)) if (at.matches(WHOLE)) found = at;
  return found;
}

/** Stepping through begins with things, not with the frame around everything. */
function isWholePage(element: Element): boolean {
  const { width, height } = element.getBoundingClientRect();
  return width * height > innerWidth * innerHeight * 0.75;
}

/** Elements to step through with the keyboard, in the order of the page. */
export function targets(host: Element): Element[] {
  const found: Element[] = [];
  const visit = (node: Node) => {
    if (!(node instanceof Element) || node === host) return;
    if (!node.getClientRects().length && getComputedStyle(node).display !== "contents") return;
    if (node.matches(MEANINGFUL) && shown(node) && !isWholePage(node)) found.push(node);
    if (!node.matches(WHOLE)) for (const child of drawnChildren(node)) visit(child);
  };
  visit(document.body);
  return found;
}

export function wider(element: Element): Element | undefined {
  const box = element.getBoundingClientRect();
  for (
    let at = drawnParent(element);
    at && at !== document.body && at !== document.documentElement;
    at = drawnParent(at)
  ) {
    const outer = at.getBoundingClientRect();
    if (outer.width > box.width + 2 || outer.height > box.height + 2) return at;
  }
  return undefined;
}

/** The nearest thing under a point that scrolls in that direction. */
export function scrollerAt(x: number, y: number, dy: number, host: Element): Element {
  const start = document.elementsFromPoint(x, y).find((element) => element !== host) ?? null;
  for (let at = start; at; at = drawnParent(at)) {
    if (!/auto|scroll/.test(getComputedStyle(at).overflowY)) continue;
    const room = dy > 0 ? at.scrollHeight - at.clientHeight - at.scrollTop : at.scrollTop;
    if (room > 1) return at;
  }
  return document.scrollingElement ?? document.documentElement;
}
