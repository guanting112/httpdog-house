# Developing httpdog-house

English | [繁體中文](development.zh-TW.md) · back to the [README](../README.md)

## Try it on your machine

Needs [Bun](https://bun.sh). Nothing here touches Cloudflare.

```bash
bun install
make dev-init                    # local secrets and the local database
make admin-local NAME=you        # asks for a password
make dev                         # UI on http://localhost:3000, receiver on http://localhost:8788
```

Sign in, open **keys**, make a key that lists the instance `web-01`, and copy its secret. Then send something:

```bash
# one signed test alert
make test-alert SECRET=<the secret> INSTANCE=web-01

# or 3 real ones from httpdog itself, run in a checkout of httpdog
HTTPDOG_WEBHOOK_URL=http://127.0.0.1:8788/alerts HTTPDOG_WEBHOOK_SECRET=<the secret> \
  httpdog --stdin --config rules.example.yaml < sample.log
```

The alerts page shows them within a few seconds, without a reload. Send one with a wrong secret and it appears under **rejected**, with the reason.

`make` lists every command. `make preview` builds the UI and runs it under wrangler, the way Cloudflare will.

## Where things are

| Path | What is in it |
|---|---|
| `ingest/src/receiver.ts` | The whole receiver: verify, store, record refusals, ring the doorbell of email notifications, daily clean-up |
| `ingest/wrangler.jsonc` | The receiver's Worker: database, settings, the daily timer |
| `wrangler.jsonc` | The UI's Worker, with example values. `nuxt build` merges it into `.output/server/wrangler.json` |
| `server/api/` | The UI's API. `auth/` is sign-in, `admin/` needs an admin |
| `server/middleware/` | `01.door.ts`: the door. `guard.ts`: who may call what |
| `server/notify/`, `server/plugins/notify.ts` | Email notifications: what is new and whether it is time (`digest.ts`), an email's text and HTML (`message.ts`), and the plugin that runs them. `server/notify/` uses no automatic imports, so the tests can load it |
| `server/plugins/page-headers.ts` | The Content-Security-Policy of the pages |
| `server/utils/` | Sessions, passwords, input checks |
| `shared/` | Code both Workers use: `crypto.ts`, `instances.ts`, the types in `api.ts`. `door.ts` is here because the scripts use it too |
| `app/pages/`, `app/components/` | One file per page, and the pieces they share |
| `app/content/en.ts`, `zh-tw.ts` | Every word the UI shows, one file per language, same shape |
| `app/assets/css/main.css` | Colours for both themes, type and the shared classes |
| `migrations/` | The database schema |
| `scripts/` | `setup.ts` (the first deployment), `deploy-config.ts` (writes the configs to deploy from), `create-admin.ts`, `send-test-alert.ts` |
| `deploy.env.example` | What differs from one deployment to the next. A copy, `deploy.<name>.env`, is not committed |
| `test/` | Unit tests, and `fuzz.test.ts` for what takes input from outside. `d1.ts` stands in for D1 with an in-memory SQLite that has the real schema |
| `.github/` | The workflows `check.yml`, `fuzz.yml`, `codeql.yml`, `scorecard.yml`, and `release.yml`, which attaches the signed source archive to a release. `dependabot.yml` proposes new versions weekly |
| `osv-scanner.toml` | Advisories reported for `bun.lock` that do not apply to it, each with its reason and a date after which it is reported again |

## Notes for whoever edits it

**Deploying and configs**

- **Nothing real in a committed config.** A database id, an address or a hostname of a real deployment goes in the deployment's file, never in a `wrangler.jsonc`. A new value of that kind gets a line in `deploy.env.example` and is put in place by `scripts/deploy-config.ts`.
- **The files are behind the door too**, and `make deploy-ui` refuses to upload otherwise. It takes two things:
  - `run_worker_first` in `wrangler.jsonc`, or Cloudflare hands out the files on its own
  - a binding for the files that is not called `ASSETS`. Nitro's Worker entry hands a file to whoever asks as soon as it finds that name, before any middleware, and Nitro writes that name into its config whatever `wrangler.jsonc` says. So `bun run build` renames it to `FILES` (`scripts/deploy-config.ts built`)

  After updating Nuxt or Nitro, check with `make preview` that a file is not answered without the cookie.
- **Always `-c` with wrangler.** After a build, wrangler without it uses the config Nitro generated: right for deploying the UI, wrong for everything else.
- **Updating wrangler.** `scripts/setup.ts` relies on what follows, read in the source of 4.163.0; the tests use a stand-in and do not cover it. Check it again before taking a new version:
  - `d1 list --json` prints a list with `uuid` and `name`
  - `d1 create --update-config=false` leaves `wrangler.jsonc` alone
  - `whoami --json` prints who is logged in and their accounts, and fails when nobody is
  - `queues info <name>` succeeds for a queue the account has, and says `Queue "<name>" does not exist` for one it does not
- **Keep it true to httpdog.** The body, the headers and the signature are httpdog's public interface (`docs/webhook.md`, `src/notify.rs`). `test/shared.test.ts` checks the signature against httpdog's own test vector.

**The UI**

- **The request's own address.** On Workers, h3's `getRequestURL()` says `http://` for an HTTPS request. Use `requestOrigin()` in `server/utils/http.ts`.
- **Colours are tokens.** Each comes from the top of `main.css` with a value for each theme, never as a literal in a component. A small inline script in `nuxt.config.ts` sets the theme before the first paint.
- **Fonts and language.** Ubuntu Mono, Latin subset, served from this site; Chinese falls back to the system font. The UI starts in English, and a switch is remembered in the browser.

**The repository**

- **Changes go through pull requests**, merged when `check`, `fuzz` and CodeQL pass. CodeQL on a pull request is what OpenSSF Scorecard counts as static analysis; a commit pushed straight to `main` is not counted.
- **Workflows** pin actions to commit SHAs, ask for no permission they do not use and hold no Cloudflare credential, so none of them deploys. `release.yml` uploads files to a release after it is published, so the repository's immutable releases setting has to stay off.
- **Two languages.** The README and every file in `docs/` has a `.zh-TW.md` twin, and `en.ts` has `zh-tw.ts`. Change both together.
- **The README is for someone who wants it running**: what it is, `make setup`, connecting a host. What explains or extends it goes in `docs/`.

## What has been checked

**By the tests**

- **`make check`**: the type checks and the tests. The unit tests cover the signature (httpdog's own test vector), encryption, passwords, patterns, the door, the receiver and email notifications against the real schema, the migration that remakes the alerts table, run on data left by the migrations before it, the generated configs, and the steps of `make setup` against an account that exists only in the test.
- **Fuzzing**: the properties in `test/fuzz.test.ts`, each tried with 200 inputs in `make check` and 20,000 in `make fuzz`. They cover the receiver (nothing unsigned is stored, nothing is answered with an error), signatures, encryption, instance patterns, the text of a page, the text and the HTML of an email, and a deployment's file. The first runs found three bugs, since fixed.
- **On GitHub**, on every push: `check.yml`, `fuzz.yml` (5,000 inputs per property), `codeql.yml`, which has reported no alert, and `scorecard.yml`.

**On one machine** (macOS, wrangler 4.163.0, both Workers in wrangler's local runtime)

- **httpdog itself**: the real binary delivered its 3 signed alerts from `sample.log`; with a wrong secret all 9 attempts were refused and recorded.
- **The UI in headless Chrome**, over HTTP and HTTPS: sign-in, an alert arriving live, filters, making, editing, disabling and deleting a key, a viewer kept out of admin pages and API calls, a new password, both languages and both themes at desktop and phone widths.
- **The door and the receiver's path**: the same answers as on Cloudflare below, and also a forged cookie turned away, files answered with cache headers and a `304`, and an unsigned `POST` answered `401`.
- **`make setup` end to end** in a pseudo-terminal, with stand-ins for wrangler and make: a first run, a second run that finds everything in place, and a run with no terminal to ask on.
- **`wrangler deploy --dry-run`** accepted the configs generated from invented files, one of them for a second deployment.

**On Cloudflare** (one account, the Workers Paid plan)

- **`make setup` ran from start to finish**, and the deployment is in use: signing in, the pages, signed alerts from httpdog arriving, and a refused request shown under **rejected** with its reason.
- **The door, from outside**: without the cookie, `/`, `/login`, an API call, a file and a wrong entry path all got the same `404 not found`, byte for byte. The entry address answered with a redirect to `/login` and an `HttpOnly`, `Secure` cookie; with it, everything answered.
- **The receiver, from outside**: `/`, `/alerts`, `/health` and a wrong path answered `404 not found`; at its address `/health` answered `200`.
- **`/robots.txt` is the exception**: this zone serves a robots.txt of Cloudflare's own on both hostnames. See [the sign-in address](deploying.md#the-sign-in-address).
- **Email notifications**: a test alert sent to the deployed receiver arrived as an email, and Gmail showed its HTML layout.
- **The migration that remakes the alerts table** (`0003_alert_ids.sql`), on a deployment whose emails had stopped after its alerts were deleted: `make deploy` applied it to the D1 database. Afterwards the table numbers alerts with `AUTOINCREMENT`, its counter is not below the newest alert, and an alert sent after that arrived as an email.
- **Not checked**: the free plan, the sign-in rate limiter, the daily clean-up, a second deployment, an email that Email Service refuses, and the email in mail programs other than Gmail.
