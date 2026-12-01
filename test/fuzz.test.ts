// Fuzzing, as property tests. Each test states something that must hold for every input, and
// fast-check looks for an input that breaks it; when it finds one, it shrinks it to the smallest
// input that still does, and prints the seed to run exactly that again.
//
//   bun test                                       with the rest of the tests, FUZZ_RUNS inputs each (default 200)
//   make fuzz                                      many more inputs: FUZZ_RUNS=20000 by default
//   FUZZ_SEED=<seed> bun test test/fuzz.test.ts    replay what a failure printed
//
// What is fuzzed is what takes input nobody here wrote: the receiver (anyone can POST to it), the
// signature and encryption helpers under it, instance patterns, the text of access logs on its
// way to a page, and the names that go into a notification email.

import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import fc from 'fast-check'
import { highlight, type Lang } from '../app/lib/highlight'
import { printable } from '../app/lib/format'
import { BUCKET_SIZE, bucket, type Env, handleRequest } from '../ingest/src/receiver'
import { basename } from 'node:path'
import { deploymentNames, parseEnv, PLACEHOLDER, sharedWith, suffixOf } from '../scripts/deploy-config'
import { setEnvValue } from '../scripts/setup'
import { door, doorToken, isEntryPath } from '../shared/door'
import { fromBase64, fromHex, openSecret, randomBytes, sealSecret, secretFingerprint, signAlert, toBase64, toHex, utf8, verifyAlert } from '../shared/crypto'
import { isInstanceName, matchesInstance, parsePatterns } from '../shared/instances'
import { composeDigest, GROUPS_SHOWN, SUBJECT_MAX } from '../server/notify/message'
import { createTestDb } from './d1'

const seed = Number(process.env.FUZZ_SEED)
fc.configureGlobal({ numRuns: Number(process.env.FUZZ_RUNS) || 200, ...(Number.isFinite(seed) ? { seed } : {}) })

// ---------------------------------------------------------------- inputs

/** Characters that tend to be handled wrong: controls, marks that reverse text, separators, halves of a pair */
const TROUBLE = [
  '\u0000', '\t', '\n', '\r', '\u001b', '\u007f', '\u0085', '\u009f',
  '؜', '‎', '‏', '‪', '‫', '‬', '‭', '‮', '⁦', '⁧', '⁨', '⁩',
  ' ', ' ', '﻿', '\ud800', '\udfff', '😀', 'é',
  '*', ',', '.', '"', "'", '\\', '$', '&', '`', '=', '#', ':', '|', '{', '}', '[', ']', ' ', '-',
]

/** Any text at all: ordinary words, any code point, and the characters above, mixed */
const messy = fc
  .array(fc.oneof(fc.constantFrom(...TROUBLE), fc.string({ maxLength: 6 }), fc.string({ unit: 'binary', maxLength: 3 })), { maxLength: 30 })
  .map((pieces) => pieces.join(''))

/** Text that is valid Unicode: no half of a surrogate pair on its own */
const wellFormed = fc.string({ unit: 'grapheme', maxLength: 60 })
/** A signing secret is never empty (the keys page asks for 16 characters or more), and Web Crypto refuses an empty key */
const secretText = fc.string({ unit: 'grapheme', minLength: 1, maxLength: 60 })

/** What may go in an HTTP header: visible ASCII and spaces */
const headerText = fc.string({ unit: fc.constantFrom(...Array.from({ length: 95 }, (_, i) => String.fromCharCode(32 + i))), maxLength: 80 })

const hexDigits = (length: number) => fc.string({ unit: fc.constantFrom(...'0123456789abcdef'), minLength: length, maxLength: length })

// The marks the Unicode standard lists as Bidi_Control, written out here rather than taken from the
// code under test
const INVISIBLE = /[\u0000-\u001f\u007f-\u009f؜‎‏‪-‮⁦-⁩]/

// ---------------------------------------------------------------- instance names and patterns

