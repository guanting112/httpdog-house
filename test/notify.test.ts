// Email notifications on the UI Worker's side (server/notify/), against an in-memory database
// that has the real schema, and an Email Service that only writes down what it was given.

import { beforeEach, describe, expect, test } from 'bun:test'
import type { SendEmail } from '@cloudflare/workers-types'
import { GAP_SECS, START_SECS, notifyEnv, type NotifyEnv, runDigest } from '../server/notify/digest'
import { composeDigest, escapeHtml, GROUPS_SHOWN, oneLine, SUBJECT_MAX } from '../server/notify/message'
import { createTestDb, type TestDb } from './d1'

interface Sent {
  from: string
  to: string
  subject: string
  text: string
  html: string
}

let db: TestDb
let env: NotifyEnv
let sent: Sent[]
/** What Email Service answers with instead of sending, when a test sets it */
let refusal: string | null
let added = 0

/** An alert as the receiver stores one; what a stranger's request chose is marked so a test can look for it */
function addAlert(at: number, instance = 'web-01', rule = 'env-probe'): number {
  added++
  const { id } = db.sqlite
    .query(
      `INSERT INTO alerts (received_at, fired_at, instance, kind, rule, message, group_by, group_value, version, body, body_sha256)
       VALUES (?1, ?1, ?2, 'rule', ?3, 'STRANGER-MESSAGE https://phish.example.net', 'remote_addr', 'STRANGER-GROUP', 1, '{"event":"STRANGER-EVENT"}', ?4)
       RETURNING id`,
    )
    .get(at, instance, rule, `hash-${added}`) as { id: number }
  return id
}

const state = () => db.sqlite.query('SELECT last_alert_id, last_sent_at FROM notify_state').get() as { last_alert_id: number; last_sent_at: number } | null

const T = 1_795_000_000

beforeEach(() => {
  db = createTestDb()
  sent = []
  refusal = null
  const email = {
    async send(message: Sent) {
      if (refusal) throw new Error(refusal)
      sent.push(message)
      return { messageId: `m-${sent.length}` }
    },
  } as unknown as SendEmail
  env = { DB: db.d1, EMAIL: email, NOTIFY_FROM: 'alerts@example.com', NOTIFY_TO: 'you@example.com', UI_ORIGIN: 'https://alerts.example.com' }
})

describe('when notifications are on', () => {
  test('they are on only with every binding and value they need', () => {
    expect(notifyEnv(env)).toBe(env)
    expect(notifyEnv(undefined)).toBeNull()
    for (const missing of ['DB', 'EMAIL', 'NOTIFY_FROM', 'NOTIFY_TO', 'UI_ORIGIN'] as const) {
      expect(notifyEnv({ ...env, [missing]: undefined })).toBeNull()
    }
    expect(notifyEnv({ ...env, NOTIFY_TO: '' })).toBeNull()
  })
})

