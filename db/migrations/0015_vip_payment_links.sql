-- VIP subscription links and their public announcement posts.
-- STARS links are created once through the Bot API; the row keeps the public
-- channel announcement so a retry never posts or pins twice.
CREATE TABLE IF NOT EXISTS vip_payment_links (
  channel_key TEXT NOT NULL CHECK (channel_key IN ('VIP_FA', 'VIP_EN')),
  method TEXT NOT NULL CHECK (method IN ('STARS', 'USDT')),
  url TEXT NOT NULL,
  price_stars INTEGER,
  created_at TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  announcement_message_id TEXT,
  announcement_pinned INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (channel_key, method)
);
