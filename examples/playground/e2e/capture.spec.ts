import { createHash, randomFillSync } from "node:crypto";
import { crc32, deflateSync } from "node:zlib";
import { expect, test, type Page } from "@playwright/test";
import {
  capture,
  dialog,
  fits,
  look,
  message,
  noProblems,
  open,
  received,
  send,
  sentReport,
  TEXT,
} from "./tools.ts";

declare global {
  interface Window {
    drawn: string[];
  }
}

/** Keep everything that any drawing on this page is made from. */
const spy = (page: Page) =>
  page.addInitScript(() => {
    const drawn: string[] = (window.drawn = []);
    const readable = (text: string) => {
      drawn.push(text);
      try {
        drawn.push(decodeURIComponent(text));
      } catch {
        // Not encoded.
      }
      const base64 = /base64,(.+)/.exec(text)?.[1];
      if (base64 && /svg/.test(text.slice(0, 40)))
        drawn.push(
          new TextDecoder().decode(Uint8Array.from(atob(base64), (letter) => letter.charCodeAt(0))),
        );
    };
    const src = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, "src")!;
    Object.defineProperty(HTMLImageElement.prototype, "src", {
      ...src,
      set(value: string) {
        readable(String(value));
        src.set!.call(this, value);
      },
    });
    const setAttribute = Element.prototype.setAttribute;
    Element.prototype.setAttribute = function (name, value) {
      if (/^(src|href|xlink:href)$/.test(name)) readable(String(value));
      setAttribute.call(this, name, value);
    };
    const serialize = XMLSerializer.prototype.serializeToString;
    XMLSerializer.prototype.serializeToString = function (node) {
      const text = serialize.call(this, node);
      drawn.push(text);
      return text;
    };
    const clone = Node.prototype.cloneNode;
    Node.prototype.cloneNode = function (deep) {
      const copy = clone.call(this, deep);
      drawn.push(copy instanceof Element ? copy.outerHTML : (copy.nodeValue ?? ""));
      return copy;
    };
    const fillText = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function (text, ...rest) {
      drawn.push(text);
      fillText.call(this, text, ...rest);
    };
    const createObjectURL = URL.createObjectURL;
    URL.createObjectURL = (source) => {
      if (source instanceof Blob && !source.type.startsWith("image/png"))
        void source.text().then(readable);
      return createObjectURL.call(URL, source);
    };
  });

/** The pixels of the picture the form holds now. */
const pixels = (page: Page) =>
  page.evaluate(async () => {
    const { src } = document
      .querySelector("solvro-feedback")!
      .shadowRoot!.querySelector<HTMLImageElement>("[data-picture=page] img")!;
    // The file itself: WebKit sometimes draws nothing from an image it has not painted yet.
    const image = await createImageBitmap(await (await fetch(src)).blob());
    const canvas = document.createElement("canvas");
    canvas.width = image.width;
    canvas.height = image.height;
    const context = canvas.getContext("2d")!;
    context.drawImage(image, 0, 0);
    const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
    // Two empty pictures would be equal too.
    for (let index = 3; index < data.length; index += 4)
      if (data[index] !== 255) throw Error("The picture has an empty place");
    let text = "";
    for (let index = 0; index < data.length; index += 32_768)
      text += String.fromCharCode(...data.subarray(index, index + 32_768));
    return { width: canvas.width, height: canvas.height, data: btoa(text) };
  });

function different(
  a: { width: number; height: number; data: string },
  b: { width: number; height: number; data: string },
) {
  expect([a.width, a.height]).toEqual([b.width, b.height]);
  const one = Buffer.from(a.data, "base64");
  const two = Buffer.from(b.data, "base64");
  let count = 0;
  const box = { left: Infinity, top: Infinity, right: -1, bottom: -1 };
  for (let index = 0; index < one.length; index += 4) {
    if (one.compare(two, index, index + 4, index, index + 4) === 0) continue;
    count++;
    const x = (index / 4) % a.width;
    const y = Math.floor(index / 4 / a.width);
    box.left = Math.min(box.left, x);
    box.right = Math.max(box.right, x);
    box.top = Math.min(box.top, y);
    box.bottom = Math.max(box.bottom, y);
  }
  return count ? { count, box } : "identical";
}

