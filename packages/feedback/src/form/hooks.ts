import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { t } from "../i18n.ts";

/** The part of the window that the on-screen keyboard leaves free, as CSS variables. */
export function useVisibleArea(element: HTMLElement): { short: boolean } {
  const [short, setShort] = useState(false);
  useLayoutEffect(() => {
    const view = window.visualViewport;
    const measure = () => {
      // While zoomed in, the visible area is smaller for another reason.
      const height = view && view.scale < 1.05 ? view.height : innerHeight;
      const below = view && view.scale < 1.05 ? innerHeight - view.height - view.offsetTop : 0;
      element.style.setProperty("--visible", `${Math.round(height)}px`);
      element.style.setProperty("--keyboard", `${Math.max(0, Math.round(below))}px`);
      setShort(height < 520);
    };
    measure();
    view?.addEventListener("resize", measure);
    view?.addEventListener("scroll", measure);
    addEventListener("resize", measure);
    return () => {
      view?.removeEventListener("resize", measure);
      view?.removeEventListener("scroll", measure);
      removeEventListener("resize", measure);
    };
  }, [element]);
  return { short };
}

export function useOnline(): boolean {
  const [online, setOnline] = useState(() => navigator.onLine);
  useEffect(() => {
    const update = () => setOnline(navigator.onLine);
    addEventListener("online", update);
    addEventListener("offline", update);
    return () => {
      removeEventListener("online", update);
      removeEventListener("offline", update);
    };
  }, []);
  return online;
}

/** Move focus to an element each time `turn` changes. */
export function useFocusOn<T extends HTMLElement>(turn: unknown): RefObject<T | null> {
  const ref = useRef<T>(null);
  useEffect(() => {
    ref.current?.focus({ preventScroll: true });
    ref.current?.scrollIntoView({ block: "nearest" });
  }, [turn]);
  return ref;
}

/** Let the text field grow with the text where the browser does not do it alone. */
export function useGrowing(ref: RefObject<HTMLTextAreaElement | null>, value: string): void {
  useLayoutEffect(() => {
    const field = ref.current;
    if (!field || CSS.supports("field-sizing", "content")) return;
    field.style.height = "auto";
    field.style.height = `${field.scrollHeight}px`;
  }, [ref, value]);
}

/**
 * Base UI keeps focus inside with an invisible element at each end. For VoiceOver in Safari they
 * are buttons, so they need a name that says where they lead.
 */
export function useNamedGuards(root: HTMLElement): void {
  useEffect(() => {
    const name = () => {
      for (const guard of root.querySelectorAll(
        "[data-base-ui-focus-guard][role]:not([aria-label])",
      ))
        guard.setAttribute("aria-label", t("form.around"));
    };
    const observer = new MutationObserver(name);
    observer.observe(root, { childList: true, subtree: true });
    name();
    return () => observer.disconnect();
  }, [root]);
}
