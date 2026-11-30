# Deploying httpdog-house

English | [繁體中文](deploying.zh-TW.md) · back to the [README](../README.md)

It was built for Cloudflare from the start: two Workers and one D1 database, in your account. Everything is built on your machine and uploaded with wrangler; Cloudflare builds nothing and does not read the Git repository.

**Use the Workers Paid plan.** It is what this has been deployed and used on. Please avoid the free plan: a sign-in may need more CPU time than it gives a request (see [the limits](#cloudflare-limits-worth-knowing)), and it has not been tested there.

**Every command that reaches Cloudflare names the deployment**, as in `make deploy DEPLOY=first`: `first` is the first deployment, and its file is `deploy.first.env`. None picks one for you, so a command cannot land on another deployment than the one you meant. Without `DEPLOY` a command stops before anything, and lists the deployments in the checkout. The commands shown below have it; in the text, `make deploy` and the like stand for the command with it.

## Before the first time: two hostnames

A deployment is served from two hostnames of your own, and from nowhere else. Nothing is set up without them: `make setup` and every deploy stop when they are missing, and the `workers.dev` address of each Worker is switched off.

```bash
cp deploy.env.example deploy.first.env
```

```
UI_DOMAIN=alerts.example.com       # where you sign in
INGEST_DOMAIN=hook.example.com     # where httpdog POSTs: https://hook.example.com/<a path>/alerts
```

- **Each is a name under a domain that is in the same Cloudflare account**, and the two are different.
- **Neither has a DNS record yet.** Each becomes a Custom Domain of its Worker: Cloudflare makes the DNS record and the certificate when the Worker is uploaded, so there is nothing to add by hand. A new hostname can take a minute or two to answer.
- **A hostname is not a secret.** Its certificate is logged in public, and scanners visit every hostname they learn of. So the UI shows a stranger nothing (see [the sign-in address](#the-sign-in-address)), and the receiver takes alerts at one address that nobody would guess (see [the receiver's address](#the-receivers-address)). A name that does not say what it is for gives less away still.
- **Changing a hostname later** is the same two lines and `make deploy`. Hosts then need the new address in `HTTPDOG_WEBHOOK_URL`, and alerts sent to the old one are lost.

`make setup DEPLOY=first` in a checkout that does not have that file writes it for you, says what to put in it, and stops.

## The first time: `make setup`

| Step | What happens |
|---|---|
| Before anything | Reads the two hostnames from the deployment's file, `deploy.<name>.env` for `DEPLOY=<name>`. Without both, it stops here: nobody is asked anything and nothing is created. It says what to put in the file. `ENTRY_PATH` and `INGEST_PATH` in it are yours to choose now, or left for `make setup` to make |
| 1. Cloudflare account | If this machine is not logged in, `wrangler login` opens your browser. Then it says who is logged in and which account that is, lists the two Workers and the database it is about to make or use, with their hostnames, and asks. Anything but a yes stops it before anything is created. A login that reaches several accounts has to say which: `CLOUDFLARE_ACCOUNT_ID=<id> make setup DEPLOY=first`. After the yes it notes a new `ENTRY_PATH` and a new `INGEST_PATH` in `deploy.first.env`, unless they are there |
| 2. Database | Creates the D1 database `httpdog-house` and notes its id in `deploy.first.env`. A database of that name that the account already has is used as it is. A `DATABASE_ID` already in the file has to be that database: that is checked before the question in step 1 |
| 3. Tables | Applies `migrations/`. wrangler asks before it does |
| 4. Email notifications | With `NOTIFY_FROM` and `NOTIFY_TO` in the file, makes their queue unless the account has it (see [email notifications](#email-notifications)). Without them, says they are off |
| 5. Receiver | Uploads the ingest Worker at `INGEST_DOMAIN`. Cloudflare makes the hostname's DNS record and certificate |
| 6. UI | Builds and uploads the UI Worker at `UI_DOMAIN`, the same way |
| 7. Key | Generates `SECRETS_KEY` and sets it on both Workers. It encrypts the signing secrets in the database, it is stored nowhere else, and nobody needs to know it |
| 8. First admin | Asks for a username, then twice for a password. Skipped when there is an admin already |

It is safe to run again. Each step looks at what is there and does only what is missing, so after a failure it carries on from where it stopped, and on a finished deployment it only uploads the two Workers again.

## The sign-in address

`make setup` ends with it, and `make entry` shows it again:

```
https://<UI_DOMAIN>/<ENTRY_PATH>
```

It is the one address of the UI that answers a browser it has not seen. Everything else, the hostname alone, `/login`, the API and every file, answers the same `not found` to such a browser: there is no sign-in page to come across, no title, no icon, nothing that says what runs here.

- **Opening the address once is enough.** It leaves a cookie and sends the browser on to the sign-in page. From then on that browser can use the hostname as it is, for 400 days, and opening the address again renews that.
- **Each browser and each person needs it once.** Give a new user the address together with their account.
- **`ENTRY_PATH` is in `deploy.first.env`.** `make setup` makes one of 16 random characters, unless the file already has one of your own (8 to 64 letters, digits, dashes and underscores). No deploy goes on without it.
- **To change it**, set another and run `make deploy-ui`. Every browser is turned away again until it has been to the new address. Sessions are not ended by this; signing in is as before once a browser is through.
- **It is not a password.** It keeps strangers and scanners from seeing what is here; what protects the alerts is still the login behind it. The address ends up in browser histories and in whatever it was sent through, so treat it as something to keep to yourselves, and change it when someone leaves.
- **`/robots.txt` may be answered by Cloudflare.** Where the zone serves a robots.txt of Cloudflare's own, Cloudflare puts it in place of the Worker's `not found`, on both hostnames. The text is Cloudflare's and says nothing of what runs here. It is a setting of the zone in the Cloudflare dashboard, not of this project.
- **On a machine there is no door**: `make dev` and `make preview` answer at every address.

## The receiver's address

```
https://<INGEST_DOMAIN>/<INGEST_PATH>/alerts
```

It is what goes in `HTTPDOG_WEBHOOK_URL` on a host, and the keys page shows it with the rest of what a host needs. The receiver takes alerts there and nowhere else: the hostname alone, the plain `/alerts` and every other address answer `not found`, and a request that is not at the address is not read, checked or noted.

- **A stranger cannot send it anything.** Without the path there is no request to refuse, so nothing a stranger does shows up on the **rejected** page or costs a write to the database. What is listed there comes from someone who has the address: a host of yours with a wrong secret, a name no key lists, or a clock that is off.
- **The signature is still what lets an alert in.** The path only decides who can try.
- **`INGEST_PATH` is in `deploy.first.env`**, made by `make setup` or chosen by you, by the same rule as `ENTRY_PATH`.
- **Leave it as it is once hosts send to it.** Changing it is changing `HTTPDOG_WEBHOOK_URL` on every host, and alerts sent to the old address in the meantime are lost: httpdog tries 3 times and gives up. If it has to change, set the new one, run `make deploy`, then update the hosts straight away.
- **On a machine there is no path**: `make dev` takes alerts at `/alerts`.

## Every time after: `make deploy`

```bash
git pull && make deploy DEPLOY=first
```

`make deploy` runs the checks, updates the tables, makes the queue of [email notifications](#email-notifications) when they are on and it is missing, and uploads both Workers. `make deploy-ingest` and `make deploy-ui` upload one each.

## What is yours: `deploy.first.env`

The one place for what differs from one deployment to the next:

| Value | Meaning |
|---|---|
| `UI_DOMAIN`, `INGEST_DOMAIN` | **Required, and yours to fill in.** The two hostnames, see above |
| `DATABASE_ID` | The id of the D1 database. Filled in by `make setup` |
| `ENTRY_PATH` | The last piece of the sign-in address, see above. Filled in by `make setup` unless you set one |
| `INGEST_PATH` | The piece of the receiver's address before `/alerts`, see above. Filled in by `make setup` unless you set one |
| `RETENTION_DAYS`, `MAX_SKEW_SECS` | Settings of the receiver, see below |
| `NOTIFY_FROM`, `NOTIFY_TO` | [Email notifications](#email-notifications): off while both are empty |

Git ignores the file. The two `wrangler.jsonc` files are committed and keep example values; the deploy targets put your values into generated configs (`wrangler.deploy.json`, `ingest/wrangler.deploy.json` and `.output/server/wrangler.json`), which Git ignores too, and `make check-config` stops a deploy when a real id, address or route has been written into a committed config. So a public fork carries nobody's deployment, and you can deploy from the checkout you push from. Secrets were never in a committed file: `SECRETS_KEY` is a Cloudflare secret, and locally it is in `.dev.vars`.

## More than one deployment in an account

A deployment is one file, `deploy.<name>.env`, and `<name>` is the deployment's name. `first` is the first one, with the plain names. Another one has a name of yours, which goes on the end of everything it has in the account:

| `DEPLOY=` | File | Workers | Database |
|---|---|---|---|
| `first` | `deploy.first.env` | `httpdog-house-ui`, `httpdog-house-ingest` | `httpdog-house` |
| `team-a` | `deploy.team-a.env` | `httpdog-house-ui-team-a`, `httpdog-house-ingest-team-a` | `httpdog-house-team-a` |

So the name you give it is what tells its database apart. It is 1 to 32 of a-z, 0-9 and dash.

```bash
make setup  DEPLOY=team-a    # the first time, it writes the file: put two hostnames of its own in it, then run it again
make deploy DEPLOY=team-a    # later, to update it
```

- **Every command names its deployment**, the first one too: without `DEPLOY` a command stops and lists the deployments in the checkout. Before it asks for the yes, `make setup` lists the two Workers and the database it is about to make or use; every other command that reaches Cloudflare first says which file it read and which Workers it is about to act on.
- **Keep the name.** Under another name it is another deployment, with new Workers and a new database.
- **Start the file from the example**, as `make setup` does, never from another deployment's file: the `DATABASE_ID` in that one is that deployment's database. The commands of a deployment stop when another file in the checkout has the same `DATABASE_ID` or one of its hostnames, and `make setup` stops when the `DATABASE_ID` in the file is not the database the file's name gives.
- **Nothing is shared**: each has its own hostnames, `SECRETS_KEY`, sign-in rate limiter, accounts, keys and alerts, and with email notifications on, its own queue (`httpdog-house-notify-team-a`). Git ignores every `deploy.*.env`.

To bring every deployment in the checkout up to date:

```bash
git pull && for name in first team-a; do make deploy DEPLOY=$name || break; done
```

## Settings of the receiver

Two more values of `deploy.first.env`. Left empty, the default applies.

| Value | Default | Meaning |
|---|---|---|
| `RETENTION_DAYS` | `365` | How many days an alert is kept. Older ones are deleted once a day. `0` keeps alerts forever |
| `MAX_SKEW_SECS` | `300` | How far a request's timestamp may be from the receiver's clock, in seconds. A request outside it is refused |

```
RETENTION_DAYS=30
```

```bash
make deploy-ingest DEPLOY=first
```

A shorter time takes effect at the next daily run, which deletes what is now too old. Each deployment has its own values. Something that is not a whole number stops the deploy, so that a typing mistake cannot pass for the default.

## Email notifications

Off unless you turn them on. With them on, an email goes out within seconds of an alert, and after that at most one a minute however many arrive. It says how many alerts came from which instance and rule, and when, with links:

```
Subject: [httpdog-house] 37 new alerts: web-01, web-02

37 new alerts arrived between 2026-11-30 03:40:12 and 2026-11-30 03:44:58 UTC.

  31  web-01  env-probe
   4  web-01  login-bruteforce
   2  web-02  overload

The newest: https://alerts.example.com/alerts/18342
All alerts: https://alerts.example.com/
```

An email never has what the requests held (the message, the group, the log line). That is text a stranger chose, and an email from your own domain is believed. Nor does it have the entry path: the links answer "not found" in a browser that has not been to the sign-in address.

Cloudflare's Email Service sends them; its sending is in beta. Two things come first, in the Cloudflare dashboard under **Compute > Email Service**:

1. **Under Email Sending, onboard the domain of the address they come from**, a domain in this Cloudflare account. Cloudflare adds records under `cf-bounce.<domain>` (MX, SPF, DKIM) and leaves the domain's own MX records alone, so mail the domain receives now is not affected. **Check DMARC first:** if the domain has no DMARC record, onboarding adds one with `p=reject`, and mail that other services send in the domain's name without passing SPF or DKIM is then turned away. `dig +short TXT _dmarc.<domain>` prints the record when there is one.
2. **Under Email Routing > Destination Addresses, add the address they go to**, then verify it from the email Cloudflare sends there. Sending to a verified address is free on every plan.

Then put both in the deployment's file and deploy:

```
NOTIFY_FROM=alerts@example.com
NOTIFY_TO=you@example.com
```

```bash
make deploy DEPLOY=first
make notify-test DEPLOY=first SECRET=<a key's secret> INSTANCE=<a name the key lists>
```

`make deploy` makes the deployment's queue the first time, `httpdog-house-notify` (another deployment's ends in its name), and so does `make setup`. `make notify-test` sends one signed alert to the receiver, which stores it like any other, and an email should arrive within seconds. If none does, `make tail-ui` shows Email Service's reason, such as `E_SENDER_NOT_VERIFIED` (the domain is not onboarded) or `E_RECIPIENT_NOT_ALLOWED`. An email that is not sent is tried again a minute later, with the alerts that came since.

To turn them off, empty both values and run `make deploy`. The queue stays in the account, where it costs nothing; `bunx wrangler queues delete httpdog-house-notify` removes it.

What they cost on the paid plan, on top of what you pay already: nothing, in practice. Emails to a verified address are free and are not counted. Each running copy of the receiver sends at most one queue message every 5 seconds, 3 operations each, against a million operations included a month. The minute timer is about 43,000 short runs a month, against 10 million requests included.

## One step at a time

`make setup` runs these for you; each also works alone, with the same `DEPLOY` (`make login`, `make whoami` and `make dry-run` need none). `make` lists every command.

| Command | Does |
|---|---|
| `make login`, `make whoami` | Log in to Cloudflare; show which account is logged in |
| `make db-create` | Create the database; you put the id it prints in `deploy.first.env` |
| `make db-migrate` | Create or update the tables |
| `make notify-queue` | With email notifications on, make their queue if the account does not have it |
| `make secrets` | Give both Workers the same new `SECRETS_KEY`. Refuses when one is set, because a new key makes the stored signing secrets unreadable |
| `make admin NAME=you` | Create an admin, or give an account a new password |
| `make dry-run` | Bundle both Workers and check both configs without uploading |
| `make tail-ingest`, `make tail-ui` | Follow a Worker's live log |
| `make notify-test SECRET=... INSTANCE=...` | Send one signed test alert to the deployed receiver, through to the email |

## Cloudflare limits worth knowing

Check Cloudflare's own pages for today's numbers; this is what the design leans on.

- **Rows written.** An alert costs roughly 7 rows by D1's count (the row, its index entries and the two roll-ups), and deleting it later costs about the same again. The free plan's daily allowance of rows written is therefore the first limit a busy fleet meets.
- **Rows read.** Lists and counts read a page at a time. The exception is search, which is bounded: one request looks through at most 50,000 alerts.
- **CPU time.** Checking a password is deliberately slow. On the paid plan sign-in works. On the free plan a request gets 10 ms of CPU time, and a sign-in needs more than that; whether Cloudflare tolerates it there has not been tested. If sign-in fails with error 1102, that is the cause, and the paid plan is the fix.
- **Email Service** sends notifications, and its sending is in beta. Cloudflare has not published its daily limit; a new account starts with a low one that grows. At one email a minute at most, a deployment sends 1,440 a day in the worst case.
- Both Workers share one database, so both share its allowances.