for (const theme of ["light", "dark"])
  for (const [width, height] of [
    [1280, 1000],
    [320, 1500],
  ] as const)
    test(`hidden values leave no trace, ${theme}, ${width} px`, async ({ page }, info) => {
      await page.setViewportSize({ width, height });
      await spy(page);
      const pictures = [];
      for (const set of ["a", "b"]) {
        await open(page, `page=fields&set=${set}&theme=${theme}`);
        await capture(page);
        pictures.push(await pixels(page));
        const { values, drawn } = await page.evaluate(() => ({
          values: Object.values(window.fields.values).flat() as string[],
          drawn: window.drawn.join("\n"),
        }));
        expect(drawn.length).toBeGreaterThan(1000);
        for (const value of values.flatMap((value) => value.split("\n"))) {
          if (value.length > 3) expect(drawn, value).not.toContain(value);
          if (/^\d{5,}$/.test(value)) expect(drawn).not.toContain(value.slice(0, 5));
        }
        expect(drawn).toContain("24.12.2026");
        expect(drawn).toContain("2026-12-24");
        expect(drawn).toContain("Kod kursu 12345");
        await info.attach(`${set}.png`, {
          body: await page
            .locator("[data-picture=page] img")
            .evaluate(async (image) => {
              const blob = await (await fetch((image as HTMLImageElement).src)).blob();
              return btoa(
                new Uint8Array(await blob.arrayBuffer()).reduce(
                  (text, byte) => text + String.fromCharCode(byte),
                  "",
                ),
              );
            })
            .then((text) => Buffer.from(text, "base64")),
          contentType: "image/png",
        });
      }
      expect(different(pictures[0]!, pictures[1]!)).toBe("identical");
    });

test("sending waits until the picture was opened, and the received file is the one shown", async ({
  page,
}) => {
  await open(page, "delay=20");
  await message(page).fill(TEXT);
  const row = await capture(page);
  await expect(row.getByRole("button").first()).toBeFocused();
  await expect(row).toContainText("Otwórz i sprawdź");
  await send(page).click();
  const alert = dialog(page).getByRole("alert");
  await expect(alert).toBeFocused();
  await expect(alert).toContainText("Otwórz ten obraz");
  expect(await received(page)).toEqual([]);

  await look(page, row);
  await noProblems(page);
  await fits(page);
  const shown = await page.locator("[data-exact-picture]").evaluate(async (image) => {
    const bytes = await (await fetch((image as HTMLImageElement).src)).arrayBuffer();
    return [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))];
  });
  await dialog(page).getByRole("button", { name: "Wygląda dobrze" }).click();
  await expect(row).toContainText("Sprawdzony");
  await expect(message(page)).toHaveValue(TEXT);
  await send(page).click();
  const { report } = await sentReport(page);
  expect(report.pictures).toEqual([{ part: "p1", origin: "page", hidden: expect.any(Number) }]);
  const arrived = await page.evaluate(async () => {
    const [blob] = Object.values(window.playground.mock.reports[0]!.pictures);
    return [...new Uint8Array(await crypto.subtle.digest("SHA-256", await blob!.arrayBuffer()))];
  });
  expect(arrived).toEqual(shown);
});

test("a paragraph covered whole is explained, and only then", async ({ page }) => {
  const why = "Gdy nie umiemy wiernie pokazać akapitu albo tekst jest ledwo widoczny";
  await open(page);
  await look(page, await capture(page));
  await expect(dialog(page)).not.toContainText(why);
  await dialog(page).getByRole("button", { name: "Usuń obraz" }).click();
  for (const style of [
    "color:#fff;background:#fff",
    "zoom:1.13;width:240px;background:#fff",
  ] as const) {
    await page.evaluate((css) => {
      document.querySelector("#more")?.remove();
      document.body.insertAdjacentHTML(
        "afterbegin",
        `<p id="more" style="${css}">Odpowiedź na pierwsze pytanie to druga z podanych, a na kolejne nie ma dobrej odpowiedzi.</p>`,
      );
    }, style);
    await look(page, await capture(page));
    await expect(dialog(page)).toContainText(why);
    await noProblems(page);
    await dialog(page).getByRole("button", { name: "Usuń obraz" }).click();
  }
});

