import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { applyValues, behindTheDoor, deployFile, deploymentNames, makeCommand, entryUrl, ingestUrl, leak, limiterNamespace, FIRST_FILE, otherDeployments, parseEnv, PLACEHOLDER, readDomains, readNotify, readSuffix, readValues, sharedWith, suffixOf, type WranglerConfig } from '../scripts/deploy-config'

const ID = '0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0'
/** What every deployment has to have: its two hostnames */
const HOSTS = { UI_DOMAIN: 'alerts.example.com', INGEST_DOMAIN: 'hook.example.com' }
const ENTRY = 'a-name-nobody-would-guess'
const INGEST = 'another-name-not-to-guess'
/** Where httpdog POSTs, with those */
const ADDRESS = `https://hook.example.com/${INGEST}/alerts`
/** A file that is complete */
const FILE = { ...HOSTS, DATABASE_ID: ID, ENTRY_PATH: ENTRY, INGEST_PATH: INGEST }
const VALUES = { databaseId: ID, uiDomain: 'alerts.example.com', ingestDomain: 'hook.example.com', entryPath: ENTRY, ingestPath: INGEST }
const template = (path: string) => Bun.JSONC.parse(readFileSync(resolve(import.meta.dir, '..', path), 'utf8')) as WranglerConfig
/** Email notifications, on */
const NOTIFY = { from: 'alerts@example.com', to: 'you@example.com' }
/** The queue the receiver's generated config sends to */
const queueOf = (ingest: WranglerConfig) => (ingest.queues as { producers: { queue: string }[] }).producers[0]!.queue

describe('deploy.first.env', () => {
  test('reads KEY=value lines, skipping comments and blanks and dropping quotes', () => {
    expect(parseEnv(`# a comment\n\nDATABASE_ID=${ID}\nUI_DOMAIN="alerts.example.com"\n INGEST_DOMAIN = hook.example.com \nEMPTY=\n`)).toEqual({
      DATABASE_ID: ID,
      UI_DOMAIN: 'alerts.example.com',
      INGEST_DOMAIN: 'hook.example.com',
      EMPTY: '',
    })
  })

  test('needs a real database id', () => {
    expect(() => readValues({ ...HOSTS }, FIRST_FILE)).toThrow('DATABASE_ID is not set')
    expect(() => readValues({ ...HOSTS, DATABASE_ID: PLACEHOLDER }, FIRST_FILE)).toThrow('DATABASE_ID is not set')
    expect(() => readValues({ ...HOSTS, DATABASE_ID: 'httpdog-house' }, FIRST_FILE)).toThrow('does not look like')
    expect(readValues({ ...FILE, NAME_SUFFIX: '', RETENTION_DAYS: '', MAX_SKEW_SECS: '' }, FIRST_FILE)).toEqual(VALUES)
  })
})

describe('the two hostnames', () => {
  test('there is no deployment without both: nothing is read past them', () => {
    const incomplete: Record<string, string>[] = [{}, { UI_DOMAIN: 'alerts.example.com' }, { INGEST_DOMAIN: 'hook.example.com' }, { UI_DOMAIN: '', INGEST_DOMAIN: '' }]
    for (const env of incomplete) {
      expect(() => readDomains(env, FIRST_FILE)).toThrow('Put two hostnames of your own in deploy.first.env')
      // and the database id does not get a deploy past it
      expect(() => readValues({ ...env, DATABASE_ID: ID }, FIRST_FILE)).toThrow('Put two hostnames of your own in deploy.first.env')
    }
  })

  test('what is said when they are missing names both values and the file they go in', () => {
    const said = (() => {
      try {
        readDomains({}, FIRST_FILE)
      } catch (error) {
        return (error as Error).message
      }
    })()!
    expect(said).toContain('UI_DOMAIN=')
    expect(said).toContain('INGEST_DOMAIN=')
    expect(said).toContain('in deploy.first.env')
  })

  test('each is a hostname alone, and the two are different', () => {
    expect(() => readDomains({ ...HOSTS, UI_DOMAIN: 'https://alerts.example.com' }, FIRST_FILE)).toThrow('UI_DOMAIN')
    expect(() => readDomains({ ...HOSTS, INGEST_DOMAIN: 'hook.example.com/alerts' }, FIRST_FILE)).toThrow('INGEST_DOMAIN')
    expect(() => readDomains({ ...HOSTS, UI_DOMAIN: 'localhost' }, FIRST_FILE)).toThrow('UI_DOMAIN')
    expect(() => readDomains({ UI_DOMAIN: 'house.example.com', INGEST_DOMAIN: 'House.Example.com' }, FIRST_FILE)).toThrow('are the same')
    expect(readDomains({ UI_DOMAIN: 'Alerts.Example.com', INGEST_DOMAIN: 'hook.example.com' }, FIRST_FILE)).toEqual({ uiDomain: 'alerts.example.com', ingestDomain: 'hook.example.com' })
  })

  test('the address httpdog is given follows from the receiver hostname and its path, and from nothing else', () => {
    expect(ingestUrl(VALUES)).toBe(ADDRESS)
    // a line left by an older file is not read
    const values = readValues({ ...FILE, INGEST_URL: 'https://httpdog-house-ingest.someone.workers.dev/alerts' }, FIRST_FILE)
    expect(applyValues(template('wrangler.jsonc'), values, 'ui').vars).toMatchObject({ INGEST_URL: ADDRESS })
  })
})