describe('fuzz: instance patterns', () => {
  // few different characters, so that patterns and names often nearly match
  const alphabet = fc.constantFrom('a', 'b', '-', '.', 'é', '😀')
  const name = fc.string({ unit: alphabet, maxLength: 12 })
  const pattern = fc.string({ unit: fc.oneof(alphabet, fc.constant('*')), maxLength: 12 })
  const asRegExp = (text: string) => new RegExp(`^${text.split('*').map((part) => part.replace(/[.*+?^${}()|[\]\\-]/g, '\\$&')).join('[\\s\\S]*')}$`)

  test('a pattern matches exactly what the same pattern does as a regular expression', () => {
    fc.assert(fc.property(pattern, name, (p, n) => matchesInstance(p, n) === asRegExp(p).test(n)))
  })

  test('a name matches itself, and without a star nothing else', () => {
    fc.assert(
      fc.property(messy, messy, (a, b) => {
        expect(matchesInstance(a, a)).toBe(true)
        expect(matchesInstance('*', b)).toBe(true)
        if (!a.includes('*')) expect(matchesInstance(a, b)).toBe(a === b)
      }),
    )
  })

  test('what a person typed becomes a clean list: trimmed, no empties, no repeats', () => {
    fc.assert(
      fc.property(messy, (text) => {
        const list = parsePatterns(text)
        for (const item of list) {
          expect(item).toBe(item.trim())
          expect(item).not.toBe('')
          expect(/[\n,]/.test(item)).toBe(false)
        }
        expect(new Set(list).size).toBe(list.length)
        expect(parsePatterns(list.join('\n'))).toEqual(list)
      }),
    )
  })

  test('an accepted instance name has 1 to 64 characters and no control character', () => {
    fc.assert(
      fc.property(fc.oneof(messy, fc.anything()), (value) => {
        if (!isInstanceName(value)) return
        expect([...value].length).toBeGreaterThanOrEqual(1)
        expect([...value].length).toBeLessThanOrEqual(64)
        expect(/[\u0000-\u001f\u007f-\u009f]/.test(value)).toBe(false)
      }),
    )
  })
})

// ---------------------------------------------------------------- signatures and encryption

describe('fuzz: encodings', () => {
  const bytes = fc.uint8Array({ maxLength: 200 })

  test('hex and base64 give back the bytes they were made from', () => {
    fc.assert(
      fc.property(bytes, (value) => {
        expect(toHex(value)).toMatch(/^[0-9a-f]*$/)
        expect([...fromHex(toHex(value))!]).toEqual([...value])
        expect([...fromBase64(toBase64(value))!]).toEqual([...value])
      }),
    )
  })

  test('text that is not hex or base64 is turned down, never read as something', () => {
    fc.assert(
      fc.property(fc.oneof(messy, hexDigits(7), hexDigits(64)), (text) => {
        const hex = fromHex(text)
        if (hex) expect(toHex(hex)).toBe(text.toLowerCase())
        const base64 = fromBase64(text)
        expect(base64 === null || base64 instanceof Uint8Array).toBe(true)
      }),
    )
  })
})

describe('fuzz: signature', () => {
  const body = fc.uint8Array({ maxLength: 300 })
  const timestamp = fc.nat({ max: 999_999_999_999 }).map(String)

  test('a signature verifies, and stops verifying when anything that was signed changes', async () => {
    await fc.assert(
      fc.asyncProperty(secretText, timestamp, body, fc.nat(), fc.nat(), async (secret, at, bytes, where, bit) => {
        const signature = await signAlert(secret, at, bytes)
        expect(await verifyAlert(secret, at, bytes, signature)).toBe(true)

        expect(await verifyAlert(`${secret}x`, at, bytes, signature)).toBe(false)
        expect(await verifyAlert(secret, `${at}0`, bytes, signature)).toBe(false)
        if (bytes.length) {
          const changed = bytes.slice()
          changed[where % changed.length]! ^= 1 << (bit % 8)
          expect(await verifyAlert(secret, at, changed, signature)).toBe(false)
        }
        const digit = where % 64
        const other = signature[digit] === '0' ? '1' : '0'
        expect(await verifyAlert(secret, at, bytes, signature.slice(0, digit) + other + signature.slice(digit + 1))).toBe(false)
      }),
    )
  })

  test('anything offered as a signature is answered, and only the right one with yes', async () => {
    await fc.assert(
      fc.asyncProperty(secretText, timestamp, body, fc.oneof(messy, hexDigits(64), hexDigits(62)), async (secret, at, bytes, offered) => {
        const right = await signAlert(secret, at, bytes)
        expect(await verifyAlert(secret, at, bytes, offered)).toBe(offered.toLowerCase() === right)
      }),
    )
  })
})

