# Changelog

Notable changes in each version. A version is a tag on `main`, such as `v0.1.0`, with a GitHub release that carries its section from this file. Add a line under Unreleased for anything someone who runs a deployment would notice.

## [Unreleased]

## [0.3.2] - 2026-12-01

Email notifications no longer stop after alerts are deleted. To update: `git pull`, `make deploy DEPLOY=first`. wrangler asks before it applies the new migration, which copies the alerts table once; nothing else about a deployment changes.

### Fixed

- **Email notifications no longer stop after alerts are deleted.** A new alert took the number of a deleted one, so once the newest alerts were gone, by hand or by the daily clean-up emptying the table of a deployment that had nothing for longer than it keeps alerts, the next ones were taken for alerts already emailed and nothing was sent. The alert list open in a browser missed them the same way until it was reloaded, and a link in an older email could open another alert. An alert's number is now never used again. `make deploy` applies the change, a migration that copies the alerts table once; a deployment that has stopped sending emails for this reason sends them again from the next alert.

### Changed

- Nuxt 4.7.0, which brings Nitro 2.14.0, and newer versions of five other packages. The door was checked again with them: without the cookie, pages, files and API calls all still answer `404 not found`.

## [0.3.1] - 2026-12-01

Notification emails get a layout. To update: `git pull`, `make deploy DEPLOY=first`. Nothing else about a deployment changes.

### Changed

- Notification emails are laid out: the number of alerts, a table of instances and rules, and a button to the newest alert, in the pages' colours and in light or dark as the mail program is set. The plain text is still in the email, for the mail programs that show it, and says the same. Opening an email fetches nothing: it has no image and no font.

## [0.3.0] - 2026-12-01

Email notifications, and a deployment is named on every command, hence 0.3.0: `make deploy DEPLOY=first` where `make deploy` was, and `deploy.local.env` becomes `deploy.first.env`. To update: `git pull`, `mv deploy.local.env deploy.first.env`, `make deploy DEPLOY=first`. The deployed Workers behave as in 0.2.0 until notifications are turned on.

### Added

- Email notifications, off until a deployment turns them on with `NOTIFY_FROM` and `NOTIFY_TO` in its file. An email goes out within seconds of an alert, and after that at most one a minute, with the number of alerts from each instance and rule and links to them, never what the requests held. Cloudflare's Email Service sends them to an address verified in the account. The receiver rings a doorbell on a queue after it stores an alert, the UI Worker sends the email, and a timer every minute catches what a doorbell missed. See [docs/deploying.md](docs/deploying.md#email-notifications).
- `make notify-test DEPLOY=... SECRET=... INSTANCE=...` sends one signed alert to the deployed receiver, to see it through to the email.
- A new table, `notify_state`, which `make deploy` creates. It stays empty while notifications are off.

### Changed

- **Every command that reaches a deployment names it: `make deploy DEPLOY=first`.** A deployment has a name, and its file is `deploy.<name>.env`. Without `DEPLOY` a command no longer falls back to a file; it stops before anything and lists the deployments in the checkout. Local development, the checks and `make dry-run` need none. `DEPLOY_ENV=<file>` is no longer read, and is answered with the line to type instead.
- **The first deployment is called `first`, and its file `deploy.first.env`, not `deploy.local.env`.** To move an existing one: `mv deploy.local.env deploy.first.env`. Nothing changes in Cloudflare: its Workers and database keep their plain names. Until the file is renamed every command stops and says so. `local` can no longer be the name of a deployment.
- The example file is `deploy.env.example`, not `deploy.local.env.example`. It and what `make setup` prints are shorter.
- `make deploy` reads the deployment's file before it runs the checks, so a missing or wrong `DEPLOY` stops it at once.
- `make` lists the targets you use on a deployment first, then local development, the checks and the single steps.
- The README and docs/deploying.md say at the start to use the Workers Paid plan and to avoid the free one.
- `make deploy` and `make setup` make the queue of email notifications when they are on and the account does not have it, before the receiver is uploaded. With notifications off, nothing about a deployment changes.

## [0.2.0] - 2026-11-19

The deployed Workers behave the same as in 0.1.2. Another deployment in the same account is now named by its file instead of by `NAME_SUFFIX`, hence 0.2.0: a file whose `NAME_SUFFIX` is not its name stops until it is renamed. A single deployment in `deploy.local.env` goes on as before.

### Added

