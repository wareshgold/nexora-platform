import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { validateMt5CollectorSnapshot } from "../../src/reporting/mt5-history-collector-snapshot-adapter.mjs";

const account = {
  serverNamespace: "OtetGroup-MT5",
  accountFingerprint: "sha256:" + "a".repeat(64),
};
const scope = { symbol: "XAUUSD.ecn", fromEpochUtc: 100, toEpochUtc: 200 };
function envelope({ from = 100, to = 200, rows = [], overrides = {} } = {}) {
  return {
    status: rows.length ? "OK_WITH_ROWS" : "OK_EMPTY",
    complete: false,
    completeness: "UNVERIFIED_SOURCE_QUERY_LIMITS",
    query: {
      kind: "TIME_INTERVAL", from_epoch_utc: from, to_epoch_utc: to,
      request_timezone: "UTC",
      returned_timestamp_basis: "UNVERIFIED_PRESERVE_RAW",
    },
    account, symbol: { name: scope.symbol, digits: 2 },
    apiReturnedRowCount: rows.length, sourceRowCount: rows.length, rows, quarantinedRows: [],
    historyDealsGetCapturedAtUtc: "2026-12-09T00:00:00.000Z",
    historyDealsTotalDiagnostic: {
      status: "MATCH", apiTotal: rows.length,
      historyDealsGetReturnedCount: rows.length, difference: 0,
      capturedAtUtc: "2026-12-09T00:00:00.001Z",
    },
    terminal: { build: 5500, connected: true },
    ...overrides,
  };
}
function deal(ticket, time) {
  return { ticket, position_id: 700 + ticket, time, time_msc: time * 1000, symbol: scope.symbol, profit: 1 };
}
function input(slices = [{ from: 100, to: 200, rows: [] }], overrides = {}) {
  const rawExports = [];
  const metadata = [];
  for (let i = 0; i < slices.length; i++) {
    const slice = slices[i];
    const name = "mt5-" + i + ".json";
    const content = JSON.stringify(envelope(slice));
    rawExports.push({ name, content });
    metadata.push({
      name, byteLength: Buffer.byteLength(content, "utf8"),
      sha256: createHash("sha256").update(content, "utf8").digest("hex"),
      rowCount: slice.rows.length,
    });
  }
  return {
    manifest: {
      snapshotId: "collector-snapshot-synthetic",
      account, scope, exports: metadata, ...overrides,
    },
    rawExports,
  };
}

test("maps read-only collector envelopes into structural validation", () => {
  const result = validateMt5CollectorSnapshot(input([
    { from: 100, to: 150, rows: [deal(1, 120)] },
    { from: 150, to: 200, rows: [deal(2, 170)] },
  ]));
  assert.equal(result.state, "STRUCTURALLY_COVERED_UNATTESTED");
  assert.equal(result.historySnapshotComplete, false);
  assert.equal(result.uniqueDealCount, 2);
});

test("preserves total API response count separately from exact-symbol rows", () => {
  const source = input([{ from: 100, to: 200, rows: [deal(1, 120)] }]);
  const parsed = JSON.parse(source.rawExports[0].content);
  parsed.apiReturnedRowCount = 3;
  parsed.historyDealsTotalDiagnostic.apiTotal = 3;
  parsed.historyDealsTotalDiagnostic.historyDealsGetReturnedCount = 3;
  source.rawExports[0].content = JSON.stringify(parsed);
  source.manifest.exports[0].byteLength = Buffer.byteLength(source.rawExports[0].content, "utf8");
  source.manifest.exports[0].sha256 = createHash("sha256").update(source.rawExports[0].content, "utf8").digest("hex");
  const result = validateMt5CollectorSnapshot(source);
  assert.equal(result.state, "STRUCTURALLY_COVERED_UNATTESTED");
  assert.equal(result.historySnapshotComplete, false);
});

test("history_deals_total mismatch blocks snapshot use without claiming source completeness", () => {
  const source = input([{ from: 100, to: 200, rows: [deal(1, 120)] }]);
  const parsed = JSON.parse(source.rawExports[0].content);
  parsed.historyDealsTotalDiagnostic = {
    status: "MISMATCH", apiTotal: 2,
    historyDealsGetReturnedCount: 1, difference: 1,
    capturedAtUtc: "2026-12-09T00:00:00.001Z",
  };
  source.rawExports[0].content = JSON.stringify(parsed);
  source.manifest.exports[0].byteLength = Buffer.byteLength(source.rawExports[0].content, "utf8");
  source.manifest.exports[0].sha256 = createHash("sha256").update(source.rawExports[0].content, "utf8").digest("hex");
  assert.equal(validateMt5CollectorSnapshot(source).state, "BLOCKED_HISTORY_DEALS_TOTAL_MISMATCH");
});