describe('fuzz: stored secrets', () => {
  const KEY = toBase64(randomBytes(32))
  const OTHER = toBase64(randomBytes(32))
  const refusal = /^(not a sealed secret|cannot decrypt: SECRETS_KEY is not the one this secret was stored with)$/

  test('a secret comes back as it went in, not at all with another key, and never as something else', async () => {
    await fc.assert(
      fc.asyncProperty(wellFormed, fc.nat(), async (secret, where) => {
        const sealed = await sealSecret(KEY, secret)
        expect(await openSecret(KEY, sealed)).toBe(secret)
        await expect(openSecret(OTHER, sealed)).rejects.toThrow(refusal)

        // One character of the stored form replaced by another. The last character of base64 can
        // hold bits that are not part of the bytes, so a change there may leave the bytes as they
        // were: then the secret still opens, to what it was. What must never happen is another secret
        const at = 3 + (where % (sealed.length - 3))
        const changed = sealed.slice(0, at) + (sealed[at] === 'A' ? 'B' : 'A') + sealed.slice(at + 1)
        const opened = await openSecret(KEY, changed).catch((error: Error) => error)
        if (opened instanceof Error) expect(opened.message).toMatch(refusal)
        else expect(opened).toBe(secret)
      }),
    )
  })

  test('text that was never a sealed secret is refused in one of the two ways', async () => {
    await fc.assert(
      fc.asyncProperty(fc.oneof(messy, messy.map((text) => `v1.${text}`), fc.tuple(fc.base64String(), fc.base64String()).map(([a, b]) => `v1.${a}.${b}`)), async (text) => {
        await expect(openSecret(KEY, text)).rejects.toThrow(refusal)
      }),
    )
  })
})

// ---------------------------------------------------------------- the receiver

