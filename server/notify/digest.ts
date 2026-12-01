// Email notifications: looks for alerts no email has told about yet, and sends one email about all
// of them. At most one a minute, however many arrive (docs/how-it-works.md).
//
// server/plugins/notify.ts runs this on two occasions: when the receiver rings the doorbell (a
// message on the deployment's queue, a moment after it stores an alert), and once a minute, which
// catches what a doorbell missed. Both may run at the same moment; the row in notify_state decides
// which of them sends.
//
// Imports are relative, not Nitro's automatic ones, so that `bun test` can load this file.

import type { D1Database, SendEmail } from '@cloudflare/workers-types'
import { composeDigest, type DigestGroup } from './message'

/** What notifications need from the UI Worker's bindings. All of it is there only when they are on */
export interface NotifyEnv {
  DB: D1Database
  EMAIL: SendEmail
  NOTIFY_FROM: string
  NOTIFY_TO: string
  /** https://<UI_DOMAIN>, for the links */
  UI_ORIGIN: string
}

/** The bindings, when notifications are on; null when any of them is missing */
export function notifyEnv(env: Partial<Record<keyof NotifyEnv, unknown>> | undefined): NotifyEnv | null {
  if (!env?.DB || !env.EMAIL) return null
  const text = [env.NOTIFY_FROM, env.NOTIFY_TO, env.UI_ORIGIN]
  return text.every((value) => typeof value === 'string' && value !== '') ? (env as NotifyEnv) : null
}

/**
 * No email goes out within this many seconds of the one before: one a minute, less a few seconds,
 * so that a minute's timer that runs a moment early is not turned away and does not leave the
 * alerts waiting another minute
 */
export const GAP_SECS = 55

/**
 * Where the first look starts: this many seconds back. What was stored before that is never
 * emailed; what arrived since is, so an alert sent to try notifications right after they are
 * turned on is told about whichever comes first, its doorbell or the minute's timer
 */
export const START_SECS = 60

export type DigestOutcome =
  | 'nothing new'
  /** an email went out less than GAP_SECS ago */
  | 'too soon'
  /** another run took this turn */
  | 'taken'
  | 'sent'
  /** Email Service refused or failed: tried again once the gap has passed */
  | 'failed'

interface State {
  newest: number | null
  last_alert_id: number | null
  last_sent_at: number | null
}

export async function runDigest(env: NotifyEnv, now: number): Promise<DigestOutcome> {
  const db = env.DB
  const state = await db
    .prepare(
      `SELECT (SELECT max(id) FROM alerts) AS newest, s.last_alert_id, s.last_sent_at
         FROM (SELECT 1) LEFT JOIN notify_state s ON s.id = 1`,
    )
    .first<State>()
  const newest = state?.newest ?? 0
  let after = state?.last_alert_id ?? null
  let sentAt = state?.last_sent_at ?? null
  if (after === null || sentAt === null) {
    // The first look. Two of them at once write the same row, and the turn below is still one's
    const start = await db.prepare('SELECT coalesce(max(id), 0) AS id FROM alerts WHERE received_at < ?1').bind(now - START_SECS).first<{ id: number }>()
    await db.prepare('INSERT INTO notify_state (id, last_alert_id, last_sent_at) VALUES (1, ?1, 0) ON CONFLICT (id) DO NOTHING').bind(start?.id ?? 0).run()
    after = start?.id ?? 0
    sentAt = 0
  }
  if (newest <= after) return 'nothing new'
  if (now - sentAt < GAP_SECS) return 'too soon'

  // This turn is taken by whoever moves last_sent_at from the value read above. A run that read
  // the same value a moment later changes nothing, and stops
  const taken = await db.prepare('UPDATE notify_state SET last_sent_at = ?1 WHERE id = 1 AND last_sent_at = ?2').bind(now, sentAt).run()
  if (!taken.meta.changes) return 'taken'

  const { results } = await db
    .prepare(
      `SELECT instance, rule, count(*) AS count, min(received_at) AS first_at, max(received_at) AS last_at, max(id) AS latest
         FROM alerts WHERE id > ?1 AND id <= ?2
        GROUP BY instance, rule
        ORDER BY count DESC, instance, rule`,
    )
    .bind(after, newest)
    .all<DigestGroup & { first_at: number; last_at: number; latest: number }>()
  const moveOn = () => db.prepare('UPDATE notify_state SET last_alert_id = max(last_alert_id, ?1) WHERE id = 1').bind(newest).run()
  // deleted by the daily clean-up in the meantime: nothing left to tell about
  if (!results.length) {
    await moveOn()
    return 'nothing new'
  }

  const { subject, text, html } = composeDigest(
    {
      groups: results.map(({ instance, rule, count }) => ({ instance, rule, count })),
      from: Math.min(...results.map((group) => group.first_at)),
      to: Math.max(...results.map((group) => group.last_at)),
      latestId: Math.max(...results.map((group) => group.latest)),
    },
    env.UI_ORIGIN,
  )
  const alerts = results.reduce((sum, group) => sum + group.count, 0)
  try {
    // both bodies in one email: a mail program shows the HTML, or the text where it is set to
    await env.EMAIL.send({ from: env.NOTIFY_FROM, to: env.NOTIFY_TO, subject, text, html })
  } catch (error) {
    // The alerts stay where they were: the next run after the gap tries again, them and any newer.
    // The reason is Email Service's, such as E_SENDER_NOT_VERIFIED or E_DAILY_LIMIT_EXCEEDED
    console.error(JSON.stringify({ notify: 'not sent', alerts, reason: error instanceof Error ? error.message : String(error) }))
    return 'failed'
  }
  // Should this fail, the next email tells about these alerts again: twice is better than never
  await moveOn()
  console.log(JSON.stringify({ notify: 'sent', alerts }))
  return 'sent'
}
