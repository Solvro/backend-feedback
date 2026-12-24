# Deploying Solvro Feedback

The service is one image that runs in two roles, plus PostgreSQL:

| Role | Command | What it does |
|---|---|---|
| web | `web` (default) | API, panel, published pictures. Prepares the database when it starts |
| worker | `work` | Sends everything to GitHub and Discord, deletes old private data every hour |

Without the worker reports are still accepted, but nothing is published and nothing is deleted. The panel warns about it when messages wait for more than 5 minutes.

Both roles need the same settings, the same database and the same `/data/media` volume. The image runs as user 10001, never as root, and works with a read-only file system and a writable `/tmp`.

## First start

```bash
cd backend
cp .env.example .env   # fill it in, see below
docker compose up -d --build
docker compose exec web python manage.py createsuperuser
```

The website listens on `127.0.0.1:8100` (change it with `PORT`). Put a reverse proxy with TLS in front of it.

Then sign in as the superuser, approve accounts (Konta) and add an application (Aplikacje). After saving, the panel lists what does not work yet: an unreachable repository, a missing Discord channel, no moderators.

## Settings

The image refuses to start with development secrets and says what is missing.

| Setting | Needed | Value |
|---|---|---|
| `SECRET_KEY` | yes | `python3 -c "import secrets; print(secrets.token_urlsafe(64))"` |
| `DB_PASSWORD` | yes | 16 or more characters. In `compose.yml` it also sets up PostgreSQL |
| `PUBLIC_BASE_URL` | yes | The public `https://` address. GitHub downloads published pictures from it, and Discord links lead there |
| `ALLOWED_HOSTS` | yes | The host name from `PUBLIC_BASE_URL` |
| `CSRF_TRUSTED_ORIGINS` | yes | The same address with `https://` |
| `NUM_PROXIES` | yes | How many proxies add to `X-Forwarded-For`, usually `1`; `0` when clients connect directly |
| `GITHUB_APP_ID`, `GITHUB_APP_PRIVATE_KEY` | to publish | See GitHub below |
| `GITHUB_TOKEN` | instead of the App | See GitHub below |
| `GITHUB_WEBHOOK_SECRET` | to learn about closed issues | 32 or more random characters, the same as on GitHub |
| `DISCORD_BOT_TOKEN` | for messages | See Discord below |
| `DISCORD_PUBLIC_KEY` | for buttons under them | See Discord below |
| `SOLVRO_AUTH_CLIENT_ID`, `SOLVRO_AUTH_CLIENT_SECRET` | for Solvro Auth | Return address: `<PUBLIC_BASE_URL>/admin/auth/solvro/callback/` |
| `WEB_WORKERS`, `WEB_THREADS` | no | 2 and 20 by default |

`DEBUG` must stay off. Outside `compose.yml` also set `DB_HOST`, `DB_PORT`, `DB_NAME` and `DB_USER`.

**`NUM_PROXIES` must be exact.** Too low, and everybody seems to share the proxy's address, so ordinary reports are set aside. Too high, and anybody can invent an address. When requests do not fit the number, the log says so once after each start. With `NUM_PROXIES` above 0 the service also trusts `X-Forwarded-Proto`, so the proxy must always set that header itself.

The proxy must let requests of at least 20 MB through and pass the `Host` header.

**The proxy should receive a whole request before it passes it on.** Then slow connections wait there and not in the service. nginx does it by default (`proxy_request_buffering on`; also set `client_max_body_size 20m`). Traefik needs the *buffering* middleware with `maxRequestBodyBytes: 20971520`. In Caddy set `request_buffers 20MB` in `reverse_proxy`.

Without it the service still works, with limits of its own: headers have to arrive within 10 seconds and a body within 60, each process takes 6 requests with a body at a time and at most 4 from one address, and the others get `busy` after 5 seconds. Health checks, the panel and published pictures keep their own threads. But somebody with many addresses could then keep reports out for a while.

**GitHub.** Create a GitHub App with read and write access to *Issues* and *Pull requests*, and install it in the applications' repositories. `GITHUB_APP_PRIVATE_KEY` is the text of its `.pem` file in one line, with `\n` for the line breaks. The service finds the installation by itself. Without an App, use a fine-grained token with the same access, of an account that belongs to the service.

Do not switch between the two, or between accounts, while messages wait: the service recognises its own texts by who wrote them. Texts written under the earlier name have to be removed by hand when somebody withdraws a report.

**Closed issues.** Add a webhook on GitHub, in the App or in each repository: address `<PUBLIC_BASE_URL>/hooks/github/`, content type `application/json`, your `GITHUB_WEBHOOK_SECRET`, event *Issues*. An issue closed as completed marks its report as resolved, and opening it again undoes that. Without the secret the address does not exist.

**Discord.** A bot that may see each configured channel and write in it. No privileged intents are needed.

**Buttons on Discord.** Set `DISCORD_PUBLIC_KEY` from the application's *General Information* page, restart, and enter `<PUBLIC_BASE_URL>/hooks/discord/` there as the *Interactions Endpoint URL*. Discord checks the address at once. New messages then get the buttons *Odrzuć* and *Spam*. They work for moderators whose Discord account number is in the panel (Konta). Publishing always happens in the panel.

## Accounts

A confirmed sign-in through Solvro Auth takes an account over: its password stops working, and from then on only that Solvro Auth identity opens it. So nobody keeps a way in by registering somebody else's address first.