- A GitHub release comes with the source of its tag, `httpdog-house-vX.Y.Z.tar.gz`, and a signed record that this repository's `release.yml` made it from that tag. Check a downloaded archive with `gh attestation verify httpdog-house-vX.Y.Z.tar.gz -R guanting112/httpdog-house`.

### Changed

- Another deployment in the same account is named by its file: `make setup DEPLOY_ENV=deploy.team-a.env` makes the Workers `httpdog-house-ui-team-a` and `httpdog-house-ingest-team-a` and the database `httpdog-house-team-a`. `NAME_SUFFIX` is no longer read. A file whose `NAME_SUFFIX` matches its name goes on as before, and the line can go; a file whose `NAME_SUFFIX` does not stops every command and says what to rename it to. `deploy.local.env` keeps the plain names.
- The file `DEPLOY_ENV` names has to be `deploy.local.env` or `deploy.<name>.env`, the names Git ignores.
- `make setup` lists the two Workers and the database it is about to make or use before it asks for the yes, and stops there when the `DATABASE_ID` in the file is not that database, or not one of the account's.
- The commands of a deployment stop when another `deploy.*.env` in the checkout has the same `DATABASE_ID` or one of its hostnames. A file copied from another deployment's would otherwise put a second pair of Workers on that deployment's database.

### Documentation

- The README and `docs/` say the same things in fewer words, and `docs/development.md` now lists what has been checked on Cloudflare itself: `make setup` on a real account, the door and the receiver's path from outside, and that `/robots.txt` may be answered by Cloudflare.

## [0.1.2] - 2026-11-19

The deployed Workers behave the same as in 0.1.1.

### Changed

- The note `make setup` gives with the two hostnames now covers `INGEST_PATH` as well as `ENTRY_PATH`: the piece of the address httpdog sends to, best settled before a host sends to it.

## [0.1.1] - 2026-11-19

The deployed Workers behave the same as in 0.1.0. The changes are in `make setup` and the README.

### Changed

- When `make setup` stops to ask for the two hostnames, it also says what `ENTRY_PATH` in the same file is: the last piece of the address you will sign in at, and the only way in. It can be chosen then, or left empty for `make setup` to make.
- The paths `make setup` makes for `ENTRY_PATH` and `INGEST_PATH` are 16 random characters instead of 30, so an address is easier to pass on. Paths already in a `deploy.local.env` stay as they are.

### Documentation

- The README has a cover, and badges for the check workflow, the version, the license, the two OpenSSF results and where it runs.

## [0.1.0] - 2026-11-18

The first numbered release.

### Added

- **The receiver.** A Worker of its own that takes httpdog's alerts at one address, checks the HMAC-SHA256 signature and the timestamp of each, and stores it in D1. The same alert sent twice is stored once. What fails a check is refused, and the reason is kept for the **rejected** page.
- **The UI.** The alert list with filters, search and live arrival, one page per alert with its whole body, the last 24 hours in numbers, and the instances that have sent anything. In English and Traditional Chinese, dark and light.
- **Signing keys.** Made, renamed, disabled and deleted in the UI, each with the instances it may sign for; a name may hold `*`. Secrets are stored encrypted with a key only the two Workers hold.
- **Accounts.** Admins and viewers, with passwords stored as PBKDF2-HMAC-SHA256 and sign-in limited to 10 attempts a minute per address.
- **`make setup`.** One command for the first deployment: it logs in, asks which Cloudflare account, creates the database and its tables, uploads both Workers, sets their key and makes the first admin. `make deploy` after that.
- **Two hostnames of your own, and nothing to find at either.** The UI answers `not found` to every request from a browser that has not been to its sign-in address, and the receiver answers `not found` everywhere except at its own address.
- **More than one deployment in an account**, each from an env file of its own.
- **Retention.** Alerts are kept 365 days by default; `RETENTION_DAYS` changes it.

[Unreleased]: https://github.com/guanting112/httpdog-house/compare/v0.3.2...HEAD
[0.3.2]: https://github.com/guanting112/httpdog-house/releases/tag/v0.3.2
[0.3.1]: https://github.com/guanting112/httpdog-house/releases/tag/v0.3.1
[0.3.0]: https://github.com/guanting112/httpdog-house/releases/tag/v0.3.0
[0.2.0]: https://github.com/guanting112/httpdog-house/releases/tag/v0.2.0
[0.1.2]: https://github.com/guanting112/httpdog-house/releases/tag/v0.1.2
[0.1.1]: https://github.com/guanting112/httpdog-house/releases/tag/v0.1.1
[0.1.0]: https://github.com/guanting112/httpdog-house/releases/tag/v0.1.0
