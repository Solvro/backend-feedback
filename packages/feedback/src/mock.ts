/**
 * A stand-in for the service, for developing and testing an application without one.
 * It follows the contract: it checks what the widget sends and answers like the service does.
 */
import { DEFAULT_CONFIG, DEFAULT_LIMITS } from "./client.ts";
import { BROWSER_CODES, SERVICE_CODES, type ErrorCode, type ServiceCode } from "./errors.ts";
import { waitsForModerator } from "./outcome.ts";
import { newReportId } from "./report-id.ts";
import type {
  BrowserFailure,
  FeedbackConfig,
  FeedbackKind,
  FeedbackOptions,
  FeedbackSent,
  Report,
} from "./types.ts";

export { BROWSER_CODES, SERVICE_CODES, type ErrorCode };

/** Everyday situations, and every error code by its name. */
export const SITUATIONS = [
  "works",
  "slow",
  "too_many_reports",
  "refused",
  "busy_at_first",
  "answer_lost",
  "earlier_handled",
  "preview_direct",
  "preview_reviewed",
  "proxy_page",
  "unknown_code",
  ...SERVICE_CODES,
  ...BROWSER_CODES,
] as const;
export type Situation = (typeof SITUATIONS)[number];

export interface MockReport {
  report: Report;
  /** The files as received, by the name of their part. */
  pictures: Record<string, Blob>;
  answer: FeedbackSent & {
    public_url: string | null;
    receipt: string | null;
    earlier_version_kept: boolean;
    replaced?: boolean;
    earlier_receipt?: string | null;
  };
}

export interface MockService {
  /** Spread these into the settings of `startFeedback` or `FeedbackProvider`. */
  options: Pick<FeedbackOptions, "service" | "app" | "fetch" | "simulate">;
  /** Reports accepted so far. */
  reports: MockReport[];
  /** Every request, also refused ones: method, path and body as text. */
  requests: { method: string; path: string; body: string }[];
  /** Change what happens from now on. */
  become(situation: Situation): void;
}

const STATUS: Record<ServiceCode, number> = {
  invalid_request: 400,
  message_empty: 400,
  message_too_long: 400,
  too_many_pictures: 400,
  picture_invalid: 400,
  picture_too_large: 413,
  report_too_large: 413,
  origin_not_allowed: 403,
  app_paused: 403,
  kind_not_accepted: 403,
  app_unknown: 404,
  preview_unknown: 404,
  rate_limited: 429,
  github_unavailable: 503,
  busy: 503,
  server_error: 500,
};
const WAIT: Partial<Record<ServiceCode, number>> = { rate_limited: 600, busy: 10 };
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const LETTERS = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";

const json = (status: number, body: unknown, headers?: Record<string, string>) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });

function refuse(code: ServiceCode, picture: string | null = null): Response {
  const wait = WAIT[code] ?? null;
  return json(
    STATUS[code],
    { code, detail: `Mock: ${code}`, picture, retry_after: wait },
    wait ? { "Retry-After": String(wait) } : undefined,
  );
}

const isService = (code: string): code is ServiceCode =>
  (SERVICE_CODES as readonly string[]).includes(code);

function networkError(name: string): Error {
  const error = new TypeError("Mock: no answer");
  error.name = name;
  return error;
}

/** A repeat brings no secret: that would end the one the first answer gave. */
const SECRETS_GIVEN = { receipt: null, earlier_receipt: null };

const pause = (time: number, signal?: AbortSignal | null) =>
  new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, time);
    signal?.addEventListener("abort", () => {
      clearTimeout(timer);
      reject(signal.reason);
    });
  });

/** Dimensions from the header, like the service does before decoding anything. */
async function measure(file: Blob): Promise<{ width: number; height: number } | undefined> {
  const view = new DataView(await file.arrayBuffer());
  if (view.byteLength > 24 && view.getUint32(0) === 0x89504e47)
    return { width: view.getUint32(16), height: view.getUint32(20) };
  if (view.byteLength < 4 || view.getUint16(0) !== 0xffd8) return undefined;
  for (let at = 2; at + 9 < view.byteLength; at += 2 + view.getUint16(at + 2)) {
    const marker = view.getUint16(at);
    if (marker >= 0xffc0 && marker <= 0xffcf && ![0xffc4, 0xffc8, 0xffcc].includes(marker))
      return { width: view.getUint16(at + 7), height: view.getUint16(at + 5) };
  }
  return undefined;
}

