import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { D1Mt5HistoryEvidenceRepository } from "../../src/reporting/d1-mt5-history-evidence-repository.mjs";
import { adaptMt5HistoryDeals } from "../../src/reporting/mt5-history-adapter.mjs";

const migration = readFileSync(new URL("../../db/migrations/0007_mt5_history_deal_evidence.sql", import.meta.url), "utf8");
const fixture = JSON.parse(readFileSync(new URL("../fixtures/reporting/mt5-history-adapter-fixtures.json", import.meta.url), "utf8"));

function database() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(migration);
  const d1 = {
    prepare(sql) {
      return {
        bind(...values) {
          return {
            async run() {
              const result = sqlite.prepare(sql).run(...values);
              return { meta: { changes: Number(result.changes) } };
            },
            async first() { return sqlite.prepare(sql).get(...values) ?? null; },
            async all() { return { results: sqlite.prepare(sql).all(...values) }; },
          };
        },
      };
    },
  };
  return { sqlite, d1 };
}

function batch(deals, overrides = {}) {
  return adaptMt5HistoryDeals({
    result: deals, account: fixture.account, symbol: fixture.symbol, query: fixture.query,
    terminal: { build: 5500 }, capturedAt: "2026-12-07T12:00:00.000Z", ...overrides,
  });
}

test("migration creates immutable evidence and conflict tables", () => {
  const { sqlite } = database();
  const tables = sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((row) => row.name);
  assert.ok(tables.includes("mt5_history_deal_evidence"));
  assert.ok(tables.includes("mt5_history_deal_conflicts"));
  const indexes = sqlite.prepare("SELECT name FROM sqlite_master WHERE type='index'").all().map((row) => row.name);
  assert.ok(indexes.includes("mt5_history_deal_evidence_symbol_time"));
});

test("D1 repository inserts raw deals and preserves source fields", async () => {
  const { sqlite, d1 } = database();
  const repo = new D1Mt5HistoryEvidenceRepository(d1, { now: () => "2026-12-07T12:00:00.000Z" });
  const result = await repo.ingestBatch(batch(fixture.deals));
  assert.deepEqual(result, { accepted: true, complete: true, inserted: 2, duplicates: 0, conflicts: 0, quarantined: 0 });
  const row = sqlite.prepare("SELECT * FROM mt5_history_deal_evidence WHERE deal_ticket=900001").get();
  const raw = JSON.parse(row.raw_deal_json);
  assert.equal(raw.time_msc, fixture.deals[0].time_msc);
  assert.equal(raw.commission, 0);
  assert.equal(row.account_currency, "USD");
  assert.equal(row.symbol_name, "XAUUSD.ecn");
});

test("D1 repository rejects non-gold batches even when called directly", async () => {
  const { d1, sqlite } = database();
  const repo = new D1Mt5HistoryEvidenceRepository(d1);
  const valid = batch([fixture.deals[0]]);
  await assert.rejects(
    () => repo.ingestBatch({ ...valid, symbol: { ...valid.symbol, name: "EURUSD" } }),
    /exact_xauusd_symbol_required/,
  );
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM mt5_history_deal_evidence").get().n, 0);
});

test("D1 ingestion is idempotent for overlapping queries", async () => {
  const { d1, sqlite } = database();
  const repo = new D1Mt5HistoryEvidenceRepository(d1, { now: () => "2026-12-07T12:00:00.000Z" });
  await repo.ingestBatch(batch(fixture.deals));
  const replay = await repo.ingestBatch(batch([fixture.deals[1]]));
  assert.equal(replay.inserted, 0);
  assert.equal(replay.duplicates, 1);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM mt5_history_deal_evidence").get().n, 2);
});

test("same deal ticket in a different account namespace remains distinct", async () => {
  const { d1, sqlite } = database();
  const repo = new D1Mt5HistoryEvidenceRepository(d1, { now: () => "2026-12-07T12:00:00.000Z" });
  await repo.ingestBatch(batch([fixture.deals[0]]));
  await repo.ingestBatch(batch([fixture.deals[0]], {
    account: { ...fixture.account, accountFingerprint: "sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" },
  }));
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM mt5_history_deal_evidence").get().n, 2);
});

