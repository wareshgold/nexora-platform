import { adaptMt5HistoryDeals } from "./mt5-history-adapter.mjs";

/**
 * Connects an already-returned MT5 history result to the raw D1 evidence
 * repository. The caller owns terminal acquisition and must explicitly
 * provide verified account/server identity. No trading or publication API
 * is reachable from this service.
 */
export async function ingestMt5HistoryResult(repository, sourceInput) {
  if (!repository || typeof repository.ingestBatch !== "function") {
    throw new TypeError("history_evidence_repository_required");
  }
  const batch = adaptMt5HistoryDeals(sourceInput);
  const persistence = await repository.ingestBatch(batch);
  return Object.freeze({
    sourceStatus: batch.status,
    sourceComplete: batch.complete === true,
    sourceRows: batch.sourceRowCount ?? 0,
    sourceQuarantined: batch.quarantinedRows.length,
    persistence,
  });
}
