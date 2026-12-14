import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { D1Mt5HistoryEvidenceRepository } from "../../src/reporting/d1-mt5-history-evidence-repository.mjs";
import { ingestMt5HistoryResult } from "../../src/reporting/mt5-history-ingestion-service.mjs";

const migration = readFileSync(new URL("../../db/migrations/0007_mt5_history_deal_evidence.sql", import.meta.url), "utf8");
const fixture = JSON.parse(readFileSync(new URL("../fixtures/reporting/mt5-history-adapter-fixtures.json", import.meta.url), "utf8"));

function makeRepository() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(migration);
  const db = {
    prepare(sql) {
      return {
        bind(...values) {
          return {
            async run() { const r = sqlite.prepare(sql).run(...values); return { meta: { changes: Number(r.changes) } }; },
            async first() { return sqlite.prepare(sql).get(...values) ?? null; },
            async all() { return { results: sqlite.prepare(sql).all(...values) }; },
          };
        },
      };
    },
  };
  return { sqlite, repository: new D1Mt5HistoryEvidenceRepository(db, { now: () => "2026-12-07T12:00:00.000Z" }) };
}

test("ingestion service connects raw adapter to D1 repository without outcome normalization", async () => {
  const { sqlite, repository } = makeRepository();
  const result = await ingestMt5HistoryResult(repository, {
    result: fixture.deals,
    account: fixture.account,
    symbol: fixture.symbol,
    query: fixture.query,
    terminal: { build: 5500 },
    capturedAt: "2026-12-07T12:00:00.000Z",
  });
  assert.equal(result.sourceStatus, "OK_WITH_ROWS");
  assert.equal(result.sourceComplete, true);
  assert.equal(result.sourceRows, 2);
  assert.equal(result.persistence.inserted, 2);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM mt5_history_deal_evidence").get().n, 2);
  assert.equal("win" in result, false);
  assert.equal("grossProfit" in result, false);
});

test("ingestion service does not turn API None into an empty batch", async () => {
  const { sqlite, repository } = makeRepository();
  const result = await ingestMt5HistoryResult(repository, {
    result: null,
    lastError: { code: 100, message: "synthetic source error" },
    account: fixture.account,
    symbol: fixture.symbol,
    query: fixture.query,
  });
  assert.equal(result.sourceStatus, "SOURCE_ERROR");
  assert.equal(result.persistence.accepted, false);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM mt5_history_deal_evidence").get().n, 0);
});

test("ingestion service requires a repository and propagates repository failures", async () => {
  await assert.rejects(() => ingestMt5HistoryResult(null, {}), /history_evidence_repository_required/);
  await assert.rejects(() => ingestMt5HistoryResult({ ingestBatch: async () => { throw new Error("storage_unavailable"); } }, {
    result: [], account: fixture.account, symbol: fixture.symbol,
  }), /storage_unavailable/);
});

test("ingestion service accepts the exact JSON envelope emitted by the local Python collector", async () => {
  const { sqlite, repository } = makeRepository();
  const result = await ingestMt5HistoryResult(repository, {
    status: "OK_WITH_ROWS",
    complete: true,
    reason: null,
    query: fixture.query,
    capturedAt: "2026-12-07T12:00:00.000Z",
    terminal: { build: 5500, connected: true },
    account: fixture.account,
    symbol: fixture.symbol,
    sourceRowCount: fixture.deals.length,
    rows: fixture.deals,
    quarantinedRows: [],
  });
  assert.equal(result.sourceStatus, "OK_WITH_ROWS");
  assert.equal(result.persistence.inserted, 2);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM mt5_history_deal_evidence").get().n, 2);
});

test("ingestion service preserves a Python collector source error instead of converting it to empty history", async () => {
  const { sqlite, repository } = makeRepository();
  const result = await ingestMt5HistoryResult(repository, {
    status: "SOURCE_ERROR",
    reason: "HISTORY_API_RETURNED_NONE",
    lastError: [-2, "history unavailable"],
    rows: [],
  });
  assert.equal(result.sourceStatus, "SOURCE_ERROR");
  assert.equal(result.persistence.accepted, false);
  assert.equal(result.persistence.reason, "HISTORY_API_RETURNED_NONE");
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM mt5_history_deal_evidence").get().n, 0);
});
