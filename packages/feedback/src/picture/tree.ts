/** What is drawn inside a node: the content of open web components, slots filled in. */
export function drawnChildren(node: Node): Node[] {
  if (node instanceof Element) {
    if (node.shadowRoot) return [...node.shadowRoot.childNodes];
    if (node instanceof HTMLDetailsElement && !node.open) {
      const summary = node.querySelector(":scope > summary");
      return summary ? [summary] : [];
    }
    if (node instanceof HTMLSlotElement) {
      const assigned = node.assignedNodes();
      if (assigned.length) return assigned;
    }
  }
  return [...node.childNodes];
}

/** The element something is drawn in, across slots and web components. */
export function drawnParent(node: Node): Element | null {
  const slot = (node as Element | Text).assignedSlot;
  if (slot) return slot;
  const parent = node.parentNode;
  if (parent instanceof ShadowRoot) return parent.host;
  return parent instanceof Element ? parent : null;
}

/** Private wins over visible when both apply, at any depth. */
export const isPrivate = (element: Element): boolean => element.hasAttribute("data-feedback-hide");
export const isVisible = (element: Element): boolean =>
  element.hasAttribute("data-feedback-visible");

export function insidePrivate(element: Element | null): boolean {
  for (let at = element; at; at = drawnParent(at)) if (isPrivate(at)) return true;
  return false;
}

const BUTTONS = ["button", "submit", "reset"];
const MARKS = ["checkbox", "radio"];

export const isInputButton = (element: Element): element is HTMLInputElement =>
  element instanceof HTMLInputElement && BUTTONS.includes(element.type);

/** A field of the browser: its value is not among its children. */
export function isNativeField(element: Element): boolean {
  if (element instanceof HTMLInputElement)
    return (
      !BUTTONS.includes(element.type) && !MARKS.includes(element.type) && element.type !== "image"
    );
  return (
    element instanceof HTMLTextAreaElement ||
    element instanceof HTMLSelectElement ||
    element instanceof HTMLMeterElement ||
    element instanceof HTMLProgressElement
  );
}

/** Does the element hold a value that somebody entered or chose? */
export function isField(element: Element): boolean {
  if (isNativeField(element)) return true;
  if (element instanceof HTMLElement && element.isContentEditable) return true;
  // Selection lists and editors made of other elements.
  return /^(textbox|searchbox|combobox|spinbutton|slider)$/.test(
    element.getAttribute("role") ?? "",
  );
}
