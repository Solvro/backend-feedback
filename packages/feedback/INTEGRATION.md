# Adding feedback to an application

`@solvro/feedback` puts a button on the page. People describe a bug, an idea or a question, add a picture if they want, and send it to the Solvro Feedback service.

You need two things from whoever runs the service: its **address** and your application's **public key**. The addresses of your website must be on the application's list there, also `http://localhost:…` if you want to send from development.

It is not in a registry yet: [README.md](./README.md) says how to build and install it until then.

## React and Next.js

Put the provider once, around the whole application. About 5 kB then load with the page, and the form when somebody wants it. To keep even that out of the first download, see [Loading it later](#loading-it-later).

```tsx
"use client";

import { FeedbackProvider } from "@solvro/feedback/react";
import { routeTemplate } from "@solvro/feedback/route";
import { useSession } from "@/lib/session";
import { useParams, usePathname } from "next/navigation";
import type { ReactNode } from "react";

export function Feedback({ children }: { children: ReactNode }) {
  const { user, loading } = useSession();
  return (
    <FeedbackProvider
      service="https://feedback.example.com"
      app={process.env.NEXT_PUBLIC_FEEDBACK_APP ?? ""}
      release={process.env.NEXT_PUBLIC_RELEASE}
      person={loading ? undefined : user}
      route={routeTemplate(usePathname(), useParams())}
      details
    >
      {children}
    </FeedbackProvider>
  );
}
```

Open the form from your own button, and clear its data when someone signs out:

```tsx
import { useFeedback } from "@solvro/feedback/react";
import { signOut } from "@/lib/session";

export function Menu() {
  const feedback = useFeedback();
  return (
    <>
      <button onClick={() => feedback.open({ kind: "question" })}>Zadaj pytanie</button>
      <button
        onClick={async () => {
          feedback.clear();
          await signOut();
        }}
      >
        Wyloguj
      </button>
    </>
  );
}
```

`useFeedback` gives `open`, `close` and `clear`. They do nothing until the provider has started the widget, right after the first render, and nothing on a server: do not open the form from an effect of the first render. Without a provider above it `useFeedback` throws an error, so that a forgotten provider is noticed.

When the form closes, focus goes back to the button that opened it.

### Turning it off

With an empty `app` no widget is started: no button, no requests, and `open()` does nothing. So in the example above it is enough to leave `NEXT_PUBLIC_FEEDBACK_APP` out, for example in tests. Hide your own buttons by the same condition.

You can also leave the provider out, but then also everything that calls `useFeedback`:

```tsx
import { FeedbackProvider } from "@solvro/feedback/react";
import type { ReactNode } from "react";

const app = process.env.NEXT_PUBLIC_FEEDBACK_APP;

export function MaybeFeedback({ children }: { children: ReactNode }) {
  if (!app) return children;
  return (
    <FeedbackProvider service="https://feedback.example.com" app={app}>
      {children}
    </FeedbackProvider>
  );
}
```

### Loading it later

This component stands beside your application, not around it. The widget comes in a request of its own after the page is ready. When that fails, for example without a network or because of a blocker, there is no button and your application goes on. It does not need the provider or `useFeedback`.

```tsx
"use client";

import type { Feedback, FeedbackKind } from "@solvro/feedback";
import { routeTemplate } from "@solvro/feedback/route";
import { useSession } from "@/lib/session";
import { useParams, usePathname } from "next/navigation";
import { useEffect, useRef } from "react";

const app = process.env.NEXT_PUBLIC_FEEDBACK_APP;
let widget: Feedback | undefined;

/** For your own buttons. `false`: the widget is not there, so offer another way. */
export function openFeedback(kind?: FeedbackKind): boolean {
  widget?.open({ kind });
  return Boolean(widget);
}

/** Call it when the person signs out. */
export function clearFeedback() {
  widget?.clear();
}

/** Put it once, beside your application and not around it. */
export function FeedbackLater() {
  const { user, loading } = useSession();
  const person = loading ? undefined : user;
  const route = routeTemplate(usePathname(), useParams());
  const latest = useRef({ person, route });

  useEffect(() => {
    latest.current = { person, route };
    widget?.update(latest.current);
  }, [person, route]);

  useEffect(() => {
    if (!app) return;
    let left = false;
    import("@solvro/feedback")
      .then(({ startFeedback }) => {
        if (left) return;
        widget = startFeedback({
          service: "https://feedback.example.com",
          app,
          release: process.env.NEXT_PUBLIC_RELEASE,
          ...latest.current,
        });
      })
      // Without a network or with a blocked file there is no button, and that is all.
      .catch((error: unknown) => console.warn("Feedback did not load", error));
    return () => {
      left = true;
      widget?.destroy();
      widget = undefined;
    };
  }, []);

  return null;
}
```

Put it at the end of your layout, and use `openFeedback` from your own buttons:

```tsx
import { openFeedback } from "@/components/feedback-later";

export function Help() {
  return (
    <button onClick={() => openFeedback("question") || location.assign("mailto:kn@example.com")}>
      Zadaj pytanie
    </button>
  );
}
```

## Without React

React and React DOM still have to be installed: the form is built with them, and loaded only when somebody opens it.

```ts
import { startFeedback } from "@solvro/feedback";

const feedback = startFeedback({
  service: "https://feedback.example.com",
  app: "your-public-key",
  language: "pl",
  person: null,
  onSent: ({ number }) => console.info("Report", number),
  onError: ({ code }) => console.warn("Feedback failed", code),
});

feedback.update({ person: { id: "42", name: "Ada Kowalska", email: "ada@example.com" } });
feedback.open({ kind: "idea" });
feedback.clear();
feedback.destroy();
```

## With a script tag

Host the files from `dist/script` together, in one folder. React is included.

```html
<script
  type="module"
  src="/feedback/solvro-feedback.js"
  data-service="https://feedback.example.com"
  data-app="your-public-key"
  data-language="pl"
></script>
```

Tell the widget who is signed in, and say so again after every change, also with `null` after a sign-out:

```html
<script type="module">
  const tell = () => window.SolvroFeedback.setPerson({ id: "42", name: "Ada Kowalska" });
  if (window.SolvroFeedback) tell();
  else addEventListener("solvro-feedback", tell, { once: true });
</script>
```

Without it the widget cannot know that somebody signed out. Whoever uses the same tab next then sees a text that was not sent, and the person's name is not covered in pictures of the page.

Other attributes: `data-release`, `data-theme`, `data-route`, `data-side`, `data-label` and `data-details`. For everything else use `window.SolvroFeedback`, ready after the `solvro-feedback` event on `window`: `widget` is the started widget, `start` starts one, `routeTemplate` builds a template, `setPerson` changes the person of the started one.

## Settings

| Setting    | Meaning                                                                                                            |
| ---------- | ------------------------------------------------------------------------------------------------------------------ |
| `service`  | Address of the service                                                                                             |
| `app`      | Public key of the application. An empty one turns the widget off                                                   |
| `release`  | Version of your application. Letters, digits and `. _ + -`, up to 64; anything else is left out                    |
| `language` | `pl` (default) or `en`                                                                                             |
| `theme`    | `auto` (default), `light` or `dark`. `auto` follows a class or `data-theme` on `<html>`, then the system           |
| `person`   | The signed-in person. `undefined` while you do not know yet, `null` when nobody is signed in                       |
| `route`    | Template of the page, or a function that returns it                                                                |
| `details`  | `true` offers technical details; `{ values }` adds your own. Off by default                                        |
| `button`   | `{ label, side }`, or `false` for no button. See [The button](#the-button)                                         |
| `onSent`   | Called with the report's `number` and `state`: `received`, or `publishing` when it goes to GitHub directly         |
| `onError`  | Called with a `code`, never with what somebody wrote. `FeedbackErrorCode` lists them; a newer service may add some |

### The signed-in person

Name, email and ID leave the browser only when the person switches that on in the form. They are also covered in pictures of the page.

A draft belongs to one person. It is deleted when somebody signs out or another person signs in. It stays when somebody signs in who was not signed in before, because the form itself advises to sign in for an answer. Tell `undefined` and `null` apart: a change from a person to either of them counts as a sign-out.

A guest is nobody, so pass `null`, also when your application gives guests an ID. With a person the form offers to add their name and email, and a guest has none. A draft of a guest then stays when they sign in.

### Address and title of the page

They go along with every report, and the form shows them exactly as they are sent. The address never has a query, a fragment or a session in the path. Unless the person switches on that they want to say who they are, a `*` also replaces names and emails, and in the address every part that is a number or looks like an ID. Moderators still see which page it was from its template.

A name of somebody else, such as `/users/jan-nowak`, cannot be recognised. Prefer IDs in addresses.

### Page template

A real path can be a secret, so only templates such as `/quiz/[quizId]` may become public, and only those registered for your application. `routeTemplate` replaces every parameter with its name. When it is not sure, it returns `undefined`, and the page is simply not public.

List the templates of a Next.js application and paste them into its setup in the service:

```bash
npx solvro-feedback routes
```

### Technical details

With `details` the form offers a switch, off every time. The person can see exactly what would be sent: browser and system with their major versions, window size, language, connection and the last 20 errors. Addresses lose their query, and emails, passwords and tokens are removed.

```ts
import { startFeedback } from "@solvro/feedback";

startFeedback({
  service: "https://feedback.example.com",
  app: "your-public-key",
  details: {
    // Up to 20 numbers, yes/no values or short texts.
    values: () => ({ question: 7, offlineMode: false }),
  },
});
```

The service always sees the browser and system in the request itself. Say so in your privacy policy.

## What happens to a report

A moderator looks at every report first. The one exception is a preview of a pull request, when the application chose direct publishing in the service: a text without pictures, addresses and long numbers then becomes a comment there at once. The form says which of the two will happen, and changes its words as soon as a picture is attached.

When the service is busy or the connection breaks, one press of Send goes on trying for up to two minutes, with growing pauses. The person sees that it takes longer and can stop. `onError` is called only when the widget gives up. Without a network nothing is sent until the person presses Send again. The text and the pictures stay until the service has confirmed the report.

When an answer gets lost, sending again does not make a second report. If the person changed something in between, for example covered more of a picture, the changed report replaces the earlier version, and the service deletes that one. Only when a moderator has already handled the earlier version does it stay. The confirmation then says so and offers its private link too.

A window opened by your page, or a duplicate of a tab, begins with a copy of the draft. What is written there is a report of its own and does not replace the one from the first window. The widget needs `localStorage` or a secure connection to notice the copy; without both, a corrected copy can replace a report whose answer got lost.

The confirmation offers a private link that shows the report's state and withdraws it. It is shown once. When the connection breaks before it arrives, the confirmation has only the number and says why. Your application does not get it, because whoever has the link can withdraw the report. Withdrawing deletes the report from the service. On GitHub a comment is deleted, but an issue can only be emptied and closed, and the old text may stay in its edit history.

## Pictures of the page

A picture shows the visible part of the page. The person has to open and check it before sending. Covered without asking: values of all fields, email addresses, runs of 5 or more digits and the signed-in person's name, email and ID, also when the page splits them into several elements or lines. Single digits with spaces between them, such as grades or page numbers, stay visible.

A number spread over cells of a table or over boxes, one digit in each, cannot be told from grades and also stays visible. The same goes for a phone number or an ID in several cells with room between them. Put `data-feedback-hide` on the table or its row when it can hold one.

What the page hides is not in the picture. Where the widget cannot be sure that it can repeat the way something is hidden, it covers the place. Text that can hardly be told from what is behind it, such as an answer in the colour of the page, is covered too. This check looks at ordinary text and backgrounds. Text hidden by other means, such as a layer with `mix-blend-mode`, a clear colour with a shadow or an outline in an SVG, may be readable in the picture after raising its contrast: put `data-feedback-hide` on it.

- `data-feedback-hide` on an element covers all of it, also inside editors, and what style sheets put before and after it.
- `data-feedback-visible` shows a field or number you know is harmless. `data-feedback-hide` always wins. Passwords, emails and the person's own data stay covered.
- Embedded pages, videos, canvases and pictures from websites that do not allow reading are grey.

Covers all have the same width, so they do not show how long the value is. Lines break where they do on the page, though, and that can give a hint. Text whose lines the widget cannot put in the same places, such as columns, text from top to bottom or text inside CSS `zoom`, is covered as a whole. When that happens, the form says why.

**Names of other people cannot be recognised.** Put `data-feedback-hide` on places that show them.

A developer's name for an element, from `data-feedback-name` or `data-testid`, goes along when somebody points at it.

## The button

It sits in the lower right corner, or in the left one with `side: "left"`, 16 px from the edges and above everything else on the page. From 640 px of width it is 48 px high and shows its label: 152 × 48 with "Zgłoś uwagę". On narrower screens it is an icon of 52 × 52.

Move it away from the corner in your style sheet, also only on some pages or screens. The form does not move.

```css
@media (max-width: 639px) {
  :root {
    /* Above a bar at the bottom of the screen. */
    --solvro-feedback-offset-y: 56px;
    --solvro-feedback-offset-x: 0px;
  }
}
```

The other way round, the page can make room while the button is there. The widget's element has `data-button="shown"` or `"hidden"`: hidden while the form is open, with `button: false`, and there is no element at all before the widget has loaded.

```css
:root:has(solvro-feedback[data-button="shown"]) .notifications {
  bottom: 80px;
}
```

In a script: `document.querySelector("solvro-feedback")?.dataset.button === "shown"`.

## Look

Set these in your style sheet, separately for your dark theme if you have one. All are optional.

```css
:root {
  --solvro-feedback-font: "Montserrat", sans-serif;
  --solvro-feedback-accent: #2459c9;
  --solvro-feedback-on-accent: #fff;
  --solvro-feedback-surface: #fff;
  --solvro-feedback-raised: #f1f5fe;
  --solvro-feedback-text: #152959;
  --solvro-feedback-muted: #53618a;
  --solvro-feedback-line: #d5ddef;
  --solvro-feedback-edge: #7685ad;
  --solvro-feedback-danger: #b3261e;
  --solvro-feedback-spark: #408cff;
  --solvro-feedback-radius: 12px;
}
```

Without a font the form uses the one of your page's `body`. Keep the contrast:

| Colour                              | Against                | At least |
| ----------------------------------- | ---------------------- | -------- |
| `text`, `muted`, `danger`, `accent` | `surface` and `raised` | 4.5      |
| `on-accent`                         | `accent`               | 4.5      |
| `edge`, `spark`                     | `surface`              | 3        |

`accent` is in both rows, because it is the colour of links and small buttons too, not only what is behind `on-accent`. A light brand colour that is fine behind dark text can be too light for them.

## Content Security Policy

| Directive     | Needed for                                                 |
| ------------- | ---------------------------------------------------------- |
| `connect-src` | The service's address                                      |
| `img-src`     | `blob:` and `data:`, for pictures. Text works without them |

The widget also works with `require-trusted-types-for 'script'`.

## Working without the service

The mock follows the same contract. `SITUATIONS` lists what it can do: `works`, `slow`, `busy_at_first` (turned away, then cut off, then accepted), `offline`, `too_many_reports`, `refused`, `answer_lost` (stored, but the first answer does not arrive), `earlier_handled` (no answer arrives until you stop, change the text and send again, and then the first version stays), `preview_direct`, `preview_reviewed` and every error code.

```ts
import { startFeedback } from "@solvro/feedback";
import { createMock } from "@solvro/feedback/mock";

const mock = createMock("works");
startFeedback({ ...mock.options, person: null });

mock.become("rate_limited");
console.info(mock.reports.length);
```

After `become()` nothing else is needed, with four exceptions: `interface_failed`, `capture_failed`, `picture_unreadable` and `draft_not_saved` happen in the browser and not in the service, so the widget has to be told. Give it `mock.options` again, with `feedback.update(mock.options)` or by rendering the provider with `{...mock.options}`, and once more when you leave them. A preview shows when the form is opened the next time.

## Limits worth knowing

- While a native `<dialog>` opened with `showModal()` is on the page, the browser blocks everything outside it, so the button cannot be pressed. Call `open()` from a button in the dialog: the form then opens above it, without the tool for pointing at a place. Dialogs from Radix, Base UI and similar libraries are fine.
- The text and the kind of a report stay in `sessionStorage` until it is sent or the tab is closed, together with a random key that lets a corrected report replace its earlier version. `localStorage` holds short marks of the last 20 such keys that were used, so that a copy of a sent draft in another tab starts a report of its own. The marks say nothing about the report or the person. Pictures live only in memory.
- Browsers: Chrome and Edge 116, Firefox 124, Safari 17.4, or newer.
