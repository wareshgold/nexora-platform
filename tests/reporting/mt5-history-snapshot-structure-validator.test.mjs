import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { validateMt5HistorySnapshotStructure } from "../../src/reporting/mt5-history-snapshot-structure-validator.mjs";

const account = {
  serverNamespace: "OtetGroup-MT5",
  accountFingerprint: "sha256:" + "a".repeat(64),
};
const scope = { symbol: "XAUUSD.ecn", fromEpochUtc: 100, toEpochUtc: 200 };
function makeExport(name, rows) {
  const content = JSON.stringify({ rows });
  return {
    name, content, byteLength: Buffer.byteLength(content, "utf8"),
    sha256: createHash("sha256").update(content, "utf8").digest("hex"),
    rowCount: rows.length,
  };
}
function query(from, to, rows, exportName = "slice.json", overrides = {}) {
  return {
    kind: "TIME_INTERVAL", status: rows.length ? "OK_WITH_ROWS" : "OK_EMPTY",
    fromEpochUtc: from, toEpochUtc: to,
    serverNamespace: account.serverNamespace,
    accountFingerprint: account.accountFingerprint,
    symbol: scope.symbol, sourceRowCount: rows.length,
    quarantinedRowCount: 0, exportName, ...overrides,
  };
}
function fixture({ slices, manifest = {}, extra = {} } = {}) {
  const normalizedSlices = slices ?? [{ from: 100, to: 200, rows: [] }];
  const exports = [];
  const queries = [];
  for (let i = 0; i < normalizedSlices.length; i++) {
    const slice = normalizedSlices[i];
    const name = "slice-" + i + ".json";
    exports.push(makeExport(name, slice.rows));
    queries.push(query(slice.from, slice.to, slice.rows, name, slice.overrides));
  }
  return {
    manifest: {
      snapshotId: "synthetic-snapshot-001", account, scope, ...manifest,
    },
    exports, queries, ...extra,
  };
}
function validate(input = fixture()) {
  return validateMt5HistorySnapshotStructure(input);
}
function assertBlocked(input, state) {
  const result = validate(input);
  assert.equal(result.state, state);
  assert.equal(result.historySnapshotComplete, false);
}
const deal = (ticket, time, values = {}) => ({
  ticket, position_id: 500 + ticket, time, time_msc: time * 1000,
  symbol: "XAUUSD.ecn", profit: 1, ...values,
});

test("contiguous slices produce structural-only state, never a source attestation", () => {
  const result = validate(fixture({ slices: [
    { from: 100, to: 150, rows: [deal(1, 120)] },
    { from: 150, to: 200, rows: [deal(2, 170)] },
  ] }));
  assert.equal(result.state, "STRUCTURALLY_COVERED_UNATTESTED");
  assert.equal(result.historySnapshotComplete, false);
  assert.equal(result.uniqueDealCount, 2);
  assert.equal(Object.hasOwn(result, "sourceAttestationVerified"), false);
});

test("a one-second gap between slices is blocked", () => {
  assertBlocked(fixture({ slices: [
    { from: 100, to: 149, rows: [] }, { from: 150, to: 200, rows: [] },
  ] }), "BLOCKED_COVERAGE_GAP");
});

test("fractional epoch bounds are rejected rather than rounded", () => {
  // Collector bounds are integer epoch seconds; a fractional bound is invalid.
  const input = fixture();
  input.queries[0].toEpochUtc = 199.999;
  assertBlocked(input, "BLOCKED_QUERY_SCOPE_OR_EXPORT_MISMATCH");
});

test("overlapping slices with identical duplicate deal rows are deduplicated by identity", () => {
  const row = deal(1, 140);
  const result = validate(fixture({ slices: [
    { from: 100, to: 160, rows: [row] },
    { from: 140, to: 200, rows: [row] },
  ] }));
  assert.equal(result.state, "STRUCTURALLY_COVERED_UNATTESTED");
  assert.equal(result.uniqueDealCount, 1);
});

test("overlapping slices with conflicting payload for one namespaced ticket are blocked", () => {
  assertBlocked(fixture({ slices: [
    { from: 100, to: 160, rows: [deal(1, 140, { profit: 1 })] },
    { from: 140, to: 200, rows: [deal(1, 140, { profit: 2 })] },
  ] }), "BLOCKED_QUARANTINE_OR_CONFLICT");
});

test("one failed query blocks an otherwise covered query plan", () => {
  const input = fixture({ slices: [
    { from: 100, to: 150, rows: [] }, { from: 150, to: 200, rows: [] },
  ] });
  input.queries[1].status = "SOURCE_ERROR";
  assertBlocked(input, "BLOCKED_SOURCE_ERROR");
});

