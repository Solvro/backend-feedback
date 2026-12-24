# The widget against the real service

```bash
pnpm install
pnpm --filter playground exec playwright install chromium
pnpm test:service
```

It takes about half a minute. You need Python 3.13; the first run installs the service's
requirements into `backend/.venv`. To test another copy of the service, set `SERVICE_DIR` to its
`backend` folder.

The command starts the service, its worker, the playground and a small stand-in for GitHub on free
ports, with a new database in a temporary folder. Your `.env`, your database and the real GitHub are
not used. Everything is stopped and deleted at the end.

| File               | What it checks                                                                       |
| ------------------ | ------------------------------------------------------------------------------------ |
| `report.spec.ts`   | What a person sends is what a moderator sees; repeats, the trap and the private link |
| `preview.spec.ts`  | What the form says in a preview is what happens to the report                        |
| `refusals.spec.ts` | Every refusal: its code, the words for the person, the text stays, nothing is stored |
| `busy.spec.ts`     | A busy service and cut connections: tried again until the report is saved, once      |

Useful options: `pnpm test:service -g rate_limited`, `--ui`, `--browser=firefox` or
`--browser=webkit`. WebKit does not know names such as `pr-12.localhost`, so skip the previews there:
`--grep-invert "preview|closed"`. Run one at a time.
