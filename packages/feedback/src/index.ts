import { addStyles } from "./add-styles.ts";
import { clearDraft, NOBODY, ownerOf, readDraft, writeDraft } from "./draft.ts";
import { setLocale, t } from "./i18n.ts";
import { isolate } from "./isolate.ts";
import { launcherCss } from "./launcher.css.ts";
import { recordErrors, type Recorder } from "./recorder.ts";
import type { FormHandle, Origin, Shell } from "./shell.ts";
import type { Feedback, FeedbackKind, FeedbackOptions } from "./types.ts";

export type * from "./types.ts";

const ICON = "M20 12V4H4v13h4v4l4-4h2m1 3 5-5M8 8.5h8m-8 4h5";

/** Built piece by piece: a page with Trusted Types does not let anybody parse HTML. */
function add(parent: Node, tag: string, attributes: Record<string, string> = {}): HTMLElement {
  const space = /svg|path/.test(tag) ? "2000/svg" : "1999/xhtml";
  const element = document.createElementNS(`http://www.w3.org/${space}`, tag) as HTMLElement;
  for (const name in attributes) element.setAttribute(name, attributes[name]!);
  return parent.appendChild(element);
}

const idle: Feedback = { open() {}, close() {}, update() {}, clear() {}, destroy() {} };

const loadForm = () => import("./form/index.tsx");

/** Put the feedback button on the page. On a server, or without a key, this does nothing. */
export function startFeedback(settings: FeedbackOptions): Feedback {
  if (typeof document === "undefined" || !settings.app) return idle;

  let options = settings;
  let form: FormHandle | undefined;
  let opening = false;
  let failures = 0;
  let recorder: Recorder | undefined;
  let alive = true;

  const host = document.createElement("solvro-feedback");
  // Inline and important, so that no rule of the page can move or hide the widget.
  host.style.cssText = "display:contents!important";
  const shadow = host.attachShadow({ mode: "open" });
  addStyles(shadow, launcherCss);
  const type = "button";
  const root = add(shadow, "div", { class: "sfb" });
  const dock = add(root, "div", { class: "sfb-dock" });
  const failure = add(dock, "div", {
    class: "sfb-fail",
    role: "alert",
    tabindex: "-1",
    hidden: "",
  });
  const reason = add(failure, "p");
  const choices = add(failure, "div");
  const retry = add(choices, type, { type });
  const dismiss = add(choices, type, { type });
  const button = add(dock, type, { type, class: "sfb-open", "aria-haspopup": "dialog" });
  const face = add(button, "div", { class: "sfb-face" });
  add(add(face, "svg", { viewBox: "0 0 24 24" }), "path", { d: ICON });
  const caption = add(face, "span");

  const shell: Shell = {
    get options() {
      return options;
    },
    get recorder() {
      return recorder;
    },
    host,
    root,
    report(code) {
      try {
        options.onError?.({ code });
      } catch (error) {
        reportError(error);
      }
    },
    button,
    hide,
  };

  /** The page can see on our element whether the button takes up its corner. */
  function hide(hidden: boolean) {
    dock.hidden = hidden;
    host.dataset.button = hidden ? "hidden" : "shown";
  }

  function applyTheme() {
    const { theme } = options;
    const page = document.documentElement;
    const named = /\b(dark|light)\b/.exec(`${page.className} ${page.dataset.theme ?? ""}`)?.[1];
    root.dataset.theme =
      theme === "light" || theme === "dark"
        ? theme
        : (named ?? (darkSystem.matches ? "dark" : "light"));
  }

  function apply() {
    root.lang = setLocale(options.language);
    applyTheme();
    const custom = options.button || {};
    const label = custom.label ?? t("button.label");
    caption.textContent = label;
    button.setAttribute("aria-label", label);
    retry.textContent = t("button.retry");
    dismiss.textContent = t("button.dismiss");
    dock.dataset.side = custom.side ?? "";
    if (!form) hide(options.button === false);
    if (options.details && !recorder) recorder = recordErrors();
    else if (!options.details && recorder) {
      recorder.destroy();
      recorder = undefined;
    }
  }

  function clear() {
    clearDraft(options.app);
    form?.clear();
  }

  /** A draft belongs to one person. Text typed before anybody was signed in becomes theirs: the
   * form itself asks people to sign in for an answer. */
  function checkOwner() {
    const owner = ownerOf(options.person);
    const draft = readDraft(options.app);
    if (!owner || !draft || draft.owner === owner) return;
    if (draft.owner === "?" || draft.owner === NOBODY) writeDraft(options.app, { ...draft, owner });
    else clearDraft(options.app);
  }

  async function open(
    wanted?: { kind?: FeedbackKind },
    // Safari does not focus a button that is pressed, so the event has to say which one it was.
    from: Origin = [event?.composedPath(), document.activeElement],
  ) {
    if (opening || !alive) return;
    opening = true;
    failure.hidden = true;
    button.setAttribute("aria-busy", "true");
    try {
      if (options.simulate === "interface_failed" && !failures) throw Error("Simulated failure");
      const { mountForm } = await loadForm();
      if (!alive) return;
      form ??= mountForm(shell);
      form.open(wanted, from);
      failures = 0;
    } catch (error) {
      console.warn("[solvro-feedback]", error);
      hide(false);
      reason.textContent = t(
        failures++ ? "error.interface_failed.again" : "error.interface_failed",
      );
      failure.hidden = false;
      failure.focus();
      retry.onclick = () => void open(wanted, from);
      shell.report("interface_failed");
    } finally {
      opening = false;
      button.removeAttribute("aria-busy");
    }
  }

  // The form is usually ready by the time the press lands.
  const preload = () => void loadForm().catch(() => {});
  for (const sign of ["pointerenter", "focus"])
    button.addEventListener(sign, preload, { once: true });
  button.onclick = () => void open();
  dismiss.onclick = () => {
    failure.hidden = true;
    button.focus();
  };

  const darkSystem = matchMedia("(prefers-color-scheme: dark)");
  darkSystem.addEventListener("change", applyTheme);
  const themeObserver = new MutationObserver(applyTheme);
  themeObserver.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["class", "data-theme"],
  });
  const release = isolate(host);

  apply();
  checkOwner();
  (document.body ?? document.documentElement).append(host);

  return {
    open: (wanted) => void open(wanted),
    close: () => form?.close(),
    update(changes) {
      const before = ownerOf(options.person);
      options = { ...options, ...changes };
      const now = ownerOf(options.person);
      // Going from someone to "not known" is a sign-out by an application that does not say so.
      if (before && before !== NOBODY && before !== now) clear();
      checkOwner();
      apply();
      form?.refresh();
    },
    clear,
    destroy() {
      alive = false;
      form?.destroy();
      recorder?.destroy();
      release();
      themeObserver.disconnect();
      darkSystem.removeEventListener("change", applyTheme);
      host.remove();
    },
  };
}