test("conflicting duplicate payload is appended and original evidence remains unchanged", async () => {
  const { d1, sqlite } = database();
  const repo = new D1Mt5HistoryEvidenceRepository(d1, { now: () => "2026-12-07T12:00:00.000Z" });
  await repo.ingestBatch(batch([fixture.deals[0]]));
  const changed = await repo.ingestBatch(batch([{ ...fixture.deals[0], profit: 999 }]));
  assert.equal(changed.conflicts, 1);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM mt5_history_deal_conflicts").get().n, 1);
  const stored = JSON.parse(sqlite.prepare("SELECT raw_deal_json FROM mt5_history_deal_evidence").get().raw_deal_json);
  assert.equal(stored.profit, 0);
});

test("SOURCE_ERROR is rejected and cannot create an empty evidence batch", async () => {
  const { d1, sqlite } = database();
  const repo = new D1Mt5HistoryEvidenceRepository(d1);
  const result = await repo.ingestBatch(batch(null));
  assert.equal(result.accepted, false);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM mt5_history_deal_evidence").get().n, 0);
});

test("evidence rows and conflict rows are append-only", async () => {
  const { d1, sqlite } = database();
  const repo = new D1Mt5HistoryEvidenceRepository(d1, { now: () => "2026-12-07T12:00:00.000Z" });
  await repo.ingestBatch(batch([fixture.deals[0]]));
  await repo.ingestBatch(batch([{ ...fixture.deals[0], profit: 3 }]));
  assert.throws(() => sqlite.prepare("UPDATE mt5_history_deal_evidence SET symbol_name='OTHER'").run(), /mt5_history_deal_evidence_immutable/);
  assert.throws(() => sqlite.prepare("DELETE FROM mt5_history_deal_evidence").run(), /mt5_history_deal_evidence_immutable/);
  assert.throws(() => sqlite.prepare("UPDATE mt5_history_deal_conflicts SET reason_code='x'").run(), /mt5_history_deal_conflicts_append_only/);
  assert.throws(() => sqlite.prepare("DELETE FROM mt5_history_deal_conflicts").run(), /mt5_history_deal_conflicts_append_only/);
});

test("interval read is exact-symbol and half-open on raw source timestamps", async () => {
  const { d1 } = database();
  const repo = new D1Mt5HistoryEvidenceRepository(d1, { now: () => "2026-12-07T12:00:00.000Z" });
  await repo.ingestBatch(batch(fixture.deals));
  const rows = await repo.listBySymbolInterval({
    serverNamespace: fixture.account.serverNamespace,
    accountFingerprint: fixture.account.accountFingerprint,
    symbolName: fixture.symbol.name,
    fromEpochSeconds: fixture.deals[0].time,
    toEpochSeconds: fixture.deals[1].time,
    timeBasisVerified: true,
  });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].deal_ticket, fixture.deals[0].ticket);
  assert.equal(rows[0].rawDeal.ticket, fixture.deals[0].ticket);
});

test("lookup rejects malformed namespace and interval", async () => {
  const { d1 } = database();
  const repo = new D1Mt5HistoryEvidenceRepository(d1);
  await assert.rejects(() => repo.listBySymbolInterval({ serverNamespace: "", accountFingerprint: "sha256:" + "a".repeat(64), symbolName: "XAUUSD", fromEpochSeconds: 0, toEpochSeconds: 10, timeBasisVerified: true }), /invalid_server_namespace/);
  await assert.rejects(() => repo.listBySymbolInterval({ serverNamespace: fixture.account.serverNamespace, accountFingerprint: fixture.account.accountFingerprint, symbolName: fixture.symbol.name, fromEpochSeconds: 0, toEpochSeconds: 10, timeBasisVerified: false }), /history_time_basis_not_verified/);
});
