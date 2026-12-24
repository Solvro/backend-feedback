import type { RecordedError, Recorder } from "./recorder.ts";
import type { FeedbackDetailsOptions, FeedbackValue, ReportDetails } from "./types.ts";

export const MAX_BYTES = 16 * 1024;
export const MAX_VALUES = 20;
const MAX_TEXT = 200;
const MAX_MESSAGE = 300;
export const REMOVED = "[usunięto]";

const SECRET_NAMES =
  "pass(?:word|wd|code|phrase)?|pwd|haslo|hasło|secret|token|auth(?:orization)?|bearer|cookie|[a-z]*sess(?:ion)?(?:[_-]?id)?|sid|csrf(?:[_-]?token)?|jwt|credentials?|api[_-]?key|key|otp|pin";
const SECRET_NAME = new RegExp(`(?:^|[^a-z])(?:${SECRET_NAMES})(?:$|[^a-z])`, "i");
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

/** `accessToken`, `access_token` and `ACCESS-TOKEN` all name a token. */
export function isSecretName(name: string): boolean {
  const words = name.replace(/([a-z\d])([A-Z])/g, "$1_$2");
  return SECRET_NAME.test(words) || SECRET_NAME.test(name);
}

// Text inside text has its quotes escaped, once or several times: \" or \\\".
const QUOTE = "\\\\{0,16}[\"'`]";
/** After the name: `=`, `": "`, `=>`, `>`, `","` or `","value":"` before the value itself. */
const SIGN = `(?:(?:${QUOTE})?\\s*(?:=>|[:=]|>(?=\\S))|${QUOTE}\\s*,(?:\\s*${QUOTE}value${QUOTE}\\s*:)?(?=\\s*${QUOTE}))\\s*`;
/** Up to the same quote with as many backslashes, or to the end when that was cut off. Lists and
 * groups go as a whole. */
const VALUE =
  "(?:(?<slashes>\\\\{0,16})(?<quote>[\"'`])(?:(?!(?<!\\\\)\\k<slashes>\\k<quote>)[^])*(?:\\k<slashes>\\k<quote>)?|\\[[^\\]]*\\]?|\\{[^}]*\\}?|[^\\s,;&)}\\]<\"'`\\\\]+)";
const NAMED = new RegExp(
  `(?<name>(?<![a-z\\d])(?:[\\w-]{0,40}[_-])?(?:${SECRET_NAMES})|(?<![a-z\\d])[a-z\\d]{1,40}(?:Pass(?:word)?|Secret|Token|Cookie|Session(?:Id)?|Key|Auth))(?<sign>${SIGN})${VALUE}`,
  "gi",
);
/** One-time codes, also after a sign-in through another service. */
const CODE_NAMES =
  "(?:(?:auth(?:orization)?|login|sms|e?mail|verif(?:y|ication)|confirm(?:ation)?|activation|access|security|reset|invit(?:e|ation)|one[_-]?time|2fa|mfa)[_-]?)?(?:code|kod)";
const CODE_NAME = new RegExp(`^${CODE_NAMES}$`, "i");
const CODED = new RegExp(`(?<name>(?<![\\w-])${CODE_NAMES})(?<sign>${SIGN})${VALUE}`, "gi");
/** `404`, `-32600` and `ERR_NETWORK` say what went wrong. */
const isErrorCode = (value: string) => /^(?:\d{1,3}|-\d+|\D*)$/.test(value.replace(/[^\w-]/g, ""));