describe('the entry path', () => {
  test('no deploy goes on without one: the UI would answer at its bare hostname', () => {
    const { ENTRY_PATH: _, ...without } = FILE
    expect(() => readValues(without, FIRST_FILE)).toThrow('ENTRY_PATH is not set')
    expect(() => readValues({ ...FILE, ENTRY_PATH: '' }, FIRST_FILE)).toThrow('ENTRY_PATH is not set')
    for (const bad of ['short', 'two/parts-here', 'with space1']) expect(() => readValues({ ...FILE, ENTRY_PATH: bad }, FIRST_FILE)).toThrow('ENTRY_PATH')
  })

  test('the UI gets it, the receiver does not, and the sign-in address ends in it', () => {
    expect(applyValues(template('wrangler.jsonc'), VALUES, 'ui').vars).toEqual({ INGEST_URL: ADDRESS, ENTRY_PATH: ENTRY })
    expect(applyValues(template('ingest/wrangler.jsonc'), VALUES, 'ingest').vars).toEqual({ MAX_SKEW_SECS: '300', RETENTION_DAYS: '365', INGEST_PATH: INGEST })
    expect(entryUrl(VALUES)).toBe(`https://alerts.example.com/${ENTRY}`)
  })

  test('the receiver has a path of its own, and no deploy goes on without it: it would take requests from anyone at /alerts', () => {
    const { INGEST_PATH: _, ...without } = FILE
    expect(() => readValues(without, FIRST_FILE)).toThrow('INGEST_PATH is not set')
    for (const bad of ['short', 'two/parts-here', 'alerts']) expect(() => readValues({ ...FILE, INGEST_PATH: bad }, FIRST_FILE)).toThrow('INGEST_PATH')
    // the receiver is told its path, the UI only the whole address to show
    expect(applyValues(template('ingest/wrangler.jsonc'), VALUES, 'ingest').vars?.INGEST_PATH).toBe(INGEST)
    expect(applyValues(template('wrangler.jsonc'), VALUES, 'ui').vars?.INGEST_PATH).toBeUndefined()
    // and the committed config has none
    const ingest = template('ingest/wrangler.jsonc')
    expect(ingest.vars?.INGEST_PATH).toBeUndefined()
    expect(leak({ ...ingest, vars: { ...ingest.vars, INGEST_PATH: INGEST } })).toBe("the receiver's path")
  })

  test('the committed config asks for every request to reach the Worker first, and has no entry path', () => {
    const ui = template('wrangler.jsonc')
    expect(ui.assets).toEqual({ run_worker_first: true })
    expect(ui.vars?.ENTRY_PATH).toBeUndefined()
    expect(leak({ ...ui, vars: { ...ui.vars, ENTRY_PATH: ENTRY } })).toBe('an entry path')
  })

  test('the built config keeps its files behind the door, or is not deployed', () => {
    // as Nitro writes it: the binding it would hand files out through, before the door
    const built = { name: 'httpdog-house-ui', assets: { run_worker_first: true, binding: 'ASSETS', directory: '../public' } }
    expect(behindTheDoor(built).assets).toEqual({ run_worker_first: true, binding: 'FILES', directory: '../public' })
    expect(behindTheDoor(behindTheDoor(built))).toEqual(behindTheDoor(built))
    expect(() => behindTheDoor({ name: 'x', assets: { binding: 'ASSETS', directory: '../public' } })).toThrow('handed to anyone')
    expect(() => behindTheDoor({ name: 'x' })).toThrow('handed to anyone')
  })
})

