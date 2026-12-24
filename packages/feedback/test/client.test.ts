import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import {
  cleanRelease,
  DEFAULT_CONFIG,
  OtherTextKept,
  pageAddress,
  pauseBefore,
  readConfig,
  readPreview,
  sendPatiently,
  sendReport,
} from "../src/client.ts";
import { FeedbackError } from "../src/errors.ts";
import { createMock, type Situation } from "../src/mock.ts";
import type { FeedbackOptions, Report } from "../src/types.ts";

const KEY = "k".repeat(43);
const report = (changes: Partial<Report> = {}): Report => ({
  id: crypto.randomUUID(),
  correction_key: KEY,
  kind: "bug",
  message: "Po wysłaniu quizu wynik pokazuje 0%.",
  language: "pl",
  page: { url: "https://testownik.example/quiz/3f2a" },
  ...changes,
});
const mock = (situation: Situation) => createMock(situation, { delay: 0 });
const codeOf = async (task: Promise<unknown>) => {
  try {
    await task;
  } catch (error) {
    assert.ok(error instanceof FeedbackError, String(error));
    return error.code;
  }
  return "sent";
};
const answering = (body: string, init?: ResponseInit): FeedbackOptions => ({
  service: "https://feedback.example/",
  app: "a",
  fetch: () => Promise.resolve(new Response(body, init)),
});

