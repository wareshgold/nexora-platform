import { createHash } from "node:crypto";
import { validateMt5HistorySnapshotStructure } from "./mt5-history-snapshot-structure-validator.mjs";

function blocked(code) {
  return { state: code, historySnapshotComplete: false, blockers: [code] };
}
function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * Map immutable raw JSON exports emitted by collect_mt5_history_readonly.py
 * into the structural validator contract. The collector's complete field is
 * deliberately ignored as an attestation; interval completeness remains unverified.
 */
export function validateMt5CollectorSnapshot(input) {
  if (!isRecord(input) || !isRecord(input.manifest) ||
      !Array.isArray(input.rawExports) || !Array.isArray(input.manifest.exports) ||
      input.rawExports.length === 0 ||
      input.rawExports.length !== input.manifest.exports.length) {
    return blocked("BLOCKED_COLLECTOR_ENVELOPE_INVALID");
  }

  const rawByName = new Map();
  for (const raw of input.rawExports) {
    if (!isRecord(raw) || typeof raw.name !== "string" ||
        typeof raw.content !== "string" || rawByName.has(raw.name)) {
      return blocked("BLOCKED_COLLECTOR_ENVELOPE_INVALID");
    }
    rawByName.set(raw.name, raw.content);
  }

  const exports = [];
  const queries = [];
  for (const metadata of input.manifest.exports) {
    if (!isRecord(metadata) || typeof metadata.name !== "string" ||
        !rawByName.has(metadata.name)) {
      return blocked("BLOCKED_COLLECTOR_ENVELOPE_INVALID");
    }
    const content = rawByName.get(metadata.name);
    const byteLength = Buffer.byteLength(content, "utf8");
    const sha256 = createHash("sha256").update(content, "utf8").digest("hex");
    if (metadata.byteLength !== byteLength || metadata.sha256 !== sha256) {
      return blocked("BLOCKED_EXPORT_DIGEST_MISMATCH");
    }

    let envelope;
    try {
      envelope = JSON.parse(content);
    } catch {
      return blocked("BLOCKED_EXPORT_JSON_INVALID");
    }
    if (!isRecord(envelope) || !Array.isArray(envelope.rows) ||
        !isRecord(envelope.query) || !isRecord(envelope.account) ||
        !isRecord(envelope.symbol) ||
        !["OK_EMPTY", "OK_WITH_ROWS", "SOURCE_ERROR"].includes(envelope.status)) {
      return blocked("BLOCKED_COLLECTOR_ENVELOPE_INVALID");
    }
    if (envelope.status === "SOURCE_ERROR") {
      return blocked("BLOCKED_SOURCE_ERROR");
    }
    if (envelope.query.kind !== "TIME_INTERVAL" ||
        envelope.query.request_timezone !== "UTC" ||
        envelope.query.returned_timestamp_basis !== "UNVERIFIED_PRESERVE_RAW" ||
        envelope.account.serverNamespace !== input.manifest.account?.serverNamespace ||
        envelope.account.accountFingerprint !== input.manifest.account?.accountFingerprint ||
        envelope.symbol.name !== input.manifest.scope?.symbol ||
        !Number.isSafeInteger(envelope.apiReturnedRowCount) ||
        envelope.apiReturnedRowCount < envelope.rows.length ||
        !Number.isSafeInteger(envelope.sourceRowCount) ||
        envelope.sourceRowCount !== envelope.rows.length ||
        !Array.isArray(envelope.quarantinedRows)) {
      return blocked("BLOCKED_COLLECTOR_ENVELOPE_MISMATCH");
    }
    const countDiagnostic = envelope.historyDealsTotalDiagnostic;
    if (countDiagnostic !== undefined) {
      if (!isRecord(countDiagnostic) ||
          !["MATCH", "MISMATCH", "SOURCE_ERROR", "CALL_EXCEPTION",
            "INVALID_RESULT", "API_METHOD_UNAVAILABLE"].includes(countDiagnostic.status) ||
          typeof envelope.historyDealsGetCapturedAtUtc !== "string" ||
          !envelope.historyDealsGetCapturedAtUtc.endsWith("Z") ||
          !Number.isFinite(Date.parse(envelope.historyDealsGetCapturedAtUtc)) ||
          (countDiagnostic.status !== "API_METHOD_UNAVAILABLE" &&
            (typeof countDiagnostic.capturedAtUtc !== "string" ||
             !countDiagnostic.capturedAtUtc.endsWith("Z") ||
             !Number.isFinite(Date.parse(countDiagnostic.capturedAtUtc))))) {
        return blocked("BLOCKED_HISTORY_DEALS_TOTAL_DIAGNOSTIC_INVALID");
      }
      if (countDiagnostic.status === "MISMATCH") {
        return blocked("BLOCKED_HISTORY_DEALS_TOTAL_MISMATCH");
      }
      if (countDiagnostic.status === "INVALID_RESULT") {
        return blocked("BLOCKED_HISTORY_DEALS_TOTAL_INVALID_RESULT");
      }
      if (countDiagnostic.status === "MATCH" &&
          (!Number.isSafeInteger(countDiagnostic.apiTotal) ||
           countDiagnostic.apiTotal !== envelope.apiReturnedRowCount ||
           countDiagnostic.historyDealsGetReturnedCount !== envelope.apiReturnedRowCount ||
           countDiagnostic.difference !== 0)) {
        return blocked("BLOCKED_HISTORY_DEALS_TOTAL_DIAGNOSTIC_INCONSISTENT");
      }
    }

    const rowCount = envelope.rows.length;
    if (metadata.rowCount !== rowCount) {
      return blocked("BLOCKED_EXPORT_ROW_COUNT_MISMATCH");
    }
    exports.push({ ...metadata, content });
    queries.push({
      kind: "TIME_INTERVAL",
      status: envelope.status,
      fromEpochUtc: envelope.query.from_epoch_utc,
      toEpochUtc: envelope.query.to_epoch_utc,
      serverNamespace: envelope.account.serverNamespace,
      accountFingerprint: envelope.account.accountFingerprint,
      symbol: envelope.symbol.name,
      sourceRowCount: envelope.sourceRowCount,
      apiReturnedRowCount: envelope.apiReturnedRowCount,
      quarantinedRowCount: envelope.quarantinedRows.length,
      quarantinedRows: envelope.quarantinedRows,
      potentiallyTruncated: envelope.query.potentially_truncated === true,
      rawReturnedTimestampBasis: envelope.query.returned_timestamp_basis,
      exportName: metadata.name,
    });
  }

  // The collector's own complete flag is deliberately not copied into
  // attestations. Structural coverage can never promote it to source-complete.
  return validateMt5HistorySnapshotStructure({
    manifest: input.manifest,
    exports,
    queries,
  });
}
