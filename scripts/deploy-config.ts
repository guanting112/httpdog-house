// Keeps what is yours out of the repository. The real database id and your two hostnames live in
// deploy.first.env, which is not committed; this script puts them into the configs wrangler deploys
// from. The two wrangler.jsonc files that are committed keep their example values, so a clone of
// the repository never carries anybody's deployment.
//
// A deployment is always at two hostnames of your own, never on workers.dev: without UI_DOMAIN and
// INGEST_DOMAIN in the file, nothing here goes on.
//
//   bun scripts/deploy-config.ts check           stop unless the file is usable and the committed configs are still examples
//   bun scripts/deploy-config.ts configs         check, then write wrangler.deploy.json and ingest/wrangler.deploy.json
//   bun scripts/deploy-config.ts built           after `nuxt build`: name the files binding in .output/server/wrangler.json
//   bun scripts/deploy-config.ts ui              check, then put the values into .output/server/wrangler.json
//   bun scripts/deploy-config.ts database-name   print the name to create the database with
//   bun scripts/deploy-config.ts entry           print the two addresses: to sign in at, and for httpdog to send to
//   bun scripts/deploy-config.ts receiver-url    print the address httpdog sends to, alone (make notify-test)
//
// One file is one deployment, deploy.<name>.env, and <name> is the deployment's name. The first
// one is called "first" and has the plain names; another deployment in the same Cloudflare account
// has its name on the end of the names of its two Workers and its database. DEPLOY in the
// environment names the deployment (the Makefile passes it on: make deploy DEPLOY=first), and
// every command but `built` stops without it: nothing picks a deployment for you.
//
// The Makefile runs these; nothing here uploads anything. On a first deployment scripts/setup.ts
// fills in the rest of the file, once the two hostnames are in it.

import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, resolve } from 'node:path'
import { isEntryPath } from '../shared/door'

/** The database_id both committed configs ship with */
export const PLACEHOLDER = '00000000-0000-0000-0000-000000000000'

export const ROOT = resolve(import.meta.dir, '..')
/** The name of the first deployment, the one whose Workers and database have the plain names */
export const FIRST = 'first'
/** Its file */
export const FIRST_FILE = 'deploy.first.env'
/** What the first deployment's file was called before deployments were named on every command */
export const OLD_FIRST_FILE = 'deploy.local.env'
export const EXAMPLE_FILE = 'deploy.env.example'
const UI_TEMPLATE = 'wrangler.jsonc'
const INGEST_TEMPLATE = 'ingest/wrangler.jsonc'
/** Each next to its template, so the paths inside (src/index.ts, ../migrations) mean the same */
export const UI_DEPLOY = 'wrangler.deploy.json'
export const INGEST_DEPLOY = 'ingest/wrangler.deploy.json'
/** What `nuxt build` generates from wrangler.jsonc, and what `wrangler deploy` uploads the UI from */
const UI_BUILT = '.output/server/wrangler.json'

export type Worker = 'ui' | 'ingest'

export interface DeployValues {
  databaseId: string
  /** Added to the names of both Workers and the database: what tells two deployments in one account apart */
  suffix?: string
  /** The hostname people sign in at */
  uiDomain: string
  /** The hostname httpdog POSTs to. The receiver's address follows from it: https://<it>/alerts */
  ingestDomain: string
  /** The one path of the UI that lets a browser in (shared/door.ts): the sign-in address is https://<uiDomain>/<it> */
  entryPath: string
  /** The piece of the receiver's address nobody would guess: httpdog POSTs to https://<ingestDomain>/<it>/alerts */
  ingestPath: string
  /** Settings of the receiver, as the whole numbers they are written as; undefined leaves the default of ingest/wrangler.jsonc */
  retentionDays?: string
  maxSkewSecs?: string
  /** Email notifications: who they come from and who they go to. Undefined when they are off */
  notify?: { from: string; to: string }
}

