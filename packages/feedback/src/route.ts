export type RouteParams = Record<string, string | readonly string[] | undefined>;

const NAME = /^[\w-]+$/;
const FIXED = /^[\w.~-]+$/;
/** Only digits, a UUID, or 16 or more characters including a digit. */
const IDENTIFIER = /^\d+$|^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$|^(?=.*\d).{16,}$/i;

function decode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/**
 * Build the template of the current page from its path and parameters:
 * `/quiz/3f2a` with `{ quizId: "3f2a" }` becomes `/quiz/[quizId]`.
 *
 * Whatever equals a parameter is replaced, everywhere in the path. When the result could still
 * show a real value, there is no template: `undefined` keeps the page out of public texts.
 */
export function routeTemplate(
  path: string | null | undefined,
  params: RouteParams | null | undefined,
): string | undefined {
  if (!path?.startsWith("/")) return undefined;
  const parts = path
    .replace(/[?#].*$/s, "")
    .split("/")
    .filter(Boolean)
    .map(decode);
  const result: (string | null)[] = [...parts];

  for (const [name, value] of Object.entries(params ?? {})) {
    if (value === undefined) continue;
    // React Router calls the rest of a path "*" and gives it as one string.
    const rest = Array.isArray(value) || name === "*";
    const wanted = (typeof value === "string" ? (rest ? value.split("/") : [value]) : [...value])
      .filter(Boolean)
      .map(decode);
    if (!wanted.length) continue;
    const label = name === "*" ? "rest" : name;
    if (!NAME.test(label)) return undefined;
    let found = false;
    for (let at = 0; at + wanted.length <= parts.length; at++) {
      if (!wanted.every((part, index) => parts[at + index] === part)) continue;
      found = true;
      wanted.forEach(
        (_, index) => (result[at + index] = index ? null : `[${rest ? "..." : ""}${label}]`),
      );
    }
    // The path was rewritten, so we cannot tell which part of it is this value.
    if (!found) return undefined;
  }

  const kept = result.filter((part) => part !== null);
  const safe = kept.every((part, index) => {
    const replaced = part.startsWith("[") && part !== parts[index];
    return replaced || (FIXED.test(part) && !IDENTIFIER.test(part));
  });
  const template = `/${kept.join("/")}`;
  return safe && template.length <= 200 ? template : undefined;
}
