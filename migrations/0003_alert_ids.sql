-- An alert's id is never used twice.
--
-- Until now an alert took the highest id in the table plus one. Once the newest alerts were
-- deleted, by hand or by the daily clean-up emptying the table of a deployment that had nothing
-- for longer than it keeps alerts, the next ones took their ids again, and whatever remembered an
-- id took them for alerts it had already seen: notify_state sent no email about them, an open
-- alert list (after=) did not show them, and a link in an older email opened another alert.
--
-- SQLite cannot add AUTOINCREMENT to a table that exists, so the table is made again and the
-- alerts are copied over with their ids. The count then goes on from the highest id copied.

CREATE TABLE alerts_new (
  -- AUTOINCREMENT: never used twice, even after the alert is deleted. Ids grow with arrival, so
  -- "newest first" is "id descending"; some numbers are skipped, such as where a repeat (below)
  -- only raised `deliveries`
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  received_at INTEGER NOT NULL,                       -- when the ingest Worker got it
  fired_at    INTEGER NOT NULL,                       -- `timestamp` in the body: when httpdog saw the log line
  instance    TEXT    NOT NULL,
  kind        TEXT    NOT NULL,                       -- rule | overload
  rule        TEXT    NOT NULL,
  message     TEXT    NOT NULL,
  group_by    TEXT,
  group_value TEXT,
  hits        INTEGER,
  window_secs INTEGER,
  dropped     INTEGER,
  version     INTEGER NOT NULL,                       -- `version` in the body
  key_id      INTEGER,                                -- the signing key that verified it
  body        TEXT    NOT NULL,                       -- the request body exactly as it was signed
  -- httpdog sends an alert again when it does not get an answer in time. The same body is stored
  -- once; a repeat only raises `deliveries`
  body_sha256 TEXT    NOT NULL UNIQUE,
  deliveries  INTEGER NOT NULL DEFAULT 1
);

INSERT INTO alerts_new (id, received_at, fired_at, instance, kind, rule, message, group_by, group_value,
                        hits, window_secs, dropped, version, key_id, body, body_sha256, deliveries)
SELECT id, received_at, fired_at, instance, kind, rule, message, group_by, group_value,
       hits, window_secs, dropped, version, key_id, body, body_sha256, deliveries
  FROM alerts;

-- Its indexes go with it
DROP TABLE alerts;
ALTER TABLE alerts_new RENAME TO alerts;

-- As in 0001_init.sql. An index on one column also ends in the row id, so each of these serves
-- "WHERE column = ? ORDER BY id DESC" without sorting.
CREATE INDEX alerts_received ON alerts (received_at);
CREATE INDEX alerts_instance ON alerts (instance);
CREATE INDEX alerts_rule     ON alerts (rule);

-- A deployment this has already happened to remembers an alert above every one stored, and would
-- go on sending nothing until the ids pass it. The next alert is numbered above the highest id
-- copied, so bring the row down to that
UPDATE notify_state
   SET last_alert_id = (SELECT coalesce(max(id), 0) FROM alerts)
 WHERE last_alert_id > (SELECT coalesce(max(id), 0) FROM alerts);
