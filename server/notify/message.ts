// The text of a notification email, made from counts and names only. A function of its arguments
// and nothing else, so that it can be tested and fuzzed on its own (test/notify.test.ts,
// test/fuzz.test.ts).
//
// What an email says is limited on purpose. The instance and the rule are names from your own rule
// files, and the counts and times are this Worker's own. The message, the group and the log line
// are what somebody's request put in an access log, and an email from your own domain that passes
// DKIM is believed: none of them goes in one. Nor does the entry path. The links are to the UI's
// hostname, which answers "not found" to a browser that has not been to the sign-in address.

import { printable } from '../../app/lib/format'

/** The alerts of one instance and rule among those an email tells about */
export interface DigestGroup {
  instance: string
  rule: string
  count: number
}

export interface Digest {
  /** Every instance and rule, the most alerts first */
  groups: DigestGroup[]
  /** When the first and the last of them arrived, in Unix seconds */
  from: number
  to: number
  /** The newest of them, for a link */
  latestId: number
}

/** The groups an email lists one by one; the rest are summed up in one line */
export const GROUPS_SHOWN = 20
export const SUBJECT_MAX = 200
/** A longer instance or rule is cut to this many characters in the list */
const NAME_MAX = 64

const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g

/**
 * Text as one line of plain text: control characters and the marks that reverse text written as
 * escapes (as the pages show them), half a surrogate pair replaced, and at most `max` characters
 */
export function oneLine(text: string, max: number): string {
  const whole = printable(text).replace(LONE_SURROGATE, '�')
  const chars = [...whole]
  return chars.length <= max ? whole : `${chars.slice(0, max - 1).join('')}…`
}

const number = (n: number) => n.toLocaleString('en-US')
const counted = (n: number, one: string, many: string) => `${number(n)} ${n === 1 ? one : many}`
/** "2026-11-30 03:40:12": the Worker does not know the reader's time zone, so the email says UTC */
const utc = (seconds: number) => new Date(seconds * 1000).toISOString().slice(0, 19).replace('T', ' ')
const width = (text: string) => [...text].length
const padEnd = (text: string, to: number) => text + ' '.repeat(Math.max(0, to - width(text)))

/** The subject and the plain text of the email about these alerts. `origin` is the UI's, https://<UI_DOMAIN> */
export function composeDigest(digest: Digest, origin: string): { subject: string; text: string } {
  const total = digest.groups.reduce((sum, group) => sum + group.count, 0)
  const instances = [...new Set(digest.groups.map((group) => group.instance))]
  const subject = oneLine(`[httpdog-house] ${counted(total, 'new alert', 'new alerts')}: ${instances.join(', ')}`, SUBJECT_MAX)

  const shown = digest.groups.slice(0, GROUPS_SHOWN)
  const rest = digest.groups.slice(GROUPS_SHOWN)
  const counts = shown.map((group) => number(group.count))
  const names = shown.map((group) => oneLine(group.instance, NAME_MAX))
  const countWidth = Math.max(0, ...counts.map(width))
  const nameWidth = Math.max(0, ...names.map(width))
  const lines = shown.map((group, i) => `  ${counts[i]!.padStart(countWidth)}  ${padEnd(names[i]!, nameWidth)}  ${oneLine(group.rule, NAME_MAX)}`)
  if (rest.length) {
    const others = rest.reduce((sum, group) => sum + group.count, 0)
    lines.push(`  and ${counted(others, 'alert', 'alerts')} of ${counted(rest.length, 'other instance and rule', 'other instances and rules')}`)
  }

  const when = digest.from === digest.to ? `at ${utc(digest.from)} UTC` : `between ${utc(digest.from)} and ${utc(digest.to)} UTC`
  const text = [
    `${counted(total, 'new alert', 'new alerts')} arrived ${when}.`,
    '',
    ...lines,
    '',
    `The newest: ${origin}/alerts/${digest.latestId}`,
    `All alerts: ${origin}/`,
    '',
    'This email has counts and names only, never what the requests held: open the alerts to read them.',
    'The links answer "not found" in a browser that has not been to your sign-in address.',
    '',
  ].join('\n')
  return { subject, text }
}
