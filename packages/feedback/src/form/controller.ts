import {
  cleanRelease,
  DEFAULT_CONFIG,
  OtherTextKept,
  readConfig,
  readPreview,
  sendPatiently,
  type SentReport,
  type SendPicture,
} from "../client.ts";
import { collectDetails } from "../details.ts";
import { clearDraft, markOf, ownerOf, readDraft, writeDraft } from "../draft.ts";
import { FeedbackError } from "../errors.ts";
import { getLocale } from "../i18n.ts";
import { newCorrectionKey, newReportId } from "../report-id.ts";
import type { Problem } from "../messages.ts";
import { describePage } from "../page.ts";
import type { FormShell } from "../shell.ts";
import type {
  FeedbackConfig,
  FeedbackKind,
  FeedbackPreview,
  Report,
  ReportDetails,
  ReportSpot,
} from "../types.ts";
import { claimDraft, rememberSent, wasSent } from "./claim.ts";

export interface Picture {
  key: string;
  origin: "page" | "file";
  /** Exactly the file that will be sent. */
  blob: Blob;
  /** Address of the same file for showing it. */
  url: string;
  /** Places covered automatically and by the person. */
  hidden: number;
  /** Parts that could not be shown. */
  missing: number;
  /** More than personal data was covered, to be safe. */
  cautious: boolean;
  /** The person has opened this very file. */
  seen: boolean;
}

export interface Spot extends Omit<ReportSpot, "picture"> {
  key: string;
  /** Key of the picture that shows it. */
  picture?: string;
}

/** Where a message belongs: next to what it is about. */
export type Place = "message" | "kind" | "add" | "send" | `picture:${string}`;

export interface PlacedProblem extends Problem {
  place: Place;
  /** Changes every time, so that focus moves to a repeated message too. */
  turn: number;
}

export type Work = "capturing" | "preparing" | undefined;

export interface State {
  view: "closed" | "form" | "picture" | "pointing" | "sent";
  kind: FeedbackKind;
  message: string;
  pictures: Picture[];
  spots: Spot[];
  /** The picture that is open in the preview. */
  opened: string | undefined;
  /** Pictures that a reload took away. */
  lost: number;
  sharePerson: boolean;
  shareDetails: boolean;
  /** Address and title of the page. What the form shows is what it sends. */
  page: Report["page"] | undefined;
  /** Collected once, then shown and sent unchanged. */
  details: ReportDetails | undefined;
  draft: "none" | "saved" | "failed";
  config: FeedbackConfig;
  /** Whether the service told us its rules. True while we ask, unless that takes long. */
  known: boolean;
  preview: FeedbackPreview | undefined;
  /** The service says it takes no reports here; known before anything is written. */
  closedReason: Problem | undefined;
  problem: PlacedProblem | undefined;
  work: Work;
  sending: "no" | "yes" | "slow";
  stopped: boolean;
  /** Words for screen readers about something that just changed. */
  announcement: { text: string; turn: number };
  sent: SentReport | undefined;
  /** Where focus goes when the form appears again. */
  focus: { on: "message" | "picture" | "add" | "none"; key?: string };
}

/** Problems the service reports before anyone writes a word. */
const CLOSED = ["origin_not_allowed", "app_paused", "app_unknown"];
/** As many as the service accepts. */
const MOST_REPLACED = 10;
const CONFIG_AGE = 60_000;
const CONFIG_LATE = 1_500;
const SLOW_AFTER = 8_000;

const emptyReport = () => ({
  message: "",
  pictures: [] as Picture[],
  spots: [] as Spot[],
  opened: undefined,
  lost: 0,
  sharePerson: false,
  shareDetails: false,
  details: undefined,
  draft: "none" as const,
  problem: undefined,
  work: undefined,
  sending: "no" as const,
  stopped: false,
  sent: undefined,
  focus: { on: "message" as const },
});

/** Everything the form does, without knowing how it looks. */
export class FormController {
  readonly shell: FormShell;
  private state: State;
  private listeners = new Set<() => void>();
  private id: string = newReportId();
  /** Earlier versions that may have arrived, and the secret that lets this one replace them. */
  private replaces: string[] = [];
  private key = newCorrectionKey();
  /** A mark of what was sent with the present id. */
  private tried: string | undefined;
  /** The key that was claimed last, and what settles when it is known whose it is. */
  private claimedKey = "";
  private claimed: Promise<void> = Promise.resolve();
  private held = new AbortController();
  private configAt = 0;
  private turn = 0;
  private previous = "";
  private cancelWork: AbortController | undefined;
  private cancelSend: AbortController | undefined;
  private keys = 0;

