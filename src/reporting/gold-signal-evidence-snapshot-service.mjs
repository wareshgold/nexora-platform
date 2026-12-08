import { buildGoldSignalEvidenceSnapshot } from "./gold-signal-evidence-snapshot.mjs";

/**
 * Read one signal's immutable raw Runner evidence and build its report-ready
 * evidence snapshot. The repository owns correlation; this service does not
 * widen linkage or reinterpret source events.
 */
export async function loadGoldSignalEvidenceSnapshot(evidenceRepository, lookup) {
  if (!evidenceRepository || typeof evidenceRepository.listBySignal !== "function") {
    throw new TypeError("runner_event_evidence_repository_required");
  }
  if (!lookup || typeof lookup !== "object" || Array.isArray(lookup) ||
      typeof lookup.serverNamespace !== "string" || !lookup.serverNamespace ||
      typeof lookup.accountFingerprint !== "string" ||
      !/^sha256:[a-f0-9]{64}$/.test(lookup.accountFingerprint) ||
      typeof lookup.signalId !== "string" || !lookup.signalId ||
      lookup.signalId.trim() !== lookup.signalId) {
    throw new TypeError("invalid_gold_signal_evidence_lookup");
  }
  const queryResult = await evidenceRepository.listBySignal({
    serverNamespace: lookup.serverNamespace,
    accountFingerprint: lookup.accountFingerprint,
    signalId: lookup.signalId,
  });
  return buildGoldSignalEvidenceSnapshot(queryResult, lookup.signalId);
}