test("covers added by the person are burned in, counted, and have to be seen again", async ({
  page,
}) => {
  await open(page, "delay=20");
  const row = await capture(page);
  await look(page, row);
  const hidden = async () => Number(/\d+/.exec(await dialog(page).innerText())?.[0] ?? 0);
  const before = await hidden();
  const old = await pixelsOfView(page);
  await dialog(page).getByRole("button", { name: "Zakryj więcej" }).click();
  await expect(dialog(page).getByRole("heading")).toBeFocused();
  const stage = page.locator("[data-cover-stage]");
  // It has no size before the picture in it is loaded.
  await expect.poll(async () => (await stage.boundingBox())?.height).toBeGreaterThan(100);
  const box = (await stage.boundingBox())!;
  // With a mouse, then with the keyboard, then undo one.
  await page.mouse.move(box.x + box.width * 0.2, box.y + box.height * 0.3);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.6, { steps: 4 });
  await page.mouse.up();
  await expect(page.locator("[data-cover]")).toHaveCount(1);
  await dialog(page).getByRole("button", { name: "Dodaj zasłonę" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.locator("[data-cover]").last()).toBeFocused();
  const start = (await page.locator("[data-cover]").last().boundingBox())!;
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Shift+ArrowDown");
  const moved = (await page.locator("[data-cover]").last().boundingBox())!;
  expect(moved.x).toBeCloseTo(start.x + 10, 0);
  expect(moved.height).toBeCloseTo(start.height + 10, 0);
  await noProblems(page);
  await fits(page);
  await dialog(page).getByRole("button", { name: "Cofnij" }).click();
  await expect(page.locator("[data-cover]")).toHaveCount(1);
  await dialog(page).getByRole("button", { name: "Gotowe" }).click();
  await expect(page.locator("[data-exact-picture]")).toBeVisible();
  expect(await hidden()).toBe(before + 1);
  const now = await pixelsOfView(page);
  expect(now.middle).not.toEqual(old.middle);
  expect(now.corner).toEqual(old.corner);
  await dialog(page).getByRole("button", { name: "Wróć do zgłoszenia" }).click();
  await message(page).fill(TEXT);
  await send(page).click();
  const { report } = await sentReport(page);
  expect(report.pictures?.[0]?.hidden).toBe(before + 1);
});

test("a straight drag along a line of text covers the line", async ({ page }) => {
  await open(page, "delay=20");
  await look(page, await capture(page));
  await dialog(page).getByRole("button", { name: "Zakryj więcej" }).click();
  const stage = page.locator("[data-cover-stage]");
  await expect.poll(async () => (await stage.boundingBox())?.height).toBeGreaterThan(100);
  const box = (await stage.boundingBox())!;
  const drag = async (x: number, y: number, dx: number, dy: number) => {
    await page.mouse.move(box.x + x, box.y + y);
    await page.mouse.down();
    await page.mouse.move(box.x + x + dx, box.y + y + dy, { steps: 3 });
    await page.mouse.up();
    return (await page.locator("[data-cover]").last().boundingBox())!;
  };
  const along = await drag(40, 60, 120, 0);
  expect(along.height).toBeGreaterThanOrEqual(23.5);
  expect(along.width).toBeCloseTo(120, 0);
  expect(along.y + along.height / 2).toBeCloseTo(box.y + 60, 0);
  const down = await drag(200, 40, 0, 50);
  expect(down.width).toBeGreaterThanOrEqual(23.5);
  // At the edge it stays inside the picture.
  const edge = await drag(40, 1, 120, 0);
  expect(edge.height).toBeGreaterThanOrEqual(23.5);
  expect(edge.y).toBeGreaterThanOrEqual(box.y - 0.5);
  // The keyboard cannot make it thin either.
  await page.locator("[data-cover]").last().focus();
  for (let count = 0; count < 4; count++) await page.keyboard.press("Shift+ArrowUp");
  expect((await page.locator("[data-cover]").last().boundingBox())!.height).toBeGreaterThan(23.5);
});

