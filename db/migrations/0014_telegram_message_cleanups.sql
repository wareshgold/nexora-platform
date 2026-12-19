-- Track one-time deletion of old signal and result messages from the
-- channels. One row per delivery, written after the delete attempt.
CREATE TABLE IF NOT EXISTS telegram_message_cleanups (
  delivery_id TEXT PRIMARY KEY NOT NULL,
  cleanup_date TEXT NOT NULL,
  destination_key TEXT NOT NULL,
  message_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('DELETED', 'FAILED')),
  error TEXT,
  attempted_at TEXT NOT NULL
);
