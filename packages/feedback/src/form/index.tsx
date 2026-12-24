import { createRoot } from "react-dom/client";
import { addStyles } from "../add-styles.ts";
import { addMessages } from "../i18n.ts";
import { ui } from "../locales/ui.ts";
import type { FormHandle, FormShell, Shell } from "../shell.ts";
import { FeedbackForm } from "./feedback-form.tsx";
import { FormController } from "./controller.ts";
import css from "./styles.css?inline";

/** The lazily loaded part: everything after the first press. */
export function mountForm(shell: Shell): FormHandle {
  addMessages(ui);
  addStyles(shell.root.getRootNode() as ShadowRoot, css);
  const place = document.createElement("div");
  shell.root.append(place);
  const root = createRoot(place);
  let from: unknown[] = [];
  const controller: FormController = new FormController(
    aboveModals(
      shell,
      () => controller.close(),
      () => focusFirst([...from, shell.button]),
    ),
  );
  root.render(<FeedbackForm controller={controller} />);
  return {
    open(wanted, [path = [], active] = [undefined, null]) {
      if (controller.getState().view === "closed")
        from = [
          // What was pressed, unless focus is already on it or on something in it.
          ...path.filter((place) => !(place instanceof Node && place.contains(active))),
          active,
          // A menu that was closed in the meantime has given focus back to its own button.
          document.activeElement,
        ].filter((place) => place !== shell.host && place !== document.body);
      controller.open(wanted);
    },
    close: () => controller.close(),
    refresh() {
      if (controller.getState().view === "closed") shell.hide(shell.options.button === false);
      controller.refresh();
    },
    clear: () => controller.clear(),
    destroy() {
      controller.destroy();
      // The host may be rendering right now; React does not allow unmounting inside that.
      queueMicrotask(() => root.unmount());
    },
  };
}

/** Focus the first of these that is still there and takes it. */
function focusFirst(places: unknown[]) {
  for (const place of places) {
    if (!(place instanceof HTMLElement || place instanceof SVGElement)) continue;
    place.focus({ preventScroll: true });
    if (place.matches(":focus")) return;
  }
}

/**
 * While a native modal dialog is open, the browser blocks everything outside it, and `open()` may
 * well be called from inside one. The form then moves into a modal dialog of its own, on top.
 */
function aboveModals(shell: Shell, close: () => void, closed: () => void): FormShell {
  const { root } = shell;
  let lift: HTMLDialogElement | undefined;
  const shown = (open: boolean) => {
    if (open && document.querySelector("dialog:modal")) {
      lift = document.createElement("dialog");
      lift.className = "sfb-lift";
      root.before(lift);
      lift.append(root);
      lift.showModal();
      // The browser may close it by itself, for example with the back gesture.
      lift.onclose = close;
    } else if (!open && lift) {
      lift.onclose = null;
      // Focus goes back to where it was in the page's dialog.
      lift.close();
      lift.before(root);
      lift.remove();
      lift = undefined;
    }
    shell.hide(open || shell.options.button === false);
    if (!open) closed();
  };
  return Object.create(shell, {
    shown: { value: shown },
    lifted: { get: () => Boolean(lift) },
  }) as FormShell;
}