  constructor(shell: FormShell) {
    this.shell = shell;
    this.state = {
      view: "closed",
      kind: "bug",
      config: DEFAULT_CONFIG,
      known: true,
      preview: undefined,
      page: undefined,
      closedReason: undefined,
      announcement: { text: "", turn: 0 },
      ...emptyReport(),
    };
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  getState = (): State => this.state;

  private set(changes: Partial<State>) {
    const before = this.state.view;
    this.state = { ...this.state, ...changes };
    const { view } = this.state;
    if (view !== before) {
      this.shell.root.dataset.view = view;
      if (view === "closed" || before === "closed") this.shell.shown(view !== "closed");
    }
    for (const listener of this.listeners) listener();
  }

  announce(text: string) {
    this.set({ announcement: { text, turn: ++this.turn } });
  }

  private fail(place: Place, problem: Problem) {
    const again = this.previous === problem.code;
    this.previous = problem.code;
    this.set({ problem: { again, ...problem, place, turn: ++this.turn } });
    this.shell.report(problem.code);
  }

  // Opening and closing -------------------------------------------------------------------

  open(wanted?: { kind?: FeedbackKind }) {
    const { view } = this.state;
    if (view !== "closed") return;
    if (!this.state.message && !this.state.pictures.length) this.restore();
    const kind = wanted?.kind ?? this.state.kind;
    this.set({
      view: "form",
      kind: this.accepted(kind),
      page: this.describePage(),
      focus: { on: "message" },
    });
    void this.refreshConfig();
  }

  /** The text stays; the two switches go back to off, as they do every time. */
  close() {
    const { view } = this.state;
    if (view === "closed") return;
    this.cancelWork?.abort();
    this.cancelSend?.abort();
    if (view === "sent") this.reset();
    this.set({
      view: "closed",
      opened: undefined,
      sharePerson: false,
      shareDetails: false,
      details: undefined,
      problem: undefined,
      stopped: false,
      work: undefined,
      sent: undefined,
    });
  }

  clear() {
    this.cancelWork?.abort();
    this.cancelSend?.abort();
    const { view, sent } = this.state;
    this.reset();
    // The number may stay on the screen. The links open the report, so they may not.
    if (view === "sent" && sent) this.set({ sent: { sent: sent.sent } });
    else if (view !== "closed") this.set({ view: "form", page: this.describePage() });
  }

  destroy() {
    this.held.abort();
    this.cancelWork?.abort();
    this.cancelSend?.abort();
    this.listeners.clear();
    for (const { url } of this.state.pictures) URL.revokeObjectURL(url);
  }

  refresh() {
    this.set(this.state.view === "closed" ? {} : { page: this.describePage() });
  }

  private describePage = (sharePerson = this.state.sharePerson) =>
    describePage(this.shell.options, sharePerson);

  private reset() {
    for (const { url } of this.state.pictures) URL.revokeObjectURL(url);
    clearDraft(this.shell.options.app);
    this.newIdentity();
    this.previous = "";
    this.set({ ...emptyReport(), kind: this.accepted("bug") });
  }

  /** From here on this is another report than whatever was sent before. */
  private newIdentity() {
    this.id = newReportId();
    this.replaces = [];
    this.key = newCorrectionKey();
    this.tried = undefined;
  }

  /** Another tab with a copy of this draft writes a report of its own, and so do we. */
  private claim() {
    const { key } = this;
    if (this.claimedKey === key) return;
    this.claimedKey = key;
    this.claimed = claimDraft(key, this.held.signal).then((ours) => {
      if (ours || this.key !== key) return;
      this.newIdentity();
      this.save();
    });
  }

  private accepted(kind: FeedbackKind): FeedbackKind {
    const { kinds } = this.state.config;
    return kinds.includes(kind) ? kind : kinds[0]!;
  }

  private async refreshConfig(force = false) {
    const { options } = this.shell;
    if (!force && Date.now() - this.configAt < CONFIG_AGE) return;
    // Rules from a minute ago are still better than none.
    const unknown = () => this.configAt || this.set({ known: false });
    const late = setTimeout(unknown, CONFIG_LATE);
    try {
      const config = await readConfig(options);
      this.configAt = Date.now();
      clearTimeout(late);
      this.set({ config, known: true, closedReason: undefined });
      this.set({ kind: this.accepted(this.state.kind) });
      if (config.preview && !this.state.preview)
        // Without the details the badge shows only the number.
        this.set({ preview: await readPreview(options).catch(() => undefined) });
    } catch (error) {
      clearTimeout(late);
      unknown();
      // The form works with the built-in limits; only a clear refusal is worth saying now.
      if (error instanceof FeedbackError && CLOSED.includes(error.code))
        this.set({ closedReason: { code: error.code, status: error.status } });
    }
  }

  // Text and choices ----------------------------------------------------------------------

  private owner = () => ownerOf(this.shell.options.person) ?? "?";

  private restore() {
    const draft = readDraft(this.shell.options.app);
    if (draft?.owner !== this.owner()) return;
    ({ id: this.id, replaces: this.replaces, key: this.key, tried: this.tried } = draft);
    this.claim();
    this.set({
      message: draft.message,
      kind: draft.kind,
      lost: draft.pictures,
      draft: "saved",
    });
  }

  private save() {
    const { message, kind, pictures, lost } = this.state;
    if (!message && !pictures.length && !lost) {
      clearDraft(this.shell.options.app);
      this.set({ draft: "none" });
      return;
    }
    this.claim();
    const saved =
      this.shell.options.simulate !== "draft_not_saved" &&
      writeDraft(this.shell.options.app, {
        owner: this.owner(),
        id: this.id,
        replaces: this.replaces,
        key: this.key,
        tried: this.tried,
        kind,
        message,
        pictures: pictures.length || lost,
      });
    if (!saved && this.state.draft !== "failed") this.shell.report("draft_not_saved");
    this.set({ draft: saved ? "saved" : "failed" });
  }

  setMessage(message: string) {
    const { problem } = this.state;
    this.set({
      message,
      stopped: false,
      problem: problem?.place === "message" ? undefined : problem,
    });
    this.save();
  }

  setKind(kind: FeedbackKind) {
    const { problem } = this.state;
    this.set({ kind, problem: problem?.place === "kind" ? undefined : problem });
    this.save();
  }

  setSharePerson(sharePerson: boolean) {
    this.set({ sharePerson, page: this.describePage(sharePerson) });
  }

  /** Collect when first needed, so that what was shown is what goes along. */
  private collect(): ReportDetails | undefined {
    return collectDetails(this.shell.options.details, this.shell.recorder);
  }
  setShareDetails(shareDetails: boolean) {
    this.set({ shareDetails, details: this.state.details ?? this.collect() });
  }
  showDetails() {
    this.set({ details: this.collect() });
  }

  forgetLost() {
    this.set({ lost: 0 });
    this.save();
  }

  // Pictures ------------------------------------------------------------------------------

  /** Room for one more picture? */
  hasRoom = (): boolean => this.state.pictures.length < this.state.config.limits.pictures;

  private addPicture(picture: Omit<Picture, "key" | "url" | "seen">, spot?: Omit<Spot, "key">) {
    const key = `k${++this.keys}`;
    const url = URL.createObjectURL(picture.blob);
    this.set({
      pictures: [...this.state.pictures, { ...picture, key, url, seen: false }],
      spots: spot
        ? [...this.state.spots, { ...spot, key: `s${++this.keys}`, picture: key }]
        : this.state.spots,
      lost: 0,
      focus: { on: "picture", key },
    });
    this.save();
  }

  private async work(kind: Work, task: (signal: AbortSignal) => Promise<void>) {
    this.cancelWork?.abort();
    const controller = new AbortController();
    this.cancelWork = controller;
    this.set({ work: kind, problem: undefined });
    try {
      await task(controller.signal);
    } catch (error) {
      if (controller.signal.aborted) return;
      throw error;
    } finally {
      if (this.cancelWork === controller) {
        this.cancelWork = undefined;
        this.set({ work: undefined });
      }
    }
  }

  cancel() {
    this.cancelWork?.abort();
    this.cancelWork = undefined;
    this.set({ work: undefined, focus: { on: "add" } });
  }

  /** Take a picture of the page; `target` gets an outline. */
  async capture(target?: Element) {
    if (!this.hasRoom()) return;
    const { host, options } = this.shell;
    await this.work("capturing", async (signal) => {
      let spot: Omit<Spot, "key"> | undefined;
      try {
        const { capturePage, describeTarget } = await import("../picture/capture.ts");
        const input = { host, person: options.person, target, signal };
        spot = target && (await describeTarget(target, input));
        if (options.simulate === "capture_failed") throw Error("Simulated failure");
        const picture = await capturePage(input);
        if (signal.aborted) return;
        this.addPicture({ origin: "page", ...picture }, spot);
      } catch (error) {
        if (signal.aborted) return;
        console.warn("[solvro-feedback]", error);
        // The place is still useful in words.
        if (spot) {
          this.set({ spots: [...this.state.spots, { ...spot, key: `s${++this.keys}` }] });
        }
        this.fail("add", { code: "capture_failed" });
      }
    });
  }

  async startPointing() {
    if (await this.ready("add", () => import("../point/point-layer.tsx")))
      this.set({ view: "pointing", problem: undefined });
  }
  /** Load a tool while the form still shows; nothing is lost when that fails. */
  private async ready(place: Place, load: () => Promise<unknown>): Promise<boolean> {
    try {
      await load();
      return this.state.view === "form";
    } catch (error) {
      console.warn("[solvro-feedback]", error);
      this.fail(place, { code: "interface_failed" });
      return false;
    }
  }
  stopPointing(target?: Element) {
    if (this.state.view !== "pointing") return;
    this.set({ view: "form", focus: { on: "add", key: "point" } });
    if (target) void this.capture(target);
  }

  async addFiles(files: File[]) {
    await this.work("preparing", async (signal) => {
      const { prepareFile } = await import("../picture/prepare.ts");
      for (const file of files) {
        if (!this.hasRoom()) {
          const { pictures: limit } = this.state.config.limits;
          this.fail("add", { code: "too_many_pictures", limit });
          return;
        }
        try {
          if (this.shell.options.simulate === "picture_unreadable")
            throw Error("Simulated failure");
          const blob = await prepareFile(file, this.state.config.limits);
          if (signal.aborted) return;
          this.addPicture({ origin: "file", blob, hidden: 0, missing: 0, cautious: false });
        } catch (error) {
          if (signal.aborted) return;
          console.warn("[solvro-feedback]", error);
          this.fail("add", { code: "picture_unreadable", name: file.name });
          return;
        }
      }
    });
  }

  async openPicture(key: string) {
    if (await this.ready(`picture:${key}`, () => import("../picture/picture-view.tsx")))
      this.set({ view: "picture", opened: key });
  }
  closePicture() {
    const { opened } = this.state;
    this.set({ view: "form", opened: undefined, focus: { on: "picture", key: opened } });
  }
  /** The exact file is on the screen. */
  markSeen(key: string) {
    const { problem, pictures } = this.state;
    if (pictures.find((picture) => picture.key === key)?.seen) return;
    this.set({
      pictures: pictures.map((picture) =>
        picture.key === key ? { ...picture, seen: true } : picture,
      ),
      problem: problem?.place === `picture:${key}` ? undefined : problem,
    });
  }
  /** Covers were burned in: another file, which has to be seen again. */
  replacePicture(key: string, blob: Blob, covers: number) {
    this.set({
      pictures: this.state.pictures.map((picture) => {
        if (picture.key !== key) return picture;
        URL.revokeObjectURL(picture.url);
        const url = URL.createObjectURL(blob);
        return { ...picture, blob, url, hidden: picture.hidden + covers, seen: false };
      }),
    });
  }
  removePicture(key: string) {
    const { pictures, spots, problem } = this.state;
    const gone = pictures.find((picture) => picture.key === key);
    if (gone) URL.revokeObjectURL(gone.url);
    this.set({
      view: "form",
      opened: undefined,
      pictures: pictures.filter((picture) => picture.key !== key),
      spots: spots.filter((spot) => spot.picture !== key),
      problem:
        problem?.place.startsWith("picture") || problem?.place === "add" ? undefined : problem,
      focus: { on: "add" },
    });
    this.save();
  }
  removeSpot(key: string) {
    this.set({ spots: this.state.spots.filter((spot) => spot.key !== key), focus: { on: "add" } });
  }

  // Sending -------------------------------------------------------------------------------

  buildReport(trap = ""): { report: Report; pictures: SendPicture[] } {
    const { options } = this.shell;
    const { state } = this;
    const parts = new Map(state.pictures.map(({ key }, index) => [key, `p${index + 1}`]));
    const { person } = options;
    const release = cleanRelease(options.release);
    const report: Report = {
      id: this.id,
      ...(this.replaces.length ? { replaces: this.replaces } : {}),
      correction_key: this.key,
      kind: state.kind,
      message: state.message.trim(),
      language: getLocale(),
      ...(release ? { release } : {}),
      page: state.page ?? this.describePage(),
    };
    if (state.pictures.length)
      report.pictures = state.pictures.map(({ key, origin, hidden }) => ({
        part: parts.get(key)!,
        origin,
        hidden,
      }));
    if (state.spots.length)
      report.spots = state.spots
        .slice(0, state.config.limits.spots)
        .map(({ key: _, picture, ...spot }) => ({
          ...spot,
          ...(picture ? { picture: parts.get(picture) } : {}),
        }));
    if (state.sharePerson && person) {
      const { id, name, email } = person;
      report.person = JSON.parse(JSON.stringify({ id, name, email })) as Report["person"];
    }
    if (state.shareDetails && state.details) report.details = state.details;
    if (trap) report.trap = trap;
    return {
      report,
      pictures: state.pictures.map(({ key, blob }) => ({ part: parts.get(key)!, blob })),
    };
  }

  /**
   * An id stands for one version. Once something was sent with it, the service may have it, even
   * if we never heard so. A changed report therefore gets a new id and names the old ones.
   */
  private nextVersion() {
    const { id: _, replaces: __, ...version } = this.buildReport().report;
    const text = JSON.stringify([version, this.state.pictures.map(({ url }) => url)]);
    // Read in both directions: two versions must not get the same mark by chance.
    const mark = markOf(text) + markOf([...text].reverse().join(""));
    if (this.tried && this.tried !== mark) {
      this.replaces = [this.id, ...this.replaces].slice(0, MOST_REPLACED);
      this.id = newReportId();
    }
    this.tried = mark;
    this.save();
  }

  /** What the person can fix before anything is sent. */
  private check(): [Place, Problem] | undefined {
    const { message, pictures, config } = this.state;
    const { limits } = config;
    const length = [...message.trim()].length;
    if (!length) return ["message", { code: "message_empty" }];
    if (length > limits.message_length)
      return ["message", { code: "message_too_long", over: length - limits.message_length }];
    if (pictures.length > limits.pictures)
      return ["add", { code: "too_many_pictures", limit: limits.pictures }];
    const big = pictures.find(({ blob }) => blob.size > limits.picture_bytes);
    if (big) return [`picture:${big.key}`, { code: "picture_too_large" }];
    if (pictures.reduce((sum, { blob }) => sum + blob.size, 0) > limits.pictures_bytes)
      return ["add", { code: "report_too_large" }];
    return undefined;
  }

  async send(trap = "") {
    if (this.state.sending !== "no" || this.state.work) return;
    const wrong = this.check();
    if (wrong) return this.fail(...wrong);
    const unseen = this.state.pictures.find((picture) => !picture.seen);
    if (unseen) {
      this.set({
        problem: { code: "unseen", place: `picture:${unseen.key}`, turn: ++this.turn },
      });
      return;
    }
    if (!navigator.onLine) return this.fail("send", { code: "offline" });

    const { options } = this.shell;
    const controller = new AbortController();
    this.cancelSend = controller;
    this.set({ sending: "yes", problem: undefined, stopped: false });
    const slow = setTimeout(() => this.set({ sending: "slow" }), SLOW_AFTER);
    try {
      await this.claimed;
      if (controller.signal.aborted) return;
      const deliver = () => {
        if (wasSent(this.key)) this.newIdentity();
        this.nextVersion();
        const { report, pictures } = this.buildReport(trap);
        return sendPatiently(options, report, pictures, this.configAt > 0, controller.signal);
      };
      const sent = await deliver().catch((error: unknown) => {
        if (controller.signal.aborted || !(error instanceof OtherTextKept)) throw error;
        // The other text came from a copy of this draft. Both are somebody's reports.
        this.newIdentity();
        return deliver();
      });
      if (controller.signal.aborted) return;
      rememberSent(this.key);
      this.reset();
      this.set({ view: "sent", sent });
      try {
        options.onSent?.(sent.sent);
      } catch (error) {
        reportError(error);
      }
    } catch (error) {
      // Stopped by the person, by closing or by a sign-out: nothing to explain.
      if (!controller.signal.aborted) this.explain(error);
    } finally {
      clearTimeout(slow);
      if (this.cancelSend === controller) {
        this.cancelSend = undefined;
        this.set({ sending: "no" });
      }
    }
  }

  stopSending() {
    this.cancelSend?.abort();
    this.cancelSend = undefined;
    this.set({ sending: "no", stopped: true });
  }

  private explain(error: unknown) {
    const { code, status, picture, retryAfter } =
      error instanceof FeedbackError
        ? error
        : { ...new FeedbackError("unexpected_answer"), code: "unexpected_answer" };
    const { limits } = this.state.config;
    const problem: Problem = { code, status, retryAfter, limit: limits.pictures };
    let place: Place = "send";
    if (code.startsWith("message_")) place = "message";
    else if (code === "kind_not_accepted") {
      place = "kind";
      void this.refreshConfig(true);
    } else if (code === "too_many_pictures" || code === "report_too_large") place = "add";
    else if (picture) {
      const blamed = this.state.pictures[Number(picture.slice(1)) - 1];
      if (blamed) place = `picture:${blamed.key}`;
    }
    this.fail(place, problem);
  }
}
