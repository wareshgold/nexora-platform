-- Posted daily/weekly/monthly performance reports. One row per report,
-- period and channel. The primary key makes posting idempotent and the pinned
-- flag tracks which message is pinned in each channel.
CREATE TABLE IF NOT EXISTS performance_report_posts (
  report_type TEXT NOT NULL CHECK (report_type IN ('DAILY', 'WEEKLY', 'MONTHLY')),
  period_key TEXT NOT NULL,
  destination_key TEXT NOT NULL CHECK (destination_key IN ('PUBLIC_FA', 'PUBLIC_EN', 'VIP_FA', 'VIP_EN')),
  message_id TEXT NOT NULL,
  pinned INTEGER NOT NULL DEFAULT 0,
  posted_at TEXT NOT NULL,
  trades INTEGER,
  net_profit REAL,
  PRIMARY KEY (report_type, period_key, destination_key)
);
