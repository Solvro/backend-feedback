import assert from "node:assert/strict";
import { test } from "node:test";
import {
  browserFamily,
  clean,
  cleanValues,
  collectDetails,
  fit,
  isSecretName,
  MAX_BYTES,
  placeOf,
  REMOVED,
  systemFamily,
  type DetailsEnvironment,
} from "../src/details.ts";
import { MAX_ERRORS, recordErrors, type RecorderEnvironment } from "../src/recorder.ts";

const page: DetailsEnvironment = {
  agent: "Mozilla/5.0 (X11; Linux x86_64; rv:128.0) Gecko/20100101 Firefox/128.0",
  language: "pl-PL",
  online: true,
  width: 390.4,
  height: 844,
  density: 2.625,
};
const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length;

function environment() {
  const printed: unknown[][] = [];
  const target = new EventTarget();
  const fake: RecorderEnvironment = {
    console: { error: (...values: unknown[]) => void printed.push(values) },
    target,
  };
  return { fake, printed, target };
}
const event = (name: string, more: object) => Object.assign(new Event(name), more);

test("nothing is collected unless the host turned it on", () => {
  assert.equal(collectDetails(undefined, undefined, page), undefined);
  assert.equal(collectDetails(false, undefined, page), undefined);
});

test("the agreed details, and nothing else", () => {
  assert.deepEqual(collectDetails({ values: () => ({ quiz: 7 }) }, undefined, page), {
    browser: "Firefox 128",
    system: "Linux",
    language: "pl-PL",
    window: { width: 390, height: 844 },
    pixel_density: 2.63,
    online: true,
    errors: [],
    values: { quiz: 7 },
  });
});

test("browser and system families", () => {
  const cases: [string, string, string][] = [
    [
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Mobile/15E148 Safari/604.1",
      "Safari 18",
      "iOS 18",
    ],
    [
      "Mozilla/5.0 (Linux; Android 14; SM-S911B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/27.0 Chrome/125.0.0.0 Mobile Safari/537.36",
      "Samsung Internet 27",
      "Android 14",
    ],
    [
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36 Edg/140.0.0.0",
      "Edge 140",
      "Windows",
    ],
    [
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36",
      "Chrome 140",
      "macOS",
    ],
  ];
  for (const [agent, browser, system] of cases) {
    assert.equal(browserFamily(agent), browser);
    assert.equal(systemFamily(agent), system);
  }
  assert.equal(browserFamily("curl/8"), undefined);
});

test("secrets are removed wherever they are", () => {
  const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N";
  const cases: [string, string][] = [
    ["GET https://a.example/x?code=abc#t failed", `GET https://a.example/x${REMOVED} failed`],
    ["GET /api/me?token=abc 401", `GET /api/me${REMOVED} 401`],
    ["https://ada:pass@a.example/x", `https://${REMOVED}@a.example/x`],
    ["No user ada@uczelnia.example", `No user ${REMOVED}`],
    ["password=hunter2, retry", `password=${REMOVED}, retry`],
    ['{"accessToken":"abc","id":7}', `{"accessToken":${REMOVED},"id":7}`],
    ['{"api_key": "abc def"}', `{"api_key": ${REMOVED}}`],
    ["Authorization: Bearer abc.def", `Authorization: ${REMOVED}`],
    ["sent bearer xyz123", `sent bearer ${REMOVED}`],
    [`got ${jwt}!`, `got ${REMOVED}!`],
    [`hash ${"a1".repeat(16)}`, `hash ${REMOVED}`],
  ];
  for (const [text, expected] of cases) {
    const cleaned = clean(text);
    for (const secret of ["abc", "hunter2", "ada", "xyz123", "eyJ", "a1a1"])
      if (text.includes(secret) && !expected.includes(secret))
        assert.ok(!cleaned.includes(secret), `${secret} stayed in: ${cleaned}`);
  }
  assert.equal(clean(cases[0]![0]), cases[0]![1]);
  assert.equal(clean(cases[1]![0]), cases[1]![1]);
  assert.equal(clean(cases[3]![0]), cases[3]![1]);
  assert.equal(clean(cases[4]![0]), cases[4]![1]);
});

