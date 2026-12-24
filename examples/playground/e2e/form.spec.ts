import { expect, test, type Page } from "@playwright/test";
import {
  capture,
  dialog,
  fits,
  launcher,
  look,
  message,
  noProblems,
  open,
  send,
  sentReport,
  TEXT,
  visit,
} from "./tools.ts";

/** The form's own file, in the built playground and on the development server. */
const FORM_FILE = /\/assets\/form-.*\.js|\/src\/form\/index\.tsx/;

test("a text-only report takes two presses besides typing", async ({ page }) => {
  await visit(page);
  await page.evaluate(() => {
    const counted = window as unknown as { presses: number };
    counted.presses = 0;
    addEventListener("pointerdown", () => counted.presses++, true);
  });
  await launcher(page).click();
  await expect(message(page)).toBeFocused();
  await page.keyboard.type("Przycisk Zakończ nie działa, gdy odpowiem na ostatnie pytanie");
  await send(page).click();
  const { report, answer } = await sentReport(page);
  expect(await page.evaluate(() => (window as unknown as { presses: number }).presses)).toBe(2);

  expect(Object.keys(report).sort()).toEqual([
    "correction_key",
    "id",
    "kind",
    "language",
    "message",
    "page",
    "release",
  ]);
  expect(report).toMatchObject({
    kind: "bug",
    language: "pl",
    release: "2026.12.1",
    message: "Przycisk Zakończ nie działa, gdy odpowiem na ostatnie pytanie",
    page: { route: "/quiz/[quizId]", title: "Quiz: Analiza matematyczna" },
  });
  expect(report.page.url).toBe(new URL("/", page.url()).href);
  await expect(page.locator("[data-report-number]")).toHaveText(answer.number);
  expect(await page.evaluate(() => window.playground.sent)).toEqual([answer.number]);
});

test("the confirmation stays until it is closed, and a new form is empty", async ({ page }) => {
  await open(page);
  await message(page).fill(TEXT);
  await send(page).click();
  await sentReport(page);
  await expect(dialog(page).getByRole("heading")).toBeFocused();
  await noProblems(page);
  await page.waitForTimeout(800);
  await dialog(page).getByRole("button", { name: "Kopiuj numer" }).click();
  await expect(dialog(page)).toContainText(/Skopiowano|Zaznacz numer/);
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toBeHidden();
  await expect(launcher(page)).toBeFocused();
  await launcher(page).click();
  await expect(message(page)).toHaveValue("");
});

test("everything works with the keyboard alone", async ({ page, browserName }) => {
  await visit(page);
  // Safari skips buttons with Tab unless the person changed a setting, so start on the button.
  await launcher(page).focus();
  await page.keyboard.press("Enter");
  await expect(message(page)).toBeFocused();
  await page.keyboard.type(TEXT);
  const tab = browserName === "webkit" ? "Alt+Tab" : "Tab";
  const seen: string[] = [];
  for (let step = 0; step < 16; step++) {
    await page.keyboard.press(tab);
    seen.push(
      await dialog(page).evaluate(
        (root) =>
          (root.getRootNode() as ShadowRoot).activeElement?.textContent?.trim() ||
          (root.getRootNode() as ShadowRoot).activeElement?.getAttribute("aria-label") ||
          (root.getRootNode() as ShadowRoot).activeElement?.getAttribute("role") ||
          "",
      ),
    );
  }
  for (const name of [
    "Zrzut strony",
    "Wskaż miejsce",
    "Dodaj obraz",
    "switch",
    "Zobacz, co wyślemy",
    "Wyślij",
    "Zamknij",
    "Błąd",
  ])
    expect(seen).toContain(name);
  // Focus never left the dialog.
  expect(seen).not.toContain("");
  await dialog(page).getByRole("radio", { name: "Błąd" }).focus();
  await page.keyboard.press("ArrowRight");
  await expect(dialog(page).getByRole("radio", { name: "Pomysł" })).toBeFocused();
  await expect(dialog(page).getByRole("radio", { name: "Pomysł" })).toBeChecked();
  await message(page).focus();
  await page.keyboard.press("ControlOrMeta+Enter");
  expect((await sentReport(page)).report.kind).toBe("idea");
});

test("the page does not react to typing, and pressing here does not close its menus", async ({
  page,
}) => {
  await visit(page);
  await page.evaluate(() => {
    const seen: string[] = [];
    Object.assign(window, { seen });
    for (const name of ["keydown", "pointerdown", "mousedown", "click", "focusin"])
      document.addEventListener(name, () => seen.push(name));
  });
  await launcher(page).click();
  await message(page).pressSequentially("abc /");
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toBeHidden();
  expect(await page.evaluate(() => (window as unknown as { seen: string[] }).seen)).toEqual([]);
});

