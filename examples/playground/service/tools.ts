import { createHash } from "node:crypto";
import { expect, test as base, type APIRequestContext, type Page } from "@playwright/test";
import type { Report } from "@solvro/feedback";
import { launcher, message } from "../e2e/tools.ts";

export { backend } from "./backend.ts";

interface Service {
  site: number;
  main: string;
  broken: string;
  full: string;
  github: string;
  apps: Record<"main" | "direct" | "ideas" | "paused" | "elsewhere", string>;
  password: string;
}
/** What start.ts has started. */
export const service = JSON.parse(process.env.SERVICE_TEST ?? "{}") as Service;

interface File {
  type: string;
  base64: string;
}
/** One request to send a report, as it left the browser, and what came back. */
export interface Sent {
  report: Report;
  files: Record<string, File>;
  status: number;
  answer: {
    number: string;
    state: string;
    public_url: string | null;
    receipt: string | null;
    earlier_version_kept: boolean;
    replaced?: boolean;
    earlier_receipt?: string | null;
    code?: string;
  };
}
/** What goes wrong with the next report on its way. The widget itself never sends such things. */
export interface Spoil {
  report?: object;
  /** File parts to put in: a part of so many bytes. */
  files?: Record<string, number>;
  /** The service stores the report, and its answer never arrives. */
  loseAnswer?: boolean;
  /** Not only the next one, but all until something else is said. */
  always?: boolean;
}

declare global {
  interface Window {
    wire: { sent: Sent[]; spoil?: Spoil };
  }
}

/** Runs in the page, between the widget and the network. */
function listen() {
  // WebKit runs this twice in a window that another one has opened.
  if (Reflect.has(window, "wire")) return;
  const real = window.fetch;
  window.wire = { sent: [] };
  window.fetch = async (input, init) => {
    if (!(init?.body instanceof FormData)) return real(input, init);
    const { spoil } = window.wire;
    if (!spoil?.always) window.wire.spoil = undefined;
    const body = init.body;
    const report = {
      ...(JSON.parse(String(body.get("report"))) as Report),
      ...spoil?.report,
    };
    if (spoil?.report) body.set("report", JSON.stringify(report));
    for (const [part, size] of Object.entries(spoil?.files ?? {}))
      body.set(part, new Blob([new Uint8Array(size)], { type: "image/png" }), `${part}.png`);
    const files: Record<string, File> = {};
    if (!spoil)
      for (const [part, value] of body)
        if (value instanceof Blob) {
          let letters = "";
          for (const byte of new Uint8Array(await value.arrayBuffer()))
            letters += String.fromCharCode(byte);
          files[part] = { type: value.type, base64: btoa(letters) };
        }
    const response = await real(input, init);
    window.wire.sent.push({
      report,
      files,
      status: response.status,
      answer: (await response.clone().json()) as Sent["answer"],
    });
    if (spoil?.loseAnswer) throw new TypeError("Failed to fetch");
    return response;
  };
}

/** The service names a report by its application, the sent id and the key, one-way. */
function rowOf(app: string, { id, correction_key }: Report): string {
  const space = Buffer.from(app.replaceAll("-", ""), "hex");
  const hash = createHash("sha1").update(space).update(`${id}:${correction_key}`).digest();
  hash[6] = (hash[6]! & 0x0f) | 0x50;
  hash[8] = (hash[8]! & 0x3f) | 0x80;
  return hash.toString("hex", 0, 16).replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");
}

/** A signed-in moderator's requests, and the browser page they look at. */
export interface Moderator {
  request: APIRequestContext;
  /** Address of the page of one report. */
  address(report: Report, app?: keyof Service["apps"]): string;
  /** Whether the service has this report, in any of the applications. */
  has(report: Report): Promise<boolean>;
  page(): Promise<Page>;
}

export const test = base.extend<{ moderator: Moderator }>({
  context: async ({ context }, use) => {
    await context.addInitScript(listen);
    await use(context);
  },
  moderator: async ({ browser }, use) => {
    const context = await browser.newContext({ locale: "pl-PL" });
    const login = await context.newPage();
    await login.goto(`${service.main}/admin/login/?next=/admin/`);
    await login.getByLabel("Adres e-mail").fill("moderator@solvro.pl");
    await login.getByLabel("Hasło").fill(service.password);
    await login.getByRole("button", { name: "Zaloguj się hasłem" }).click();
    await expect(login).toHaveURL(`${service.main}/admin/`);
    const address = (report: Report, app: keyof Service["apps"] = "main") =>
      `${service.main}/admin/reports/report/${rowOf(service.apps[app], report)}/change/`;
    await use({
      request: context.request,
      address,
      has: async (report) => {
        const pages = await Promise.all(
          (Object.keys(service.apps) as (keyof Service["apps"])[]).map((app) =>
            context.request.get(address(report, app), { maxRedirects: 0 }),
          ),
        );
        return pages.some((answer) => answer.status() === 200);
      },
      page: () => Promise.resolve(login),
    });
    await context.close();
  },
});
export { expect };

interface Place {
  app?: keyof Service["apps"] | (string & {});
  /** Which copy of the service: the usual one, one without a database or one without a disk. */
  at?: "main" | "broken" | "full";
  /** The usual one under another address, with something of the test's own in between. */
  address?: string;
  /** Name in front of `localhost`, as a preview has. */
  host?: string;
  query?: string;
}

export async function openForm(
  page: Page,
  { app = "main", at = "main", address, host, query }: Place = {},
) {
  const key = service.apps[app as keyof Service["apps"]] ?? app;
  const origin = `http://${host ? `${host}.` : ""}localhost:${service.site}`;
  await page.goto(
    `${origin}/quiz/3f2a?${new URLSearchParams({ service: address ?? service[at], app: key }).toString()}&${query ?? ""}`,
  );
  await launcher(page).click();
  await expect(message(page)).toBeFocused();
}

export const sentOver = (page: Page) => page.evaluate(() => window.wire.sent);
export const spoil = (page: Page, next: Spoil | undefined) =>
  page.evaluate((value) => void (window.wire.spoil = value), next);

export interface GitHubText {
  title?: string;
  labels?: string[];
  body: string;
  number: number;
}
export async function onGitHub(number: string): Promise<GitHubText | undefined> {
  const answer = await fetch(`${service.github}/texts`);
  const { issues, comments } = (await answer.json()) as Record<string, GitHubText[]>;
  return [...issues!, ...comments!].find(({ body }) => body.includes(number));
}

/** Largest difference of one colour of one pixel, and the average one, between two pictures. */
export const differences = (page: Page, one: string, other: string) =>
  page.evaluate(
    async (addresses) => {
      const [a, b] = await Promise.all(
        addresses.map(async (address) => {
          const bytes = Uint8Array.from(atob(address), (letter) => letter.charCodeAt(0));
          const image = await createImageBitmap(new Blob([bytes]));
          const canvas = new OffscreenCanvas(image.width, image.height);
          const context = canvas.getContext("2d")!;
          context.drawImage(image, 0, 0);
          return context.getImageData(0, 0, image.width, image.height);
        }),
      );
      if (a!.width !== b!.width || a!.height !== b!.height) return { most: 255, average: 255 };
      let most = 0;
      let sum = 0;
      for (let at = 0; at < a!.data.length; at++) {
        const difference = Math.abs(a!.data[at]! - b!.data[at]!);
        most = Math.max(most, difference);
        sum += difference;
      }
      return { most, average: sum / a!.data.length };
    },
    [one, other],
  );
