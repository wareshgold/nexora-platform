INSERT INTO mt5_history_deal_evidence
  (server_namespace,account_fingerprint,account_currency,symbol_name,deal_ticket,
   source_time,source_time_msc,raw_deal_json,raw_deal_sha256,
   source_query_json,terminal_metadata_json,first_seen_at)
VALUES
  ('CI-MT5-SERVER','sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
   'USD','XAUUSD.ecn',9000001,1796644800,1796644800123,
   '{"ticket":9000001,"symbol":"XAUUSD.ecn","type":2}',
   'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
   '{"from_epoch_utc":1796640000,"to_epoch_utc":1796726400}',
   '{"build":5500,"connected":true}','2026-12-07T12:00:00.000Z');

INSERT INTO mt5_history_deal_conflicts
  (server_namespace,account_fingerprint,deal_ticket,existing_sha256,
   incoming_sha256,incoming_raw_deal_json,reason_code,detected_at)
VALUES
  ('CI-MT5-SERVER','sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
   9000001,
   'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
   'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
   '{"ticket":9000001,"symbol":"XAUUSD.ecn","type":2,"profit":1}',
   'CONFLICTING_DUPLICATE_PAYLOAD','2026-12-07T12:00:01.000Z');

CREATE TABLE ci_mt5_history_assert (value INTEGER NOT NULL CHECK(value=1));
INSERT INTO ci_mt5_history_assert(value)
SELECT CASE WHEN
  (SELECT COUNT(*) FROM mt5_history_deal_evidence WHERE deal_ticket=9000001)=1
  AND
  (SELECT COUNT(*) FROM mt5_history_deal_conflicts WHERE deal_ticket=9000001)=1
THEN 1 ELSE 0 END;
DROP TABLE ci_mt5_history_assert;
