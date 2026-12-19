-- Public-channel growth campaign ledger.
-- Records one row per campaign item and public channel, so a post is sent
-- once per channel and never twice.
-- One row per campaign item and public channel, so a post is sent once per
-- channel and never twice.
CREATE TABLE IF NOT EXISTS public_content_posts (
  campaign_id TEXT NOT NULL,
  channel_key TEXT NOT NULL CHECK (channel_key IN ('PUBLIC_FA', 'PUBLIC_EN')),
  message_id TEXT NOT NULL,
  posted_at TEXT NOT NULL,
  PRIMARY KEY (campaign_id, channel_key)
);