export interface WranglerConfig {
  name?: string
  assets?: { binding?: string; run_worker_first?: unknown; [key: string]: unknown }
  d1_databases?: { database_name?: string; database_id?: string }[]
  ratelimits?: { namespace_id?: string }[]
  vars?: Record<string, string>
  routes?: unknown
  workers_dev?: boolean
  preview_urls?: boolean
  [key: string]: unknown
}

/** KEY=value lines; blank lines and lines starting with # are skipped, quotes around a value dropped */
export function parseEnv(text: string): Record<string, string> {
  const values: Record<string, string> = {}
  for (const raw of text.split('\n')) {
    const line = raw.trim()
    const equals = line.indexOf('=')
    if (!line || line.startsWith('#') || equals < 1) continue
    const value = line.slice(equals + 1).trim()
    values[line.slice(0, equals).trim()] = /^(["']).*\1$/.test(value) ? value.slice(1, -1) : value
  }
  return values
}

const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i
/** Short enough that the longer Worker name stays within the 63 characters a Worker's name may have */
const SUFFIX = /^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/
/** What a deployment's file is called. Every such name is one .gitignore keeps out of the repository */
const DEPLOY_FILE = /^deploy\.(.+)\.env$/

/** Whether this is the name of a deployment's file, deploy.<something>.env, wherever it is */
export const isDeployFile = (file: string) => DEPLOY_FILE.test(basename(file))

/** The file of the deployment called `name` */
export const fileOf = (name: string) => `deploy.${name}.env`
/** The name of a deployment, from its file */
export const nameOf = (file: string) => DEPLOY_FILE.exec(basename(file))?.[1] ?? file
/** The line to type for a target of the deployment whose file this is */
export const makeCommand = (target: string, file: string) => `make ${target} DEPLOY=${nameOf(file)}`

/**
 * The file of the deployment a command is for, from the name it was given: DEPLOY=<name>. There
 * is no default: with more than one deployment, the one a default picks can be the wrong one, and
 * the command then changes it. `files` are those of the checkout, listed to choose from; `goal` is
 * the make target that was asked for, for the line to type. DEPLOY_ENV is how a file was named
 * before, and deploy.local.env what the first deployment's was called: each is answered with
 * what to do instead.
 */
export function deployFile(env: { DEPLOY?: string; DEPLOY_ENV?: string }, files: string[], goal = '<target>'): string {
  const target = goal || '<target>'
  const given = env.DEPLOY || undefined
  if (files.includes(OLD_FIRST_FILE)) {
    const both = files.includes(FIRST_FILE) ? ` ${FIRST_FILE} is here too, and only one can be the first deployment's: move the other out of the checkout.` : ''
    throw new Error(`${OLD_FIRST_FILE} is now ${FIRST_FILE}. Rename it: mv ${OLD_FIRST_FILE} ${FIRST_FILE}\nNothing changes in Cloudflare. Then: make ${target} DEPLOY=${given ?? FIRST}${both}`)
  }
  if (!given) {
    if (env.DEPLOY_ENV) throw new Error(`DEPLOY_ENV is now DEPLOY, and takes the deployment's name: make ${target} DEPLOY=${isDeployFile(env.DEPLOY_ENV) ? nameOf(env.DEPLOY_ENV).replace(/^local$/, FIRST) : '<name>'}`)
    const found = files.filter(isDeployFile).map(nameOf).sort()
    // one of several is not suggested: copying the line would pick it without looking
    const example = found.length === 0 ? FIRST : found.length === 1 ? found[0] : '<name>'
    const have = found.length ? `In this checkout: ${found.map((name) => `${name} (${fileOf(name)})`).join(', ')}` : `None is in this checkout yet. The first deployment is called ${FIRST}; another one takes a name of yours`
    throw new Error(`Which deployment? Name it: make ${target} DEPLOY=${example}\n${have}`)
  }
  if (isDeployFile(given)) throw new Error(`DEPLOY takes the deployment's name, not its file: make ${target} DEPLOY=${nameOf(given)}`)
  return fileOf(given)
}

/**
 * The suffix of a deployment, from its file's name: none for deploy.first.env, <name> for
 * deploy.<name>.env. It goes on the end of the names of both Workers and the database, which is
 * what tells two deployments in one account apart. Taken from the name, there is nothing else to
 * keep in step with it; a file under another name is another deployment.
 */
export function suffixOf(file: string): string | undefined {
  const name = DEPLOY_FILE.exec(basename(file))?.[1]
  if (name === undefined) throw new Error(`${file} is not the name of a deployment's file. The first deployment's is ${FIRST_FILE}; another one in the same account has deploy.<name>.env, such as deploy.team-a.env`)
  if (name === FIRST) return undefined
  // what the first deployment was called: as a name of another one it would be mistaken for it
  if (name === 'local') throw new Error(`The first deployment is called ${FIRST} now, and its file ${FIRST_FILE}: DEPLOY=${FIRST}. "local" is not a name a deployment can have`)
  if (!SUFFIX.test(name)) throw new Error(`"${name}" goes on the end of the names of the deployment's Workers and database, so it is 1 to 32 of a-z, 0-9 and dash, not starting or ending with a dash`)
  return name
}

/**
 * The suffix, and the file agrees with it. NAME_SUFFIX was where it was set before the file's name
 * gave it: a file whose NAME_SUFFIX says otherwise has Workers and a database by that name already,
 * and reading the name alone would quietly make a new deployment beside them.
 */
export function readSuffix(file: string, env: Record<string, string>): string | undefined {
  const suffix = suffixOf(file)
  const said = env.NAME_SUFFIX || undefined
  if (said !== undefined && said !== suffix) {
    throw new Error(`NAME_SUFFIX=${said} in ${file} is no longer read: the file's name gives the suffix now. This deployment's Workers and database end in -${said}, so rename the file deploy.${said}.env, name it on every command (DEPLOY=${said}), and take out the NAME_SUFFIX line`)
  }
  return suffix
}

const withSuffix = (name: string | undefined, suffix: string | undefined) => (name && suffix ? `${name}-${suffix}` : name)

/**
 * A rate limiter's namespace_id for a deployment with a suffix. Limiters with the same id share
 * their counts across the account, so each deployment needs its own; this one follows from the
 * suffix (FNV-1a), which keeps it the same from one deploy to the next.
 */
export function limiterNamespace(base: string, suffix: string): string {
  let hash = 0x811c9dc5
  for (const byte of new TextEncoder().encode(`${base}:${suffix}`)) hash = Math.imul(hash ^ byte, 0x01000193) >>> 0
  return String(100_000 + (hash % 900_000))
}
const HOSTNAME = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/i

/** Said wherever the two hostnames are missing: by `make setup` before it starts, and by every deploy */
export const hostnamesNeeded = (file: string) => `Put two hostnames of your own in ${file}:

  UI_DOMAIN=alerts.example.com       where you sign in
  INGEST_DOMAIN=hook.example.com     where httpdog sends alerts

Each under a domain in this Cloudflare account, with no DNS record yet.`

/**
 * The two hostnames of a deployment, checked. Both are required: there is no deployment without
 * them. Read on their own by scripts/setup.ts, before there is a database to name.
 */
export function readDomains(env: Record<string, string>, file: string): { uiDomain: string; ingestDomain: string } {
  const read = (name: 'UI_DOMAIN' | 'INGEST_DOMAIN') => {
    const value = env[name] ?? ''
    if (value && !HOSTNAME.test(value)) throw new Error(`${name} in ${file} must be a hostname alone, like alerts.example.com`)
    return value.toLowerCase()
  }
  const uiDomain = read('UI_DOMAIN')
  const ingestDomain = read('INGEST_DOMAIN')
  if (!uiDomain || !ingestDomain) throw new Error(hostnamesNeeded(file))
  if (uiDomain === ingestDomain) throw new Error(`UI_DOMAIN and INGEST_DOMAIN in ${file} are the same. Each Worker needs a hostname of its own`)
  return { uiDomain, ingestDomain }
}

/** Where httpdog should POST: the one address the receiver answers at */
export const ingestUrl = (values: { ingestDomain: string; ingestPath: string }) => `https://${values.ingestDomain}/${values.ingestPath}/alerts`

/** Where a person goes to sign in: the one address of the UI that answers a browser it has not seen */
export const entryUrl = (values: { uiDomain: string; entryPath: string }) => `https://${values.uiDomain}/${values.entryPath}`

/** The values of a deployment's file, checked. Throws with a message meant for the terminal */
export function readValues(env: Record<string, string>, file: string): DeployValues {
  const suffix = readSuffix(file, env)
  // the hostnames first: they are what a person has to decide, the rest setup fills in
  const { uiDomain, ingestDomain } = readDomains(env, file)
  const databaseId = env.DATABASE_ID ?? ''
  if (!databaseId || databaseId === PLACEHOLDER) throw new Error(`DATABASE_ID is not set in ${file}. For a first deployment, run \`${makeCommand('setup', file)}\`: it creates the database and fills it in`)
  if (!UUID.test(databaseId)) throw new Error(`DATABASE_ID in ${file} does not look like a D1 database id`)

  // Without it the UI would answer at its bare hostname, to anyone who comes across the name
  const entryPath = env.ENTRY_PATH ?? ''
  if (!entryPath) throw new Error(`ENTRY_PATH is not set in ${file}. \`${makeCommand('setup', file)}\` writes a new one and carries on from where a deployment is; or put a name of your own there that nobody would guess`)
  if (!isEntryPath(entryPath)) throw new Error(`ENTRY_PATH in ${file} must be 8 to 64 letters, digits, dashes and underscores: it is one piece of an address, https://<UI_DOMAIN>/<ENTRY_PATH>`)

  // The same for the receiver, which would otherwise take requests from anyone at /alerts
  const ingestPath = env.INGEST_PATH ?? ''
  if (!ingestPath) throw new Error(`INGEST_PATH is not set in ${file}. \`${makeCommand('setup', file)}\` writes a new one and carries on from where a deployment is; or put a name of your own there that nobody would guess. Hosts that already send alerts need the new address afterwards`)
  if (!isEntryPath(ingestPath)) throw new Error(`INGEST_PATH in ${file} must be 8 to 64 letters, digits, dashes and underscores: it is one piece of an address, https://<INGEST_DOMAIN>/<INGEST_PATH>/alerts`)

  // The receiver falls back to its default for a setting it cannot read, which would hide a typing
  // mistake until alerts were deleted sooner or later than meant. So a mistake stops the deploy here
  const wholeNumber = (name: 'RETENTION_DAYS' | 'MAX_SKEW_SECS', least: number, meaning: string) => {
    const value = env[name]
    if (!value) return undefined
    if (!/^\d{1,9}$/.test(value) || Number(value) < least) throw new Error(`${name} in ${file} must be a whole number of ${least} or more: ${meaning}`)
    return String(Number(value))
  }
  const retentionDays = wholeNumber('RETENTION_DAYS', 0, 'the days an alert is kept, or 0 to keep alerts forever')
  const maxSkewSecs = wholeNumber('MAX_SKEW_SECS', 1, "the seconds a request's timestamp may be from the receiver's clock")

  return { databaseId, suffix, uiDomain, ingestDomain, entryPath, ingestPath, retentionDays, maxSkewSecs, notify: readNotify(env, file) }
}

/** One address, as an email's From or To takes it: no name, no brackets, no list */
const EMAIL_ADDRESS = /^[^\s@<>(),;:"\\[\]]+@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/i

/**
 * Email notifications: on with both addresses, off with neither. Read on its own by
 * scripts/setup.ts, which makes the queue they need
 */
export function readNotify(env: Record<string, string>, file: string): DeployValues['notify'] {
  const from = env.NOTIFY_FROM ?? ''
  const to = env.NOTIFY_TO ?? ''
  if (!from && !to) return undefined
  if (!from || !to) throw new Error(`Email notifications need both NOTIFY_FROM and NOTIFY_TO in ${file}, or neither: ${from ? 'NOTIFY_TO' : 'NOTIFY_FROM'} is empty`)
  for (const [name, value] of [['NOTIFY_FROM', from], ['NOTIFY_TO', to]] as const) {
    if (!EMAIL_ADDRESS.test(value)) throw new Error(`${name} in ${file} must be one email address alone, like alerts@example.com`)
  }
  return { from, to }
}

/** The queue of a deployment's email notifications: named after its database, as the Workers are after theirs */
const notifyQueue = (databaseName: string | undefined, suffix: string | undefined) => withSuffix(`${databaseName}-notify`, suffix)

/** A copy of a Worker's config with the values in place of the examples */
export function applyValues(config: WranglerConfig, values: DeployValues, worker: Worker): WranglerConfig {
  const { suffix } = values
  const result: WranglerConfig = {
    ...config,
    name: withSuffix(config.name, suffix),
    d1_databases: (config.d1_databases ?? []).map((database) => ({
      ...database,
      database_name: withSuffix(database.database_name, suffix),
      database_id: values.databaseId,
    })),
  }
  if (suffix && config.ratelimits) {
    result.ratelimits = config.ratelimits.map((limiter) => ({ ...limiter, namespace_id: limiterNamespace(limiter.namespace_id ?? '', suffix) }))
  }
  if (worker === 'ui') result.vars = { ...config.vars, INGEST_URL: ingestUrl(values), ENTRY_PATH: values.entryPath }
  if (worker === 'ingest') {
    result.vars = {
      ...config.vars,
      INGEST_PATH: values.ingestPath,
      ...(values.retentionDays ? { RETENTION_DAYS: values.retentionDays } : {}),
      ...(values.maxSkewSecs ? { MAX_SKEW_SECS: values.maxSkewSecs } : {}),
    }
  }
  // Email notifications: the receiver rings the doorbell on the deployment's queue, and the UI
  // reads what is new and sends the email, on a message or once a minute (server/plugins/notify.ts).
  // The UI's binding can send from the one address to the other, and to nobody else
  if (values.notify) {
    const queue = notifyQueue(config.d1_databases?.[0]?.database_name, suffix)
    if (worker === 'ui') {
      result.vars = { ...result.vars, NOTIFY_FROM: values.notify.from, NOTIFY_TO: values.notify.to, UI_ORIGIN: `https://${values.uiDomain}` }
      result.send_email = [{ name: 'EMAIL', allowed_sender_addresses: [values.notify.from], allowed_destination_addresses: [values.notify.to] }]
      result.queues = { consumers: [{ queue, max_batch_size: 100, max_batch_timeout: 1 }] }
      result.triggers = { crons: ['* * * * *'] }
    } else {
      result.queues = { producers: [{ binding: 'NOTIFY', queue }] }
    }
  }
  // A Custom Domain: Cloudflare makes the DNS record and the certificate for the hostname. The
  // Worker answers there and nowhere else, so its workers.dev address and preview addresses are off
  result.routes =[{ pattern: worker === 'ui' ? values.uiDomain : values.ingestDomain, custom_domain: true }]
  result.workers_dev = false
  result.preview_urls = false
  return result
}

/** What the files of public/ are bound as in the built UI Worker (server/middleware/01.door.ts reads it) */
export const FILES_BINDING = 'FILES'

/**
 * The built config of the UI Worker with its files behind the door. Nitro's Worker entry hands a
 * file to whoever asks as soon as it finds a binding called ASSETS, before any middleware runs,
 * and Nitro writes that name into the config it generates. Under another name, every request
 * reaches the door first. Throws when the config would let files past it.
 */
export function behindTheDoor(built: WranglerConfig): WranglerConfig {
  if (built.assets?.run_worker_first !== true) {
    throw new Error('the built config does not send every request to the Worker first (assets.run_worker_first in wrangler.jsonc): the files of the UI would be handed to anyone')
  }
  return { ...built, assets: { ...built.assets, binding: FILES_BINDING } }
}

/**
 * Why this deployment's file cannot go on beside another deployment's file, or null when it can.
 * A file copied from another deployment's, instead of from the example, carries that deployment's
 * database: two pairs of Workers on one database share its accounts and alerts, and each pair's
 * SECRETS_KEY cannot read the signing keys the other stored. Which of the two is the copy cannot be
 * told from here, so the reason names both.
 */
export function sharedWith(file: string, env: Record<string, string>, others: { file: string; env: Record<string, string> }[]): string | null {
  const hostnames = (values: Record<string, string>) => [values.UI_DOMAIN, values.INGEST_DOMAIN].filter((name): name is string => !!name).map((name) => name.toLowerCase())
  const id = env.DATABASE_ID
  const ours = hostnames(env)
  for (const other of others) {
    if (id && id !== PLACEHOLDER && other.env.DATABASE_ID === id) {
      return `${file} and ${other.file} have the same DATABASE_ID: two deployments on one database would share its accounts, keys and alerts. One of the two files was copied from the other. Start that one again from ${EXAMPLE_FILE} and put its two hostnames back in; \`make setup\` then makes it a database of its own`
    }
    const both = ours.find((name) => hostnames(other.env).includes(name))
    if (both) return `${both} is in both ${file} and ${other.file}. Each deployment is served from two hostnames of its own`
  }
  return null
}

/** The other deployments' files among these names, and what is in each */
export function otherDeployments(file: string, names: string[], read: (name: string) => string | null): { file: string; env: Record<string, string> }[] {
  const self = resolve(ROOT, file)
  return names.filter((name) => isDeployFile(name) && resolve(ROOT, name) !== self).map((name) => ({ file: name, env: parseEnv(read(name) ?? '') }))
}

/** What makes a committed config no longer an example, or null when it still is one */
export function leak(config: WranglerConfig): string | null {
  if ((config.d1_databases ?? []).some((database) => database.database_id !== PLACEHOLDER)) return 'a real database_id'
  if (config.routes !== undefined) return 'routes'
  if (config.vars?.INGEST_URL !== undefined && !config.vars.INGEST_URL.includes('.example.')) return 'a real INGEST_URL'
  if (config.vars?.ENTRY_PATH !== undefined) return 'an entry path'
  if (config.vars?.INGEST_PATH !== undefined) return "the receiver's path"
  // Only a deployment's generated config has these: they carry its two email addresses, and a
  // clone that had them would try to bind to a queue it does not have
  if (config.send_email !== undefined || config.queues !== undefined) return 'email notifications'
  if (['NOTIFY_FROM', 'NOTIFY_TO', 'UI_ORIGIN'].some((name) => config.vars?.[name] !== undefined)) return 'email notifications'
  return null
}

function readTemplate(path: string): WranglerConfig {
  return Bun.JSONC.parse(readFileSync(resolve(ROOT, path), 'utf8')) as WranglerConfig
}

function readFile(file: string): Record<string, string> {
  return parseEnv(readFileSync(resolve(ROOT, file), 'utf8'))
}

/** The names a deployment has in the account: the committed ones, plus the suffix */
export function deploymentNames(suffix: string | undefined): { ui: string; ingest: string; database: string; queue: string } {
  const ui = readTemplate(UI_TEMPLATE)
  return {
    ui: withSuffix(ui.name, suffix) ?? '',
    ingest: withSuffix(readTemplate(INGEST_TEMPLATE).name, suffix) ?? '',
    database: withSuffix(ui.d1_databases?.[0]?.database_name, suffix) ?? '',
    queue: notifyQueue(ui.d1_databases?.[0]?.database_name, suffix) ?? '',
  }
}

/** The name a deployment's database is created with: the committed one, plus the suffix */
export const databaseName = (suffix: string | undefined) => deploymentNames(suffix).database

function check(file: string): DeployValues {
  for (const path of [UI_TEMPLATE, INGEST_TEMPLATE]) {
    const found = leak(readTemplate(path))
    if (found) throw new Error(`${path} has ${found}. That file is committed: move the value to ${file} and put the example back`)
  }
  suffixOf(file)
  if (!existsSync(resolve(ROOT, file))) throw new Error(`${file} is missing. For a new deployment, run \`${makeCommand('setup', file)}\`: it writes the file and says what to put in it`)
  const env = readFile(file)
  const values = readValues(env, file)
  const shared = sharedWith(file, env, otherDeployments(file, readdirSync(ROOT), (name) => readFileSync(resolve(ROOT, name), 'utf8')))
  if (shared) throw new Error(shared)
  return values
}

/** A line of an older file that is no longer read, said once so that it does not sit there misleading */
function noteOldLines(file: string) {
  const env = readFile(file)
  if (env.INGEST_URL) console.log(`note: INGEST_URL in ${file} is no longer read. The receiver's address is https://<INGEST_DOMAIN>/<INGEST_PATH>/alerts; the line can go`)
  // one that says what the file's name says (readSuffix stops at one that does not)
  if (env.NAME_SUFFIX) console.log(`note: NAME_SUFFIX in ${file} is no longer read. The file's name gives the suffix; the line can go`)
}

function write(path: string, config: WranglerConfig) {
  writeFileSync(resolve(ROOT, path), JSON.stringify(config, null, 2) + '\n')
}

if (import.meta.main) {
  const command = process.argv[2]
  try {
    // every command but `built` is about one deployment, and is told which
    let chosen: string | undefined
    const file = () => (chosen ??= deployFile(process.env, readdirSync(ROOT), process.env.MAKE_GOAL))
    if (command === 'check') {
      check(file())
      noteOldLines(file())
    } else if (command === 'configs') {
      const values = check(file())
      noteOldLines(file())
      const ui = applyValues(readTemplate(UI_TEMPLATE), values, 'ui')
      const ingest = applyValues(readTemplate(INGEST_TEMPLATE), values, 'ingest')
      // Said every time: with more than one deployment, this is how to see which one is about to change
      // (the entry path is left out: this line ends up in scrollback and in pasted logs)
      // (and the addresses of email notifications: whether they are on is enough here)
      const notify = values.notify ? ', email notifications on' : ''
      console.log(`${file()}: ${ui.name} at ${values.uiDomain}, ${ingest.name} at ${values.ingestDomain}, database ${ingest.d1_databases?.[0]?.database_name}${notify}`)
      write(UI_DEPLOY, ui)
      write(INGEST_DEPLOY, ingest)
    } else if (command === 'entry') {
      const values = check(file())
      console.log(`sign in:        ${entryUrl(values)}`)
      console.log(`httpdog POSTs:  ${ingestUrl(values)}`)
    } else if (command === 'receiver-url') {
      console.log(ingestUrl(check(file())))
    } else if (command === 'database-name') {
      const named = file()
      console.log(databaseName(readSuffix(named, existsSync(resolve(ROOT, named)) ? readFile(named) : {})))
    } else if (command === 'built') {
      if (!existsSync(resolve(ROOT, UI_BUILT))) throw new Error(`${UI_BUILT} is missing: \`nuxt build\` has not run`)
      write(UI_BUILT, behindTheDoor(JSON.parse(readFileSync(resolve(ROOT, UI_BUILT), 'utf8')) as WranglerConfig))
    } else if (command === 'ui') {
      const values = check(file())
      if (!existsSync(resolve(ROOT, UI_BUILT))) throw new Error(`${UI_BUILT} is missing: build the UI first (make deploy-ui does both)`)
      const built = JSON.parse(readFileSync(resolve(ROOT, UI_BUILT), 'utf8')) as WranglerConfig
      // again here, so that a config built some other way is not uploaded with its files in the open
      write(UI_BUILT, applyValues(behindTheDoor(built), values, 'ui'))
    } else {
      throw new Error('usage: bun scripts/deploy-config.ts check | configs | built | ui | database-name | entry | receiver-url')
    }
  } catch (error) {
    console.error(`error: ${error instanceof Error ? error.message : error}`)
    process.exit(1)
  }
}