describe('which deployment', () => {
  const checkout = ['README.md', 'deploy.env.example', 'deploy.team-a.env', 'deploy.first.env', '.dev.vars']
  const said = (env: { DEPLOY?: string; DEPLOY_ENV?: string }, files: string[], goal?: string) => {
    try {
      return deployFile(env, files, goal)
    } catch (error) {
      return (error as Error).message
    }
  }

  test('is the one DEPLOY names: its file is deploy.<name>.env, whatever else the checkout has', () => {
    expect(deployFile({ DEPLOY: 'team-a' }, checkout, 'deploy')).toBe('deploy.team-a.env')
    expect(deployFile({ DEPLOY: 'first' }, [], 'setup')).toBe(FIRST_FILE)
    expect(makeCommand('deploy', 'deploy.team-a.env')).toBe('make deploy DEPLOY=team-a')
  })

  test('is never picked for you: without DEPLOY nothing goes on, and the deployments to choose from are listed', () => {
    for (const DEPLOY of [undefined, '']) expect(said({ DEPLOY }, checkout, 'deploy')).toStartWith('Which deployment?')
    // of several, none is put in the line to copy: that would be picking one
    expect(said({}, checkout, 'deploy')).toBe('Which deployment? Name it: make deploy DEPLOY=<name>\nIn this checkout: first (deploy.first.env), team-a (deploy.team-a.env)')
    expect(said({}, ['deploy.team-a.env'], 'tail-ui')).toStartWith('Which deployment? Name it: make tail-ui DEPLOY=team-a\n')
    expect(said({}, [], 'setup')).toStartWith('Which deployment? Name it: make setup DEPLOY=first\nNone is in this checkout yet')
    expect(said({}, [], '')).toStartWith('Which deployment? Name it: make <target> DEPLOY=')
  })

  test('the ways it was said before are answered with the way it is said now', () => {
    // the variable that took a file
    expect(said({ DEPLOY_ENV: 'deploy.team-a.env' }, checkout, 'deploy')).toBe("DEPLOY_ENV is now DEPLOY, and takes the deployment's name: make deploy DEPLOY=team-a")
    expect(said({ DEPLOY_ENV: 'deploy.local.env' }, checkout, 'deploy')).toEndWith('make deploy DEPLOY=first')
    // a file where the name goes
    expect(said({ DEPLOY: 'deploy.team-a.env' }, checkout, 'entry')).toBe("DEPLOY takes the deployment's name, not its file: make entry DEPLOY=team-a")
    // DEPLOY wins when both are there
    expect(said({ DEPLOY: 'team-a', DEPLOY_ENV: 'deploy.first.env' }, checkout)).toBe('deploy.team-a.env')
  })

  test('the first deployment was deploy.local.env once: nothing goes on until the file is renamed, and "local" names no deployment', () => {
    const old = ['deploy.env.example', 'deploy.local.env', 'deploy.team-a.env']
    for (const env of [{}, { DEPLOY: 'first' }, { DEPLOY: 'local' }, { DEPLOY_ENV: 'deploy.local.env' }]) {
      expect(said(env, old, 'deploy')).toStartWith('deploy.local.env is now deploy.first.env. Rename it: mv deploy.local.env deploy.first.env\nNothing changes in Cloudflare.')
    }
    // not for another deployment either: the file would otherwise sit there, taken for one of them
    expect(said({ DEPLOY: 'team-a' }, old, 'deploy')).toContain('Then: make deploy DEPLOY=team-a')
    expect(said({ DEPLOY: 'first' }, [...old, 'deploy.first.env'], 'deploy')).toContain("only one can be the first deployment's")
    // with the file gone, the name still is not one a deployment can have: it would get Workers ending in -local
    expect(() => suffixOf(deployFile({ DEPLOY: 'local' }, checkout))).toThrow('The first deployment is called first now')
    expect(suffixOf(FIRST_FILE)).toBeUndefined()
  })
})