test("no way of writing a password down gets through", () => {
  const body = { email: "ada@uczelnia.example", password: "hunter2", id: 7 };
  const quoted = JSON.stringify(body);
  const texts = [
    // The error of a failed request holds what was sent, as text inside text.
    JSON.stringify({ config: { data: quoted } }),
    JSON.stringify({ error: JSON.stringify({ config: { data: quoted } }) }),
    `Failed: ${JSON.stringify({ config: { data: quoted, headers: { Authorization: "Bearer hunter2" } } })}`,
    JSON.stringify({ config: { data: quoted } }).slice(0, 62),
    "{'password': 'hunter2'}",
    "{password:`hunter2`}",
    '{"password":"a\\"hunter2"}',
    '{"password" : [ "x", "hunter2" ]}',
    '{"credentials":{"login":"ada","p":"hunter2"}}',
    '[["login","ada"],["password","hunter2"]]',
    '[{"name":"password","value":"hunter2"}]',
    JSON.stringify(JSON.stringify([{ name: "password", value: "hunter2" }])),
    "login=ada&password=hunter2&remember=1",
    "password is hunter2",
    "hasło to hunter2",
    "hasło: moje hunter2",
    "<password>hunter2</password>",
    "newPassword=hunter2",
    "Cookie: a=1; b=hunter2",
    "Set-Cookie: csrftoken=hunter2",
    "/app;jsessionid=hunter2",
    "otp=hunter2 pin: hunter2",
  ];
  for (const text of texts) assert.doesNotMatch(clean(text), /hunter2/, text);
  // What is not secret helps to find the fault.
  assert.match(clean(texts[0]!), /config.*data.*id.*7/);
});

test("one-time codes are removed, codes of errors stay", () => {
  for (const text of [
    "code=918273",
    "login=ada&code=918273&state=1",
    '{"code":"918273","remember":true}',
    JSON.stringify({ config: { data: JSON.stringify({ code: "918273" }) } }),
    '{"code": 918273}',
    '[{"name":"code","value":"918273"}]',
    '{"code":["9","1","8","2","7","3"]}',
    "smsCode: 918273",
    "verification_code => '918-273'",
    "kod: 918273",
    "code=4/0AbCdEf91827345",
  ]) {
    const cleaned = clean(text);
    assert.match(cleaned, /usunięto/, text);
    assert.doesNotMatch(cleaned, /918|91827|"9"/, text);
  }
  assert.equal(clean("a=1&code=918273&b=2"), `a=1&code=${REMOVED}&b=2`);
  for (const text of [
    "code: 404",
    '{"code":-32600,"message":"Invalid Request"}',
    "code=ERR_BAD_REQUEST",
    '{"statusCode":500,"error_code":"quiz_missing"}',
    "exit code: 1",
    "FirebaseError: code: 'auth/popup-closed'",
  ])
    assert.equal(clean(text), text);
  assert.deepEqual(cleanValues({ code: 918273, smsCode: "918273", quizCode: "INZ1", kod: "404" }), {
    code: REMOVED,
    smsCode: REMOVED,
    quizCode: "INZ1",
    kod: "404",
  });
});

test("addresses lose their query, however they are written", () => {
  for (const text of [
    "login?code=abc123 failed",
    "api/login?code=abc123",
    "../login?code=abc123",
    "app.example/cb?code=abc123#state=abc123",
    "?code=abc123",
    "#access_token=abc123",
    "login?abc123",
    '{"url":"login?code=abc123","status":401}',
    JSON.stringify(JSON.stringify({ url: "login?code=abc123", status: 401 })),
  ]) {
    assert.doesNotMatch(clean(text), /abc123/, text);
    if (text.includes("401")) assert.match(clean(text), /login.*401/);
  }
  assert.doesNotMatch(clean("https://a.example/u/jan%40uczelnia.example/quiz"), /jan/);
  assert.doesNotMatch(clean("https://a.example/reset/3f9ac2d1b7e84c55 404"), /3f9ac2/);
  assert.doesNotMatch(clean("invalid token abcdef266123"), /abcdef/);
});

test("cleaning a long hostile text takes no time", () => {
  for (const piece of ["password", "a-", '\\"', "eyJ.", "x@", "?a", "1a", "code=", "code:-"]) {
    const start = performance.now();
    clean(piece.repeat(2000 / piece.length));
    assert.ok(performance.now() - start < 100, piece);
  }
});

test("harmless text stays as it was", () => {
  for (const text of [
    "TypeError: x is undefined",
    "Quiz 3f2a1c9e-1b2c-4d5e-8f90-266123789abc not found",
    'Each child in a list should have a unique "key" prop.',
    "Loading /static/js/main.js failed",
    "Is this right? Yes",
    "Unexpected token < in JSON at position 0",
    "Cannot read properties of undefined (reading 'token')",
    "Request failed with status code 404",
    '{"code":"ERR_NETWORK","status":500}',
    "Failed to load chunk index-BdZ3k9Xw.js",
  ])
    assert.equal(clean(text), text);
});

test("names that hide a secret", () => {
  for (const name of ["token", "accessToken", "API_KEY", "x-session-id", "userPassword", "csrf"])
    assert.ok(isSecretName(name), name);
  for (const name of ["quizId", "monkey", "keyboard", "questions", "author"])
    assert.ok(!isSecretName(name), name);
});

