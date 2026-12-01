// The migrations that change a table that already holds data, run against a database as the
// migrations before them left it.

import { Database } from 'bun:sqlite'
import { describe, expect, test } from 'bun:test'
import { applyMigrations } from './d1'

let stored = 0

function addAlert(sqlite: Database, id?: number): number {
  stored++
  const row = sqlite
    .query(
      `INSERT INTO alerts (id, received_at, fired_at, instance, kind, rule, message, group_by, group_value,
                           hits, window_secs, dropped, version, key_id, body, body_sha256, deliveries)
       VALUES (?1, ?2, ?2 - 1, 'web-01', 'rule', 'env-probe', 'm', 'remote_addr', '203.0.113.7', 3, 60, 0, 1, 7, '{}', ?3, 2)
       RETURNING id`,
    )
    .get(id ?? null, 1_795_000_000 + stored, `hash-${stored}`) as { id: number }
  return row.id
}

const alerts = (sqlite: Database) => sqlite.query('SELECT * FROM alerts ORDER BY id').all()

function before0003(): Database {
  const sqlite = new Database(':memory:')
  sqlite.run('PRAGMA foreign_keys = ON')
  applyMigrations(sqlite, { upTo: '0002_notify.sql' })
  return sqlite
}

describe('0003: an alert id is never used twice', () => {
  test('every alert is copied as it was, with its id, and the indexes are back', () => {
    const sqlite = before0003()
    for (const id of [3, 4, 9]) addAlert(sqlite, id)
    const copied = alerts(sqlite)

    applyMigrations(sqlite, { after: '0002_notify.sql' })
    expect(alerts(sqlite)).toEqual(copied)
    const indexes = sqlite.query(`SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'alerts' AND sql IS NOT NULL ORDER BY name`).all()
    expect(indexes).toEqual([{ name: 'alerts_instance' }, { name: 'alerts_received' }, { name: 'alerts_rule' }])
    expect(sqlite.query(`SELECT name FROM sqlite_master WHERE name = 'alerts_new'`).get()).toBeNull()
  })

  test('after the migration, deleting the newest alerts or all of them does not give their ids to the next', () => {
    const sqlite = before0003()
    addAlert(sqlite)
    addAlert(sqlite)
    applyMigrations(sqlite, { after: '0002_notify.sql' })

    const third = addAlert(sqlite)
    expect(third).toBe(3)
    sqlite.run('DELETE FROM alerts WHERE id = ?', [third])
    expect(addAlert(sqlite)).toBe(4)
    sqlite.run('DELETE FROM alerts')
    expect(addAlert(sqlite)).toBe(5)
  })

  test('an empty table is made again too, and counts from 1', () => {
    const sqlite = before0003()
    applyMigrations(sqlite, { after: '0002_notify.sql' })
    expect(addAlert(sqlite)).toBe(1)
  })

  test('notifications that remember an alert above every one stored are brought down to the highest, so the next is told about', () => {
    const sqlite = before0003()
    // the alerts were deleted and their ids taken again: the newest is 4, notifications remember 5
    for (const id of [1, 2, 3, 4]) addAlert(sqlite, id)
    sqlite.run('INSERT INTO notify_state (id, last_alert_id, last_sent_at) VALUES (1, 5, 100)')

    applyMigrations(sqlite, { after: '0002_notify.sql' })
    expect(sqlite.query('SELECT last_alert_id, last_sent_at FROM notify_state').get()).toEqual({ last_alert_id: 4, last_sent_at: 100 })
    expect(addAlert(sqlite)).toBe(5)
  })

  test('notifications behind the newest alert are left as they were, and so is a table with no row', () => {
    const behind = before0003()
    for (const id of [1, 2, 3]) addAlert(behind, id)
    behind.run('INSERT INTO notify_state (id, last_alert_id, last_sent_at) VALUES (1, 2, 100)')
    applyMigrations(behind, { after: '0002_notify.sql' })
    expect(behind.query('SELECT last_alert_id FROM notify_state').get()).toEqual({ last_alert_id: 2 })

    const off = before0003()
    addAlert(off)
    applyMigrations(off, { after: '0002_notify.sql' })
    expect(off.query('SELECT count(*) AS n FROM notify_state').get()).toEqual({ n: 0 })
  })

  test('notifications that remember an alert when none is left start from nothing', () => {
    const sqlite = before0003()
    sqlite.run('INSERT INTO notify_state (id, last_alert_id, last_sent_at) VALUES (1, 7, 100)')
    applyMigrations(sqlite, { after: '0002_notify.sql' })
    expect(sqlite.query('SELECT last_alert_id FROM notify_state').get()).toEqual({ last_alert_id: 0 })
  })
})