describe('a second deployment in one account', () => {
  test("the suffix is the file's name: none for deploy.first.env, <name> for deploy.<name>.env", () => {
    expect(suffixOf('deploy.first.env')).toBeUndefined()
    expect(suffixOf('deploy.team-a.env')).toBe('team-a')
    expect(suffixOf('/somewhere/else/deploy.team-a.env')).toBe('team-a')
    expect(suffixOf(`deploy.${'a'.repeat(32)}.env`)).toBe('a'.repeat(32))
    expect(readValues(FILE, 'deploy.team-a.env').suffix).toBe('team-a')
    expect(readValues(FILE, 'deploy.first.env').suffix).toBeUndefined()
  })

  test('a file under another name is not a deployment, and a name that cannot go on the end of a Worker is refused', () => {
    // a name of another shape is also one .gitignore does not keep out of the repository
    for (const bad of ['team-a.env', 'deploy.env.example', 'deploy.env', 'deploy..env', '.env']) expect(() => suffixOf(bad)).toThrow("not the name of a deployment's file")
    for (const bad of ['Team', 'team_a', '-team', 'team-', 'a.b', 'a'.repeat(33)]) expect(() => suffixOf(`deploy.${bad}.env`)).toThrow('1 to 32 of a-z, 0-9 and dash')
    expect(() => readValues(FILE, 'deploy.Team.env')).toThrow('1 to 32')
  })

  test('a NAME_SUFFIX left in an older file is no longer read, and stops everything when the file name says otherwise', () => {
    expect(readSuffix('deploy.team-a.env', { NAME_SUFFIX: 'team-a' })).toBe('team-a')
    expect(readSuffix('deploy.first.env', { NAME_SUFFIX: '' })).toBeUndefined()
    // its Workers and database are named by it already: the name alone would make a new deployment beside them
    expect(() => readSuffix('deploy.first.env', { NAME_SUFFIX: 'team-a' })).toThrow('rename the file deploy.team-a.env')
    expect(() => readSuffix('deploy.team-b.env', { NAME_SUFFIX: 'team-a' })).toThrow('DEPLOY=team-a')
    expect(() => readValues({ ...FILE, NAME_SUFFIX: 'team-a' }, 'deploy.first.env')).toThrow('NAME_SUFFIX=team-a')
  })

  test("the names said before a deployment is set up are the ones its configs get", () => {
    for (const suffix of [undefined, 'team-a']) {
      const values = { ...VALUES, suffix, notify: NOTIFY }
      const ui = applyValues(template('wrangler.jsonc'), values, 'ui')
      const ingest = applyValues(template('ingest/wrangler.jsonc'), values, 'ingest')
      expect(deploymentNames(suffix)).toEqual({ ui: ui.name!, ingest: ingest.name!, database: ingest.d1_databases![0]!.database_name!, queue: queueOf(ingest) })
    }
    expect(deploymentNames('team-a')).toEqual({ ui: 'httpdog-house-ui-team-a', ingest: 'httpdog-house-ingest-team-a', database: 'httpdog-house-team-a', queue: 'httpdog-house-notify-team-a' })
  })

  test('the suffix names both Workers, the database and the rate limiter apart', () => {
    const values = { ...VALUES, suffix: 'team-a' }
    const ui = applyValues(template('wrangler.jsonc'), values, 'ui')
    const ingest = applyValues(template('ingest/wrangler.jsonc'), values, 'ingest')

    expect([ui.name, ingest.name]).toEqual(['httpdog-house-ui-team-a', 'httpdog-house-ingest-team-a'])
    // the longest suffix still leaves the longer name within what a Worker's name may be
    expect('httpdog-house-ingest-'.length + 32).toBeLessThanOrEqual(63)
    expect([ui.d1_databases![0]!.database_name, ingest.d1_databases![0]!.database_name]).toEqual(['httpdog-house-team-a', 'httpdog-house-team-a'])

    const namespace = ui.ratelimits![0]!.namespace_id!
    expect(namespace).toMatch(/^[1-9]\d{5}$/)
    expect(namespace).not.toBe(template('wrangler.jsonc').ratelimits![0]!.namespace_id)
    expect(namespace).toBe(limiterNamespace('7301', 'team-a'))
    expect(namespace).not.toBe(limiterNamespace('7301', 'team-b'))
  })

  test('without a suffix the names are the ones in the committed configs', () => {
    const ui = applyValues(template('wrangler.jsonc'), VALUES, 'ui')
    expect(ui.name).toBe('httpdog-house-ui')
    expect(ui.d1_databases![0]!.database_name).toBe('httpdog-house')
    expect(ui.ratelimits).toEqual(template('wrangler.jsonc').ratelimits)
  })
})

