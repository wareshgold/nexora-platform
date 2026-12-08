import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { compareMt5HistorySnapshots } from "../../src/reporting/mt5-history-snapshot-repeatability.mjs";

const account = {
  serverNamespace: "OtetGroup-MT5",
  accountFingerprint: "sha256:" + "a".repeat(64),
};
const scope = { symbol: "XAUUSD.ecn", fromEpochUtc: 100, toEpochUtc: 200 };
function deal(ticket, time, overrides = {}) {
  return { ticket, position_id: 700 + ticket, time, time_msc: time * 1000, symbol: scope.symbol, profit: 1, ...overrides };
}
function makeSnapshot(id, createdAt, rows, overrides = {}) {
  const name = "slice.json";
  const envelope = {
    status: rows.length ? "OK_WITH_ROWS" : "OK_EMPTY",
    complete: false,
    completeness: "UNVERIFIED_SOURCE_QUERY_LIMITS",
    query: {
      kind: "TIME_INTERVAL", from_epoch_utc: 100, to_epoch_utc: 200,
      request_timezone: "UTC", returned_timestamp_basis: "UNVERIFIED_PRESERVE_RAW",
    },
    account, symbol: { name: scope.symbol, digits: 2 },
    apiReturnedRowCount: rows.length, sourceRowCount: rows.length, rows, quarantinedRows: [],
  };
  const content = JSON.stringify(envelope);
  return {
    manifest: {
      snapshotId: id, snapshotCreatedAtUtc: createdAt, account, scope,
      exports: [{
        name, byteLength: Buffer.byteLength(content, "utf8"),
        sha256: createHash("sha256").update(content, "utf8").digest("hex"),
        rowCount: rows.length,
      }],
      ...overrides,
    },
    rawExports: [{ name, content }],
  };
}
const previous = (rows = [deal(1, 120)]) => makeSnapshot("snapshot-1", "2026-12-08T10:00:00Z", rows);
const current = (rows = [deal(1, 120)]) => makeSnapshot("snapshot-2", "2026-12-08T10:15:00Z", rows);
function compare(a = previous(), b = current()) {
  return compareMt5HistorySnapshots({ previousSnapshot: a, currentSnapshot: b });
}

test("unchanged repeated retrieval is observed, never attested complete", () => {
  const result = compare();
  assert.equal(result.state, "REPEATED_SNAPSHOT_COMPARISON_UNATTESTED");
  assert.equal(result.classification, "UNCHANGED_OBSERVED_POPULATION");
  assert.equal(result.addedDealCount, 0);
  assert.equal(result.removedDealCount, 0);
  assert.equal(result.changedDealPayloadCount, 0);
  assert.equal(result.historySnapshotComplete, false);
  assert.equal(result.timestampBasisVerified, false);
});

test("new deal identity is reported as an addition, not automatically called late history", () => {
  const result = compare(previous([deal(1, 120)]), current([deal(1, 120), deal(2, 180)]));
  assert.equal(result.classification, "ADDITIONS_OBSERVED");
  assert.equal(result.addedDealCount, 1);
  assert.ok(result.blockers.includes("NEW_DEAL_IDENTITIES_OBSERVED_REVIEW_LATE_HISTORY_OR_POPULATION_CHANGE"));
});

test("missing prior identity is reported as a removal", () => {
  const result = compare(previous([deal(1, 120), deal(2, 150)]), current([deal(1, 120)]));
  assert.equal(result.classification, "REMOVALS_OBSERVED");
  assert.equal(result.removedDealCount, 1);
});

test("changed payload for an existing ticket is reported as a correction candidate", () => {
  const result = compare(previous([deal(1, 120, { profit: 1 })]), current([deal(1, 120, { profit: 1.25 })]));
  assert.equal(result.classification, "PAYLOAD_CHANGES_OBSERVED");
  assert.equal(result.changedDealPayloadCount, 1);
});

test("mixed additions, removals and payload changes are all counted", () => {
  const result = compare(
    previous([deal(1, 120), deal(2, 140)]),
    current([deal(1, 120, { profit: 2 }), deal(3, 180)]),
  );
  assert.equal(result.classification, "MIXED_CHANGES_OBSERVED");
  assert.equal(result.addedDealCount, 1);
  assert.equal(result.removedDealCount, 1);
  assert.equal(result.changedDealPayloadCount, 1);
});

test("scope or account identity mismatch blocks comparison", () => {
  const altered = current();
  altered.manifest.scope = { ...scope, symbol: "XAUUSD" };
  const envelope = JSON.parse(altered.rawExports[0].content);
  envelope.symbol.name = "XAUUSD";
  envelope.rows = envelope.rows.map((row) => ({ ...row, symbol: "XAUUSD" }));
  altered.rawExports[0].content = JSON.stringify(envelope);
  altered.manifest.exports[0].byteLength = Buffer.byteLength(altered.rawExports[0].content, "utf8");
  altered.manifest.exports[0].sha256 = createHash("sha256").update(altered.rawExports[0].content, "utf8").digest("hex");
  assert.equal(compare(previous(), altered).state, "BLOCKED_SNAPSHOT_SCOPE_MISMATCH");
});

test("snapshot IDs must be distinct and timestamps strictly chronological", () => {
  const reused = current();
  reused.manifest.snapshotId = "snapshot-1";
  assert.equal(compare(previous(), reused).state, "BLOCKED_SNAPSHOT_ID_REUSE_OR_MISSING");
  const reversed = makeSnapshot("snapshot-3", "2026-12-08T09:00:00Z", [deal(1, 120)]);
  assert.equal(compare(previous(), reversed).state, "BLOCKED_SNAPSHOT_ORDER_INVALID");
});

test("invalid or absent capture timestamp blocks comparison", () => {
  const missing = current();
  delete missing.manifest.snapshotCreatedAtUtc;
  assert.equal(compare(previous(), missing).state, "BLOCKED_SNAPSHOT_TIME_INVALID");
});

test("invalid structural snapshot blocks comparison", () => {
  const invalid = current();
  invalid.rawExports[0].content += " ";
  assert.equal(compare(previous(), invalid).state, "BLOCKED_SNAPSHOT_STRUCTURE_INVALID");
});

test("each comparison binds exact immutable export digests", () => {
  const result = compare();
  assert.match(result.previousSnapshotDigest, /^[a-f0-9]{64}$/);
  assert.match(result.currentSnapshotDigest, /^[a-f0-9]{64}$/);
  assert.notEqual(result.previousSnapshotDigest, result.currentSnapshotDigest);
});

test("a later snapshot with no differences is not proof that no late deal exists", () => {
  const result = compare();
  assert.ok(result.blockers.includes("REPEATED_RETRIEVAL_DOES_NOT_ATTEST_SOURCE_COMPLETENESS"));
  assert.equal(result.historySnapshotComplete, false);
});
