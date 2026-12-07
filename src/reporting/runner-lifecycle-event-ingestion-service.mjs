import { adaptRunnerLifecycleEvents } from "./runner-lifecycle-event-adapter.mjs";

/** Adapt and persist an already-exported Runner event payload; never connects to MT5. */
export async function ingestRunnerLifecycleEventExport(repository, input) {
  if (!repository || typeof repository.ingestBatch !== "function") {
    throw new TypeError("runner_event_evidence_repository_required");
  }
  if (!input || typeof input !== "object" || Array.isArray(input) ||
      !input.account || typeof input.account !== "object" || Array.isArray(input.account)) {
    throw new TypeError("invalid_runner_event_export");
  }
  const adapted = adaptRunnerLifecycleEvents(input.events);
  const persistence = await repository.ingestBatch({
    ...adapted,
    account: input.account,
  });
  return Object.freeze({
    sourceStatus: adapted.status,
    sourceComplete: adapted.complete,
    sourceReceived: adapted.received,
    sourceAccepted: adapted.accepted,
    sourceQuarantined: adapted.quarantined.length,
    persistence,
  });
}