describe('email notifications', () => {
  const ON = { ...FILE, NOTIFY_FROM: 'alerts@example.com', NOTIFY_TO: 'you@example.com' }

  test('are on with both addresses and off with neither', () => {
    expect(readValues(ON, FIRST_FILE).notify).toEqual(NOTIFY)
    expect(readValues(FILE, FIRST_FILE).notify).toBeUndefined()
    expect(readValues({ ...FILE, NOTIFY_FROM: '', NOTIFY_TO: '' }, FIRST_FILE).notify).toBeUndefined()
    expect(readNotify({ NOTIFY_FROM: 'alerts@example.com', NOTIFY_TO: 'you@example.com' }, FIRST_FILE)).toEqual(NOTIFY)
  })

  test('one address without the other stops the deploy, and says which is missing', () => {
    expect(() => readValues({ ...FILE, NOTIFY_FROM: 'alerts@example.com' }, FIRST_FILE)).toThrow('NOTIFY_TO is empty')
    expect(() => readValues({ ...FILE, NOTIFY_TO: 'you@example.com' }, FIRST_FILE)).toThrow('NOTIFY_FROM is empty')
  })

  test('each is one address alone: no name, no list, no hostname without a dot', () => {
    for (const bad of ['you', 'you@', '@example.com', 'You <you@example.com>', 'a@example.com, b@example.com', 'a@example.com;b@example.com', 'you@localhost', 'you @example.com']) {
      expect(() => readValues({ ...ON, NOTIFY_TO: bad }, FIRST_FILE)).toThrow('NOTIFY_TO in deploy.first.env must be one email address alone')
      expect(() => readValues({ ...ON, NOTIFY_FROM: bad }, FIRST_FILE)).toThrow('NOTIFY_FROM')
    }
    expect(readValues({ ...ON, NOTIFY_TO: 'first.last+alerts@mail.example.co.uk' }, FIRST_FILE).notify?.to).toBe('first.last+alerts@mail.example.co.uk')
  })

  test('off, the generated configs are what they were before notifications existed', () => {
    const ui = applyValues(template('wrangler.jsonc'), VALUES, 'ui')
    const ingest = applyValues(template('ingest/wrangler.jsonc'), VALUES, 'ingest')
    for (const config of [ui, ingest]) {
      expect([config.send_email, config.queues]).toEqual([undefined, undefined])
    }
    expect(ui.triggers).toBeUndefined()
    expect(ui.vars).toEqual({ INGEST_URL: ADDRESS, ENTRY_PATH: ENTRY })
  })

  test('on, the receiver rings on the queue and the UI sends, from the one address to the other and nobody else', () => {
    const values = { ...VALUES, notify: NOTIFY }
    const ingest = applyValues(template('ingest/wrangler.jsonc'), values, 'ingest')
    expect(ingest.queues).toEqual({ producers: [{ binding: 'NOTIFY', queue: 'httpdog-house-notify' }] })
    // the receiver's own timer, the daily clean-up, is left as it is
    expect(ingest.triggers).toEqual(template('ingest/wrangler.jsonc').triggers)
    expect(ingest.vars).toEqual({ MAX_SKEW_SECS: '300', RETENTION_DAYS: '365', INGEST_PATH: INGEST })

    const ui = applyValues(template('wrangler.jsonc'), values, 'ui')
    expect(ui.send_email).toEqual([{ name: 'EMAIL', allowed_sender_addresses: ['alerts@example.com'], allowed_destination_addresses: ['you@example.com'] }])
    expect(ui.queues).toEqual({ consumers: [{ queue: 'httpdog-house-notify', max_batch_size: 100, max_batch_timeout: 1 }] })
    expect(ui.triggers).toEqual({ crons: ['* * * * *'] })
    expect(ui.vars).toEqual({ INGEST_URL: ADDRESS, ENTRY_PATH: ENTRY, NOTIFY_FROM: 'alerts@example.com', NOTIFY_TO: 'you@example.com', UI_ORIGIN: 'https://alerts.example.com' })
  })

  test("another deployment has a queue of its own, so one deployment's doorbell never wakes another", () => {
    const values = { ...VALUES, suffix: 'team-a', notify: NOTIFY }
    const ingest = applyValues(template('ingest/wrangler.jsonc'), values, 'ingest')
    const ui = applyValues(template('wrangler.jsonc'), values, 'ui')
    expect(queueOf(ingest)).toBe('httpdog-house-notify-team-a')
    expect((ui.queues as { consumers: { queue: string }[] }).consumers[0]!.queue).toBe('httpdog-house-notify-team-a')
    // within what a queue's name may be with the longest suffix
    expect('httpdog-house-notify-'.length + 32).toBeLessThanOrEqual(63)
  })

  test('a committed config with any of it is caught: the addresses, or a queue a clone does not have', () => {
    const ui = template('wrangler.jsonc')
    const ingest = template('ingest/wrangler.jsonc')
    expect(leak({ ...ui, send_email: [{ name: 'EMAIL' }] })).toBe('email notifications')
    expect(leak({ ...ingest, queues: { producers: [{ binding: 'NOTIFY', queue: 'httpdog-house-notify' }] } })).toBe('email notifications')
    for (const name of ['NOTIFY_FROM', 'NOTIFY_TO', 'UI_ORIGIN']) expect(leak({ ...ui, vars: { ...ui.vars, [name]: 'x' } })).toBe('email notifications')
    expect(leak(applyValues(ingest, { ...VALUES, notify: NOTIFY }, 'ingest'))).not.toBeNull()
  })
})

