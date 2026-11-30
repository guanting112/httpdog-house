// A whole first deployment in one command (`make setup`), and safe to run again: every step looks
// at what is already there and does only what is missing.
//
//   before anything: the two hostnames of the deployment must be in deploy.local.env. Without them
//      it stops, having written the file if it was not there, and says what to put in it, and
//      what ENTRY_PATH and INGEST_PATH in the same file are
//   1. log in to Cloudflare if this machine is not logged in, then say which account that is, and
//      which two Workers and which database it is about to make or use, and go on only after a yes
//      (and note two new paths in deploy.local.env, unless it has them: the one address of the UI
//      that lets a browser in, and the one address the receiver takes alerts at)
//   2. create the D1 database and note its id in deploy.local.env
//   3. create the tables
//   4. with email notifications on (NOTIFY_FROM and NOTIFY_TO in the file), create their queue
//   5. upload the receiver, at its hostname
//   6. build and upload the UI, at its hostname
//   7. give both Workers the same new SECRETS_KEY
//   8. make the first admin
//
// `bun scripts/setup.ts queue` does step 4 alone, for `make deploy`: a deployment that turns
// notifications on later needs the queue before its receiver is uploaded.
//
// The file is the one scripts/deploy-config.ts reads; with DEPLOY_ENV=deploy.<name>.env it sets
// up another deployment in the same account, whose Workers and database end in -<name>. After
// this, `make deploy` is all an update needs.

