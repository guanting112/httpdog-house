-- Email notifications, for a deployment that has them (NOTIFY_FROM and NOTIFY_TO in its file,
-- docs/deploying.md). Without them the table stays empty.
--
--   UI Worker   reads alerts, reads and writes notify_state (server/notify/digest.ts)

-- One row, written the first time the UI Worker looks for alerts to tell about. Alerts stored
-- before that are never emailed.
CREATE TABLE notify_state (
  id            INTEGER PRIMARY KEY CHECK (id = 1),
  last_alert_id INTEGER NOT NULL,                     -- the newest alert an email has told about; the next starts after it
  last_sent_at  INTEGER NOT NULL                      -- when the last email was sent or tried: none goes out within a minute of it
);