describe('fuzz: receiver', () => {
  const SECRETS_KEY = toBase64(randomBytes(32))
  const SECRET = 'the-secret-of-the-fuzzed-hosts-0123456789'
  const ADDRESS = 'https://hook.example.com'
  let sealed: string
  let fingerprint: string

  beforeAll(async () => {
    sealed = await sealSecret(SECRETS_KEY, SECRET)
    fingerprint = await secretFingerprint(SECRET)
  })

  const now = () => Math.floor(Date.now() / 1000)

  // One database is open at a time: a long run makes over a million of them
  let open: { close(): void } | undefined
  afterAll(() => open?.close())

  /** A receiver with an empty database and one key, for web-* and db-01. With a path, it is a deployment's: it answers there only */
  function receiver(ingestPath?: string) {
    open?.close()
    const db = createTestDb()
    open = db.sqlite
    const env: Env = { DB: db.d1, SECRETS_KEY, INGEST_PATH: ingestPath }
    const pending: Promise<unknown>[] = []
    const ctx = { waitUntil: (promise: Promise<unknown>) => void pending.push(promise), passThroughOnException: () => {} } as unknown as ExecutionContext
    bucket.tokens = BUCKET_SIZE
    bucket.at = 0
    const { id } = db.sqlite
      .query('INSERT INTO signing_keys (name, secret_enc, fingerprint, enabled, created_at) VALUES (?, ?, ?, 1, ?) RETURNING id')
      .get('fuzz', sealed, fingerprint, now()) as { id: number }
    for (const pattern of ['web-*', 'db-01']) db.sqlite.run('INSERT INTO key_instances (key_id, pattern) VALUES (?, ?)', [id, pattern])
    return {
      async send(request: Request): Promise<number> {
        const response = (await handleRequest(request as never, env, ctx)) as unknown as Response
        await Promise.all(pending.splice(0))
        return response.status
      },
      alerts: () => db.sqlite.query('SELECT * FROM alerts').all() as Record<string, unknown>[],
      /** How many refusals were noted: what a stranger could fill the rejected page with */
      noted: () => (db.sqlite.query('SELECT count(*) AS n FROM rejections').get() as { n: number }).n,
    }
  }

  /** A request signed the way httpdog signs it, for the body as it is given here */
  async function signed(body: string | Uint8Array<ArrayBuffer>, signedBody: string | Uint8Array<ArrayBuffer> = body): Promise<Request> {
    const timestamp = String(now())
    const signature = await signAlert(SECRET, timestamp, typeof signedBody === 'string' ? utf8(signedBody) : signedBody)
    return new Request(`${ADDRESS}/alerts`, {
      method: 'POST',
      headers: { 'x-httpdog-timestamp': timestamp, 'x-httpdog-signature': `sha256=${signature}` },
      body,
    })
  }

  /** An instance the key lists */
  const listed = fc.string({ unit: 'grapheme', maxLength: 20 }).map((rest) => `web-${rest}`).filter(isInstanceName)
  /** A valid instance name that the key does not list */
  const unlisted = fc.string({ unit: 'grapheme', minLength: 1, maxLength: 20 }).filter((name) => isInstanceName(name) && !name.startsWith('web-') && name !== 'db-01')

  /** An alert whose fields hold anything JSON can: what a future, or a broken, httpdog might send */
  const alert = (instance: fc.Arbitrary<string>) =>
    fc
      .record({
        instance,
        extra: fc.dictionary(fc.string({ maxLength: 12 }), fc.jsonValue(), { maxKeys: 6 }),
        known: fc.record(
          Object.fromEntries(
            ['version', 'kind', 'rule', 'timestamp', 'text', 'message', 'group_by', 'group', 'hits', 'window_secs', 'dropped', 'event'].map((field) => [
              field,
              fc.oneof(fc.jsonValue(), messy, fc.double(), fc.maxSafeInteger()),
            ]),
          ),
          { requiredKeys: [] },
        ),
      })
      .map(({ instance, extra, known }) => JSON.stringify({ ...extra, ...known, source: 'httpdog', instance }))

  const STATUSES = [200, 204, 400, 401, 404, 405, 413]

  test('whatever arrives unsigned is answered without an error, and nothing is stored', async () => {
    const request = fc.record({
      method: fc.constantFrom('POST', 'POST', 'POST', 'GET', 'PUT', 'DELETE', 'HEAD', 'OPTIONS', 'PATCH'),
      path: fc.constantFrom('/alerts', '/alerts', '/alerts', '/alerts/', '/health', '/', '/alerts?x=1', '/ALERTS'),
      timestamp: fc.option(fc.oneof(headerText, fc.nat().map(String), fc.constant(String(now())))),
      signature: fc.option(fc.oneof(headerText, hexDigits(64).map((hex) => `sha256=${hex}`))),
      ip: fc.option(headerText),
      body: fc.oneof(fc.uint8Array({ maxLength: 400 }), messy.map(utf8), alert(fc.oneof(listed, unlisted, messy)).map(utf8), fc.jsonValue().map((value) => utf8(JSON.stringify(value)))),
    })
    await fc.assert(
      fc.asyncProperty(request, async ({ method, path, timestamp, signature, ip, body }) => {
        const house = receiver()
        const headers: Record<string, string> = {}
        if (timestamp !== null) headers['x-httpdog-timestamp'] = timestamp
        if (signature !== null) headers['x-httpdog-signature'] = signature
        if (ip !== null) headers['cf-connecting-ip'] = ip
        const status = await house.send(new Request(ADDRESS + path, { method, headers, body: method === 'GET' || method === 'HEAD' ? undefined : body }))
        expect(STATUSES).toContain(status)
        expect(status).not.toBe(204)
        expect(house.alerts()).toEqual([])
      }),
    )
  })

  test('a signed alert is stored once, whole, whatever its fields hold', async () => {
    await fc.assert(
      fc.asyncProperty(alert(listed), async (body) => {
        const house = receiver()
        expect(await house.send(await signed(body))).toBe(204)
        expect(await house.send(await signed(body))).toBe(204)

        const rows = house.alerts()
        expect(rows.length).toBe(1)
        const row = rows[0]!
        expect(row.body).toBe(body)
        expect(row.deliveries).toBe(2)
        expect(row.instance).toBe(JSON.parse(body).instance)
        // what the lists sort and count by is always a whole number the UI can show
        for (const column of ['received_at', 'fired_at', 'version']) expect(Number.isSafeInteger(row[column])).toBe(true)
        for (const column of ['hits', 'window_secs', 'dropped']) expect(row[column] === null || Number.isSafeInteger(row[column])).toBe(true)
        for (const column of ['kind', 'rule', 'message']) expect(typeof row[column]).toBe('string')
      }),
    )
  })

  test('a body changed after it was signed is refused', async () => {
    await fc.assert(
      fc.asyncProperty(alert(listed), fc.nat(), fc.nat(), async (body, where, bit) => {
        const original = utf8(body)
        const changed = original.slice()
        changed[where % changed.length]! ^= 1 << (bit % 8)
        const house = receiver()
        const status = await house.send(await signed(changed, original))
        expect([400, 401]).toContain(status)
        expect(house.alerts()).toEqual([])
      }),
    )
  })

  test('away from its address, a deployment\'s receiver answers "not found" and writes nothing, whatever is sent', async () => {
    const PATH = 'a-path-nobody-would-guess'
    const elsewhere = fc.oneof(
      fc.constantFrom('/alerts', '/health', '/', `/${PATH}`, `/${PATH}/`, `/x/${PATH}/alerts`, `/${PATH}/alerts/x`, `/${PATH.slice(1)}/alerts`),
      fc.string({ unit: fc.constantFrom(...'abcdefghijklmnopqrstuvwxyz0123456789-_/.'), maxLength: 40 }).map((text) => `/${text}`),
    )
    await fc.assert(
      fc.asyncProperty(elsewhere, alert(listed), fc.constantFrom('POST', 'GET', 'PUT'), async (path, body, method) => {
        fc.pre(path !== `/${PATH}/alerts` && path !== `/${PATH}/health`)
        const house = receiver(PATH)
        // signed as a host of ours would sign it: the address is what is wrong, nothing else
        const timestamp = String(now())
        const signature = await signAlert(SECRET, timestamp, utf8(body))
        const request = new Request(ADDRESS + path, {
          method,
          headers: { 'x-httpdog-timestamp': timestamp, 'x-httpdog-signature': `sha256=${signature}` },
          body: method === 'GET' ? undefined : body,
        })
        expect(await house.send(request)).toBe(404)
        expect(house.alerts()).toEqual([])
        expect(house.noted()).toBe(0)
      }),
    )
  })

  test('an instance no key lists is refused, even with a valid signature', async () => {
    await fc.assert(
      fc.asyncProperty(alert(unlisted), async (body) => {
        const house = receiver()
        expect(await house.send(await signed(body))).toBe(401)
        expect(house.alerts()).toEqual([])
      }),
    )
  })
})

