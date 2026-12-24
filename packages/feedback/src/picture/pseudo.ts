import { concealsText, isPseudoGone, mayShowMore } from "./hiding.ts";
import type { TextPlan } from "./scan.ts";

/** Content that a style sheet puts before or after an element. */
export interface Pseudo {
  style: CSSStyleDeclaration;
  text: string;
  /** Part of the surrounding line. */
  flows: boolean;
  /** Set by the scan. Without it nobody checked the text, so all of it is covered. */
  plan?: TextPlan;
  /** Belongs to something private: only covers are drawn. */
  secret?: boolean;
}

export const isInlineDisplay = (display: string) => /^(inline|ruby)/.test(display);

export function readPseudo(element: Element, name: "::before" | "::after"): Pseudo | undefined {
  const style = getComputedStyle(element, name);
  const { content, display } = style;
  if (!content || content === "none" || content === "normal" || display === "none")
    return undefined;
  if (isPseudoGone(style)) return undefined;
  let text = "";
  for (const match of content.matchAll(/"((?:[^"\\]|\\.)*)"|attr\(([\w-]+)[^)]*\)|(\/)/g)) {
    // What follows is only read out.
    if (match[3]) break;
    text +=
      match[1] === undefined
        ? (element.getAttribute(match[2]!) ?? "")
        : match[1].replace(/\\(.)/g, "$1");
  }
  return {
    style,
    text,
    flows:
      style.position !== "absolute" &&
      style.position !== "fixed" &&
      style.float === "none" &&
      isInlineDisplay(display),
  };
}

export const pseudoConceals = ({ style }: Pseudo): boolean =>
  concealsText(style) || mayShowMore(style);
