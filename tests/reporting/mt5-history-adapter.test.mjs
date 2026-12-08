import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { adaptMt5HistoryDeals, ingestMt5HistoryBatch } from "../../src/reporting/mt5-history-adapter.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const fixturePath = resolve(here, "../fixtures/reporting/mt5-history-adapter-fixtures.json");
const fixture = JSON.parse(await readFile(fixturePath, "utf8"));
function adapt(result, overrides = {}) {
  return adaptMt5HistoryDeals({ result, account: fixture.account, symbol: fixture.symbol, query: fixture.query,
    capturedAt: "2026-12-07T12:00:00+03:30", terminal: { build: 5500, connected: true },
    lastError: { code: 0, message: "synthetic" }, ...overrides });
}
test("fixture set is synthetic, research-only, and non-canonical", () => {
  assert.equal(fixture.synthetic_only, true); assert.equal(fixture.research_only, true);
  assert.equal(fixture.canonical, false); assert.equal(fixture.cases.length, 5);
});
for (const item of fixture.cases) test("adapter fixture: " + item.id, () => {
  const batch = adapt(item.result === "USE_DEALS" ? fixture.deals : item.result);
  assert.equal(batch.status, item.expected_status); assert.equal(batch.rows.length, item.expected_rows);
  if (item.expected_quarantined !== undefined) { assert.equal(batch.quarantinedRows.length, item.expected_quarantined); assert.equal(batch.complete, false); }
});
test("None is a source error and is never an empty interval", () => {
  const batch = adapt(null, { lastError: { code: 100, message: "history unavailable" } });
  assert.equal(batch.status, "SOURCE_ERROR"); assert.equal(batch.reason, "HISTORY_API_RETURNED_NONE");
  assert.deepEqual(batch.lastError, { code: 100, message: "history unavailable" }); assert.notEqual(batch.status, "OK_EMPTY");
});
test("raw timestamps, enums, zero money values, and unknown fields are preserved", () => {
  const source = { ...fixture.deals[0], vendor_extra: { raw: "keep-me" } }; const batch = adapt([source]);
  assert.equal(batch.rows[0].rawDeal.time, source.time); assert.equal(batch.rows[0].rawDeal.time_msc, source.time_msc);
  assert.equal(batch.rows[0].rawDeal.entry, source.entry); assert.equal(batch.rows[0].rawDeal.reason, source.reason);
  assert.equal(batch.rows[0].rawDeal.commission, 0); assert.deepEqual(batch.rows[0].rawDeal.vendor_extra, { raw: "keep-me" });
  assert.equal(batch.query.time_basis, "UNVERIFIED_PRESERVE_RAW"); assert.equal(batch.rows[0].rawDeal.ticket, 900001);
});
test("deal identity is namespaced by server and privacy-safe account fingerprint", () => {
  const first = adapt([fixture.deals[0]]);
  const otherAccount = adapt([fixture.deals[0]], { account: { ...fixture.account, accountFingerprint: "sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" } });
  const otherServer = adapt([fixture.deals[0]], { account: { ...fixture.account, serverNamespace: "OTHER-DEMO-SERVER" } });
  assert.notEqual(first.rows[0].dealKey, otherAccount.rows[0].dealKey); assert.notEqual(first.rows[0].dealKey, otherServer.rows[0].dealKey);
});
test("exact broker symbol including suffix is retained", () => { const batch = adapt([fixture.deals[0]]); assert.equal(batch.symbol.name, "XAUUSD.ecn"); assert.equal(batch.rows[0].rawDeal.symbol, "XAUUSD.ecn"); });
test("non-gold source symbols are rejected at the adapter boundary", () => {
  const batch = adapt([fixture.deals[0]], { symbol: { ...fixture.symbol, name: "EURUSD" } });
  assert.equal(batch.status, "SOURCE_ERROR");
  assert.equal(batch.reason, "EXACT_XAUUSD_SYMBOL_REQUIRED");
});
test("missing account identity or exact symbol fails closed", () => {
  assert.equal(adapt([fixture.deals[0]], { account: { currency: "USD" } }).status, "SOURCE_ERROR");
  assert.equal(adapt([fixture.deals[0]], { symbol: { digits: 2 } }).status, "SOURCE_ERROR");
});
test("invalid rows are quarantined without becoming fake deals", () => {
  const batch = adapt([fixture.deals[0], null, { ticket: -4, profit: 0 }]);
  assert.equal(batch.status, "OK_WITH_ROWS"); assert.equal(batch.complete, false); assert.equal(batch.rows.length, 1); assert.equal(batch.quarantinedRows.length, 2);
});
test("upstream position-query quarantine and source row count are preserved", () => {
  const quarantine = [{ index: 1, reason: "POSITION_SYMBOL_MISMATCH", rawDeal: { ticket: 99 } }];
  const batch = adapt([fixture.deals[0]], {
    complete: false, sourceRowCount: 2, quarantinedRows: quarantine,
    terminal: { build: 5500, enumMetadata: { status: "COMPLETE", constants: { DEAL_ENTRY_IN: 0 } } },
  });
  assert.equal(batch.status, "OK_WITH_ROWS");
  assert.equal(batch.sourceRowCount, 2);
  assert.equal(batch.complete, false);
  assert.deepEqual(batch.quarantinedRows, quarantine);
  assert.equal(batch.terminal.enumMetadata.status, "COMPLETE");
});