// ---------------------------------------------------------------- the door of the UI

describe('fuzz: the door', () => {
  const entry = fc.string({ unit: fc.constantFrom(...'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-'), minLength: 8, maxLength: 64 })

  test('whatever is asked for and whatever cookie is sent, a stranger gets in at the entry address only', async () => {
    await fc.assert(
      fc.asyncProperty(entry, fc.oneof(messy, messy.map((text) => `/${text}`), entry.map((other) => `/${other}`)), fc.option(fc.oneof(messy, hexDigits(64)), { nil: undefined }), async (name, path, cookie) => {
        fc.pre(isEntryPath(name))
        const state = await door(name, path, cookie)
        const atEntry = path === `/${name}` || path === `/${name}/`
        const hasCookie = cookie === (await doorToken(name))
        expect(state).toBe(atEntry ? 'enter' : hasCookie ? 'open' : 'closed')
      }),
    )
  })

  test('the cookie of one entry path never opens another', async () => {
    await fc.assert(
      fc.asyncProperty(entry, entry, async (one, other) => {
        fc.pre(one !== other)
        expect(await door(other, '/', await doorToken(one))).toBe('closed')
      }),
    )
  })
})

// ---------------------------------------------------------------- text from access logs, on a page

describe('fuzz: text shown on a page', () => {
  // What the property below found the first time it ran: U+061C reverses text and was let through
  test('the Arabic letter mark is shown as an escape, like the other marks that reverse text', () => {
    expect(printable('GET /a؜b ‮gnp.exe')).toBe('GET /a\\u061cb \\u202egnp.exe')
  })

  test('nothing invisible is left in text made printable, and plain text is left alone', () => {
    fc.assert(
      fc.property(messy, (text) => {
        const shown = printable(text)
        expect(INVISIBLE.test(shown)).toBe(false)
        if (!INVISIBLE.test(text)) expect(shown).toBe(text)
      }),
    )
  })

  test('highlighting only cuts text into pieces: put together again, it is the same text', () => {
    const lang = fc.constantFrom<Lang>('yaml', 'shell', 'env', 'json', 'log', 'text')
    const code = fc.oneof(messy, fc.jsonValue().map((value) => JSON.stringify(value, null, 2)), fc.array(fc.constantFrom('"', "'", '\\', '#', ':', ' ', '-', '$', '{', 'a', '1', '\n', '|', '='), { maxLength: 80 }).map((chars) => chars.join('')))
    fc.assert(
      fc.property(code, lang, (text, language) => {
        const lines = highlight(text, language)
        expect(lines.map((tokens) => tokens.map((token) => token.s).join('')).join('\n')).toBe(text)
        for (const tokens of lines) {
          if (tokens.length > 1) for (const token of tokens) expect(token.s).not.toBe('')
        }
      }),
    )
  })
})