describe('the digest', () => {
  test('the first look starts a minute back: alerts stored before notifications were on are never emailed', async () => {
    addAlert(T - 3600)
    const last = addAlert(T - START_SECS - 1)
    expect(await runDigest(env, T)).toBe('nothing new')
    expect(state()).toEqual({ last_alert_id: last, last_sent_at: 0 })
    expect(await runDigest(env, T + 120)).toBe('nothing new')
    expect(sent).toEqual([])
  })

  test('an alert of the last minute is told about by the first look, so trying notifications right after turning them on works', async () => {
    addAlert(T - 3600, 'web-01', 'env-probe')
    const tried = addAlert(T - 2, 'web-01', 'notify-test')
    expect(await runDigest(env, T)).toBe('sent')
    expect(sent).toHaveLength(1)
    expect(sent[0]!.subject).toBe('[httpdog-house] 1 new alert: web-01')
    expect(sent[0]!.text).not.toContain('env-probe')
    expect(state()).toEqual({ last_alert_id: tried, last_sent_at: T })
  })

  test('two first looks at once send one email', async () => {
    addAlert(T - 2)
    const outcomes = await Promise.all([runDigest(env, T), runDigest(env, T)])
    expect(outcomes.sort()).toEqual(['sent', 'taken'])
    expect(sent).toHaveLength(1)
  })

  test('a database with no alerts at all starts from nothing', async () => {
    expect(await runDigest(env, T)).toBe('nothing new')
    expect(state()).toEqual({ last_alert_id: 0, last_sent_at: 0 })
    addAlert(T + 1)
    expect(await runDigest(env, T + 2)).toBe('sent')
  })

  test('new alerts go out in one email, from the one address to the other, and are not sent again', async () => {
    await runDigest(env, T)
    addAlert(T + 1, 'web-01', 'env-probe')
    addAlert(T + 2, 'web-01', 'env-probe')
    const newest = addAlert(T + 3, 'web-02', 'login-bruteforce')

    expect(await runDigest(env, T + 4)).toBe('sent')
    expect(sent).toHaveLength(1)
    const email = sent[0]!
    expect([email.from, email.to]).toEqual(['alerts@example.com', 'you@example.com'])
    expect(email.subject).toBe('[httpdog-house] 3 new alerts: web-01, web-02')
    expect(email.text).toContain('3 new alerts arrived between 2026-11-18 11:06:41 and 2026-11-18 11:06:43 UTC.')
    expect(email.text).toContain('  2  web-01  env-probe\n  1  web-02  login-bruteforce\n')
    expect(email.text).toContain(`The newest: https://alerts.example.com/alerts/${newest}`)
    // the same in the HTML a mail program shows
    expect(email.html).toContain('>web-02</td>')
    expect(email.html).toContain(`href="https://alerts.example.com/alerts/${newest}"`)
    expect(state()).toEqual({ last_alert_id: newest, last_sent_at: T + 4 })

    expect(await runDigest(env, T + 120)).toBe('nothing new')
    expect(sent).toHaveLength(1)
  })

  test('what a stranger put in a request is in no email, and neither is anything that would let a browser in', async () => {
    await runDigest(env, T)
    addAlert(T + 1)
    await runDigest(env, T + 2)
    const all = `${sent[0]!.subject}\n${sent[0]!.text}`
    const html = sent[0]!.html
    for (const chosen of ['STRANGER-MESSAGE', 'phish.example.net', 'STRANGER-GROUP', 'STRANGER-EVENT']) {
      expect(all).not.toContain(chosen)
      expect(html).not.toContain(chosen)
    }
    // the links are to the hostname, never with a path that opens the door
    expect(all.match(/https:\/\/\S+/g)).toEqual(['https://alerts.example.com/alerts/1', 'https://alerts.example.com/'])
    expect(html.match(/https:\/\/[^"<\s]+/g)).toEqual(['https://alerts.example.com/alerts/1', 'https://alerts.example.com/'])
  })

  test('within a minute of an email, the next waits; then it tells about everything since', async () => {
    await runDigest(env, T)
    addAlert(T + 1)
    expect(await runDigest(env, T + 1)).toBe('sent')

    addAlert(T + 10)
    addAlert(T + 20, 'web-03')
    expect(await runDigest(env, T + 30)).toBe('too soon')
    expect(await runDigest(env, T + GAP_SECS)).toBe('too soon')
    expect(await runDigest(env, T + 1 + GAP_SECS)).toBe('sent')
    expect(sent.map((email) => email.subject)).toEqual(['[httpdog-house] 1 new alert: web-01', '[httpdog-house] 2 new alerts: web-01, web-03'])
  })

  test('a minute timer that runs a few seconds early is not turned away', async () => {
    await runDigest(env, T)
    addAlert(T + 1)
    await runDigest(env, T + 1)
    addAlert(T + 2)
    expect(await runDigest(env, T + 58)).toBe('sent')
  })

  test('two runs at the same moment, the timer and a doorbell, send one email between them', async () => {
    await runDigest(env, T)
    addAlert(T + 1)
    const outcomes = await Promise.all([runDigest(env, T + 2), runDigest(env, T + 2)])
    expect(outcomes.sort()).toEqual(['sent', 'taken'])
    expect(sent).toHaveLength(1)
  })

  test('an email Email Service will not send is tried again after the gap, with the alerts still in it', async () => {
    await runDigest(env, T)
    const first = addAlert(T + 1)
    refusal = 'E_SENDER_NOT_VERIFIED: sender domain is not verified'
    expect(await runDigest(env, T + 2)).toBe('failed')
    expect(state()).toEqual({ last_alert_id: first - 1, last_sent_at: T + 2 })
    // not again at once: a refusal that lasts is tried once a minute, not at every alert
    expect(await runDigest(env, T + 10)).toBe('too soon')

    refusal = null
    addAlert(T + 20)
    expect(await runDigest(env, T + 2 + GAP_SECS)).toBe('sent')
    expect(sent[0]!.subject).toBe('[httpdog-house] 2 new alerts: web-01')
  })

  test('after the alerts are deleted, every one of them, the next is still told about', async () => {
    await runDigest(env, T)
    addAlert(T + 1)
    addAlert(T + 1)
    expect(await runDigest(env, T + 2)).toBe('sent')
    // by hand, or by the daily clean-up after a deployment has had nothing for longer than it keeps alerts
    db.sqlite.run('DELETE FROM alerts')
    const next = addAlert(T + 100)
    expect(next).toBeGreaterThan(state()!.last_alert_id)
    expect(await runDigest(env, T + 101)).toBe('sent')
    expect(sent[1]!.subject).toBe('[httpdog-house] 1 new alert: web-01')
  })

  test('many instances and rules are listed up to a limit, and the rest summed up in one line', async () => {
    await runDigest(env, T)
    for (let i = 0; i < GROUPS_SHOWN + 5; i++) {
      addAlert(T + 1, `web-${String(i).padStart(2, '0')}`)
      if (i < 3) addAlert(T + 1, `web-${String(i).padStart(2, '0')}`)
    }
    await runDigest(env, T + 2)
    const text = sent[0]!.text
    const listed = text.split('\n').filter((line) => /^ {2}\d/.test(line))
    expect(listed).toHaveLength(GROUPS_SHOWN)
    // the most alerts first
    expect(listed[0]).toBe('  2  web-00  env-probe')
    expect(text).toContain('  and 5 alerts of 5 other instances and rules\n')
    expect(sent[0]!.html.match(/<tr>\s*<td class="hd-amber/g)).toHaveLength(GROUPS_SHOWN)
    expect(sent[0]!.html).toContain('>and 5 alerts of 5 other instances and rules</td>')
    expect(sent[0]!.subject.length).toBeLessThanOrEqual(SUBJECT_MAX)
    expect(sent[0]!.subject.startsWith('[httpdog-house] 28 new alerts: web-00, web-01, ')).toBe(true)
  })
})

describe('the text of an email', () => {
  const at = { from: T, to: T, latestId: 7 }

  test('one alert is said to have arrived at a time, several between two', () => {
    expect(composeDigest({ ...at, groups: [{ instance: 'web-01', rule: 'env-probe', count: 1 }] }, 'https://alerts.example.com').text).toContain('1 new alert arrived at 2026-11-18 11:06:40 UTC.')
    expect(composeDigest({ ...at, to: T + 60, groups: [{ instance: 'web-01', rule: 'env-probe', count: 2 }] }, 'https://alerts.example.com').text).toContain('2 new alerts arrived between ')
  })

  test('names are one line of plain text: control characters and marks that reverse text are written as escapes', () => {
    const { subject, text } = composeDigest({ ...at, groups: [{ instance: 'web-01\r\nBcc: someone@example.net', rule: 'a‮rule', count: 1 }] }, 'https://alerts.example.com')
    expect(subject).toBe('[httpdog-house] 1 new alert: web-01\\r\\nBcc: someone@example.net')
    expect(text).toContain('  1  web-01\\r\\nBcc: someone@example.net  a\\u202erule\n')
  })

  test('the HTML says what the text says: the number, when, each instance and rule, the two links', () => {
    const groups = [
      { instance: 'web-01', rule: 'env-probe', count: 1200 },
      { instance: 'web-02', rule: 'overload', count: 2 },
    ]
    const { html } = composeDigest({ groups, from: T, to: T + 65, latestId: 7 }, 'https://alerts.example.com')
    expect(html).toContain('>1,202</div>')
    expect(html).toContain('>new alerts</div>')
    // the day once, when both times are in it
    expect(html).toContain('>2026-11-18 11:06:40 – 11:07:45 UTC</div>')
    expect(html).toContain('>1,200</td>')
    expect(html).toContain('>web-01</td>')
    expect(html).toContain('>env-probe</td>')
    expect(html).toContain('href="https://alerts.example.com/alerts/7"')
    expect(html).toContain('href="https://alerts.example.com/"')
    expect(html).toContain('never what the requests held')

    const one = composeDigest({ ...at, groups: [groups[1]!] }, 'https://alerts.example.com').html
    expect(one).toContain('>2026-11-18 11:06:40 UTC</div>')
    const days = composeDigest({ groups, from: T, to: T + 86_400, latestId: 7 }, 'https://alerts.example.com').html
    expect(days).toContain('>2026-11-18 11:06:40 – 2026-11-19 11:06:40 UTC</div>')
  })

  test('a name is text in the HTML, whatever it holds: no tag and no attribute of its own', () => {
    const groups = [{ instance: '<img src=x onerror=alert(1)>', rule: `"><a href='https://phish.example.net'>&amp;`, count: 1 }]
    const { html } = composeDigest({ ...at, groups }, 'https://alerts.example.com')
    expect(html).toContain('>&#60;img src=x onerror=alert(1)&#62;</td>')
    expect(html).toContain('>&#34;&#62;&#60;a href=&#39;https://phish.example.net&#39;&#62;&#38;amp;</td>')
    expect(html).not.toContain('<img')
    expect(html.match(/<a /g)).toHaveLength(2)
    expect(escapeHtml(`a&b<c>d"e'f`)).toBe('a&#38;b&#60;c&#62;d&#34;e&#39;f')
  })

  test('opening the email fetches nothing: no image, no font, no stylesheet, no script', () => {
    const { html } = composeDigest({ ...at, groups: [{ instance: 'web-01', rule: 'env-probe', count: 1 }] }, 'https://alerts.example.com')
    for (const fetched of ['<img', '<link', '<script', '<iframe', 'src=', 'url(', '@import', '@font-face', 'background=']) expect(html).not.toContain(fetched)
  })

  test('a long name is cut, and half a surrogate pair is replaced', () => {
    expect(oneLine('x'.repeat(100), 10)).toBe(`${'x'.repeat(9)}…`)
    expect(oneLine('😀'.repeat(20), 5)).toBe(`${'😀'.repeat(4)}…`)
    expect(oneLine('a\ud800b', 10)).toBe('a�b')
  })
})