describe('two deployments in one checkout', () => {
  const FIRST = { ...FILE }
  const SECOND = { UI_DOMAIN: 'team-a.example.com', INGEST_DOMAIN: 'hook-a.example.com', DATABASE_ID: '11111111-2222-3333-4444-555555555555' }
  const first = [{ file: 'deploy.first.env', env: FIRST }]

  test('two that share nothing go on side by side', () => {
    expect(sharedWith('deploy.team-a.env', SECOND, first)).toBeNull()
    // nor does a file that has no database yet, nor one with the example's id
    expect(sharedWith('deploy.team-a.env', { ...SECOND, DATABASE_ID: '' }, [{ file: 'deploy.team-b.env', env: { ...SECOND, UI_DOMAIN: 'b.example.com', INGEST_DOMAIN: 'hook-b.example.com', DATABASE_ID: '' } }])).toBeNull()
    expect(sharedWith('deploy.team-a.env', { ...SECOND, DATABASE_ID: PLACEHOLDER }, [{ file: 'deploy.first.env', env: { ...FIRST, DATABASE_ID: PLACEHOLDER } }])).toBeNull()
  })

  test("a file copied from another deployment's is caught by its database, whichever of the two is read", () => {
    const copied = { ...FIRST, UI_DOMAIN: 'team-a.example.com', INGEST_DOMAIN: 'hook-a.example.com' }
    expect(sharedWith('deploy.team-a.env', copied, first)).toContain('deploy.team-a.env and deploy.first.env have the same DATABASE_ID')
    expect(sharedWith('deploy.first.env', FIRST, [{ file: 'deploy.team-a.env', env: copied }])).toContain('Start that one again from deploy.env.example')
  })

  test('a hostname in two files is caught, whichever Worker each is for', () => {
    expect(sharedWith('deploy.team-a.env', { ...SECOND, UI_DOMAIN: 'ALERTS.example.com' }, first)).toBe('alerts.example.com is in both deploy.team-a.env and deploy.first.env. Each deployment is served from two hostnames of its own')
    expect(sharedWith('deploy.team-a.env', { ...SECOND, INGEST_DOMAIN: 'alerts.example.com' }, first)).toContain('alerts.example.com is in both')
  })

  test("the other deployments are the other deploy.<name>.env files, never this one or the example", () => {
    const files: Record<string, string> = { 'deploy.first.env': 'UI_DOMAIN=alerts.example.com\n', 'deploy.team-a.env': 'UI_DOMAIN=team-a.example.com\n', 'deploy.env.example': '', 'README.md': '', '.dev.vars': '' }
    const others = otherDeployments('deploy.team-a.env', Object.keys(files), (name) => files[name] ?? null)
    expect(others).toEqual([{ file: 'deploy.first.env', env: { UI_DOMAIN: 'alerts.example.com' } }])
  })
})