Nobody confirms the addresses in our own registration form. The list of accounts (Konta) shows which ones Solvro Auth has confirmed, and approving another one gives a warning. When an address gets a new owner, the action "Odłącz od Solvro Auth" releases the account.

If Solvro Auth is down, give one account a password for the time being: `docker compose exec web python manage.py changepassword <e-mail>`.

Wrong passwords are limited to 10 for one account from one address in 15 minutes, 60 from one address and 100 for one account.

## Publishing without a moderator

It is off. An application may allow it for its previews (Aplikacje, "Zgłoszenia z podglądów"). A report then becomes a comment in its open pull request at once, unless it has a picture, an address, an email, five digits in a row or something like a phone number, or unless within an hour 20 others went to that pull request, 60 to that repository, or 10 came from the same address. Those wait for a moderator, and so does everything for a pull request that is closed or that the service has not seen open within the last hour. It looks when the widget asks for the settings, never while somebody waits for an answer.

**Anybody can pretend to be a preview**, because outside a browser the `Origin` header can be set freely. Allow this only where a stranger's comment in a pull request does no harm.

## Withdrawn reports

The confirmation in the widget links to `<PUBLIC_BASE_URL>/r#<secret>`. There the person sees the state of the report and can withdraw it. The service deletes its own data at once. The worker then deletes the comment on GitHub, or empties and closes the issue, because an App cannot delete issues. When GitHub refuses, the report appears in the moderators' list until one of them confirms that the text is gone.

## Size

Plan **1 GB** for the website with 2 processes, and 256 MB for the worker.

Each web process checks one picture at a time and holds at most 32 MB of request bodies. Measured with 24 reports at the same moment, each with three 12-megapixel pictures of 4.5 MB, in a container limited to 1 GB without swap: the website used 130 MB before and **352 MB** at most. The pictures that need the most memory (progressive CMYK JPEGs) took it to **474 MB**. Nothing was killed, and `/health/` kept answering. Of the 24 reports 4 to 8 were stored at once and the others were asked to try again after 10 seconds; with these retries all were stored within a minute. More processes store more at once: plan another 250 MB for each.

Run **one** web container: it prepares the database when it starts. Several workers may run at once; a job is never taken twice.

## Health and logs

Each container has a health check. The website answers `GET /health/` when its database answers. The worker is healthy while its loop runs.

Logs go to the standard output. They contain report numbers and kinds of errors, but no texts, addresses of clients, or query strings. Configure the proxy the same way, or keep its access logs for a short time only: client addresses are personal data.

PostgreSQL writes a failed statement into its own log. Our statements carry no values, and `compose.yml` also turns this off. With another PostgreSQL set `log_min_error_statement = panic` and `log_error_verbosity = terse`, and leave `log_statement`, `log_min_duration_statement` and `log_parameter_max_length_on_error` at their defaults.

## Where private data is, and for how long

| Place | How long |
|---|---|
| Database and `/data/media` | The application's retention time, 90 days unless changed, counted from the day of the report. The worker checks every hour |
| Hash of the sender's address | As above, but its random salt is replaced every week and the old one deleted. After that nobody can check an address against a hash |
| Hash of the receipt's secret | Until the report is withdrawn. It says nothing about the person |
| Hash of the key for corrected versions | As long as the report |
| Ids of replaced versions, with that hash | 30 days |
| **Backups** | **The retention time plus the age of your oldest backup** |
| Discord | Nothing private. Messages hold only the number, kind and application of a report and a link to the panel, so they need no clean-up |
| GitHub | Only published text and pictures. They stay until the report is withdrawn; GitHub keeps the history of edits, and emails it already sent |

**Backups keep deleted data until they are deleted themselves.** Keep them for at most 30 days: with 90 days of retention private data is then gone everywhere after 120 days. A backup also contains that week's salt, so treat it like the live database: encrypt it and limit who can read it.

After restoring a backup run the purge before anything else, because it brings back data that was already deleted. The steps are under *Backup and restore*.

A backup also brings back reports withdrawn since it was made, and nobody can tell which. Prefer the newest backup, and tell the moderators.

PostgreSQL frees the space of deleted rows with its automatic vacuum. Do not turn it off.

## Backup and restore

Back up the database and the pictures together:

```bash
docker compose exec -T db pg_dump -U feedback -Fc feedback > feedback.dump
docker compose exec -T web tar -C /data -cf - media > media.tar
```

To restore, stop everything that writes, and replace the database as a whole. A plain `pg_restore` over existing tables fails halfway. If the present data still matters, back it up first.

```bash
docker compose stop web worker
docker compose up -d --wait db
docker compose exec -T db sh -c 'dropdb -U feedback --force feedback && createdb -U feedback feedback'
docker compose exec -T db pg_restore -U feedback -d feedback --single-transaction < feedback.dump
docker compose run --rm -T --no-deps web sh -c 'rm -rf /data/media/* && tar -C /data -xf -' < media.tar
docker compose run --rm -T --no-deps web python manage.py migrate --noinput
docker compose run --rm -T --no-deps web python manage.py purge
docker compose up -d
```

The purge comes before the start, because the backup brings back data that was already deleted. The worker would otherwise also send messages that were waiting when the backup was made. It first looks on GitHub for texts it may have sent, but a comment or issue published after the backup can appear a second time.

## Updating

```bash
docker compose build
docker compose up -d
```

The worker finishes the message it is sending before it stops. Reports, pictures and waiting messages are in the volumes and survive restarts. `docker compose down -v` deletes them.

After changing any setting in `.env` run `docker compose up -d` again. Failed Discord messages can be sent again from the report's page.
