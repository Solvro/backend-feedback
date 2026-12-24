# @solvro/feedback

A button for web applications of KN Solvro. People press it to report a bug, share an idea or ask a question. They can add a picture of the page or a file, and point at a place. Reports go to the Solvro Feedback service.

- Works with React and Next.js, without React, and from one script tag.
- About 5 kB (gzip) with the page. The form and the picture tools load when somebody uses them.
- Emails, field values, long numbers and the signed-in person's data are covered in pictures without asking.
- Polish and English, light and dark, keyboard and screen reader, from 320 px.

```tsx
import { FeedbackProvider } from "@solvro/feedback/react";
import type { ReactNode } from "react";

export function App({ children }: { children: ReactNode }) {
  return (
    <FeedbackProvider service="https://feedback.example.com" app="your-public-key" person={null}>
      {children}
    </FeedbackProvider>
  );
}
```

[INTEGRATION.md](./INTEGRATION.md) has everything else: the signed-in person, page templates, privacy, colours, moving the button, loading it later, content security policy and a mock that replaces the service.

## Installing it before it is published

The package is not in a registry yet. Build it from this repository (Node.js 22.18 or newer, pnpm 11) and keep the packed file in your application:

```bash
pnpm install
pnpm build
pnpm --filter @solvro/feedback pack --out "$PWD/solvro-feedback-$(git rev-parse --short HEAD).tgz"
```

```bash
# In your application, with the file copied to vendor/
pnpm add ./vendor/solvro-feedback-1a2b3c4.tgz
```

**Give every new build a new file name**, as the command above does. When a file changes under the same name, pnpm goes on using the old copy. In a Dockerfile, copy `vendor/` before `pnpm install`.

React and React DOM 18.2 or newer have to be there already. The other packages the form needs come along; if your application has older versions of them, a second copy loads, and only together with the form.

Source maps are not packed, because they would be most of the file. `pnpm build` leaves them beside the scripts in `dist`.

## Working on it

```bash
pnpm dev           # a page to try it on, with a mock instead of the service
pnpm test          # unit tests
pnpm typecheck     # also checks the samples in INTEGRATION.md
pnpm test:browser  # all browsers; add --project=firefox or a file name for a part
pnpm test:service  # together with the service in backend/
```

## Licence

[MIT](LICENSE)