// ---------------------------------------------------------------- deploy.first.env

describe('fuzz: deploy.first.env', () => {
  const key = fc.constantFrom('DATABASE_ID', 'INGEST_URL', 'UI_DOMAIN', 'NAME_SUFFIX', 'RETENTION_DAYS')
  /** What a Worker may be called */
  const WORKER_NAME = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/
  // a value as setup writes one: a single line
  const value = messy.map((text) => text.replace(/\n/g, ''))
  const line = fc.oneof(fc.constant(''), messy.map((text) => `# ${text.replace(/\n/g, ' ')}`), fc.tuple(key, value).map(([k, v]) => `${k}=${v}`))
  const file = fc.tuple(fc.array(line, { maxLength: 8 }), fc.boolean()).map(([lines, newline]) => lines.join('\n') + (newline && lines.length ? '\n' : ''))

  test('a value that is set is the value that is read back, and the other values stay', () => {
    fc.assert(
      fc.property(file, key, value, (text, name, written) => {
        const before = parseEnv(text)
        const after = parseEnv(setEnvValue(text, name, written))
        expect(after[name]).toBe(parseEnv(`${name}=${written}`)[name]!)
        for (const other of Object.keys(before)) if (other !== name) expect(after[other]).toBe(before[other]!)
      }),
    )
  })

  test("a file's name is a deployment's, whose names are ones a Worker may have, or it is refused", () => {
    const piece = fc.string({ unit: fc.constantFrom('a', 'z', '0', '9', '-', '_', '.', 'A', '/', ' ', 'é'), maxLength: 40 })
    const file = fc.oneof(messy, fc.constantFrom('deploy.first.env', 'deploy.local.env'), piece.map((name) => `deploy.${name}.env`), fc.tuple(piece, piece).map(([dir, name]) => `${dir}/deploy.${name}.env`))
    fc.assert(
      fc.property(file, (name) => {
        let suffix: string | undefined
        try {
          suffix = suffixOf(name)
        } catch {
          return
        }
        // the deployment is the file: deploy.first.env, or deploy.<suffix>.env, which .gitignore covers
        expect(basename(name)).toBe(`deploy.${suffix ?? 'first'}.env`)
        // what the first deployment's file was called is not a name another one can take
        expect(suffix).not.toBe('local')
        if (suffix !== undefined) for (const named of Object.values(deploymentNames(suffix))) expect(named).toMatch(WORKER_NAME)
      }),
    )
  })

  test("whether two deployments' files can stand side by side does not depend on which is read, and a shared database never can", () => {
    const pick = (...values: string[]) => fc.oneof(fc.constantFrom(...values), messy.map((text) => text.replace(/\n/g, '')))
    const env = fc.record({
      UI_DOMAIN: pick('', 'a.example.com', 'A.example.com', 'b.example.com'),
      INGEST_DOMAIN: pick('', 'b.example.com', 'c.example.com'),
      DATABASE_ID: pick('', PLACEHOLDER, '0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0', '11111111-2222-3333-4444-555555555555'),
    })
    fc.assert(
      fc.property(env, env, (one, two) => {
        const fromOne = sharedWith('deploy.one.env', one, [{ file: 'deploy.two.env', env: two }])
        const fromTwo = sharedWith('deploy.two.env', two, [{ file: 'deploy.one.env', env: one }])
        expect(fromOne === null).toBe(fromTwo === null)
        if (one.DATABASE_ID && one.DATABASE_ID !== PLACEHOLDER && one.DATABASE_ID === two.DATABASE_ID) expect(fromOne).not.toBeNull()
      }),
    )
  })
})

