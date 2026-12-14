import { adaptMt5HistoryDeals } from "./mt5-history-adapter.mjs";

/**
 * Connects either a direct history_deals_get result or the JSON envelope
 * emitted by scripts/reporting/collect_mt5_history_readonly.py to D1.
 */
export async function ingestMt5HistoryResult(repository, sourceInput) {
  if (!repository || typeof repository.ingestBatch !== "function") {
    throw new TypeError("history_evidence_repository_required");
  }
  if (!sourceInput || typeof sourceInput !== "object" || Array.isArray(sourceInput)) {
    throw new TypeError("invalid_history_source_input");
  }

  const isCollectorEnvelope =
    ["OK_EMPTY", "OK_WITH_ROWS", "SOURCE_ERROR"].includes(sourceInput.status) &&
    Array.isArray(sourceInput.rows);
  const adapterInput = isCollectorEnvelope
    ? {
        ...sourceInput,
        result: sourceInput.status === "SOURCE_ERROR" ? null : sourceInput.rows,
        sourceErrorReason: sourceInput.status === "SOURCE_ERROR" ? sourceInput.reason : undefined,
      }
    : sourceInput;

  const batch = adaptMt5HistoryDeals(adapterInput);
  const persistence = await repository.ingestBatch(batch);
  return Object.freeze({
    sourceStatus: batch.status,
    sourceComplete: batch.complete === true,
    sourceRows: batch.sourceRowCount ?? 0,
    sourceQuarantined: batch.quarantinedRows.length,
    persistence,
  });
}