/** What the person wrote and chose. Technical details may differ between two attempts. */
async function isSame(earlier: MockReport, report: Report, pictures: MockReport["pictures"]) {
  const words = ({ kind, message, person, pictures, spots }: Report) =>
    JSON.stringify([kind, message.trim(), person ?? {}, pictures ?? [], spots ?? []]);
  if (words(earlier.report) !== words(report)) return false;
  for (const [part, file] of Object.entries(pictures)) {
    const [ours, theirs] = await Promise.all(
      [earlier.pictures[part], file].map(async (blob) => new Uint8Array(await blob!.arrayBuffer())),
    );
    if (ours!.length !== theirs!.length || ours!.some((byte, at) => byte !== theirs![at]))
      return false;
  }
  return true;
}

export function createMock(
  initial: Situation = "works",
  { name = "Testownik", delay = 250 }: { name?: string; delay?: number } = {},
): MockService {
  let situation = initial;
  const reports: MockReport[] = [];
  const requests: MockService["requests"] = [];
  /** Ids of earlier versions with the report that took their place. */
  const replacedBy = new Map<string, MockReport>();
  let early = 0;
  let kinds: FeedbackKind[] = DEFAULT_CONFIG.kinds;

  const isPreview = () => situation.startsWith("preview_") || situation === "github_unavailable";

  async function receive(body: BodyInit | null | undefined): Promise<Response> {
    if (!(body instanceof FormData)) return refuse("invalid_request");
    let report: Report;
    try {
      report = JSON.parse(String(body.get("report"))) as Report;
    } catch {
      return refuse("invalid_request");
    }
    const files = [...body.entries()].filter(([part]) => part !== "report");
    const pictures = Object.fromEntries(files) as Record<string, Blob>;

    // A code with its own situation is given to whatever was sent.
    if (situation === "refused") return refuse("app_paused");
    // Turned away, then cut off while it was still being sent, then accepted.
    if (situation === "busy_at_first" && early < 2) {
      if (early++) throw networkError("TypeError");
      return refuse("busy");
    }
    if (situation === "too_many_reports") return refuse("rate_limited");
    if (situation === "unknown_code")
      return json(422, { code: "sun_in_retrograde", detail: "Mock", picture: null });
    if (situation === "kind_not_accepted") {
      kinds = DEFAULT_CONFIG.kinds.filter((kind) => kind !== report.kind);
      return refuse("kind_not_accepted");
    }
    if (isService(situation) && !isPreview())
      return refuse(situation, situation.startsWith("picture_") ? (files[0]?.[0] ?? null) : null);

    if (!UUID.test(report.id) || !report.page?.url) return refuse("invalid_request");
    const { correction_key: key, replaces = [] } = report;
    if (key ? !/^[\w-]{43}$/.test(key) : replaces.length) return refuse("invalid_request");
    // An earlier version that comes after the corrected one is not stored any more.
    const newest = replacedBy.get(report.id);
    if (newest && newest.report.correction_key === key)
      return json(200, { ...newest.answer, ...SECRETS_GIVEN });
    const earlier = reports.find((known) => known.report.id === report.id);
    // The secret is given once.
    if (earlier) {
      const kept = !(await isSame(earlier, report, pictures));
      return json(200, { ...earlier.answer, ...SECRETS_GIVEN, earlier_version_kept: kept });
    }
    if (!kinds.includes(report.kind)) return refuse("kind_not_accepted");
    const length = [...(report.message ?? "").trim()].length;
    if (!length) return refuse("message_empty");
    if (length > DEFAULT_LIMITS.message_length) return refuse("message_too_long");
    if (files.length > DEFAULT_LIMITS.pictures) return refuse("too_many_pictures");
    if ((report.pictures ?? []).some(({ part }) => !pictures[part]))
      return refuse("invalid_request");
    let bytes = 0;
    for (const [part, file] of Object.entries(pictures)) {
      const size = await measure(file);
      if (!size) return refuse("picture_invalid", part);
      if (
        file.size > DEFAULT_LIMITS.picture_bytes ||
        Math.max(size.width, size.height) > DEFAULT_LIMITS.picture_side ||
        size.width * size.height > DEFAULT_LIMITS.picture_pixels
      )
        return refuse("picture_too_large", part);
      bytes += file.size;
    }
    if (bytes > DEFAULT_LIMITS.pictures_bytes) return refuse("report_too_large");

    const random = crypto.getRandomValues(new Uint8Array(10));
    const answer: MockReport["answer"] = {
      number: `SF-${[...random].map((value) => LETTERS[value % LETTERS.length]).join("")}`,
      state:
        situation === "preview_direct" && !files.length && !waitsForModerator(report.message)
          ? "publishing"
          : "received",
      public_url: null,
      receipt: newReportId() + newReportId(),
      earlier_version_kept: false,
    };
    const stored: MockReport = { report, pictures, answer };
    const old = reports.filter(
      ({ report: { id, correction_key } }) => replaces.includes(id) && correction_key === key,
    );
    if (replaces.length) answer.replaced = !(situation === "earlier_handled" && old.length);
    if (answer.replaced === false) answer.earlier_receipt = newReportId() + newReportId();
    // A person must not be able to tell that the hidden field gave them away.
    if (!report.trap) {
      if (answer.replaced) for (const gone of old) reports.splice(reports.indexOf(gone), 1);
      for (const id of replaces) replacedBy.set(id, stored);
      reports.push(stored);
    }
    return json(201, answer);
  }

  const mockFetch: typeof fetch = async (input, init) => {
    const path = new URL(String(input)).pathname.replace(/^.*\/apps\/[^/]+/, "");
    const method = init?.method ?? "GET";
    const { body } = init ?? {};
    requests.push({
      method,
      path,
      body: body instanceof FormData ? String(body.get("report")) : "",
    });
    await pause(situation === "slow" ? 4000 : delay, init?.signal);
    if (situation === "offline") throw networkError("OfflineError");
    if (situation === "unreachable") throw networkError("TypeError");
    if (path === "/reports") {
      if (situation === "timed_out") throw networkError("TimeoutError");
      if (situation === "proxy_page" || situation === "unexpected_answer")
        return new Response("<!doctype html><title>Welcome</title>", { status: 200 });
      const answer = await receive(body);
      // The first version is stored, but nobody hears about it. `earlier_handled` goes on like
      // that until the person stops, changes something and sends again.
      if (
        ((situation === "answer_lost" && answer.status === 201) ||
          situation === "earlier_handled") &&
        !String((body as FormData).get("report")).includes('"replaces"')
      )
        throw networkError("TypeError");
      return answer;
    }
    if (["origin_not_allowed", "app_paused", "app_unknown"].includes(situation))
      return refuse(situation as ServiceCode);
    if (path === "/config")
      return json(200, {
        name,
        kinds,
        limits: DEFAULT_LIMITS,
        preview: isPreview()
          ? { number: 12, publishes: situation === "preview_direct" ? "directly" : "after_review" }
          : null,
      } satisfies FeedbackConfig);
    if (path === "/preview") {
      if (situation === "preview_unknown" || situation === "github_unavailable")
        return refuse(situation);
      if (!isPreview()) return refuse("preview_unknown");
      return json(200, {
        number: 12,
        title: "Wyniki quizu z podziałem na działy",
        url: "https://github.com/Solvro/web-testownik/pull/12",
        open: true,
      });
    }
    return refuse("invalid_request");
  };

  const local = (): BrowserFailure | undefined =>
    (["interface_failed", "capture_failed", "picture_unreadable", "draft_not_saved"] as const).find(
      (code) => code === situation,
    );

  return {
    options: {
      service: "https://feedback.invalid",
      app: "00000000-0000-4000-8000-000000000000",
      fetch: mockFetch,
      simulate: local(),
    },
    reports,
    requests,
    become(next) {
      situation = next;
      early = 0;
      kinds = DEFAULT_CONFIG.kinds;
      this.options.simulate = local();
    },
  };
}
