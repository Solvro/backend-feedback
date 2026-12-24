import { FeedbackError } from "./errors.ts";
import type {
  FeedbackConfig,
  FeedbackLimits,
  FeedbackOptions,
  FeedbackPreview,
  FeedbackSent,
  Report,
} from "./types.ts";

export const SEND_TIMEOUT = 60_000;
const READ_TIMEOUT = 10_000;

/** Used until, and whenever, the service does not tell its own. */
export const DEFAULT_LIMITS: FeedbackLimits = {
  message_length: 10_000,
  pictures: 4,
  picture_bytes: 5 * 1024 * 1024,
  pictures_bytes: 15 * 1024 * 1024,
  picture_pixels: 12_000_000,
  picture_side: 4096,
  spots: 8,
};

export const DEFAULT_CONFIG: FeedbackConfig = {
  name: "",
  kinds: ["bug", "idea", "question"],
  limits: DEFAULT_LIMITS,
  preview: null,
};

/** The secret behind the private link. It is shown once, so it is never stored or logged, and
 * the application does not get it either. */
export interface SentReport {
  sent: FeedbackSent;
  /** Address of the page that shows the report's state and withdraws it. */
  link?: string;
  /** The answer with the link got lost on its way, and the service gives it only once. */
  linkLost?: boolean;
  /** An earlier version stays: somebody had already acted on it when the corrected one came. */
  earlier?: { link?: string };
}

export interface SendPicture {
  part: string;
  blob: Blob;
}

const serviceAddress = ({ service }: FeedbackOptions) => service.replace(/\/+$/, "");

async function request(
  options: FeedbackOptions,
  path: string,
  init: RequestInit,
  timeout: number,
  cancel?: AbortSignal,
): Promise<unknown> {
  const url = `${serviceAddress(options)}/api/v1/apps/${encodeURIComponent(options.app)}${path}`;
  const controller = new AbortController();
  const stop = () => controller.abort(cancel?.reason);
  cancel?.addEventListener("abort", stop);
  const timer = setTimeout(
    () => controller.abort(new DOMException("No answer", "TimeoutError")),
    timeout,
  );
  try {
    let response: Response;
    let body: string;
    try {
      // The page's address must not travel in a header, and there are no cookies to send.
      response = await (options.fetch ?? fetch)(url, {
        ...init,
        credentials: "omit",
        referrerPolicy: "no-referrer",
        signal: controller.signal,
      });
      body = await response.text();
    } catch (error) {
      if (cancel?.aborted) throw error;
      const { name } = error as Error;
      if (controller.signal.aborted || name === "TimeoutError")
        throw new FeedbackError("timed_out");
      throw new FeedbackError(
        navigator.onLine === false || name === "OfflineError" ? "offline" : "unreachable",
      );
    }
    return parseAnswer(response, body);
  } finally {
    clearTimeout(timer);
    cancel?.removeEventListener("abort", stop);
  }
}

/** Only JSON of the agreed shape is an answer of our service; anything else came from between. */
export function parseAnswer(response: Pick<Response, "status" | "ok">, body: string): unknown {
  const { status, ok } = response;
  let answer: Record<string, unknown> | undefined;
  try {
    const parsed: unknown = JSON.parse(body);
    if (parsed && typeof parsed === "object") answer = parsed as Record<string, unknown>;
  } catch {
    /* Not JSON. */
  }
  if (ok && answer) return answer;
  if (!ok && typeof answer?.code === "string") {
    const { code, picture, retry_after, detail } = answer;
    throw new FeedbackError(code, {
      status,
      picture: typeof picture === "string" ? picture : undefined,
      retryAfter: typeof retry_after === "number" ? retry_after : undefined,
      detail: typeof detail === "string" ? detail : undefined,
    });
  }
  throw new FeedbackError(status >= 502 && status <= 504 ? "busy" : "unexpected_answer", {
    status,
  });
}

/** The service had another text under this id and kept that one. This text is not stored. */
export class OtherTextKept extends Error {}