test("the host's values are flat, short and at most 20", () => {
  const values = cleanValues({
    quiz: "Analiza",
    done: true,
    count: 3,
    nested: { a: 1 },
    list: [1],
    nothing: null,
    odd: Number.NaN,
    sessionToken: "abc",
    pin_key: 1234,
    long: "x ".repeat(250),
    mail: "ada@uczelnia.example",
  });
  assert.deepEqual(Object.keys(values), [
    "quiz",
    "done",
    "count",
    "sessionToken",
    "pin_key",
    "long",
    "mail",
  ]);
  assert.equal(values.sessionToken, REMOVED);
  assert.equal(values.pin_key, REMOVED);
  assert.equal(values.mail, REMOVED);
  assert.equal(String(values.long).length, 200);
  const many = Object.fromEntries(Array.from({ length: 30 }, (_, index) => [`v${index}`, index]));
  assert.equal(Object.keys(cleanValues(many)).length, 20);
});

test("a failing host function is said, and never stops the report", () => {
  const details = collectDetails(
    {
      values: () => {
        throw Error("no state");
      },
    },
    undefined,
    page,
  );
  assert.equal(details?.values_missing, true);
  assert.equal("values" in (details ?? {}), false);
});

test("errors are remembered and still logged exactly as before", () => {
  const { fake, printed, target } = environment();
  const recorder = recordErrors(fake);
  const failure = new TypeError("x is undefined");
  fake.console.error("Load failed", { id: 7 }, failure);
  target.dispatchEvent(event("error", { message: "Script error.", error: new RangeError("far") }));
  target.dispatchEvent(event("error", {}));
  target.dispatchEvent(event("unhandledrejection", { reason: "timeout" }));
  assert.deepEqual(printed, [["Load failed", { id: 7 }, failure]]);
  const details = collectDetails(true, recorder, page);
  assert.deepEqual(
    details?.errors?.map(({ message }) => message),
    ['Load failed {"id":7} TypeError: x is undefined', "RangeError: far", "timeout"],
  );
  assert.match(details?.errors?.[0]?.place ?? "", /^details\.test\.ts:\d+:\d+$/);
});

test("odd values never break the page's logging", () => {
  const { fake, printed } = environment();
  const recorder = recordErrors(fake);
  const circular: Record<string, unknown> = {};
  circular.self = circular;
  const hostile = {
    toJSON() {
      throw Error("no");
    },
  };
  fake.console.error(circular, hostile, Symbol("s"));
  assert.equal(printed.length, 1);
  assert.equal(recorder.errors.length, 1);
});

test("only the last errors are kept, and removing leaves the console as it was", () => {
  const { fake, printed, target } = environment();
  const original = fake.console.error;
  const recorder = recordErrors(fake);
  for (let index = 0; index < MAX_ERRORS + 5; index++) fake.console.error(`e${index}`);
  assert.equal(recorder.errors.length, MAX_ERRORS);
  assert.equal(recorder.errors[0]?.message, "e5");
  assert.equal(collectDetails(true, recorder, page)?.errors_dropped, 5);
  recorder.destroy();
  assert.equal(fake.console.error, original);
  target.dispatchEvent(event("unhandledrejection", { reason: "late" }));
  assert.equal(recorder.errors.length, 0);

  // Another tool wrapped the console after us: its chain keeps working.
  const second = recordErrors(fake);
  const ours = fake.console.error;
  const theirs = (...values: unknown[]) => ours(...values);
  fake.console.error = theirs;
  second.destroy();
  assert.equal(fake.console.error, theirs);
  fake.console.error("after");
  assert.equal(printed.at(-1)?.[0], "after");
  assert.equal(second.errors.length, 0);
});

test("everything fits 16 KB; the oldest errors go first and the data says so", () => {
  const errors = Array.from({ length: 20 }, (_, index) => ({
    time: "2026-12-24T10:00:00.000Z",
    message: `${index} ${"ż".repeat(900)}`,
  }));
  const details = fit({ browser: "Firefox 128", errors });
  assert.ok(bytes(details) <= MAX_BYTES);
  assert.equal(details.errors_dropped, 20 - details.errors!.length);
  assert.match(details.errors!.at(-1)!.message, /^19 /);
  assert.equal(details.browser, "Firefox 128");
});

test("the place in the code is a file name, never a path", () => {
  assert.equal(
    placeOf("Error: x\n    at run (https://a.example/u/ada/_next/quiz.js?v=secret:120:8)"),
    "quiz.js:120:8",
  );
  assert.equal(placeOf("run@https://a.example/app/quiz.js:12:3"), "quiz.js:12:3");
  assert.equal(
    placeOf("run@https://a.example/_next/7023-4e6c8b1d2f3a5b6c.js:1:3"),
    "7023-4e6c8b1d2f3a5b6c.js:1:3",
  );
  assert.equal(placeOf("Error: something at 12:30"), undefined);
  assert.equal(placeOf(undefined), undefined);
});