describe('generated configs', () => {
  test('the committed configs are examples', () => {
    expect(leak(template('wrangler.jsonc'))).toBeNull()
    expect(leak(template('ingest/wrangler.jsonc'))).toBeNull()
  })

  test('a committed config with something real in it is caught', () => {
    const ui = template('wrangler.jsonc')
    expect(leak({ ...ui, d1_databases: [{ ...ui.d1_databases![0], database_id: ID }] })).toBe('a real database_id')
    expect(leak({ ...ui, routes: [{ pattern: 'alerts.example.com', custom_domain: true }] })).toBe('routes')
    expect(leak({ ...ui, vars: { INGEST_URL: 'https://hook.mycompany.test/alerts' } })).toBe('a real INGEST_URL')
    // and so is a config as a deploy makes it
    expect(leak(applyValues(ui, VALUES, 'ui'))).not.toBeNull()
  })

  test('each Worker is served from its own hostname and from nowhere else', () => {
    const ui = applyValues(template('wrangler.jsonc'), VALUES, 'ui')
    expect(ui.d1_databases![0]!.database_id).toBe(ID)
    expect(ui.vars).toEqual({ INGEST_URL: ADDRESS, ENTRY_PATH: ENTRY })
    expect(ui.routes).toEqual([{ pattern: 'alerts.example.com', custom_domain: true }])
    expect([ui.workers_dev, ui.preview_urls]).toEqual([false, false])

    const ingest = applyValues(template('ingest/wrangler.jsonc'), VALUES, 'ingest')
    expect(ingest.d1_databases![0]!.database_id).toBe(ID)
    expect(ingest.vars).toEqual({ MAX_SKEW_SECS: '300', RETENTION_DAYS: '365', INGEST_PATH: INGEST })
    expect(ingest.routes).toEqual([{ pattern: 'hook.example.com', custom_domain: true }])
    expect([ingest.workers_dev, ingest.preview_urls]).toEqual([false, false])
  })

  test('the committed config is left as it was', () => {
    const ingest = template('ingest/wrangler.jsonc')
    const before = structuredClone(ingest)
    applyValues(ingest, VALUES, 'ingest')
    expect(ingest).toEqual(before)
  })

  test('the receiver gets its settings, and keeps its defaults for those left empty', () => {
    const ingestVars = (env: Record<string, string>) => applyValues(template('ingest/wrangler.jsonc'), readValues({ ...FILE, ...env }, FIRST_FILE), 'ingest').vars
    expect(ingestVars({ RETENTION_DAYS: '', MAX_SKEW_SECS: '' })).toEqual({ MAX_SKEW_SECS: '300', RETENTION_DAYS: '365', INGEST_PATH: INGEST })
    expect(ingestVars({ RETENTION_DAYS: '30' })).toEqual({ MAX_SKEW_SECS: '300', RETENTION_DAYS: '30', INGEST_PATH: INGEST })
    expect(ingestVars({ RETENTION_DAYS: '0', MAX_SKEW_SECS: '0600' })).toEqual({ MAX_SKEW_SECS: '600', RETENTION_DAYS: '0', INGEST_PATH: INGEST })
    // they are the receiver's alone
    expect(applyValues(template('wrangler.jsonc'), readValues({ ...FILE, RETENTION_DAYS: '30' }, FIRST_FILE), 'ui').vars).toEqual({ INGEST_URL: ADDRESS, ENTRY_PATH: ENTRY })
  })

  test('a setting that is not a whole number stops the deploy, since the receiver would quietly use its default', () => {
    for (const bad of ['30d', '-1', '1.5', 'forever', '1e3']) {
      expect(() => readValues({ ...FILE, RETENTION_DAYS: bad }, FIRST_FILE)).toThrow('RETENTION_DAYS')
    }
    expect(() => readValues({ ...FILE, MAX_SKEW_SECS: '0' }, FIRST_FILE)).toThrow('MAX_SKEW_SECS')
    expect(() => readValues({ ...FILE, MAX_SKEW_SECS: '5m' }, FIRST_FILE)).toThrow('MAX_SKEW_SECS')
  })
})