export async function sendReport(
  options: FeedbackOptions,
  report: Report,
  pictures: SendPicture[],
  cancel?: AbortSignal,
): Promise<SentReport> {
  const body = new FormData();
  body.append("report", JSON.stringify(report));
  for (const { part, blob } of pictures)
    body.append(part, blob, `${part}.${blob.type === "image/jpeg" ? "jpg" : "png"}`);
  const answer = (await request(
    options,
    "/reports",
    { method: "POST", body },
    SEND_TIMEOUT,
    cancel,
  )) as Partial<
    FeedbackSent &
      Record<"receipt" | "replaced" | "earlier_receipt" | "earlier_version_kept", unknown>
  >;
  if (typeof answer.number !== "string" || !answer.number)
    throw new FeedbackError("unexpected_answer");
  if (answer.earlier_version_kept === true) throw new OtherTextKept();
  // A repeat brings no secret: the first answer had it, even if that one got lost.
  const linkTo = (secret: unknown) =>
    typeof secret === "string" && /^[\w-]{20,200}$/.test(secret)
      ? `${serviceAddress(options)}/r#${secret}`
      : undefined;
  const link = linkTo(answer.receipt);
  return {
    sent: {
      number: answer.number,
      state: answer.state === "publishing" ? "publishing" : "received",
    },
    link,
    linkLost: !link,
    earlier: answer.replaced === false ? { link: linkTo(answer.earlier_receipt) } : undefined,
  };
}

/** How long one press of Send goes on trying, in milliseconds. */
const PATIENCE = 120_000;
/** The same while nothing was ever heard from the service. It may well be blocked here, and then
 * waiting does not help. */
const PATIENCE_UNHEARD = 20_000;
const LONGEST_STEP = 16_000;

/** Longer every time, and by chance: many people turned away at once must not come back at once. */
export const pauseBefore = (turn: number, retryAfter = 0): number =>
  Math.max(0, retryAfter) * 1000 +
  Math.min(LONGEST_STEP, 1000 * 2 ** turn) * (0.5 + Math.random() / 2);

const wait = (time: number, cancel: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const stop = () => {
      clearTimeout(timer);
      reject(cancel.reason);
    };
    const timer = setTimeout(() => {
      cancel.removeEventListener("abort", stop);
      resolve();
    }, time);
    cancel.addEventListener("abort", stop, { once: true });
  });

/**
 * Send, and send again while the service is busy. It turns uploads away before it has read them,
 * and without a proxy in front of it the browser then sees only a broken connection, so both count.
 * Every try is the same report with the same `id` and `correction_key`: it is stored once.
 */
export async function sendPatiently(
  options: FeedbackOptions,
  report: Report,
  pictures: SendPicture[],
  /** Whether the service has answered anything before. */
  heard: boolean,
  cancel: AbortSignal,
): Promise<SentReport> {
  const start = Date.now();
  for (let turn = 0; ; turn++) {
    try {
      return await sendReport(options, report, pictures, cancel);
    } catch (error) {
      if (cancel.aborted || !(error instanceof FeedbackError)) throw error;
      if (error.code === "busy") heard = true;
      else if (error.code !== "unreachable") throw error;
      const pause = pauseBefore(turn, error.retryAfter);
      if (Date.now() - start + pause > (heard ? PATIENCE : PATIENCE_UNHEARD)) throw error;
      await wait(pause, cancel);
      // The person sends it when the connection is back; nothing leaves by itself then.
      if (navigator.onLine === false) throw new FeedbackError("offline");
    }
  }
}

export async function readConfig(options: FeedbackOptions): Promise<FeedbackConfig> {
  const answer = (await request(options, "/config", {}, READ_TIMEOUT)) as Partial<FeedbackConfig>;
  const kinds = DEFAULT_CONFIG.kinds.filter((kind) => answer.kinds?.includes(kind));
  const limits = { ...DEFAULT_LIMITS };
  for (const name of Object.keys(limits) as (keyof FeedbackLimits)[]) {
    const value = answer.limits?.[name];
    if (typeof value === "number" && value >= 0) limits[name] = value;
  }
  return {
    name: typeof answer.name === "string" ? answer.name : "",
    kinds: kinds.length ? kinds : DEFAULT_CONFIG.kinds,
    limits,
    preview: typeof answer.preview?.number === "number" ? answer.preview : null,
  };
}

export async function readPreview(options: FeedbackOptions): Promise<FeedbackPreview> {
  const answer = (await request(options, "/preview", {}, READ_TIMEOUT)) as FeedbackPreview;
  // The address becomes a link, so only a web address will do.
  if (typeof answer.title !== "string" || !/^https:\/\//.test(answer.url))
    throw new FeedbackError("unexpected_answer");
  return answer;
}

/** The address without query, fragment, session, user name and password. */
export function pageAddress(address: string): string {
  const url = new URL(address);
  url.search = url.hash = url.username = url.password = "";
  // ";jsessionid=…" and its like.
  url.pathname = url.pathname.replace(/;[^/]*/g, "");
  return url.href.slice(0, 2048);
}

/** `undefined` leaves the release out: the service would drop it anyway. */
export const cleanRelease = (release: string | undefined): string | undefined =>
  release && /^[\w.+-]{1,64}$/.test(release) ? release : undefined;