test("the form works above a page dialog that traps focus and hides the rest", async ({ page }) => {
  await visit(page);
  await page.evaluate(() => {
    const trap = document.createElement("div");
    trap.setAttribute("role", "dialog");
    trap.setAttribute("aria-label", "Okno strony");
    trap.style.cssText = "position:fixed;inset:20% 10%;z-index:9999;background:#fff";
    trap.innerHTML = "<button>W oknie</button>";
    document.body.append(trap);
    document.body.style.pointerEvents = "none";
    trap.style.pointerEvents = "auto";
    const inside = trap.querySelector("button")!;
    inside.focus();
    document.addEventListener("focusin", (event) => {
      if (!trap.contains(event.target as Node)) inside.focus();
    });
    document.addEventListener("focusout", (event) => {
      if (event.relatedTarget && !trap.contains(event.relatedTarget as Node)) inside.focus();
    });
    for (const other of document.body.children)
      if (other !== trap) other.setAttribute("aria-hidden", "true");
  });
  await launcher(page).click();
  await expect(message(page)).toBeFocused();
  await page.keyboard.type("Okno się zacina");
  await expect(message(page)).toHaveValue("Okno się zacina");
  await expect(page.locator("solvro-feedback")).not.toHaveAttribute("aria-hidden");
});

test("when the form cannot be loaded, a message at the button offers another try", async ({
  page,
}) => {
  await page.route(FORM_FILE, (route) => route.abort());
  await visit(page);
  await launcher(page).click();
  const failure = page.locator(".sfb-fail");
  await expect(failure).toContainText("Nie udało się otworzyć formularza");
  await expect(failure).toBeFocused();
  await noProblems(page);
  expect(await page.evaluate(() => window.playground.errors)).toEqual(["interface_failed"]);
  await page.unroute(FORM_FILE);
  await failure.getByRole("button", { name: "Spróbuj ponownie" }).click();
  await expect(message(page)).toBeFocused();
});

test("Send stays above the on-screen keyboard", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await visit(page);
  await page.evaluate(() => {
    // What a phone reports when its keyboard takes the lower half of the screen.
    Object.defineProperty(visualViewport, "height", { get: () => 300, configurable: true });
  });
  await launcher(page).click();
  await expect(message(page)).toBeFocused();
  const button = (await send(page).boundingBox())!;
  const field = (await message(page).boundingBox())!;
  const top = (await dialog(page).boundingBox())!;
  expect(button.y + button.height).toBeLessThanOrEqual(300);
  expect(field.y).toBeLessThan(button.y - 40);
  expect(top.y).toBeGreaterThanOrEqual(0);
});

for (const theme of ["light", "dark"])
  test(`the form is accessible and fits 320 px, ${theme}`, async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await open(page, `theme=${theme}&situation=preview_reviewed`);
    await noProblems(page);
    await fits(page);
    await dialog(page).getByRole("radio", { name: "Pytanie" }).click();
    await dialog(page).getByRole("button", { name: "Zobacz, co wyślemy" }).click();
    await send(page).click();
    await expect(dialog(page).getByRole("alert")).toBeFocused();
    await noProblems(page);
    await fits(page);
  });

test("English is complete", async ({ page }) => {
  await open(page, "lang=en&situation=preview_reviewed");
  await expect(dialog(page).getByRole("heading")).toHaveText("Send feedback");
  // The title of the change is GitHub's; everything else is ours.
  await expect(dialog(page).getByRole("link")).toBeVisible();
  const ours = (await dialog(page).innerText()).replace("Wyniki quizu z podziałem na działy", "");
  expect(ours).not.toMatch(/[ąćęłńóśźż]/i);
  await message(page).fill("The score shows 0%");
  await send(page).click();
  await expect(dialog(page)).toContainText("Thank you");
  expect((await sentReport(page)).report.language).toBe("en");
});

test("removing the widget leaves the page as it was", async ({ page }) => {
  await page.addInitScript(() => {
    Object.assign(window, { before: console.error });
  });
  await open(page, "situation=slow");
  await message(page).fill("abc");
  await page.evaluate(() => window.playground.remove());
  await expect(page.locator("solvro-feedback")).toHaveCount(0);
  const button = page.getByRole("button", { name: "Następne pytanie" });
  await button.focus();
  await expect(button).toBeFocused();
});

