// A notification email, as plain text and as HTML, made from counts and names only. A function of
// its arguments and nothing else, so that it can be tested and fuzzed on its own
// (test/notify.test.ts, test/fuzz.test.ts).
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

/** "2026-11-30 03:40:12 – 03:44:58 UTC": the day is said once when both times are in it */
function span(from: number, to: number): string {
  const [first, last] = [utc(from), utc(to)]
  if (from === to) return `${first} UTC`
  return `${first} – ${first.slice(0, 10) === last.slice(0, 10) ? last.slice(11) : last} UTC`
}

/** Text as it may stand in HTML, between tags or in a quoted attribute */
export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`)
}

/**
 * The subject of the email about these alerts, and its body twice: as plain text, and as HTML for
 * the mail programs that show it. Both say the same. `origin` is the UI's, https://<UI_DOMAIN>
 */
export function composeDigest(digest: Digest, origin: string): { subject: string; text: string; html: string } {
  const total = digest.groups.reduce((sum, group) => sum + group.count, 0)
  const instances = [...new Set(digest.groups.map((group) => group.instance))]
  const subject = oneLine(`[httpdog-house] ${counted(total, 'new alert', 'new alerts')}: ${instances.join(', ')}`, SUBJECT_MAX)

  const shown = digest.groups.slice(0, GROUPS_SHOWN).map((group) => ({
    count: number(group.count),
    instance: oneLine(group.instance, NAME_MAX),
    rule: oneLine(group.rule, NAME_MAX),
  }))
  const rest = digest.groups.slice(GROUPS_SHOWN)
  const others = rest.reduce((sum, group) => sum + group.count, 0)
  const more = rest.length ? `and ${counted(others, 'alert', 'alerts')} of ${counted(rest.length, 'other instance and rule', 'other instances and rules')}` : ''
  const links = { newest: `${origin}/alerts/${digest.latestId}`, all: `${origin}/` }
  const notes = [
    'This email has counts and names only, never what the requests held: open the alerts to read them.',
    'The links answer "not found" in a browser that has not been to your sign-in address.',
  ]

  const countWidth = Math.max(0, ...shown.map((row) => width(row.count)))
  const nameWidth = Math.max(0, ...shown.map((row) => width(row.instance)))
  const lines = shown.map((row) => `  ${row.count.padStart(countWidth)}  ${padEnd(row.instance, nameWidth)}  ${row.rule}`)
  if (more) lines.push(`  ${more}`)
  const when = digest.from === digest.to ? `at ${utc(digest.from)} UTC` : `between ${utc(digest.from)} and ${utc(digest.to)} UTC`
  const text = [
    `${counted(total, 'new alert', 'new alerts')} arrived ${when}.`,
    '',
    ...lines,
    '',
    `The newest: ${links.newest}`,
    `All alerts: ${links.all}`,
    '',
    ...notes,
    '',
  ].join('\n')

  const html = page({
    total: number(total),
    noun: total === 1 ? 'new alert' : 'new alerts',
    when: span(digest.from, digest.to),
    rows: shown,
    more,
    links,
    notes,
  })
  return { subject, text, html }
}

// ---------------------------------------------------------------- the HTML
//
// The look is the pages' (app/assets/css/main.css): paper and ink by day, a terminal by night,
// amber for what matters. Written the way mail programs need it: tables for the layout, every
// style on its own element, and the colours of the dark theme in the one <style> block, for the
// programs that read one. Nothing is fetched when the email is opened, no image and no font, so
// opening it tells nobody anything; the only addresses in it are the two links.

const MONO = `ui-monospace,'SF Mono',Menlo,Consolas,'Liberation Mono',monospace`

/** Light, as inline styles; dark, by class, where a mail program follows the reader's setting */
const DARK = `
@media (prefers-color-scheme: dark) {
  .hd-bg { background: #06080c !important; }
  .hd-card { background: #0a0e14 !important; border-color: #263142 !important; border-top-color: #ffb454 !important; }
  .hd-line { border-color: #161d29 !important; }
  .hd-strong { color: #f1f4f8 !important; }
  .hd-text { color: #c5cdd9 !important; }
  .hd-dim { color: #7f8a9b !important; }
  .hd-amber { color: #ffb454 !important; }
}`

interface Page {
  total: string
  noun: string
  when: string
  rows: { count: string; instance: string; rule: string }[]
  more: string
  links: { newest: string; all: string }
  notes: string[]
}

function page(view: Page): string {
  const e = escapeHtml
  const head = (label: string, align: 'left' | 'right', pad: string, width = '') =>
    `<th class="hd-dim hd-line" align="${align}"${width} style="padding:${pad};border-bottom:1px solid #c4bdae;font:normal 11px/1.4 ${MONO};letter-spacing:0.08em;text-transform:uppercase;color:#666c75;">${label}</th>`
  const cell = (classes: string, align: 'left' | 'right', style: string, value: string) =>
    `<td class="${classes} hd-line" align="${align}" valign="top" style="border-bottom:1px solid #e0dbcf;font:15px/1.45 ${MONO};${style}">${e(value)}</td>`
  const rows = view.rows
    .map(
      (row) => `
            <tr>
              ${cell('hd-amber', 'right', 'padding:9px 16px 9px 0;font-weight:bold;white-space:nowrap;color:#955600;', row.count)}
              ${cell('hd-strong', 'left', 'padding:9px 16px 9px 0;word-break:break-word;color:#15181d;', row.instance)}
              ${cell('hd-text', 'left', 'padding:9px 0;word-break:break-word;color:#3b4048;', row.rule)}
            </tr>`,
    )
    .join('')
  const more = view.more
    ? `
            <tr>
              <td class="hd-dim" colspan="3" style="padding:10px 0 0;font:13px/1.5 ${MONO};color:#666c75;">${e(view.more)}</td>
            </tr>`
    : ''

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="supported-color-schemes" content="light dark">
<title>${e(`${view.total} ${view.noun}`)}</title>
<style>${DARK}
</style>
</head>
<body class="hd-bg" style="margin:0;padding:0;background:#f6f4ee;">
<table role="presentation" class="hd-bg" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#f6f4ee;">
  <tr>
    <td align="center" style="padding:28px 12px;">
      <table role="presentation" class="hd-card" width="600" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px;background:#fffefb;border:1px solid #e0dbcf;border-top:3px solid #ffb454;border-radius:6px;">
        <tr>
          <td class="hd-line" style="padding:16px 28px;border-bottom:1px solid #e0dbcf;font:bold 15px/1.4 ${MONO};">
            <span class="hd-strong" style="color:#15181d;">httpdog</span><span style="color:#ffb454;">&#9608;</span>
            <span class="hd-dim" style="font-weight:normal;font-size:13px;letter-spacing:0.04em;color:#666c75;">house</span>
          </td>
        </tr>
        <tr>
          <td style="padding:28px 28px 8px;">
            <div class="hd-strong" style="font:bold 44px/1 ${MONO};color:#15181d;">${e(view.total)}</div>
            <div class="hd-strong" style="padding-top:8px;font:bold 17px/1.4 ${MONO};color:#15181d;">${e(view.noun)}</div>
            <div class="hd-dim" style="padding-top:4px;font:13px/1.5 ${MONO};color:#666c75;">${e(view.when)}</div>
          </td>
        </tr>
        <tr>
          <td style="padding:16px 28px 0;">
            <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
            <tr>
              ${head('Alerts', 'right', '0 16px 7px 0', ' width="1"')}
              ${head('Instance', 'left', '0 16px 7px 0')}
              ${head('Rule', 'left', '0 0 7px')}
            </tr>${rows}${more}
            </table>
          </td>
        </tr>
        <tr>
          <!-- two tables side by side, the second under the first where the screen is narrow -->
          <td style="padding:26px 28px 28px;">
            <table role="presentation" align="left" cellpadding="0" cellspacing="0" border="0">
            <tr>
              <td bgcolor="#ffb454" style="background:#ffb454;border-radius:4px;">
                <a href="${e(view.links.newest)}" style="display:inline-block;padding:11px 20px;font:bold 14px/1.2 ${MONO};color:#1c1300;text-decoration:none;white-space:nowrap;">Open the newest alert</a>
              </td>
              <td width="20" style="font-size:1px;line-height:1px;">&#160;</td>
            </tr>
            </table>
            <table role="presentation" align="left" cellpadding="0" cellspacing="0" border="0">
            <tr>
              <td style="padding:11px 0;font:14px/1.2 ${MONO};white-space:nowrap;">
                <a class="hd-amber" href="${e(view.links.all)}" style="color:#955600;text-decoration:underline;">All alerts</a>
              </td>
            </tr>
            </table>
          </td>
        </tr>
        <tr>
          <td class="hd-dim hd-line" style="padding:16px 28px 20px;border-top:1px solid #e0dbcf;font:12px/1.6 ${MONO};color:#666c75;">
            ${view.notes.map(e).join('<br>\n            ')}
          </td>
        </tr>
      </table>
    </td>
  </tr>
</table>
</body>
</html>
`
}
