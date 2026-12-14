import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { adaptRunnerLifecycleEvents } from "../../src/reporting/runner-lifecycle-event-adapter.mjs";
import { D1RunnerLifecycleEventEvidenceRepository } from "../../src/reporting/d1-runner-lifecycle-event-evidence-repository.mjs";
import { ingestRunnerLifecycleEventExport } from "../../src/reporting/runner-lifecycle-event-ingestion-service.mjs";

const migration = readFileSync(new URL("../../db/migrations/0008_runner_lifecycle_event_evidence.sql", import.meta.url), "utf8");
const account = {
  serverNamespace: "OtetGroup-MT5",
  accountFingerprint: "sha256:" + "a".repeat(64),
};
const sourceEvents = [
  { ts_utc: "2026-12-07T11:19:11.534676+00:00", event: "PENDING_ORDER_LIFECYCLE",
    symbol: "XAUUSD.ecn", order: 67511907, state: "PLACED", price_open: 3770.97,
    sl: 3767.55, tp: 3784.65, canonical: false },
  { ts_utc: "2026-12-07T11:19:32.938193+00:00", event: "TELEGRAM_DEAL_LIFECYCLE",
    symbol: "XAUUSD.ecn", deal: 66415507, order: 67511907, position: 67511907,
    signal_id: "XAUUSD.ecn:1796649540:BUY", entry: 0, reason: 3,
    theoretical_entry: 3770.97, theoretical_sl: 3767.55,
    theoretical_tp: 3784.6499999999983, telegram: { success: true, detail: "HTTP_200" },
    canonical: false },
  { ts_utc: "2026-12-07T11:27:14.929883+00:00", event: "TRAIL_UPDATE",
    symbol: "XAUUSD.ecn", position: 67511907, old_sl: 3767.55, new_sl: 3772.16,
    success: true, retcode: 10009, canonical: false },
];

function database() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(migration);
  const d1 = {
    prepare(sql) {
      return { bind(...values) {
        return {
          async run() { const result = sqlite.prepare(sql).run(...values); return { meta: { changes: Number(result.changes) } }; },
          async first() { return sqlite.prepare(sql).get(...values) ?? null; },
          async all() { return { results: sqlite.prepare(sql).all(...values) }; },
        };
      } };
    },
  };
  return { sqlite, d1 };
}
function adapted(events = sourceEvents) { return adaptRunnerLifecycleEvents(events); }

test("migration creates indexed immutable Runner event and conflict evidence", () => {
  const { sqlite } = database();
  const tables = sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((row) => row.name);
  assert.ok(tables.includes("runner_lifecycle_event_evidence"));
  assert.ok(tables.includes("runner_lifecycle_event_conflicts"));
  const indexes = sqlite.prepare("SELECT name FROM sqlite_master WHERE type='index'").all().map((row) => row.name);
  for (const name of ["runner_lifecycle_event_signal", "runner_lifecycle_event_order",
    "runner_lifecycle_event_position", "runner_lifecycle_event_deal"]) assert.ok(indexes.includes(name));
});

test("ingestion service persists raw Runner events and explicit identity fields", async () => {
  const { d1, sqlite } = database();
  const repository = new D1RunnerLifecycleEventEvidenceRepository(d1, { now: () => "2026-12-07T12:00:00.000Z" });
  const result = await ingestRunnerLifecycleEventExport(repository, { account, events: sourceEvents });
  assert.deepEqual(result.persistence, { accepted: true, complete: true, inserted: 3, duplicates: 0, conflicts: 0, quarantined: 0 });
  assert.equal(result.sourceAccepted, 3);
  const row = sqlite.prepare("SELECT * FROM runner_lifecycle_event_evidence WHERE event_type='TELEGRAM_DEAL_LIFECYCLE'").get();
  assert.equal(row.signal_id, "XAUUSD.ecn:1796649540:BUY");
  assert.equal(row.order_ticket, 67511907);
  assert.equal(row.position_ticket, 67511907);
  assert.equal(row.deal_ticket, 66415507);
  assert.equal(JSON.parse(row.raw_event_json).canonical, false);
  assert.equal(JSON.parse(row.raw_event_json).telegram.detail, "HTTP_200");
});

test("exact replay is idempotent and changed source snapshots remain separate events", async () => {
  const { d1, sqlite } = database();
  const repository = new D1RunnerLifecycleEventEvidenceRepository(d1, { now: () => "2026-12-07T12:00:00.000Z" });
  await repository.ingestBatch({ ...adapted(), account });
  const replay = await repository.ingestBatch({ ...adapted(), account });
  assert.equal(replay.inserted, 0);
  assert.equal(replay.duplicates, 3);
  const changed = await repository.ingestBatch({ ...adapted([{ ...sourceEvents[0], price_current: 3771.26 }]), account });
  assert.equal(changed.inserted, 1);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM runner_lifecycle_event_evidence").get().n, 4);
});

test("same event payload in a different account namespace is retained independently", async () => {
  const { d1, sqlite } = database();
  const repository = new D1RunnerLifecycleEventEvidenceRepository(d1);
  await repository.ingestBatch({ ...adapted([sourceEvents[0]]), account });
  await repository.ingestBatch({ ...adapted([sourceEvents[0]]), account: {
    ...account, accountFingerprint: "sha256:" + "b".repeat(64),
  } });
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM runner_lifecycle_event_evidence").get().n, 2);
});

