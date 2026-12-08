import { createHash } from "node:crypto";

const SHA256 = /^[a-f0-9]{64}$/;
const FINGERPRINT = /^sha256:[a-f0-9]{64}$/;
const GOLD_SYMBOL = /^XAUUSD(?:$|[._-][A-Za-z0-9][A-Za-z0-9._-]*)$/i;

function fail(code) {
  return { state: code, historySnapshotComplete: false, blockers: [code] };
}
function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function stableJson(value) {
  if (Array.isArray(value)) return "[" + value.map(stableJson).join(",") + "]";
  if (isRecord(value)) {
    return "{" + Object.keys(value).sort().map((key) =>
      JSON.stringify(key) + ":" + stableJson(value[key])).join(",") + "}";
  }
  return JSON.stringify(value);
}
function digestUtf8(value) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

/**
 * Structural-only validation for an exported MT5 history snapshot.
 *
 * This function can prove manifest integrity and interval-plan consistency
 * for the supplied bytes. It cannot prove MT5 source completeness, API
 * pagination/truncation semantics, or timestamp basis, and therefore never
 * returns historySnapshotComplete=true.
 */
export function validateMt5HistorySnapshotStructure(input) {
  if (!isRecord(input) || !isRecord(input.manifest) ||
      !Array.isArray(input.exports) || !Array.isArray(input.queries)) {
    return fail("BLOCKED_INVALID_INPUT");
  }

  const { manifest, exports, queries } = input;
  const scope = manifest.scope;
  const account = manifest.account;
  if (!isRecord(scope) || !isRecord(account) ||
      typeof manifest.snapshotId !== "string" || !manifest.snapshotId.trim() ||
      typeof account.serverNamespace !== "string" || !account.serverNamespace.trim() ||
      !FINGERPRINT.test(account.accountFingerprint ?? "") ||
      typeof scope.symbol !== "string" || !GOLD_SYMBOL.test(scope.symbol) ||
      !Number.isSafeInteger(scope.fromEpochUtc) ||
      !Number.isSafeInteger(scope.toEpochUtc) ||
      scope.fromEpochUtc < 0 || scope.toEpochUtc <= scope.fromEpochUtc) {
    return fail("BLOCKED_INVALID_MANIFEST");
  }

  if (exports.length === 0 || queries.length === 0) {
    return fail("BLOCKED_INVALID_INPUT");
  }

  const exportByName = new Map();
  for (const item of exports) {
    if (!isRecord(item) || typeof item.name !== "string" || !item.name ||
        typeof item.content !== "string" || !Number.isSafeInteger(item.byteLength) ||
        item.byteLength < 0 || !SHA256.test(item.sha256 ?? "") ||
        !Number.isSafeInteger(item.rowCount) || item.rowCount < 0 ||
        exportByName.has(item.name)) {
      return fail("BLOCKED_INVALID_EXPORT_MANIFEST");
    }
    const actualBytes = Buffer.byteLength(item.content, "utf8");
    if (actualBytes !== item.byteLength ||
        digestUtf8(item.content) !== item.sha256) {
      return fail("BLOCKED_EXPORT_DIGEST_MISMATCH");
    }
    let parsed;
    try {
      parsed = JSON.parse(item.content);
    } catch {
      return fail("BLOCKED_EXPORT_JSON_INVALID");
    }
    if (!isRecord(parsed) || !Array.isArray(parsed.rows) ||
        parsed.rows.length !== item.rowCount) {
      return fail("BLOCKED_EXPORT_ROW_COUNT_MISMATCH");
    }
    exportByName.set(item.name, parsed.rows);
  }

  const intervals = [];
  const referencedExports = new Set();
  const dealByIdentity = new Map();
  for (const query of queries) {
    if (!isRecord(query) || query.kind !== "TIME_INTERVAL" ||
        query.status === "SOURCE_ERROR" || query.status === "FAILED") {
      return fail("BLOCKED_SOURCE_ERROR");
    }
    if (query.status !== "OK_EMPTY" && query.status !== "OK_WITH_ROWS") {
      return fail("BLOCKED_SOURCE_ERROR");
    }
    if (query.potentiallyTruncated === true ||
        query.truncationStatus === "TRUNCATED") {
      return fail("BLOCKED_POTENTIAL_TRUNCATION");
    }
    if (query.quarantinedRowCount !== 0 ||
        (Array.isArray(query.quarantinedRows) && query.quarantinedRows.length > 0)) {
      return fail("BLOCKED_QUARANTINE_OR_CONFLICT");
    }
    if (query.serverNamespace !== account.serverNamespace ||
        query.accountFingerprint !== account.accountFingerprint ||
        query.symbol !== scope.symbol) {
      return fail("BLOCKED_SOURCE_IDENTITY_MISMATCH");
    }
    if (!Number.isSafeInteger(query.fromEpochUtc) ||
        !Number.isSafeInteger(query.toEpochUtc) ||
        query.fromEpochUtc < scope.fromEpochUtc ||
        query.toEpochUtc > scope.toEpochUtc ||
        query.toEpochUtc <= query.fromEpochUtc ||
        typeof query.exportName !== "string" ||
        !exportByName.has(query.exportName)) {
      return fail("BLOCKED_QUERY_SCOPE_OR_EXPORT_MISMATCH");
    }
    if (referencedExports.has(query.exportName)) {
      return fail("BLOCKED_EXPORT_QUERY_MAPPING_INVALID");
    }
    referencedExports.add(query.exportName);
    const rows = exportByName.get(query.exportName);
    if (query.sourceRowCount !== rows.length ||
        (query.status === "OK_EMPTY" && rows.length !== 0) ||
        (query.status === "OK_WITH_ROWS" && rows.length === 0)) {
      return fail("BLOCKED_QUERY_ROW_COUNT_MISMATCH");
    }
    intervals.push([query.fromEpochUtc, query.toEpochUtc]);

    for (const row of rows) {
      if (!isRecord(row) || !Number.isSafeInteger(row.ticket) || row.ticket <= 0 ||
          row.symbol !== scope.symbol ||
          !Number.isSafeInteger(row.time) ||
          row.time < query.fromEpochUtc || row.time >= query.toEpochUtc) {
        return fail("BLOCKED_INVALID_OR_OUT_OF_INTERVAL_DEAL");
      }
      const identity = account.serverNamespace + "|" +
        account.accountFingerprint + "|" + String(row.ticket);
      const payload = stableJson(row);
      if (dealByIdentity.has(identity) && dealByIdentity.get(identity) !== payload) {
        return fail("BLOCKED_QUARANTINE_OR_CONFLICT");
      }
      dealByIdentity.set(identity, payload);
    }
  }

  if (referencedExports.size !== exportByName.size) {
    return fail("BLOCKED_EXPORT_QUERY_MAPPING_INVALID");
  }

  intervals.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let coveredUntil = scope.fromEpochUtc;
  for (const [from, to] of intervals) {
    if (from > coveredUntil) return fail("BLOCKED_COVERAGE_GAP");
    if (to > coveredUntil) coveredUntil = to;
  }
  if (coveredUntil < scope.toEpochUtc) return fail("BLOCKED_COVERAGE_GAP");

  return {
    state: "STRUCTURALLY_COVERED_UNATTESTED",
    historySnapshotComplete: false,
    blockers: [
      "SOURCE_COMPLETENESS_NOT_INDEPENDENTLY_ATTESTED",
      "TIMESTAMP_BASIS_NOT_VERIFIED_BY_STRUCTURAL_VALIDATOR",
      "SOURCE_API_TRUNCATION_AND_POPULATION_COVERAGE_NOT_PROVEN",
    ],
    snapshotId: manifest.snapshotId,
    verifiedExportCount: exportByName.size,
    verifiedQueryCount: queries.length,
    uniqueDealCount: dealByIdentity.size,
    coveredFromEpochUtc: scope.fromEpochUtc,
    coveredToEpochUtcExclusive: scope.toEpochUtc,
  };
}