test("a valid empty interval is allowed as part of structural coverage", () => {
  const result = validate(fixture({ slices: [
    { from: 100, to: 150, rows: [] }, { from: 150, to: 200, rows: [] },
  ] }));
  assert.equal(result.state, "STRUCTURALLY_COVERED_UNATTESTED");
  assert.equal(result.uniqueDealCount, 0);
});

test("potentially truncated response blocks", () => {
  const input = fixture();
  input.queries[0].potentiallyTruncated = true;
  assertBlocked(input, "BLOCKED_POTENTIAL_TRUNCATION");
});

test("unknown source row-limit behavior remains structurally covered but unattested", () => {
  const result = validate(fixture());
  assert.equal(result.state, "STRUCTURALLY_COVERED_UNATTESTED");
  assert.equal(result.historySnapshotComplete, false);
  assert.ok(result.blockers.includes("SOURCE_API_TRUNCATION_AND_POPULATION_COVERAGE_NOT_PROVEN"));
});

test("position-filtered queries cannot substitute for interval population discovery", () => {
  const input = fixture();
  input.queries[0].kind = "POSITION_ID";
  assertBlocked(input, "BLOCKED_SOURCE_ERROR");
});

test("late-arriving deal is a new snapshot, not an in-place mutation", () => {
  const original = fixture();
  const first = validate(original);
  const refreshed = fixture({ slices: [
    { from: 100, to: 200, rows: [deal(9, 190)] },
  ], manifest: { snapshotId: "synthetic-snapshot-002" } });
  const second = validate(refreshed);
  assert.equal(first.snapshotId, "synthetic-snapshot-001");
  assert.equal(second.snapshotId, "synthetic-snapshot-002");
  assert.equal(second.uniqueDealCount, 1);
});

test("changed export bytes with stale manifest digest are blocked", () => {
  const input = fixture();
  input.exports[0].content = JSON.stringify({ rows: [deal(1, 120)] });
  assertBlocked(input, "BLOCKED_EXPORT_DIGEST_MISMATCH");
});

test("structural manifest without independent attestation cannot become report ready", () => {
  const input = fixture({ manifest: { sourceCompletenessAttestation: { verified: true } } });
  const result = validate(input);
  assert.equal(result.state, "STRUCTURALLY_COVERED_UNATTESTED");
  assert.equal(result.historySnapshotComplete, false);
});

test("source completeness claim does not verify timestamp basis", () => {
  const input = fixture({ manifest: {
    sourceCompletenessAttestation: { verified: true },
    timestampBasis: "UTC",
  } });
  const result = validate(input);
  assert.equal(result.state, "STRUCTURALLY_COVERED_UNATTESTED");
  assert.ok(result.blockers.includes("TIMESTAMP_BASIS_NOT_VERIFIED_BY_STRUCTURAL_VALIDATOR"));
});

test("timestamp metadata does not prove source completeness", () => {
  const input = fixture({ manifest: { timestampBasisVerified: true } });
  const result = validate(input);
  assert.equal(result.state, "STRUCTURALLY_COVERED_UNATTESTED");
  assert.ok(result.blockers.includes("SOURCE_COMPLETENESS_NOT_INDEPENDENTLY_ATTESTED"));
});

test("account, server, or symbol mismatch between slices is blocked", () => {
  for (const overrides of [
    { serverNamespace: "Other-MT5" },
    { accountFingerprint: "sha256:" + "b".repeat(64) },
    { symbol: "XAUUSD" },
  ]) {
    const input = fixture();
    Object.assign(input.queries[0], overrides);
    assertBlocked(input, "BLOCKED_SOURCE_IDENTITY_MISMATCH");
  }
});

test("query rows outside their requested interval are blocked", () => {
  assertBlocked(fixture({ slices: [
    { from: 100, to: 200, rows: [deal(1, 200)] },
  ] }), "BLOCKED_INVALID_OR_OUT_OF_INTERVAL_DEAL");
});

test("export byte length and row count are checked", () => {
  const input = fixture();
  input.exports[0].rowCount = 1;
  assertBlocked(input, "BLOCKED_EXPORT_ROW_COUNT_MISMATCH");
});

test("quarantined rows are fail-closed", () => {
  const input = fixture();
  input.queries[0].quarantinedRowCount = 1;
  assertBlocked(input, "BLOCKED_QUARANTINE_OR_CONFLICT");
});

test("unreferenced or multiply referenced raw exports are blocked", () => {
  const orphan = fixture();
  orphan.exports.push(makeExport("orphan.json", []));
  assertBlocked(orphan, "BLOCKED_EXPORT_QUERY_MAPPING_INVALID");

  const reused = fixture({ slices: [
    { from: 100, to: 150, rows: [] }, { from: 150, to: 200, rows: [] },
  ] });
  reused.queries[1].exportName = reused.queries[0].exportName;
  assertBlocked(reused, "BLOCKED_EXPORT_QUERY_MAPPING_INVALID");
});