test("a report is stored once, however often it is sent", async () => {
  const service = mock("works");
  const same = report();
  const first = await sendReport(service.options, same, []);
  const second = await sendReport(service.options, same, []);
  assert.match(first.sent.number, /^SF-[2-9A-HJKMNP-Z]{10}$/);
  assert.deepEqual(second.sent, first.sent);
  assert.match(first.link ?? "", /^https:\/\/feedback\.invalid\/r#[\w-]{22,}$/);
  assert.equal(first.linkLost, false);
  assert.deepEqual([second.link, second.linkLost], [undefined, true]);
  assert.equal(service.reports.length, 1);
});

test("another text under a used id is not stored, so it is never called sent", async () => {
  const service = mock("works");
  const same = report();
  await sendReport(service.options, same, []);
  await assert.rejects(
    sendReport(service.options, { ...same, message: "Inny tekst" }, []),
    OtherTextKept,
  );
  assert.deepEqual(
    service.reports.map(({ report: { message } }) => message),
    [same.message],
  );
});

test("a corrected report takes the place of its earlier versions", async () => {
  const service = mock("works");
  const send = (changes: Partial<Report>) => sendReport(service.options, report(changes), []);
  const messages = () => service.reports.map(({ report: { message } }) => message);
  const [a, b, c] = [1, 2, 3].map(() => crypto.randomUUID());
  await send({ id: a, message: "A" });
  assert.equal((await send({ id: b, message: "B", replaces: [a!] })).earlier, undefined);
  assert.deepEqual(messages(), ["B"]);
  const last = await send({ id: c, message: "C", replaces: [b!, a!] });
  assert.deepEqual(messages(), ["C"]);
  const late = await send({ id: a, message: "A" });
  assert.deepEqual([late.sent.number, late.link], [last.sent.number, undefined]);
  assert.deepEqual(messages(), ["C"], "an earlier version that comes late is not stored");
});

test("only the key of the first version can replace it", async () => {
  const service = mock("works");
  const first = report();
  await sendReport(service.options, first, []);
  const other = report({ replaces: [first.id], correction_key: "o".repeat(43) });
  await sendReport(service.options, other, []);
  assert.equal(service.reports.length, 2);
});

test("an earlier version that stays is told, with its private link if there is one", async () => {
  const earlier = async (more: object) => {
    const answer = { number: "SF-7K3QM2XA9D", state: "received", ...more };
    return (await sendReport(answering(JSON.stringify(answer)), report(), [])).earlier;
  };
  const receipt = "e".repeat(43);
  assert.equal(await earlier({}), undefined);
  assert.equal(await earlier({ replaced: true }), undefined);
  assert.deepEqual(await earlier({ replaced: false, earlier_receipt: receipt }), {
    link: `https://feedback.example/r#${receipt}`,
  });
  assert.deepEqual(await earlier({ replaced: false, earlier_receipt: null }), { link: undefined });
  assert.deepEqual(await earlier({ replaced: false }), { link: undefined });
});

test("a filled hidden field looks like success and stores nothing", async () => {
  const service = mock("works");
  const answer = await sendReport(service.options, report({ trap: "https://spam.example" }), []);
  assert.match(answer.sent.number, /^SF-/);
  assert.ok(answer.link, "a missing link would give the field away");
  assert.equal(service.reports.length, 0);
});

test("the mock refuses what the service refuses", async () => {
  const { options } = mock("works");
  const junk = { part: "p1", blob: new Blob(["not a picture"], { type: "image/png" }) };
  const pictures = [{ part: "p1", origin: "file" as const, hidden: 0 }];
  assert.equal(await codeOf(sendReport(options, report({ message: "  " }), [])), "message_empty");
  assert.equal(
    await codeOf(sendReport(options, report({ message: "ą".repeat(10_001) }), [])),
    "message_too_long",
  );
  assert.equal(await codeOf(sendReport(options, report({ id: "1" }), [])), "invalid_request");
  assert.equal(await codeOf(sendReport(options, report({ pictures }), [junk])), "picture_invalid");
  assert.equal(await codeOf(sendReport(options, report({ pictures }), [])), "invalid_request");
});

test("answers that are not from the service", async () => {
  const html = "<!doctype html><title>Login</title>";
  const send = (options: FeedbackOptions) => codeOf(sendReport(options, report(), []));
  assert.equal(await send(answering(html, { status: 200 })), "unexpected_answer");
  assert.equal(await send(answering(html, { status: 404 })), "unexpected_answer");
  assert.equal(await send(answering(html, { status: 500 })), "unexpected_answer");
  for (const status of [502, 503, 504])
    assert.equal(await send(answering(html, { status })), "busy");
  assert.equal(await send(answering("{}", { status: 201 })), "unexpected_answer");
  assert.equal(await send(answering("null", { status: 201 })), "unexpected_answer");
});

test("no connection, no answer and a stopped request are told apart", async () => {
  assert.equal(await codeOf(sendReport(mock("offline").options, report(), [])), "offline");
  assert.equal(await codeOf(sendReport(mock("unreachable").options, report(), [])), "unreachable");
  assert.equal(await codeOf(sendReport(mock("timed_out").options, report(), [])), "timed_out");
  const controller = new AbortController();
  const sending = sendReport(mock("slow").options, report(), [], controller.signal);
  controller.abort(new Error("stopped"));
  await assert.rejects(sending, /stopped/);
});

test("a refusal carries what the person needs to know", async () => {
  const service = mock("rate_limited");
  await assert.rejects(sendReport(service.options, report(), []), {
    code: "rate_limited",
    status: 429,
    retryAfter: 600,
  });
});

test("the settings of the application, also incomplete ones", async () => {
  assert.equal((await readConfig(mock("preview_reviewed").options)).preview?.number, 12);
  const odd = JSON.stringify({ kinds: ["praise", "idea"], limits: { pictures: 2 } });
  const config = await readConfig(answering(odd));
  assert.deepEqual(config.kinds, ["idea"]);
  assert.equal(config.limits.pictures, 2);
  assert.equal(config.limits.message_length, DEFAULT_CONFIG.limits.message_length);
  const nothing = await readConfig(answering(JSON.stringify({ kinds: ["praise"] })));
  assert.deepEqual(nothing.kinds, DEFAULT_CONFIG.kinds);
});

test("an address that is not a web address never becomes a link", async () => {
  const bad = JSON.stringify({ number: 1, title: "x", url: "javascript:alert(1)", open: true });
  assert.equal(await codeOf(readPreview(answering(bad))), "unexpected_answer");
});

test("requests carry no cookies and no referring page", async () => {
  let seen: RequestInit | undefined;
  await readConfig({
    service: "https://feedback.example",
    app: "a b",
    fetch: (url, init) => {
      assert.equal(url, "https://feedback.example/api/v1/apps/a%20b/config");
      seen = init;
      return Promise.resolve(new Response("{}"));
    },
  });
  assert.equal(seen?.credentials, "omit");
  assert.equal(seen?.referrerPolicy, "no-referrer");
});

test("addresses lose everything that can be a secret", () => {
  assert.equal(
    pageAddress("https://ada:pass@app.example/quiz/3?code=abc#token=1"),
    "https://app.example/quiz/3",
  );
  assert.equal(
    pageAddress("https://app.example/quiz;jsessionid=A1B2C3/3;v=2"),
    "https://app.example/quiz/3",
  );
});

test("a release the service would drop is not sent", () => {
  assert.equal(cleanRelease("2026.12.1+build_7"), "2026.12.1+build_7");
  assert.equal(cleanRelease("v 1"), undefined);
  assert.equal(cleanRelease("1".repeat(65)), undefined);
  assert.equal(cleanRelease(undefined), undefined);
});

test("only a well-formed secret becomes a link", async () => {
  const link = async (receipt: unknown) =>
    (
      await sendReport(
        answering(JSON.stringify({ number: "SF-7K3QM2XA9D", state: "publishing", receipt })),
        report(),
        [],
      )
    ).link;
  assert.equal(await link("a".repeat(43)), `https://feedback.example/r#${"a".repeat(43)}`);
  for (const wrong of [null, undefined, 7, "", "short", `${"a".repeat(30)}" onclick="`])
    assert.equal(await link(wrong), undefined);
});

test("the mock publishes directly only what the service would", async () => {
  const state = async (situation: Situation, message: string) =>
    (await sendReport(mock(situation).options, report({ message }), [])).sent.state;
  assert.equal(await state("preview_direct", "Wynik jest zły."), "publishing");
  assert.equal(await state("preview_direct", "Mój numer to 266123."), "received");
  assert.equal(await state("preview_reviewed", "Wynik jest zły."), "received");
});

test("pauses grow, differ by chance and respect what the service asks for", () => {
  for (const [turn, low, high] of [
    [0, 500, 1000],
    [1, 1000, 2000],
    [3, 4000, 8000],
    [9, 8000, 16_000],
  ] as const) {
    const pauses = Array.from({ length: 50 }, () => pauseBefore(turn));
    assert.ok(Math.min(...pauses) >= low && Math.max(...pauses) <= high, `turn ${turn}`);
    assert.ok(new Set(pauses).size > 40);
    assert.ok(pauseBefore(turn, 10) >= 10_000 + low);
  }
});

/** Send with a clock that jumps from one pause to the next. */
async function patiently(context: TestContext, options: FeedbackOptions, heard: boolean) {
  context.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const controller = new AbortController();
  let done = false;
  const same = report();
  const sending = codeOf(sendPatiently(options, same, [], heard, controller.signal)).finally(
    () => (done = true),
  );
  let seconds = 0;
  while (!done) {
    await new Promise((resolve) => setImmediate(resolve));
    if (done) break;
    context.mock.timers.tick(500);
    seconds += 0.5;
  }
  return { code: await sending, seconds, same };
}

test("a busy service and a cut connection: the same report again until it is there", async (context) => {
  const service = mock("busy_at_first");
  const { code, same } = await patiently(context, service.options, true);
  assert.equal(code, "sent");
  const bodies = service.requests.map(({ body }) => body);
  assert.deepEqual(bodies, Array(3).fill(JSON.stringify(same)));
  assert.equal(service.reports.length, 1);
});

test("it gives up after two minutes, and sooner when nothing was ever heard", async (context) => {
  await context.test("busy", async (inner) => {
    const { code, seconds } = await patiently(inner, mock("busy").options, false);
    assert.equal(code, "busy");
    assert.ok(seconds > 80 && seconds <= 121, String(seconds));
  });
  await context.test("cut off", async (inner) => {
    const { code, seconds } = await patiently(inner, mock("unreachable").options, true);
    assert.equal(code, "unreachable");
    assert.ok(seconds > 80 && seconds <= 121, String(seconds));
  });
  await context.test("blocked", async (inner) => {
    const { code, seconds } = await patiently(inner, mock("unreachable").options, false);
    assert.equal(code, "unreachable");
    assert.ok(seconds > 8 && seconds <= 21, String(seconds));
  });
});

test("other refusals are not repeated, and a stop ends the pause", async (context) => {
  for (const situation of ["rate_limited", "server_error", "timed_out", "offline"] as const) {
    const service = mock(situation);
    const { signal } = new AbortController();
    assert.equal(
      await codeOf(sendPatiently(service.options, report(), [], true, signal)),
      situation,
    );
    assert.equal(service.requests.length, 1);
  }
  context.mock.timers.enable({ apis: ["setTimeout"] });
  const controller = new AbortController();
  const service = createMock("busy", { delay: 0 });
  const sending = sendPatiently(service.options, report(), [], true, controller.signal);
  for (let turn = 0; turn < 3; turn++) {
    await new Promise((resolve) => setImmediate(resolve));
    context.mock.timers.tick(0);
  }
  controller.abort(new Error("stopped"));
  await assert.rejects(sending, /stopped/);
  assert.equal(service.requests.length, 1);
});
