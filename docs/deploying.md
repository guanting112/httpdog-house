# Deploying httpdog-house

English | [繁體中文](deploying.zh-TW.md) · back to the [README](../README.md)

Two Workers and one D1 database, in your Cloudflare account. Everything is built on your machine and uploaded with wrangler; Cloudflare builds nothing and does not read the Git repository.

- **Use the Workers Paid plan.** It is what this has been deployed and used on. Please avoid the free plan: a sign-in may need more CPU time than it gives a request (see [the limits](#cloudflare-limits-worth-knowing)), and it has not been tested there.
- **Every command names its deployment**, as in `make deploy DEPLOY=first`. `first` is the first deployment, and its file is `deploy.first.env`. Without `DEPLOY` a command stops before anything and lists the deployments in the checkout. The text below writes `make deploy` for short.

## Before the first time: two hostnames

```bash
cp deploy.env.example deploy.first.env
```

```
UI_DOMAIN=alerts.example.com       # where you sign in
INGEST_DOMAIN=hook.example.com     # where httpdog sends alerts
```

- **Two different names under a domain in the same Cloudflare account, with no DNS record yet.** Cloudflare makes the record and the certificate when the Worker is uploaded. A new hostname can take a minute or two to answer.
- **A deployment is served from these two and from nowhere else.** Without them nothing is set up, and the `workers.dev` addresses are switched off.
- **A hostname is not a secret.** Certificates are logged in public, and scanners visit what they find there. Pick names that do not say what they are for.
- **To change one later**, change the line and run `make deploy`. Hosts then need the new address, and alerts sent to the old one are lost.

## The first time: `make setup`

```bash
make setup DEPLOY=first
```

| Step | What happens |
|---|---|
| 1. Account | Logs in to Cloudflare if needed. Shows the account, the two Workers and the database, and asks: anything but a yes stops it |
| 2. Database | Creates `httpdog-house`, or uses the one of that name, and notes its id in the file |
| 3. Tables | Applies `migrations/`; wrangler asks before it does |
| 4. Email | Makes the queue of [email notifications](#email-notifications), when they are on |
| 5. Receiver | Uploads the ingest Worker at `INGEST_DOMAIN` |
| 6. UI | Builds and uploads the UI Worker at `UI_DOMAIN` |
| 7. Key | Sets a new `SECRETS_KEY` on both Workers. It encrypts the stored signing secrets and is kept nowhere else |
| 8. First admin | Asks for a username and a password, unless there is an admin already |

- **Without the file or the two hostnames it stops before step 1**, having written the file if it was missing, and says what to put in it.
- **It is safe to run again.** Each step does only what is missing, so after a failure it carries on from where it stopped.
- **A login that reaches several accounts has to say which**: `CLOUDFLARE_ACCOUNT_ID=<id> make setup DEPLOY=first`.
- **It ends with the two addresses below.** `make entry` shows them again.

## The sign-in address

```
https://<UI_DOMAIN>/<ENTRY_PATH>
```

The one address of the UI that answers a browser it has not seen. Everything else (the hostname alone, `/login`, the API, every file) answers the same `not found`.

- **Open it once in each browser.** It leaves a cookie that lasts 400 days and sends the browser on to the sign-in page. Give a new user the address with their account.
- **`ENTRY_PATH`** is 16 random characters from `make setup`, or a name of your own put in the file first: 8 to 64 letters, digits, dashes and underscores.
- **To change it**, set another and run `make deploy-ui`. Every browser has to open the new address once; nobody is signed out.
- **It is not a password.** It keeps strangers and scanners from seeing what is here; the login is what protects the alerts. Change it when someone leaves.
- **`/robots.txt` can be an exception.** Where the zone serves a robots.txt of Cloudflare's own, Cloudflare answers with that on both hostnames. It is a setting of the zone, and its text says nothing of what runs here.

## The receiver's address

```
https://<INGEST_DOMAIN>/<INGEST_PATH>/alerts
```

What goes in `HTTPDOG_WEBHOOK_URL` on a host; the keys page shows it. Every other address of the receiver answers `not found` without reading the request. So a stranger cannot send it anything, and what the **rejected** page lists comes from a host of yours. The signature is still what lets an alert in.

- **`INGEST_PATH`** is made by `make setup` or chosen by you, by the same rule as `ENTRY_PATH`.
- **Leave it as it is once hosts send to it.** Changing it means changing it on every host, and alerts sent to the old address in the meantime are lost. If it has to change: set the new one, run `make deploy`, then update the hosts straight away.

On a machine (`make dev`, `make preview`) there is no door and no path.

## Every time after: `make deploy`

```bash
git pull && make deploy DEPLOY=first
```

It runs the checks, updates the tables and uploads both Workers. `make deploy-ingest` and `make deploy-ui` upload one each.

## What is yours: `deploy.first.env`

| Value | Meaning |
|---|---|
| `UI_DOMAIN`, `INGEST_DOMAIN` | **Required.** The two hostnames |
| `DATABASE_ID` | The id of the database. Filled in by `make setup` |
| `ENTRY_PATH`, `INGEST_PATH` | The two addresses above. Filled in by `make setup` unless you set them |
| `RETENTION_DAYS` | Days an alert is kept. Default `365`; `0` keeps alerts forever |
| `MAX_SKEW_SECS` | Seconds a request's timestamp may be off before it is refused. Default `300` |
| `NOTIFY_FROM`, `NOTIFY_TO` | [Email notifications](#email-notifications). Off while both are empty |

- **After changing `RETENTION_DAYS` or `MAX_SKEW_SECS`**, run `make deploy-ingest`. A shorter retention deletes what is now too old at the next daily run. A value that is not a whole number stops the deploy.
- **Git ignores the file.** The two `wrangler.jsonc` files are committed with example values, and the deploy targets put yours into generated configs that Git ignores too. So a public fork carries nobody's deployment. `SECRETS_KEY` is a Cloudflare secret and never in a file.

## More than one deployment in an account

A deployment is one file, `deploy.<name>.env`. Its name goes on the end of everything it has in the account; `first` has the plain names.

| `DEPLOY=` | File | Workers | Database |
|---|---|---|---|
| `first` | `deploy.first.env` | `httpdog-house-ui`, `httpdog-house-ingest` | `httpdog-house` |
| `team-a` | `deploy.team-a.env` | `httpdog-house-ui-team-a`, `httpdog-house-ingest-team-a` | `httpdog-house-team-a` |

```bash
make setup  DEPLOY=team-a    # writes the file the first time: put its two hostnames in, then run it again
make deploy DEPLOY=team-a    # later, to update it
```

- **The name** is 1 to 32 of a-z, 0-9 and dash. Keep it: under another name it is another deployment, with new Workers and a new database.
- **Start each file from the example**, as `make setup` does, never from another deployment's file. Commands stop when two files in the checkout have the same `DATABASE_ID` or a hostname in common.
- **Nothing is shared.** Hostnames, `SECRETS_KEY`, accounts, keys, alerts, the sign-in rate limiter and the queue of email notifications are each deployment's own.

To bring several up to date:

```bash
git pull && for name in first team-a; do make deploy DEPLOY=$name || break; done
```

## Email notifications

Off unless you turn them on. With them on, an email goes out within seconds of an alert, and after that at most one a minute however many arrive:

```
Subject: [httpdog-house] 37 new alerts: web-01, web-02

37 new alerts arrived between 2026-11-30 03:40:12 and 2026-11-30 03:44:58 UTC.

  31  web-01  env-probe
   4  web-01  login-bruteforce
   2  web-02  overload

The newest: https://alerts.example.com/alerts/18342
All alerts: https://alerts.example.com/
```

That is its plain text. A mail program shows the same laid out as HTML: the number, a table of instances and rules, and a button to the newest alert. It has counts, names, times and links: never what the requests held, and not the entry path. [How it works](how-it-works.md#email-notifications) says why.

Cloudflare's Email Service sends them; its sending is in beta. Two things come first, in the Cloudflare dashboard under **Compute > Email Service**:

1. **Email Sending: onboard the domain of the address they come from.** It adds records under `cf-bounce.<domain>` and leaves the mail the domain receives alone. **Check DMARC first**, with `dig +short TXT _dmarc.<domain>`: if the domain has no DMARC record, onboarding adds one with `p=reject`, and mail that other services send in the domain's name may then be turned away.
2. **Email Routing > Destination Addresses: add the address they go to**, and verify it from the email Cloudflare sends there.

Then put both in the deployment's file, deploy, and try it:

```
NOTIFY_FROM=alerts@example.com
NOTIFY_TO=you@example.com
```

```bash
make deploy DEPLOY=first
make notify-test DEPLOY=first SECRET=<a key's secret> INSTANCE=<a name the key lists>
```

- **`make notify-test` sends one signed alert through**, and an email should arrive within seconds. If none does, `make tail-ui` shows why, such as `E_SENDER_NOT_VERIFIED` (the domain is not onboarded) or `E_RECIPIENT_NOT_ALLOWED` (the address is not verified).
- **To turn them off**, empty both values and run `make deploy`. The queue stays in the account and costs nothing; `bunx wrangler queues delete httpdog-house-notify` removes it (another deployment's has `-<name>` on the end).
- **On the paid plan they cost nothing more, in practice.** Emails to a verified address are free. Each running copy of the receiver sends at most one queue message every 5 seconds, against a million queue operations included a month, and the minute timer is about 43,000 short runs a month.

## One step at a time

`make` lists every command. `make setup` and `make deploy` run the ones below; each also works alone, with the same `DEPLOY`.

| Command | Does |
|---|---|
| `make db-create` | Create the database; you put the id it prints in the file |
| `make db-migrate` | Create or update the tables |
| `make notify-queue` | Make the queue of email notifications, if they are on and it is missing |
| `make secrets` | Set a new `SECRETS_KEY` on both Workers. Refuses when one is set: a new key makes the stored signing secrets unreadable |
| `make admin NAME=you` | Make an admin, or give an account a new password |
| `make tail-ingest`, `make tail-ui` | Follow a Worker's live log |
| `make login`, `make whoami`, `make dry-run` | Without `DEPLOY`: log in, show the account, bundle both Workers without uploading |

## Cloudflare limits worth knowing

Check Cloudflare's own pages for today's numbers; this is what the design leans on.

- **Rows written.** An alert costs roughly 7 rows by D1's count, and deleting it later about the same again. On the free plan the daily allowance of rows written is the first limit a busy fleet meets.
- **Rows read.** Lists and counts read a page at a time. Search is bounded: one request looks through at most 50,000 alerts.
- **CPU time.** Checking a password is deliberately slow. The free plan gives a request 10 ms of CPU time, and a sign-in needs more. If sign-in fails with error 1102, that is the cause, and the paid plan is the fix.
- **Email Service.** Cloudflare has not published its daily limit; a new account starts with a low one that grows. At one email a minute, a deployment sends 1,440 a day at most.
- Both Workers share one database, so both share its allowances.