test("source error batches cannot enter the raw evidence store", () => { const store = new Map(); const result = ingestMt5HistoryBatch(store, adapt(null)); assert.equal(result.accepted, false); assert.equal(store.size, 0); });
test("overlapping history queries are idempotent for exact duplicate deals", () => {
  const store = new Map(); const first = adapt(fixture.deals); const second = adapt([fixture.deals[1]]);
  assert.equal(ingestMt5HistoryBatch(store, first).inserted, 2); const replay = ingestMt5HistoryBatch(store, second);
  assert.equal(replay.inserted, 0); assert.equal(replay.duplicates, 1); assert.equal(replay.conflicts.length, 0); assert.equal(store.size, 2);
});
test("same deal ticket in another account namespace is distinct", () => {
  const store = new Map(); ingestMt5HistoryBatch(store, adapt([fixture.deals[0]]));
  ingestMt5HistoryBatch(store, adapt([fixture.deals[0]], { account: { ...fixture.account, accountFingerprint: "sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" } }));
  assert.equal(store.size, 2);
});
test("conflicting duplicate payload is quarantined and never overwrites first evidence", () => {
  const store = new Map(); const original = adapt([fixture.deals[0]]); const changed = adapt([{ ...fixture.deals[0], profit: 999 }]);
  ingestMt5HistoryBatch(store, original); const before = store.get(original.rows[0].dealKey); const replay = ingestMt5HistoryBatch(store, changed);
  assert.equal(replay.conflicts.length, 1); assert.equal(replay.conflicts[0].reason, "CONFLICTING_DUPLICATE_PAYLOAD");
  assert.deepEqual(store.get(original.rows[0].dealKey), before);
});
test("adapter emits no lifecycle classification or financial aggregation", () => {
  const batch = adapt(fixture.deals);
  for (const key of ["tp1_reached","risk_free_activated","trailing_exit","sl_hit","gross_profit","win"]) assert.equal(key in batch, false);
});
test("adapted evidence is immutable", () => { const batch = adapt([fixture.deals[0]]); assert.equal(Object.isFrozen(batch), true); assert.equal(Object.isFrozen(batch.rows), true); assert.equal(Object.isFrozen(batch.rows[0].rawDeal), true); });

test("unverified upstream query completeness is never promoted to complete", () => {
  const batch = adapt([fixture.deals[0]], { complete: false });
  assert.equal(batch.complete, false);
  assert.equal(batch.reason, "SOURCE_COMPLETENESS_UNVERIFIED");
});

test("deal rows for a different symbol are quarantined, never normalized into gold", () => {
  const batch = adapt([{ ...fixture.deals[0], symbol: "XAUUSD" }]);
  assert.equal(batch.rows.length, 0);
  assert.equal(batch.quarantinedRows.length, 1);
  assert.equal(batch.quarantinedRows[0].reason, "DEAL_SYMBOL_MISMATCH");
  assert.equal(batch.complete, false);
});