test.describe("the page's address and title", () => {
  const shown = async (page: Page) => ({
    url: await dialog(page).locator("[data-page-url]").innerText(),
    title: await dialog(page).locator("[data-page-title]").innerText(),
  });
  const visitProfile = async (page: Page) => {
    await visit(page, "delay=20");
    await page.evaluate(() => {
      history.replaceState(null, "", "/users/77812/Ada-Kowalska/quizy?code=TAJNE#sekcja");
      document.title = "Ada Kowalska (ada.kowalska@uczelnia.example)";
    });
    await launcher(page).click();
    await message(page).fill(TEXT);
  };

  test("do not name the person, and the form shows exactly what is sent", async ({ page }) => {
    await visitProfile(page);
    await expect(dialog(page)).toContainText("Zespół dostanie też tytuł i adres tej strony");
    await expect(dialog(page)).toContainText("Gwiazdka zastępuje coś, co mogłoby wskazać osobę");
    const before = await shown(page);
    expect(before.url).toBe(new URL("/users/*/*/quizy", page.url()).href);
    expect(before.title).not.toMatch(/ada|kowalska|@/i);
    await send(page).click();
    const { report } = await sentReport(page);
    expect(report.page).toMatchObject(before);
    expect(JSON.stringify(report)).not.toMatch(/77812|kowalska|TAJNE|sekcja/i);
  });

  test("are whole when the person says who they are, still without a query", async ({ page }) => {
    await visitProfile(page);
    await dialog(page).getByRole("switch").first().click();
    const now = await shown(page);
    expect(now).toEqual({
      url: new URL("/users/77812/Ada-Kowalska/quizy", page.url()).href,
      title: "Ada Kowalska (ada.kowalska@uczelnia.example)",
    });
    await send(page).click();
    expect((await sentReport(page)).report.page).toMatchObject(now);
  });
});

test("with forced colours the chosen kind and a switch that is on stand out", async ({
  page,
  browserName,
}) => {
  test.skip(browserName === "webkit", "Safari has no forced colours");
  await page.emulateMedia({ forcedColors: "active" });
  await open(page);
  const system = (name: string) =>
    page.evaluate((color) => {
      const probe = document.body.appendChild(document.createElement("i"));
      probe.style.cssText = `forced-color-adjust:none;color:${color}`;
      const { color: value } = getComputedStyle(probe);
      probe.remove();
      return value;
    }, name);
  const [chosen, chosenText, plain] = await Promise.all(
    ["Highlight", "HighlightText", "ButtonFace"].map(system),
  );
  expect(chosen).not.toBe(plain);
  const radio = (name: string) => dialog(page).getByRole("radio", { name });
  await expect(radio("Błąd")).toHaveCSS("background-color", chosen!);
  await expect(radio("Błąd")).toHaveCSS("color", chosenText!);
  await expect(radio("Pomysł")).not.toHaveCSS("background-color", chosen!);
  const choice = dialog(page).getByRole("switch").first();
  await expect(choice).not.toHaveCSS("background-color", chosen!);
  await choice.click();
  await expect(choice).toHaveCSS("background-color", chosen!);
});

test("open() from a native modal dialog gives a form that works, and focus goes back", async ({
  page,
}) => {
  await visit(page, "delay=20");
  await page.evaluate(() => {
    const modal = document.body.appendChild(document.createElement("dialog"));
    modal.id = "native";
    const button = modal.appendChild(document.createElement("button"));
    button.textContent = "Zgłoś z okna";
    button.onclick = () => window.playground.open!();
    modal.showModal();
  });
  const inside = page.locator("#native button");
  await inside.click();
  await expect(message(page)).toBeFocused();
  await page.keyboard.type("Okno się zacina");
  await expect(message(page)).toHaveValue("Okno się zacina");
  // The page cannot be pointed at from here, but its picture shows the dialog.
  await expect(dialog(page).getByRole("button", { name: "Wskaż miejsce" })).toHaveCount(0);
  const row = await capture(page);
  await look(page, row);
  await dialog(page).getByRole("button", { name: "Wygląda dobrze" }).click();
  await page.keyboard.press("Escape");
  await expect(message(page)).toBeHidden();
  await expect(inside).toBeFocused();
  expect(await page.evaluate(() => document.querySelectorAll("dialog:modal").length)).toBe(1);
  await inside.click();
  await dialog(page).locator("button[type=submit]").click();
  await expect(page.locator("[data-report-number]")).toBeVisible();
  await dialog(page).getByRole("button", { name: "Zamknij" }).last().click();
  await page.evaluate(() => document.querySelector<HTMLDialogElement>("#native")!.close());
  await launcher(page).click();
  await expect(dialog(page).getByRole("button", { name: "Wskaż miejsce" })).toBeVisible();
});