/** In a sentence nobody knows where a password ends, so the rest of the line goes. */
const SPOKEN =
  /\b(password|passphrase|passcode|has[lł]o)(\s*:\s*|\s+(?:is|was|to|jest)\s+)(?![\s"'`[{\\])[^\n"',;&<)}\]]+/gi;

/** Replace everything that could identify a person or open an account. `shortest` is how long a
 * mix of letters and digits has to be to pass for a key. */
export function clean(text: string, shortest = 16): string {
  return (
    text
      // Addresses: user name and password, then everything from "?" or "#" on. An address may be
      // relative and begin anywhere, so what follows decides.
      .replace(/\b([a-z][a-z\d+.-]{0,20}:\/\/)[^\s/?#"'<>]*@/gi, `$1${REMOVED}@`)
      .replace(
        /((?:\b[a-z][a-z\d+.-]{0,20}:\/\/|(?<![\w/])\.{0,2}\/)[^\s?#"'<>()\\]*)[?#][^\s"'<>)\\]*/gi,
        `$1${REMOVED}`,
      )
      .replace(/[?#][\w.~%[\]/-]{1,100}=[^\s"'<>)\\]*/g, REMOVED)
      .replace(/(?<=\w)\?[\w.~%-]{5,}/g, REMOVED)
      .replace(/\b((?:set-)?cookie\\{0,16}["']?\s*:\s*)(?![\s[{])[^\n"']+/gi, `$1${REMOVED}`)
      // "Bearer abc", "Basic abc", "token abc123"
      .replace(/\b(bearer|basic)\s+[^\s"',;\\]+/gi, `$1 ${REMOVED}`)
      .replace(/\b(token)\s+(?=[a-z_-]{0,60}\d)[\w.-]{6,}/gi, `$1 ${REMOVED}`)
      .replace(SPOKEN, `$1$2${REMOVED}`)
      // password=…, "token": "…", authorization: …, sessionId => …
      .replace(NAMED, (match, ...rest) => {
        const { name, sign } = rest.at(-1) as { name: string; sign: string };
        const value = match.slice(name.length + sign.length);
        return value.includes(REMOVED) && value.length <= REMOVED.length + 2
          ? match
          : `${name}${sign}${REMOVED}`;
      })
      .replace(CODED, (match, ...rest) => {
        const { name, sign } = rest.at(-1) as { name: string; sign: string };
        return isErrorCode(match.slice(name.length + sign.length))
          ? match
          : `${name}${sign}${REMOVED}`;
      })
      .replace(
        /(?<![^\s@<>()[\]"',;:=/\\])[^\s@<>()[\]"',;:=/\\]+(?:@|%40)[^\s@<>()[\]"',;:/\\]+\.[^\s@<>()[\]"',;:/\\]+/gi,
        REMOVED,
      )
      // Three dot-separated blocks, the shape of a JWT.
      .replace(
        /(?<![\w-])(?:[\w-]{10,}\.[\w-]{10,}\.[\w-]{10,}|eyJ[\w-]+\.[\w.-]+)(?![\w-])/g,
        REMOVED,
      )
      .replace(/(?<![\w-])[\w-]{16,}(?![\w-])/g, (match) => {
        const digits = match.replace(/\D/g, "").length;
        return !UUID.test(match) && match.length >= shortest && digits > 3 && digits < match.length
          ? REMOVED
          : match;
      })
      .replace(/[A-Za-z\d_+/=-]{32,}/g, (match) => {
        if (UUID.test(match)) return match;
        return /[A-Za-z\d]{32,}/.test(match.replace(/[_+/=-]/g, "")) && !/\/.*\//.test(match)
          ? REMOVED
          : match.replace(/[A-Za-z\d]{32,}/g, REMOVED);
      })
  );
}

const cut = (text: string, length: number) =>
  text.length > length ? `${text.slice(0, length - 1)}…` : text;

/** `quiz.js:120:8`: the file without its folder, which may name a person. */
export function placeOf(stack: string | undefined): string | undefined {
  for (const line of stack?.split("\n") ?? []) {
    const found = /([^\s/\\()@?#]+)(?:[?#][^\s:)]*)?:(\d+)(?::(\d+))?\)?\s*$/.exec(line);
    if (!found || !/^\s*at |@|https?:|file:/.test(line)) continue;
    const [, file, row, column] = found;
    // The names of built files have a short mark of their content.
    return cut(clean(`${file}:${row}${column ? `:${column}` : ""}`, 32), MAX_TEXT);
  }
  return undefined;
}

/** Family and major version. Recent browsers name themselves; the rest are read from the
 * user agent, most specific first, because nearly all of them also claim to be Safari. */
export function browserFamily(agent: string): string | undefined {
  const names: [string, RegExp][] = [
    ["Edge", /\bEdg(?:A|iOS)?\/(\d+)/],
    ["Opera", /\b(?:OPR|OPT)\/(\d+)/],
    ["Samsung Internet", /\bSamsungBrowser\/(\d+)/],
    ["Firefox", /\b(?:Firefox|FxiOS)\/(\d+)/],
    ["Chrome", /\b(?:Headless)?(?:Chrome|CriOS)\/(\d+)/],
    ["Safari", /\bVersion\/(\d+)[\d.]* .*Safari\//],
    ["Safari", /\bAppleWebKit\/(?=.*Mobile)()/],
  ];
  for (const [name, pattern] of names) {
    const found = pattern.exec(agent);
    if (found) return found[1] ? `${name} ${found[1]}` : name;
  }
  return undefined;
}

export function systemFamily(agent: string): string | undefined {
  const names: [string, RegExp][] = [
    ["iOS", /\b(?:iPhone|iPad|iPod).*? OS (\d+)/],
    ["Android", /\bAndroid (\d+)/],
    ["Windows", /\bWindows NT/],
    ["ChromeOS", /\bCrOS\b/],
    ["macOS", /\bMac OS X\b/],
    ["Linux", /\bLinux\b/],
  ];
  for (const [name, pattern] of names) {
    const found = pattern.exec(agent);
    if (found) return found[1] ? `${name} ${found[1]}` : name;
  }
  return undefined;
}

/** Named values of the host: numbers, yes/no and short texts. Nested data is dropped. */
export function cleanValues(values: Record<string, unknown>): Record<string, FeedbackValue> {
  const result: Record<string, FeedbackValue> = {};
  for (const [name, value] of Object.entries(values)) {
    if (Object.keys(result).length === MAX_VALUES) break;
    const label = cut(clean(name), 60);
    const secret = isSecretName(name) || (CODE_NAME.test(name) && !isErrorCode(String(value)));
    if (typeof value === "boolean" || (typeof value === "number" && Number.isFinite(value)))
      result[label] = secret && typeof value === "number" ? REMOVED : value;
    else if (typeof value === "string")
      result[label] = secret ? REMOVED : cut(clean(value), MAX_TEXT);
  }
  return result;
}

const size = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length;

/** Drop the oldest errors, and say so, until everything fits. */
export function fit(details: ReportDetails, limit = MAX_BYTES): ReportDetails {
  const result = { ...details, errors: [...(details.errors ?? [])] };
  let dropped = details.errors_dropped ?? 0;
  while (result.errors.length && size({ ...result, errors_dropped: dropped }) > limit) {
    result.errors.shift();
    dropped++;
  }
  if (dropped) result.errors_dropped = dropped;
  return result;
}

const readError = ({ time, message, stack }: RecordedError) => {
  const place = placeOf(stack);
  return { time, message: cut(clean(message), MAX_MESSAGE), ...(place ? { place } : {}) };
};

export interface DetailsEnvironment {
  agent: string;
  language: string;
  online: boolean;
  width: number;
  height: number;
  density: number;
}

const currentPage = (): DetailsEnvironment => ({
  agent: navigator.userAgent,
  language: navigator.language,
  online: navigator.onLine,
  width: innerWidth,
  height: innerHeight,
  density: devicePixelRatio || 1,
});

/** What a report carries when the person agrees. Exactly this object is shown and sent. */
export function collectDetails(
  options: boolean | FeedbackDetailsOptions | undefined,
  recorder: Pick<Recorder, "errors" | "dropped"> | undefined,
  page: DetailsEnvironment = currentPage(),
): ReportDetails | undefined {
  if (!options) return undefined;
  const details: ReportDetails = {
    browser: browserFamily(page.agent),
    system: systemFamily(page.agent),
    language: page.language.slice(0, 16),
    window: { width: Math.round(page.width), height: Math.round(page.height) },
    pixel_density: Math.round(page.density * 100) / 100,
    online: page.online,
    errors: recorder?.errors.map(readError) ?? [],
    errors_dropped: recorder?.dropped || undefined,
  };
  if (typeof options === "object" && options.values)
    try {
      const values = cleanValues({ ...options.values() });
      if (Object.keys(values).length) details.values = values;
    } catch {
      // The report matters more than the host's part of it.
      details.values_missing = true;
    }
  // Through JSON once, so that what is shown is what is sent.
  return JSON.parse(JSON.stringify(fit(details))) as ReportDetails;
}