import { closeSync, constants, existsSync, openSync, readdirSync, readFileSync, readSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { USERNAME } from '../server/utils/password'
import { isEntryPath, newEntryPath } from '../shared/door'
import { deploymentNames, entryUrl, HOSTNAMES_NEEDED, INGEST_DEPLOY, ingestUrl, LOCAL, LOCAL_EXAMPLE, otherDeployments, parseEnv, readDomains, readNotify, readSuffix, ROOT, sharedWith, suffixOf, UI_DEPLOY } from './deploy-config'

const WRANGLER = ['bunx', 'wrangler']
const MAKE = ['make', '--no-print-directory']

/** Everything setup does to the outside: the terminal, the commands it runs and the two files it touches */
export interface Shell {
  /** Runs a command on the terminal, so it can ask its own questions */
  run(command: string[]): Promise<{ code: number }>
  /** Runs a command without showing it and returns what it printed */
  capture(command: string[]): Promise<{ code: number; stdout: string; stderr: string }>
  /** CLOUDFLARE_ACCOUNT_ID of the environment: the account wrangler uses when the login reaches several */
  accountId?: string
  /** The answer typed on the terminal, or null when there is no terminal to type on */
  ask(question: string): string | null
  log(line: string): void
  read(path: string): string | null
  write(path: string, text: string): void
  /** The names of the files at the top of the checkout, where the other deployments' files are */
  files(): string[]
}

/**
 * Said together with the hostnames, while the file is open anyway: what the two paths in it are.
 * Someone who learns of them only at the end has missed the chance to pick names of their own,
 * and the receiver's is the one that is costly to change later. No path is in it.
 */
export const PATHS_NOTE = `While you are in that file, two more lines are worth knowing. Both may stay empty: \`make setup\`
writes 16 random characters into each. Or put a name of your own that nobody would guess
(8 to 64 letters, digits, dashes and underscores).

  ENTRY_PATH    the last piece of the address you will sign in at,
                https://<UI_DOMAIN>/<ENTRY_PATH>. It is the only way in: the hostname alone
                answers "not found".
  INGEST_PATH   a piece of the address httpdog sends to,
                https://<INGEST_DOMAIN>/<INGEST_PATH>/alerts. The receiver answers "not found"
                at every other. Settle it before a host sends to it: changing it later means
                changing it on every host.

\`make setup\` ends by showing both addresses, and \`make entry\` shows them again.`

/** A step that could not be done. The message says what to do about it */
export class SetupError extends Error {}

/** The file's text with KEY set to value: in place where the line exists, added at the end where it does not */
export function setEnvValue(text: string, key: string, value: string): string {
  // A line ends at \n and nowhere else, as parseEnv reads it. Every line for the key is set, since
  // the last one is the one that counts. The replacement is a function so that a $ in a value stays a $
  const line = new RegExp(`^${key}=[^\\n]*$`, 'gm')
  if (text.search(line) >= 0) return text.replace(line, () => `${key}=${value}`)
  return `${text}${text === '' || text.endsWith('\n') ? '' : '\n'}${key}=${value}\n`
}

/** The databases of the account in what `wrangler d1 list --json` printed, or undefined when it is not that */
export function readDatabases(listJson: string): { name: string; uuid: string }[] | undefined {
  try {
    const databases = JSON.parse(listJson) as unknown
    if (!Array.isArray(databases)) return undefined
    return (databases as { name?: unknown; uuid?: unknown }[]).flatMap(({ name, uuid }) => (typeof name === 'string' && typeof uuid === 'string' ? [{ name, uuid }] : []))
  } catch {
    return undefined
  }
}

/** The number in the one row a `SELECT count(*) AS n` printed through `wrangler d1 execute --json` */
export function readCount(executeJson: string): number | undefined {
  try {
    const n = (JSON.parse(executeJson) as { results?: { n?: unknown }[] }[])[0]?.results?.[0]?.n
    return typeof n === 'number' ? n : undefined
  } catch {
    return undefined
  }
}

export interface Login {
  email: string
  accounts: { name: string; id: string }[]
}

/** Who is logged in and which accounts they can reach, from what `wrangler whoami --json` printed */
export function readLogin(whoamiJson: string): Login | undefined {
  try {
    const who = JSON.parse(whoamiJson) as { loggedIn?: boolean; email?: unknown; accounts?: unknown }
    if (who.loggedIn !== true || !Array.isArray(who.accounts)) return undefined
    const accounts = (who.accounts as { name?: unknown; id?: unknown }[]).flatMap(({ name, id }) => (typeof name === 'string' && typeof id === 'string' ? [{ name, id }] : []))
    return { email: typeof who.email === 'string' ? who.email : 'an API token', accounts }
  } catch {
    return undefined
  }
}

/**
 * The queue of email notifications, made unless the account has it. The receiver's config names
 * it, and uploading the receiver fails while it does not exist. A queue has no secret in it and
 * nothing to lose, so there is nothing to ask before making one
 */
export async function ensureQueue(shell: Shell, name: string): Promise<void> {
  const info = await shell.capture([...WRANGLER, 'queues', 'info', name, '-c', INGEST_DEPLOY])
  if (info.code === 0) {
    shell.log(`the queue ${name} is there already`)
    return
  }
  // anything but "it is not there" (no network, no login) is said as it is, not answered with a create
  if (!`${info.stdout}\n${info.stderr}`.includes('does not exist')) {
    throw new SetupError(`Could not look up the queue ${name}.\n${info.stderr.trim()}`)
  }
  const created = await shell.run([...WRANGLER, 'queues', 'create', name, '-c', INGEST_DEPLOY])
  if (created.code !== 0) throw new SetupError(`Could not create the queue ${name}.`)
}

/**
 * The queue of a deployment's email notifications, when they are on; nothing when they are off.
 * `make deploy` runs this before it uploads the receiver
 */
export async function notifyQueue(shell: Shell, file = LOCAL): Promise<void> {
  const env = parseEnv(shell.read(file) ?? '')
  if (!readNotify(env, file)) return
  await ensureQueue(shell, deploymentNames(readSuffix(file, env)).queue)
}

/**
 * Said when another deployment's file is written: the file's name is the deployment's name, and
 * it is written down nowhere else
 */
export function namedAfter(file: string, suffix: string): string {
  const names = deploymentNames(suffix)
  return `This deployment's names come from the file's name: its Workers are ${names.ui} and ${names.ingest}, and its database is ${names.database}. Keep the file's name: under another one, it is another deployment.`
}

/** The file of the deployment to set up: deploy.local.env, unless DEPLOY_ENV names another */
export async function setup(shell: Shell, file = LOCAL): Promise<{ ui: string; receiver: string; notify: boolean }> {
  const nothingYet = (error: unknown) => new SetupError(`Nothing was set up yet.\n\n${error instanceof Error ? error.message : error}`)
  // The file's name first: it names the deployment, and a name of another shape is not one Git ignores
  let suffix: string | undefined
  try {
    suffix = suffixOf(file)
  } catch (error) {
    throw nothingYet(error)
  }

  // Before anything, and before anyone is asked anything: the two hostnames. They are the one thing
  // a person has to decide, and a deployment without them is not made
  if (shell.read(file) === null) {
    const example = shell.read(LOCAL_EXAMPLE)
    if (example === null) throw new SetupError(`${LOCAL_EXAMPLE} is missing; is this a complete checkout?`)
    shell.write(file, example)
    const named = suffix ? `\n\n${namedAfter(file, suffix)}` : ''
    throw new SetupError(`Nothing was set up yet. ${file} was written: what is yours about this deployment is kept there, and Git ignores it.${named}\n\n${HOSTNAMES_NEEDED}\n\n${PATHS_NOTE}\n\nThen run \`make setup\` again.`)
  }
  const values = () => parseEnv(shell.read(file) ?? '')
  const set = (key: string, value: string) => shell.write(file, setEnvValue(shell.read(file) ?? '', key, value))
  let domains: { uiDomain: string; ingestDomain: string }
  try {
    domains = readDomains(values())
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    // the note goes with the hostnames being missing, not with one of them being mistyped
    const note = message === HOSTNAMES_NEEDED ? `\n\n${PATHS_NOTE}` : ''
    throw new SetupError(`Nothing was set up yet.\n\n${message}${note}\n\nThen run \`make setup\` again.`)
  }
  // What else the checkout alone can tell, before Cloudflare is looked at: a NAME_SUFFIX of an
  // older file that disagrees with the file's name, a file that shares a database or a hostname
  // with another deployment's file, and the addresses of email notifications
  let notify: boolean
  try {
    suffix = readSuffix(file, values())
    const shared = sharedWith(file, values(), otherDeployments(file, shell.files(), shell.read))
    if (shared) throw new Error(shared)
    notify = readNotify(values(), file) !== undefined
  } catch (error) {
    throw nothingYet(error)
  }
  const names = deploymentNames(suffix)

  let step = 0
  const say = (title: string) => shell.log(`\n[${++step}/8] ${title}`)
  const must = async (command: string[], failure: string) => {
    const result = await shell.run(command)
    if (result.code !== 0) throw new SetupError(failure)
    return result
  }
  const count = async (sql: string) => {
    const result = await shell.capture([...WRANGLER, 'd1', 'execute', 'DB', '--remote', '-c', INGEST_DEPLOY, '--json', '--command', sql])
    const n = result.code === 0 ? readCount(result.stdout) : undefined
    if (n === undefined) throw new SetupError(`Could not read from the database.\n${result.stderr.trim()}`)
    return n
  }
  const again = 'Nothing is lost: run `make setup` again once that is sorted out, and it carries on from here.'

  // Which account, said out loud and agreed to before anything is created in it. "Already logged
  // in" is not an answer: a machine may be logged in to an account from another day's work
  say('Cloudflare account')
  const whoami = async () => {
    const result = await shell.capture([...WRANGLER, 'whoami', '--json'])
    return result.code === 0 ? readLogin(result.stdout) : undefined
  }
  let login = await whoami()
  if (!login) {
    await must([...WRANGLER, 'login'], 'Logging in to Cloudflare did not finish.')
    login = await whoami()
    if (!login) throw new SetupError('Could not read who is logged in to Cloudflare. `make whoami` shows what wrangler says.')
  }
  // A login that reaches several accounts does not say which one wrangler will use. It takes
  // CLOUDFLARE_ACCOUNT_ID, so that is asked for rather than guessed
  let target = login.accounts[0]
  if (login.accounts.length > 1) {
    target = login.accounts.find(({ id }) => id === shell.accountId)
    if (!target) {
      const list = login.accounts.map(({ name, id }) => `  ${id}  ${name}`).join('\n')
      throw new SetupError(`${login.email} can reach more than one Cloudflare account:\n${list}\nSay which one to use: CLOUDFLARE_ACCOUNT_ID=<id> make setup`)
    }
  }
  if (!target) throw new SetupError(`${login.email} has no Cloudflare account to deploy to.`)

  // Which database, looked up before the question so that the yes covers it too. One the file
  // names already has to be this deployment's: a file copied from another deployment's would put
  // a second pair of Workers on that deployment's database
  const listDatabases = async () => {
    const result = await shell.capture([...WRANGLER, 'd1', 'list', '--json'])
    const databases = result.code === 0 ? readDatabases(result.stdout) : undefined
    if (!databases) throw new SetupError(`Could not list the databases of the account.\n${result.stderr.trim()}`)
    return databases
  }
  const databases = await listDatabases()
  const noted = values().DATABASE_ID
  /** The id of the database the account already has under this deployment's name, when the file names none */
  let existing: string | undefined
  let database: string
  if (noted) {
    const found = databases.find(({ uuid }) => uuid === noted)
    if (!found) {
      throw new SetupError(
        `DATABASE_ID in ${file} is not a database of "${target.name}". If this deployment is in another account, log in to that one; if its database was deleted, empty DATABASE_ID and \`make setup\` makes a new one.`,
      )
    }
    if (found.name !== names.database) {
      throw new SetupError(
        `DATABASE_ID in ${file} is the database ${found.name}, and this deployment's is ${names.database}: the name follows from the file's name. Was ${file} copied from another deployment's file? A file for another deployment starts from ${LOCAL_EXAMPLE}: copy that over ${file} and put its two hostnames back in.`,
      )
    }
    database = `as in ${file}`
  } else {
    existing = databases.find(({ name }) => name === names.database)?.uuid
    database = existing ? 'one the account already has, used as it is' : 'to be created'
  }
  const width = Math.max(names.ui.length, names.ingest.length, names.database.length, notify ? names.queue.length : 0)
  shell.log(`${file}:`)
  shell.log(`  ${names.ui.padEnd(width)}  the UI, at ${domains.uiDomain}`)
  shell.log(`  ${names.ingest.padEnd(width)}  the receiver, at ${domains.ingestDomain}`)
  shell.log(`  ${names.database.padEnd(width)}  the database, ${database}`)
  if (notify) shell.log(`  ${names.queue.padEnd(width)}  the queue of email notifications, made if the account does not have it`)
  const answer = shell.ask(`Logged in as ${login.email}. Set up httpdog-house in "${target.name}"? (y/n): `)
  if (answer === null) throw new SetupError('There is no terminal to confirm the account on, so nothing was done. Run `make setup` in a terminal.')
  if (!/^y(es)?$/i.test(answer.trim())) {
    throw new SetupError('Stopped before changing anything. To use another login: `bunx wrangler logout`, then `make setup` again.')
  }

  // The entry path: the one address of the UI that answers a browser it has not seen. Made here
  // unless the file has one already, before anything is uploaded: no deploy goes on without it
  if (!values().ENTRY_PATH) {
    set('ENTRY_PATH', newEntryPath())
    shell.log(`noted a new entry path in ${file}: the UI will answer "not found" everywhere but there`)
  } else if (!isEntryPath(values().ENTRY_PATH)) {
    throw new SetupError(`ENTRY_PATH in ${file} must be 8 to 64 letters, digits, dashes and underscores. Empty it and \`make setup\` writes a new one.`)
  }
  // And the same for the receiver: the piece of its address that nobody would guess
  if (!values().INGEST_PATH) {
    set('INGEST_PATH', newEntryPath())
    shell.log(`noted a new path for the receiver in ${file}: it will take alerts at that address and answer "not found" at every other`)
  } else if (!isEntryPath(values().INGEST_PATH)) {
    throw new SetupError(`INGEST_PATH in ${file} must be 8 to 64 letters, digits, dashes and underscores. Empty it and \`make setup\` writes a new one.`)
  }

  say('Database')
  if (noted) {
    shell.log(`already in ${file}`)
  } else {
    const name = names.database
    let id = existing
    if (id) {
      shell.log(`using the database ${name} the account already has`)
    } else {
      // --update-config=false: wrangler would otherwise offer to write the id into wrangler.jsonc, which is committed
      await must([...WRANGLER, 'd1', 'create', name, '--update-config=false'], `Could not create the database ${name}. ${again}`)
      id = (await listDatabases()).find((listed) => listed.name === name)?.uuid
    }
    if (!id) throw new SetupError(`The database ${name} was created but is not in the account's list yet. ${again}`)
    set('DATABASE_ID', id)
    shell.log(`noted its id in ${file}`)
  }

  say('Tables')
  await must([...MAKE, 'db-migrate'], `Could not create the tables. ${again}`)

  // Before the receiver: its config names the queue, and uploading it fails without one
  say('Email notifications')
  if (notify) {
    await ensureQueue(shell, names.queue).catch((error: Error) => {
      throw new SetupError(`${error.message} ${again}`)
    })
  } else {
    shell.log(`off: NOTIFY_FROM and NOTIFY_TO in ${file} are empty (docs/deploying.md, "Email notifications")`)
  }

  // Cloudflare makes the DNS record and the certificate of each hostname as its Worker is uploaded
  say('Receiver')
  await must([...MAKE, 'deploy-ingest'], `Could not upload the receiver. ${again}`)

  say('UI')
  await must([...MAKE, 'deploy-ui'], `Could not build and upload the UI. ${again}`)

  say('The key that encrypts stored secrets')
  const hasKey = async (config: string) => {
    const result = await shell.capture([...WRANGLER, 'secret', 'list', '-c', config])
    if (result.code !== 0) throw new SetupError(`Could not list the secrets of a Worker.\n${result.stderr.trim()}`)
    return result.stdout.includes('SECRETS_KEY')
  }
  const [ingestHas, uiHas] = [await hasKey(INGEST_DEPLOY), await hasKey(UI_DEPLOY)]
  if (ingestHas && uiHas) {
    shell.log('both Workers have one already')
  } else if (!ingestHas && !uiHas) {
    await must([...MAKE, 'secrets'], `Could not set SECRETS_KEY. ${again}`)
  } else {
    // Half done: one Worker has a key nobody can read back, so both get a new one. That is only
    // harmless while nothing has been encrypted with the old one
    if ((await count('SELECT count(*) AS n FROM signing_keys')) > 0) {
      throw new SetupError(
        'Only one of the two Workers has SECRETS_KEY, and signing keys are already stored. A new key makes them unreadable:\n' +
          'run `make secrets FORCE=1`, then make the keys again on the keys page with "use one I already have".',
      )
    }
    await must([...MAKE, 'secrets', 'FORCE=1'], `Could not set SECRETS_KEY. ${again}`)
  }

  say('First admin')
  if ((await count("SELECT count(*) AS n FROM users WHERE role = 'admin'")) > 0) {
    shell.log('there is one already (`make admin NAME=you` gives an account a new password)')
  } else {
    const later = 'Everything else is in place: run `make admin NAME=you` to make the first admin.'
    let name = ''
    // Asked again after an answer that is not a name, an empty one included, but not for ever
    for (let attempt = 0; !USERNAME.test(name); attempt++) {
      if (attempt === 5) throw new SetupError(`No usable name was given. ${later}`)
      const answer = shell.ask('Username for the first admin (a-z, 0-9, dot, dash, underscore): ')
      // No terminal to answer on (a script, a pipe): the password could not be asked for either
      if (answer === null) throw new SetupError(`There is no admin yet, and nobody to ask for a name. ${later}`)
      name = answer.trim().toLowerCase()
    }
    await must(['bun', 'scripts/create-admin.ts', name, '--remote'], `The admin was not created. ${later}`)
  }

  return {
    ui: entryUrl({ uiDomain: domains.uiDomain, entryPath: values().ENTRY_PATH! }),
    receiver: ingestUrl({ ingestDomain: domains.ingestDomain, ingestPath: values().INGEST_PATH! }),
    notify,
  }
}

/**
 * Said at the end when notifications are on. Two things only a person can do, in the dashboard:
 * Cloudflare has them in no command that setup could run
 */
export const NOTIFY_NOTE = `  Email notifications are on. Before the first one can arrive, in the Cloudflare dashboard
  (Compute > Email Service):
    - under Email Sending, onboard the domain of NOTIFY_FROM. If that domain has no DMARC record,
      this adds one with p=reject, and mail that other services send in the domain's name may then
      be turned away: \`dig +short TXT _dmarc.<domain>\` shows whether it has one
    - under Email Routing > Destination Addresses, add NOTIFY_TO, then open the email Cloudflare
      sends there and verify it
  Then \`make notify-test SECRET=<a key's secret> INSTANCE=<a name it lists>\` sends an alert through.`

/**
 * Throws away what was typed before a question was asked. The steps take a while, and an Enter
 * pressed during one of them would otherwise be read as the answer to the next question.
 */
function discardTypedAhead() {
  let tty: number
  try {
    tty = openSync('/dev/tty', constants.O_RDONLY | constants.O_NONBLOCK)
  } catch {
    return
  }
  try {
    const waiting = Buffer.alloc(1024)
    while (readSync(tty, waiting) > 0);
  } catch {
    // nothing more is waiting: reading would have had to wait
  } finally {
    closeSync(tty)
  }
}

/** The real thing: commands run in the repository, on this terminal */
export function terminal(): Shell {
  return {
    async run(command) {
      const child = Bun.spawn(command, { cwd: ROOT, stdio: ['inherit', 'inherit', 'inherit'] })
      return { code: await child.exited }
    },
    async capture(command) {
      const child = Bun.spawn(command, { cwd: ROOT, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' })
      const [stdout, stderr] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()])
      return { code: await child.exited, stdout, stderr }
    },
    ask(question) {
      if (!process.stdin.isTTY) return null
      discardTypedAhead()
      // prompt() gives null for an empty line too. On a terminal that is an answer, an empty one
      return prompt(question) ?? ''
    },
    accountId: process.env.CLOUDFLARE_ACCOUNT_ID || undefined,
    log: (line) => console.log(line),
    read: (path) => (existsSync(resolve(ROOT, path)) ? readFileSync(resolve(ROOT, path), 'utf8') : null),
    write: (path, text) => writeFileSync(resolve(ROOT, path), text),
    files: () => readdirSync(ROOT),
  }
}

if (import.meta.main && process.argv[2] === 'queue') {
  try {
    await notifyQueue(terminal(), LOCAL)
  } catch (error) {
    console.error(`error: ${error instanceof Error ? error.message : error}`)
    process.exit(1)
  }
} else if (import.meta.main) {
  try {
    const { ui, receiver, notify } = await setup(terminal(), LOCAL)
    console.log('\nDone.')
    console.log(`  Sign in:         ${ui}`)
    console.log(`  httpdog POSTs:   ${receiver}`)
    console.log('')
    console.log('  Keep the sign-in address: it is the only one that lets a browser in. The hostname alone,')
    console.log('  and every other address, answers "not found" until a browser has been there once.')
    console.log('  The receiver takes alerts at its address only; the keys page shows it for each host.')
    console.log(`  Both are in ${LOCAL}; \`make entry\` shows them again.`)
    console.log('  A new hostname can take a minute or two to answer, while its certificate is made.')
    console.log('  Next: on the keys page, make a key and follow "set up a host".')
    console.log('  Later: `git pull && make deploy` brings a deployment up to date.')
    if (notify) console.log(`\n${NOTIFY_NOTE}`)
  } catch (error) {
    // A SetupError, or what deploy-config.ts says about a value in the file
    console.error(`\nerror: ${error instanceof Error ? error.message : error}`)
    process.exit(1)
  }
}
