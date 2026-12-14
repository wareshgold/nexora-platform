import { adaptRunnerLifecycleEvents } from "./runner-lifecycle-event-adapter.mjs";

const MAX_SOURCE_QUARANTINE_ITEMS = 500;

/** Adapt and persist an already-exported Runner event payload; never connects to MT5. */
export async function ingestRunnerLifecycleEventExport(repository, input) {
  if (!repository || typeof repository.ingestBatch !== "function") {
    throw new TypeError("runner_event_evidence_repository_required");
  }
  if (!input || typeof input !== "object" || Array.isArray(input) ||
      !input.account || typeof input.account !== "object" || Array.isArray(input.account)) {
    throw new TypeError("invalid_runner_event_export");
  }
  if (input.sourceQuarantined !== undefined &&
      (!Array.isArray(input.sourceQuarantined) ||
       input.sourceQuarantined.length > MAX_SOURCE_QUARANTINE_ITEMS ||
       input.sourceQuarantined.some((item) => !item || typeof item !== "object" || Array.isArray(item)))) {
    throw new TypeError("invalid_source_quarantine_evidence");
  }

  const adapted = adaptRunnerLifecycleEvents(input.events);
  const sourceQuarantined = input.sourceQuarantined ?? [];
  const quarantined = [...adapted.quarantined, ...sourceQuarantined];
  const status = quarantined.length > 0
    ? (adapted.accepted > 0 ? "PARTIAL" : "QUARANTINED")
    : adapted.status;
  const persistence = await repository.ingestBatch({
    ...adapted,
    status,
    complete: status === "OK",
    quarantined,
    account: input.account,
  });
  return Object.freeze({
    sourceStatus: status,
    sourceComplete: status === "OK",
    sourceReceived: adapted.received,
    sourceAccepted: adapted.accepted,
    sourceQuarantined: quarantined.length,
    persistence,
  });
}