test("history_deals_total match must bind to the raw API response count", () => {
  const source = input([{ from: 100, to: 200, rows: [deal(1, 120)] }]);
  const parsed = JSON.parse(source.rawExports[0].content);
  parsed.apiReturnedRowCount = 2;
  parsed.historyDealsTotalDiagnostic.apiTotal = 1;
  parsed.historyDealsTotalDiagnostic.historyDealsGetReturnedCount = 1;
  source.rawExports[0].content = JSON.stringify(parsed);
  source.manifest.exports[0].byteLength = Buffer.byteLength(source.rawExports[0].content, "utf8");
  source.manifest.exports[0].sha256 = createHash("sha256").update(source.rawExports[0].content, "utf8").digest("hex");
  assert.equal(validateMt5CollectorSnapshot(source).state, "BLOCKED_HISTORY_DEALS_TOTAL_DIAGNOSTIC_INCONSISTENT");
});

test("invalid API response count smaller than exact-symbol rows blocks", () => {
  const source = input([{ from: 100, to: 200, rows: [deal(1, 120)] }]);
  const parsed = JSON.parse(source.rawExports[0].content);
  parsed.apiReturnedRowCount = 0;
  source.rawExports[0].content = JSON.stringify(parsed);
  source.manifest.exports[0].byteLength = Buffer.byteLength(source.rawExports[0].content, "utf8");
  source.manifest.exports[0].sha256 = createHash("sha256").update(source.rawExports[0].content, "utf8").digest("hex");
  assert.equal(validateMt5CollectorSnapshot(source).state, "BLOCKED_COLLECTOR_ENVELOPE_MISMATCH");
});

test("collector complete=true cannot override unknown interval completeness", () => {
  const source = input();
  const parsed = JSON.parse(source.rawExports[0].content);
  parsed.complete = true;
  source.rawExports[0].content = JSON.stringify(parsed);
  source.manifest.exports[0].byteLength = Buffer.byteLength(source.rawExports[0].content, "utf8");
  source.manifest.exports[0].sha256 = createHash("sha256").update(source.rawExports[0].content, "utf8").digest("hex");
  const result = validateMt5CollectorSnapshot(source);
  assert.equal(result.state, "STRUCTURALLY_COVERED_UNATTESTED");
  assert.equal(result.historySnapshotComplete, false);
});

test("source error envelope blocks rather than becoming an empty slice", () => {
  const source = input();
  const parsed = JSON.parse(source.rawExports[0].content);
  parsed.status = "SOURCE_ERROR";
  source.rawExports[0].content = JSON.stringify(parsed);
  source.manifest.exports[0].byteLength = Buffer.byteLength(source.rawExports[0].content, "utf8");
  source.manifest.exports[0].sha256 = createHash("sha256").update(source.rawExports[0].content, "utf8").digest("hex");
  assert.equal(validateMt5CollectorSnapshot(source).state, "BLOCKED_SOURCE_ERROR");
});

test("collector query account and symbol identity must match manifest", () => {
  const source = input();
  const parsed = JSON.parse(source.rawExports[0].content);
  parsed.account.serverNamespace = "OTHER-SERVER";
  source.rawExports[0].content = JSON.stringify(parsed);
  source.manifest.exports[0].byteLength = Buffer.byteLength(source.rawExports[0].content, "utf8");
  source.manifest.exports[0].sha256 = createHash("sha256").update(source.rawExports[0].content, "utf8").digest("hex");
  assert.equal(validateMt5CollectorSnapshot(source).state, "BLOCKED_COLLECTOR_ENVELOPE_MISMATCH");
});

test("raw timestamp basis must remain explicitly unverified and is never converted", () => {
  const source = input();
  const parsed = JSON.parse(source.rawExports[0].content);
  parsed.query.returned_timestamp_basis = "UTC";
  source.rawExports[0].content = JSON.stringify(parsed);
  source.manifest.exports[0].byteLength = Buffer.byteLength(source.rawExports[0].content, "utf8");
  source.manifest.exports[0].sha256 = createHash("sha256").update(source.rawExports[0].content, "utf8").digest("hex");
  assert.equal(validateMt5CollectorSnapshot(source).state, "BLOCKED_COLLECTOR_ENVELOPE_MISMATCH");
});

test("quarantined collector rows block the entire snapshot", () => {
  const source = input();
  const parsed = JSON.parse(source.rawExports[0].content);
  parsed.quarantinedRows = [{ index: 0, reason: "SYNTHETIC_QUARANTINE" }];
  source.rawExports[0].content = JSON.stringify(parsed);
  source.manifest.exports[0].byteLength = Buffer.byteLength(source.rawExports[0].content, "utf8");
  source.manifest.exports[0].sha256 = createHash("sha256").update(source.rawExports[0].content, "utf8").digest("hex");
  assert.equal(validateMt5CollectorSnapshot(source).state, "BLOCKED_QUARANTINE_OR_CONFLICT");
});

test("manifest digest mismatch blocks before any completeness conclusion", () => {
  const source = input();
  source.manifest.exports[0].sha256 = "0".repeat(64);
  assert.equal(validateMt5CollectorSnapshot(source).state, "BLOCKED_EXPORT_DIGEST_MISMATCH");
});

test("collector output cannot attest source completeness or timestamp basis", () => {
  const source = input();
  source.manifest.sourceCompletenessAttestation = { verified: true };
  source.manifest.timestampBasisVerified = true;
  const result = validateMt5CollectorSnapshot(source);
  assert.equal(result.state, "STRUCTURALLY_COVERED_UNATTESTED");
  assert.equal(result.historySnapshotComplete, false);
});