test("non-gold and mismatched projected events cannot be written directly", async () => {
  const { d1, sqlite } = database();
  const repository = new D1RunnerLifecycleEventEvidenceRepository(d1);
  const nonGold = adapted([{ ...sourceEvents[0], symbol: "EURUSD" }]);
  const rejected = await repository.ingestBatch({ ...nonGold, account });
  assert.equal(rejected.accepted, false);
  assert.equal(rejected.complete, false);
  const mismatched = adapted([sourceEvents[0]]);
  await assert.rejects(() => repository.ingestBatch({
    ...mismatched, account, events: [{ ...mismatched.events[0], symbol: "EURUSD" }],
  }), /runner_event_projection_mismatch/);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM runner_lifecycle_event_evidence").get().n, 0);
});

test("partial batches preserve accepted evidence but never claim completeness", async () => {
  const { d1, sqlite } = database();
  const repository = new D1RunnerLifecycleEventEvidenceRepository(d1);
  const partial = adapted([sourceEvents[0], "{bad-json"]);
  const result = await repository.ingestBatch({ ...partial, account });
  assert.equal(result.accepted, true);
  assert.equal(result.complete, false);
  assert.equal(result.inserted, 1);
  assert.equal(result.quarantined, 1);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM runner_lifecycle_event_evidence").get().n, 1);
});

test("all events for a signal can be retrieved without interpreting lifecycle outcomes", async () => {
  const { d1 } = database();
  const repository = new D1RunnerLifecycleEventEvidenceRepository(d1);
  await repository.ingestBatch({ ...adapted(), account });
  const rows = await repository.listBySignal({
    serverNamespace: account.serverNamespace,
    accountFingerprint: account.accountFingerprint,
    signalId: "XAUUSD.ecn:1796649540:BUY",
  });
  assert.equal(rows.status, "LINKED");
  assert.equal(rows.events.length, 3);
  assert.deepEqual(rows.events.map((row) => row.event_type).sort(),
    ["PENDING_ORDER_LIFECYCLE", "TELEGRAM_DEAL_LIFECYCLE", "TRAIL_UPDATE"].sort());
  assert.ok(rows.events.some((row) => row.event_type === "TELEGRAM_DEAL_LIFECYCLE" && row.rawEvent.entry === 0));
});

test("event evidence and conflict evidence are append-only", async () => {
  const { d1, sqlite } = database();
  const repository = new D1RunnerLifecycleEventEvidenceRepository(d1);
  await repository.ingestBatch({ ...adapted([sourceEvents[0]]), account });
  sqlite.prepare(`INSERT INTO runner_lifecycle_event_conflicts
    (server_namespace,account_fingerprint,event_sha256,existing_raw_event_json,
     incoming_raw_event_json,reason_code,detected_at)
    VALUES (?,?,?,?,?,?,?)`).run("OtetGroup-MT5", account.accountFingerprint, "d".repeat(64),
      '{"event":"TRAIL_UPDATE"}', '{"event":"TRAIL_UPDATE","success":false}',
      "EVENT_HASH_PAYLOAD_MISMATCH", "2026-12-07T12:00:00.000Z");
  assert.throws(() => sqlite.prepare("UPDATE runner_lifecycle_event_evidence SET event_type='OTHER'").run(),
    /runner_lifecycle_event_evidence_immutable/);
  assert.throws(() => sqlite.prepare("DELETE FROM runner_lifecycle_event_evidence").run(),
    /runner_lifecycle_event_evidence_immutable/);
  assert.throws(() => sqlite.prepare("UPDATE runner_lifecycle_event_conflicts SET reason_code='OTHER'").run(),
    /runner_lifecycle_event_conflicts_append_only/);
  assert.throws(() => sqlite.prepare("DELETE FROM runner_lifecycle_event_conflicts").run(),
    /runner_lifecycle_event_conflicts_append_only/);
});

test("quarantined-only batch cannot claim acceptance or completeness", async () => {
  const { d1, sqlite } = database();
  const repository = new D1RunnerLifecycleEventEvidenceRepository(d1);
  const invalid = adapted(["{bad"]);
  const result = await repository.ingestBatch({ ...invalid, account });
  assert.equal(result.accepted, false);
  assert.equal(result.complete, false);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM runner_lifecycle_event_evidence").get().n, 0);
});


test("persisted correlation refuses to select one signal when broker IDs connect two signals", async () => {
  const { d1 } = database();
  const repository = new D1RunnerLifecycleEventEvidenceRepository(d1);
  const second = { ...sourceEvents[1], deal: 66416666,
    signal_id: "XAUUSD.ecn:1796649600:SELL", theoretical_entry: 3788.58,
    theoretical_sl: 3793.14, theoretical_tp: 3770.34 };
  await repository.ingestBatch({ ...adapted([sourceEvents[1], second]), account });
  const result = await repository.listBySignal({
    serverNamespace: account.serverNamespace,
    accountFingerprint: account.accountFingerprint,
    signalId: sourceEvents[1].signal_id,
  });
  assert.equal(result.status, "AMBIGUOUS");
  assert.equal(result.events.length, 0);
});


test("signal lookup fails closed when the account evidence set exceeds its correlation bound", async () => {
  const repository = new D1RunnerLifecycleEventEvidenceRepository({
    prepare(sql) {
      assert.match(sql, /LIMIT 5001/);
      return { bind() { return { async all() {
        return { results: Array.from({ length: 5001 }, () => ({})) };
      } }; } };
    },
  });
  const result = await repository.listBySignal({
    serverNamespace: account.serverNamespace,
    accountFingerprint: account.accountFingerprint,
    signalId: "XAUUSD.ecn:1796649540:BUY",
  });
  assert.equal(result.status, "QUERY_LIMIT_EXCEEDED");
  assert.deepEqual(result.events, []);
});
