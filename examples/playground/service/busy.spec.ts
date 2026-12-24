import { randomBytes } from "node:crypto";
import { connect, createServer, type AddressInfo, type Socket } from "node:net";
import type { Page } from "@playwright/test";
import { capture, dialog, look, message, send } from "../e2e/tools.ts";
import { expect, openForm, sentOver, service, test } from "./tools.ts";

const LINE = "To trwa dłużej niż zwykle, ale próbujemy dalej";
const number = (page: Page) => page.locator("[data-report-number]");
const { hostname, port } = new URL(service.main);

/** Writes down every error the form shows, however short. */
const watch = (page: Page) =>
  page.evaluate(() => {
    const seen = ((window as unknown as { alerts: string[] }).alerts = []) as string[];
    const root = document.querySelector("solvro-feedback")!.shadowRoot!;
    new MutationObserver(() => {
      for (const alert of root.querySelectorAll("[role=alert]:not([hidden])"))
        if (alert.textContent) seen.push(alert.textContent);
    }).observe(root, { subtree: true, childList: true, characterData: true });
  });
const alerts = (page: Page) =>
  page.evaluate(() => (window as unknown as { alerts: string[] }).alerts);

test("busy and then cut off in the middle of the upload: saved once, without an error", async ({
  page,
  moderator,
}) => {
  /** What happens to the uploads, in this order; the others go to the service. */
  const fates = ["busy", "cut"];
  const uploads: { fate: string; read: number; length: number }[] = [];
  // A network in between that lets everything through, except for those two.
  const between = createServer((client) => {
    const onward = connect(Number(port), hostname);
    for (const socket of [client, onward]) socket.on("error", () => {});
    client.on("close", () => onward.destroy());
    onward.on("close", () => client.destroy());
    onward.pipe(client);
    let upload: (typeof uploads)[number] | undefined;
    client.on("data", (chunk: Buffer) => {
      if (/^POST \S+\/reports /.test(chunk.toString("latin1", 0, 200))) {
        const length = Number(/content-length: (\d+)/i.exec(chunk.toString("latin1"))?.[1]);
        upload = { fate: fates.shift() ?? "through", read: 0, length };
        uploads.push(upload);
      }
      if (!upload || upload.fate === "through") return onward.write(chunk);
      upload.read += chunk.length;
      // Part of it was read, and more is on its way.
      if (upload.read < 20_000) return;
      client.pause();
      if (upload.fate === "busy")
        client.write(
          "HTTP/1.1 503 Service Unavailable\r\nContent-Type: application/json\r\nAccess-Control-Allow-Origin: *\r\nRetry-After: 1\r\nConnection: close\r\nContent-Length: 60\r\n\r\n" +
            '{"code":"busy","detail":"","picture":null,"retry_after":1}'.padEnd(60),
        );
      setTimeout(() => client.destroy(), 50);
    });
  });
  await new Promise<void>((done) => between.listen(0, "127.0.0.1", done));
  try {
    const address = `http://127.0.0.1:${(between.address() as AddressInfo).port}`;
    await openForm(page, { address });
    await message(page).fill("Wynik się nie zapisuje");
    // Noise does not get smaller in a file, so the upload takes more than one packet.
    await page.evaluate(() => {
      const canvas = document.createElement("canvas");
      [canvas.width, canvas.height] = [900, 420];
      const context = canvas.getContext("2d")!;
      const image = context.createImageData(900, 420);
      for (let at = 0; at < image.data.length; at++)
        image.data[at] = at % 4 === 3 ? 255 : Math.random() * 255;
      context.putImageData(image, 0, 0);
      const drawn = document.body.appendChild(document.createElement("img"));
      drawn.src = canvas.toDataURL();
      drawn.style.cssText = "position:fixed;inset:0 auto auto 0";
      return drawn.decode();
    });
    await look(page, await capture(page));
    await dialog(page).getByRole("button", { name: "Wygląda dobrze" }).click();
    await watch(page);
    await send(page).click();
    await expect(number(page)).toBeVisible({ timeout: 20_000 });

    expect(uploads.map(({ fate }) => fate)).toEqual(["busy", "cut", "through"]);
    for (const { read, length } of uploads.slice(0, 2)) expect(read).toBeLessThan(length);
    expect(await alerts(page)).toEqual([]);
    expect(await page.evaluate(() => window.playground.errors)).toEqual([]);
    const saved = (await sentOver(page)).at(-1)!;
    // Nothing of the first two was stored, so this is a first answer with its private link.
    expect(saved.status).toBe(201);
    expect(saved.report.pictures).toHaveLength(1);
    await expect(page.locator("[data-private-link]")).toBeVisible();
    expect(await moderator.has(saved.report)).toBe(true);
  } finally {
    between.close();
  }
});

test("a service that is really full: one calm line until there is room", async ({
  page,
  moderator,
}) => {
  test.setTimeout(90_000);
  // Uploads that never end take every place the service gives to one address. The proxy in front
  // of it tells the address, and nobody else has this one, so no other test has to wait.
  const crowd = "198.51.100.23";
  const sockets: Socket[] = [];
  const occupy = () => {
    const socket = connect(Number(port), hostname);
    socket.on("error", () => {});
    socket.write(
      `POST /api/v1/apps/${service.apps.main}/reports HTTP/1.1\r\nHost: ${hostname}:${port}\r\nOrigin: http://localhost:${service.site}\r\nX-Forwarded-For: ${crowd}\r\nContent-Type: multipart/form-data; boundary=${randomBytes(8).toString("hex")}\r\nContent-Length: 90000\r\n\r\nx`,
    );
    sockets.push(socket);
  };
  await page.route(/\/reports$/, (route) =>
    route.continue({ headers: { ...route.request().headers(), "x-forwarded-for": crowd } }),
  );
  try {
    await openForm(page);
    await message(page).fill("Nie mogę zapisać quizu");
    await watch(page);
    for (let place = 0; place < 4; place++) occupy();
    await page.waitForTimeout(500);
    await send(page).click();
    // The service's own answer, twice.
    const codes = async () => (await sentOver(page)).map(({ answer }) => answer.code);
    await expect.poll(codes, { timeout: 40_000 }).toEqual(["busy", "busy"]);
    await expect(dialog(page)).toContainText(LINE);
    await expect(message(page)).toHaveValue("Nie mogę zapisać quizu");
    for (const socket of sockets) socket.destroy();
    await expect(number(page)).toBeVisible({ timeout: 30_000 });
    expect(await alerts(page)).toEqual([]);
    const all = await sentOver(page);
    expect(new Set(all.map(({ report }) => JSON.stringify(report))).size).toBe(1);
    expect(all.at(-1)!.status).toBe(201);
    expect(await moderator.has(all[0]!.report)).toBe(true);
  } finally {
    for (const socket of sockets) socket.destroy();
  }
});
