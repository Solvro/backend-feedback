/** Events of ours the page must not react to: its shortcuts while someone types here, and its
 * "press outside closes the menu" handlers, which would change the page before a picture. */
const PRIVATE_EVENTS =
  "keydown keyup keypress beforeinput input change paste copy cut pointerdown pointerup mousedown mouseup touchstart touchend click focusin focusout wheel drop dragover".split(
    " ",
  );
const TRAPS = "[aria-modal=true],[role=dialog],[role=alertdialog],[role=menu],[role=listbox]";

/** Keep the widget usable next to the page's own dialogs, and the page undisturbed by it. */
export function isolate(host: HTMLElement): () => void {
  const stop = (event: Event) => event.stopPropagation();
  for (const name of PRIVATE_EVENTS) host.addEventListener(name, stop);

  // A page dialog that traps focus would pull it back out of the form.
  const leave = (event: FocusEvent) => {
    if (event.relatedTarget === host && (event.target as Element).closest?.(TRAPS))
      event.stopImmediatePropagation();
  };
  addEventListener("focusout", leave, true);

  // Dialog libraries hide everything next to their dialog from screen readers.
  const reveal = () => {
    for (const name of ["aria-hidden", "inert"])
      if (host.hasAttribute(name)) host.removeAttribute(name);
  };
  const observer = new MutationObserver(reveal);
  observer.observe(host, { attributes: true });

  return () => {
    removeEventListener("focusout", leave, true);
    observer.disconnect();
  };
}
