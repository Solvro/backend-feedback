import type { Plugin } from "vite";

/**
 * Tailwind writes for a document; we live in a shadow root on somebody else's page.
 * - `@property` has no effect inside a shadow root, so the defaults it would give are written
 *   out for every element. Tailwind already carries them for old browsers, behind `@supports`.
 * - `rem` follows the page's root font size, which is not ours, so it becomes `px`.
 */
export function shadowCss(css: string): string {
  return unwrapSupports(css.replace(/@property\s+--[\w-]+\s*\{[^}]*\}/g, ""))
    .replace(/(-?\d*\.?\d+)rem\b/g, (_, value: string) => `${Number(value) * 16}px`)
    .replace(/:root\b/g, ":host");
}

/** Remove the condition around `@layer properties`, and keep what is inside it. */
function unwrapSupports(css: string): string {
  const layer = css.search(/@layer properties\s*\{/);
  if (layer < 0) return css;
  const start = css.indexOf("@supports", layer);
  const open = css.indexOf("{", start);
  if (start < 0 || start > css.indexOf("--tw-", layer)) return css;
  let depth = 1;
  let end = open + 1;
  for (; depth; end++) depth += css[end] === "{" ? 1 : css[end] === "}" ? -1 : 0;
  return css.slice(0, start) + css.slice(open + 1, end - 1) + css.slice(end);
}

export function shadowCssPlugin(): Plugin {
  return {
    name: "solvro-feedback-shadow-css",
    enforce: "post",
    transform(code, id) {
      if (!/form\/styles\.css\?inline/.test(id)) return;
      const found = /export default ("(?:[^"\\]|\\.)*")/s.exec(code);
      if (!found) this.error("The compiled styles were not found");
      return {
        code: `export default ${JSON.stringify(shadowCss(JSON.parse(found[1]!) as string))}`,
        map: null,
      };
    },
  };
}