for (const [width, height] of [
  [640, 360],
  [390, 400],
] as const)
  test(`covering works in a window of ${width} × ${height}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await open(page, "delay=20");
    await look(page, await capture(page));
    await dialog(page).getByRole("button", { name: "Zakryj więcej" }).click();
    const stage = page.locator("[data-cover-stage]");
    await expect.poll(async () => (await stage.boundingBox())?.height).toBeGreaterThan(100);
    // Every corner of the picture can be brought on the screen and covered there.
    for (const corner of ["start", "end"] as const) {
      await stage.evaluate((element, block) => element.scrollIntoView({ block }), corner);
      const box = (await stage.boundingBox())!;
      const y = corner === "start" ? box.y + 8 : box.y + box.height - 8;
      await page.mouse.click(corner === "start" ? box.x + 8 : box.x + box.width - 8, y);
    }
    await expect(page.locator("[data-cover]")).toHaveCount(2);
    const done = dialog(page).getByRole("button", { name: "Gotowe" });
    await done.scrollIntoViewIfNeeded();
    await expect(done).toBeInViewport({ ratio: 1 });
    await done.click();
    const exact = page.locator("[data-exact-picture]");
    await expect(exact).toBeVisible();
    for (const block of ["start", "end"] as const) {
      await exact.evaluate((image, at) => image.scrollIntoView({ block: at }), block);
      await expect(exact).toBeInViewport({ ratio: 0.2 });
    }
    await dialog(page).getByRole("button", { name: "Wygląda dobrze" }).click();
    await expect(message(page)).toBeVisible();
  });

/** Colours at the middle of the drawn cover and in a corner outside it. */
const pixelsOfView = (page: Page) =>
  page.locator("[data-exact-picture]").evaluate(async (element) => {
    // The file itself: WebKit sometimes draws nothing from an image it has not painted yet.
    const file = await (await fetch((element as HTMLImageElement).src)).blob();
    const image = await createImageBitmap(file);
    const canvas = document.createElement("canvas");
    canvas.width = image.width;
    canvas.height = image.height;
    const context = canvas.getContext("2d")!;
    context.drawImage(image, 0, 0);
    const at = (x: number, y: number) => [
      ...context.getImageData(canvas.width * x, canvas.height * y, 40, 2).data,
    ];
    return { middle: at(0.4, 0.45), corner: at(0.02, 0.9) };
  });

test("a failure while covering gives no picture, a clear message, and keeps the text", async ({
  page,
}) => {
  await open(page);
  await message(page).fill(TEXT);
  await page.evaluate(() => {
    Range.prototype.getClientRects = () => {
      throw new Error("broken on purpose");
    };
  });
  await dialog(page).getByRole("button", { name: "Zrzut strony" }).click();
  const alert = dialog(page).getByRole("alert");
  await expect(alert).toContainText(
    "Nie udało się zrobić zrzutu. Możesz dodać własny obraz albo wysłać sam tekst.",
  );
  await expect(alert).toBeFocused();
  await expect(dialog(page).locator("[data-picture]")).toHaveCount(0);
  await expect(message(page)).toHaveValue(TEXT);
  expect(await page.evaluate(() => window.playground.errors)).toEqual(["capture_failed"]);
  await send(page).click();
  const { report, pictures } = await sentReport(page);
  expect(report).not.toHaveProperty("pictures");
  expect(pictures).toEqual({});
});

test("a picture that takes too long is given up after 8 seconds", async ({ page }) => {
  await open(page);
  await message(page).fill(TEXT);
  await page.evaluate(() => {
    HTMLCanvasElement.prototype.toBlob = () => undefined;
  });
  await dialog(page).getByRole("button", { name: "Zrzut strony" }).click();
  await expect(dialog(page).getByRole("alert")).toContainText("Nie udało się zrobić zrzutu", {
    timeout: 11_000,
  });
  await expect(message(page)).toHaveValue(TEXT);
});

test("taking a picture can be cancelled", async ({ page }) => {
  await open(page);
  await message(page).fill(TEXT);
  await page.evaluate(() => {
    HTMLCanvasElement.prototype.toBlob = () => undefined;
  });
  await dialog(page).getByRole("button", { name: "Zrzut strony" }).click();
  await dialog(page).getByRole("button", { name: "Anuluj" }).click();
  await expect(dialog(page).getByRole("button", { name: "Zrzut strony" })).toBeVisible();
  await expect(dialog(page).getByRole("alert")).toHaveCount(0);
  await expect(message(page)).toHaveValue(TEXT);
});

test("the picture shows an open page dialog, and never the form", async ({ page }) => {
  await open(page);
  await page.evaluate(() => {
    const over = document.createElement("div");
    over.id = "over";
    over.style.cssText =
      "position:fixed;left:0;top:0;width:100px;height:100px;background:rgb(255,0,0);z-index:50";
    document.body.append(over);
  });
  await capture(page);
  const { data, width } = await pixels(page);
  const bytes = Buffer.from(data, "base64");
  const at = (x: number, y: number) => [
    ...bytes.subarray((y * width + x) * 4, (y * width + x) * 4 + 3),
  ];
  expect(at(50, 50)).toEqual([255, 0, 0]);
  const size = page.viewportSize()!;
  expect(Math.max(width, bytes.length / 4 / width)).toBeLessThanOrEqual(1920);
  // Where the form is on the screen, the picture has the page.
  const drawn = createHash("sha1").update(data).digest("hex");
  await dialog(page).evaluate((element) => (element.style.background = "rgb(0,255,0)"));
  await dialog(page).getByRole("button", { name: "Usuń obraz 1" }).click();
  await capture(page);
  expect(
    createHash("sha1")
      .update((await pixels(page)).data)
      .digest("hex"),
  ).toBe(drawn);
  expect(size.width).toBeGreaterThan(0);
});

test("own images: only pictures, at most four, without hidden data, and checked first", async ({
  page,
}) => {
  await open(page, "delay=20");
  const input = dialog(page).locator("input[type=file]");
  await input.setInputFiles({
    name: "a.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("nie obraz"),
  });
  await expect(dialog(page).getByRole("alert")).toBeVisible();
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGP8z8DAwMDAxMDAwMDAAAANHQEDasKb6QAAAABJRU5ErkJggg==",
    "base64",
  );
  for (let count = 1; count <= 4; count++) {
    await input.setInputFiles({ name: "zdjecie-tajne.png", mimeType: "image/png", buffer: png });
    await expect(dialog(page).locator("[data-picture=file]")).toHaveCount(count);
  }
  await expect(dialog(page)).toContainText("Limit obrazów w zgłoszeniu: 4");
  await expect(dialog(page).locator("[data-picture=file]").first()).toContainText(
    "nie zakrywamy automatycznie",
  );
  for (const row of await dialog(page).locator("[data-picture=file]").all()) {
    await look(page, row);
    await dialog(page).getByRole("button", { name: "Wygląda dobrze" }).click();
  }
  await message(page).fill(TEXT);
  await send(page).click();
  const { report } = await sentReport(page);
  expect(report.pictures).toHaveLength(4);
  expect(report.pictures![0]).toEqual({ part: "p1", origin: "file", hidden: 0 });
  expect(JSON.stringify(report)).not.toContain("zdjecie-tajne");
});

/** Noise cannot be compressed, so this is as large as a picture gets. */
function noise(side: number): Buffer {
  const rows = randomFillSync(Buffer.alloc(side * (side * 3 + 1)));
  for (let row = 0; row < side; row++) rows[row * (side * 3 + 1)] = 0;
  const chunk = (name: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(name), data]);
    const [size, sum] = [Buffer.alloc(4), Buffer.alloc(4)];
    size.writeUInt32BE(data.length);
    sum.writeUInt32BE(crc32(body));
    return Buffer.concat([size, body, sum]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(side, 0);
  header.writeUInt32BE(side, 4);
  header.set([8, 2], 8);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(rows, { level: 0 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

test("a file over the limit is made smaller, but no smaller than needed", async ({ page }) => {
  await open(page, "delay=20");
  await dialog(page)
    .locator("input[type=file]")
    .setInputFiles({ name: "szum.png", mimeType: "image/png", buffer: noise(2000) });
  const row = dialog(page).locator("[data-picture=file]");
  await expect(row).toBeVisible({ timeout: 15_000 });
  await look(page, row);
  await dialog(page).getByRole("button", { name: "Wygląda dobrze" }).click();
  await message(page).fill(TEXT);
  await send(page).click();
  const { size } = (await sentReport(page)).pictures.p1!;
  expect(size).toBeLessThanOrEqual(5 * 1024 * 1024);
  expect(size).toBeGreaterThan(3 * 1024 * 1024);
});

test("the picture tools load only when they are used", async ({ page }) => {
  const loaded = new Set<string>();
  page.on("request", (request) => loaded.add(new URL(request.url()).pathname));
  // The built file, or the source on the development server.
  const tools = () => [...loaded].filter((path) => /\/capture(-[\w-]+\.js|\.ts)$/.test(path));
  await open(page);
  await page.waitForTimeout(300);
  expect(tools()).toEqual([]);
  await capture(page);
  expect(tools()).toHaveLength(1);
});