// ---------------------------------------------------------------- notification emails

describe('fuzz: the text of a notification email', () => {
  // Instance and rule names reach an email from a signed body: a host's own rule file, but read
  // leniently, and httpdog's limits are its own
  const group = fc.record({ instance: messy, rule: messy, count: fc.integer({ min: 1, max: 1_000_000 }) })
  const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/

  test('whatever the names, the subject is one line of at most SUBJECT_MAX characters, and the text has nothing invisible but its line breaks', () => {
    fc.assert(
      fc.property(fc.array(group, { maxLength: GROUPS_SHOWN + 10 }), fc.integer({ min: 0, max: 4_000_000_000 }), (groups, from) => {
        const { subject, text, html } = composeDigest({ groups, from, to: from + 60, latestId: 1 }, 'https://alerts.example.com')
        expect(INVISIBLE.test(subject)).toBe(false)
        expect(LONE_SURROGATE.test(subject)).toBe(false)
        expect([...subject].length).toBeLessThanOrEqual(SUBJECT_MAX)
        expect(INVISIBLE.test(text.replaceAll('\n', ''))).toBe(false)
        expect(LONE_SURROGATE.test(text)).toBe(false)
        // however many instances and rules: the list stops, and says how many more there were
        expect(text.split('\n').length).toBeLessThanOrEqual(GROUPS_SHOWN + 10)
        expect(INVISIBLE.test(html.replaceAll('\n', ''))).toBe(false)
        expect(LONE_SURROGATE.test(html)).toBe(false)
      }),
    )
  })

  test('whatever the names, the HTML has the tags, the attributes and the links of the same email with plain names, and no others', () => {
    // What is left of the HTML once the text between its tags is taken out: every tag with its
    // attributes, in order. A name that got out of its cell would add to it or change it
    const markup = (html: string) => html.match(/<[^>]*>/g)!.join('')
    fc.assert(
      fc.property(fc.array(group, { minLength: 1, maxLength: GROUPS_SHOWN + 10 }), (groups) => {
        const digest = { groups, from: 1_795_000_000, to: 1_795_000_060, latestId: 1 }
        const plain = { ...digest, groups: groups.map((g) => ({ ...g, instance: 'web-01', rule: 'env-probe' })) }
        const { html } = composeDigest(digest, 'https://alerts.example.com')
        const expected = composeDigest(plain, 'https://alerts.example.com').html
        expect(markup(html)).toBe(markup(expected))
        // nothing of a name is read as HTML: it adds no "<" and no ">", and every "&" starts a number
        for (const mark of ['<', '>']) expect(html.split(mark).length).toBe(expected.split(mark).length)
        expect(/&(?!#\d+;)/.test(html)).toBe(false)
      }),
    )
  })
})