test("Escape closes the form also while the button says it is sending", async ({ page }) => {
  await open(page, "situation=slow");
  await message(page).fill(TEXT);
  await send(page).focus();
  await page.keyboard.press("Enter");
  await expect(send(page)).toHaveAttribute("aria-disabled", "true");
  await expect(send(page)).toBeFocused();
  // Pressing it again does nothing.
  await page.keyboard.press("Enter");
  await page.keyboard.press("Space");
  await send(page).click({ force: true });
  await expect(send(page)).toHaveText("Wysyłam");
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toBeHidden({ timeout: 2_000 });
  await expect(launcher(page)).toBeFocused();
  // The text is still there, and only one report was on its way.
  await launcher(page).click();
  await expect(message(page)).toHaveValue(TEXT);
  expect(
    await page.evaluate(
      () => window.playground.mock.requests.filter(({ method }) => method === "POST").length,
    ),
  ).toBe(1);
});

test.describe("after closing, focus goes back to", () => {
  const own = (page: Page) => page.getByRole("button", { name: "Zadaj pytanie" });

  test("the page's own button, however the form is closed", async ({ page }) => {
    await visit(page);
    await own(page).click();
    await expect(message(page)).toBeFocused();
    // Opening it again from the form itself, for example with a shortcut, changes nothing.
    await page.evaluate(() => {
      addEventListener("keydown", ({ key }) => {
        if (key === "F2") window.playground.open!();
      });
    });
    await page.keyboard.press("F2");
    await page.keyboard.press("Escape");
    await expect(message(page)).toBeHidden();
    await expect(own(page)).toBeFocused();
    await page.keyboard.press("Enter");
    await dialog(page).getByRole("button", { name: "Zamknij" }).first().click();
    await expect(message(page)).toBeHidden();
    await expect(own(page)).toBeFocused();
    // Then from the widget's button, so it is not remembered for too long.
    await launcher(page).click();
    await expect(message(page)).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(launcher(page)).toBeFocused();
  });

  test("the button of a menu whose item is gone", async ({ page }) => {
    await visit(page);
    await page.evaluate(() => {
      const [more, item] = ["more", "item"].map((id) => {
        const button = document.body.appendChild(document.createElement("button"));
        button.id = button.textContent = id;
        return button;
      }) as [HTMLButtonElement, HTMLButtonElement];
      item.onclick = () => {
        window.playground.open!();
        item.remove();
        more.focus();
      };
      // Opened later, when no event says from where.
      more.onclick = () => setTimeout(() => window.playground.open!(), 20);
    });
    await page.locator("#item").click();
    await expect(message(page)).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(page.locator("#more")).toBeFocused();

    await page.locator("#more").press("Enter");
    await expect(message(page)).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(page.locator("#more")).toBeFocused();
  });

  test("the page's button, also after the form could not be loaded at first", async ({ page }) => {
    await page.route(FORM_FILE, (route) => route.abort());
    await visit(page);
    await own(page).click();
    const alert = page.locator(".sfb-fail");
    await expect(alert).toBeVisible();
    await page.unroute(FORM_FILE);
    await alert.getByRole("button").first().click();
    await expect(message(page)).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(own(page)).toBeFocused();
  });
});

test("the button can be moved, and the page can see whether it is there", async ({ page }) => {
  await visit(page);
  const before = (await launcher(page).boundingBox())!;
  const room = page.locator("#room");
  await page.evaluate(() => {
    const style = document.head.appendChild(document.createElement("style"));
    style.textContent = `:root { --solvro-feedback-offset-x: 12px; --solvro-feedback-offset-y: 70px }
      #room { height: 0 }
      :root:has(solvro-feedback[data-button="shown"]) #room { height: 68px }`;
    document.body.appendChild(document.createElement("div")).id = "room";
  });
  const after = (await launcher(page).boundingBox())!;
  expect(before.x - after.x).toBeCloseTo(12, 0);
  expect(before.y - after.y).toBeCloseTo(70, 0);
  // The sizes the guide tells about.
  expect(after.height).toBe(page.viewportSize()!.width < 640 ? 52 : 48);
  await expect(room).toHaveCSS("height", "68px");

  await launcher(page).click();
  await expect(message(page)).toBeFocused();
  await expect(room).toHaveCSS("height", "0px");
  await page.keyboard.press("Escape");
  await expect(room).toHaveCSS("height", "68px");
  // The form was used before, and the setting still counts at once.
  await page.evaluate(() => window.playground.setOptions({ button: false }));
  await expect(launcher(page)).toBeHidden();
  await expect(room).toHaveCSS("height", "0px");
  await page.evaluate(() => window.playground.setOptions({ button: { side: "left" } }));
  await expect(launcher(page)).toBeVisible();
  await expect(room).toHaveCSS("height", "68px");
  expect((await launcher(page).boundingBox())!.x).toBeCloseTo(28, 0);
});
