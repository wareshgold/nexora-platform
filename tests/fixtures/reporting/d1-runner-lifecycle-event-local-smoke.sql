INSERT INTO runner_lifecycle_event_evidence
  (server_namespace,account_fingerprint,symbol_name,event_type,source_ts_utc,
   signal_id,order_ticket,position_ticket,deal_ticket,event_sha256,raw_event_json,first_seen_at)
VALUES
  ('CI-MT5-SERVER','sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
   'XAUUSD.ecn','TELEGRAM_DEAL_LIFECYCLE','2026-12-07T11:19:32.938193+00:00',
   'XAUUSD.ecn:1796649540:BUY',67511907,67511907,66415507,
   'cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc',
   '{"event":"TELEGRAM_DEAL_LIFECYCLE","symbol":"XAUUSD.ecn","signal_id":"XAUUSD.ecn:1796649540:BUY","order":67511907,"position":67511907,"deal":66415507,"canonical":false}',
   '2026-12-07T12:00:00.000Z');

INSERT INTO runner_lifecycle_event_conflicts
  (server_namespace,account_fingerprint,event_sha256,existing_raw_event_json,
   incoming_raw_event_json,reason_code,detected_at)
VALUES
  ('CI-MT5-SERVER','sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
   'cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc',
   '{"event":"TELEGRAM_DEAL_LIFECYCLE","symbol":"XAUUSD.ecn","signal_id":"XAUUSD.ecn:1796649540:BUY","canonical":false}',
   '{"event":"TELEGRAM_DEAL_LIFECYCLE","symbol":"XAUUSD.ecn","signal_id":"XAUUSD.ecn:1796649540:BUY","canonical":true}',
   'EVENT_HASH_PAYLOAD_MISMATCH','2026-12-07T12:00:01.000Z');

CREATE TABLE ci_runner_event_assert (value INTEGER NOT NULL CHECK(value=1));
INSERT INTO ci_runner_event_assert(value)
SELECT CASE WHEN
  (SELECT COUNT(*) FROM runner_lifecycle_event_evidence WHERE deal_ticket=66415507)=1
  AND
  (SELECT COUNT(*) FROM runner_lifecycle_event_conflicts WHERE event_sha256='cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc')=1
THEN 1 ELSE 0 END;
DROP TABLE ci_runner_event_assert;
