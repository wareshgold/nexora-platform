/**
 * Pure gate that validates an adapter's proposed link from one raw V3.1
 * lifecycle observation to exactly one already-existing NEXORA signal.
 *
 * It does not derive source event IDs, correlate broker records, normalize
 * lifecycle status, aggregate fills, calculate results, or publish messages.
 */

const SOURCE_EVENTS = new Set([
  "PENDING_ORDER_LIFECYCLE",
  "PENDING_ORDER_EXPIRED",
  "TELEGRAM_DEAL_LIFECYCLE",
  "POSITION_LIFECYCLE",
  "TRAIL_UPDATE",
]);

function rejected(disposition, reason) {
  return Object.freeze({
    accepted: false,
    disposition,
    reason,
    lifecycleStatus: null,
    publishNotification: false,
  });
}

function nonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0;
}

/**
 * @param {object} observation Raw immutable source observation envelope.
 * @param {Array<object>} existingSignals Existing signals indexed by exact source_signal_id.
 * @param {object} proposedLink Adapter-proposed source signal IDs; this gate
 *   validates but does not independently establish broker/order correlation.
 */
export function evaluateV31LifecycleSignalLink(
  observation,
  existingSignals,
  proposedLink,
) {
  if (!observation || typeof observation !== "object") {
    return rejected("QUARANTINED", "OBSERVATION_MISSING");
  }
  if (!nonEmptyString(observation.source_observation_id)) {
    return rejected("QUARANTINED", "SOURCE_OBSERVATION_ID_MISSING");
  }
  if (!nonEmptyString(observation.source_version)) {
    return rejected("QUARANTINED", "SOURCE_VERSION_MISSING");
  }
  if (!SOURCE_EVENTS.has(observation.source_event)) {
    return rejected("QUARANTINED", "UNSUPPORTED_SOURCE_EVENT");
  }
  if (observation.canonical !== false) {
    return rejected("QUARANTINED", "SOURCE_PROVENANCE_NOT_NON_CANONICAL");
  }
  if (!observation.raw_payload || typeof observation.raw_payload !== "object" ||
      Array.isArray(observation.raw_payload)) {
    return rejected("QUARANTINED", "RAW_SOURCE_PAYLOAD_MISSING");
  }
  if (!Array.isArray(existingSignals)) {
    return rejected("QUARANTINED", "EXISTING_SIGNAL_INDEX_INVALID");
  }
  if (!proposedLink || !Array.isArray(proposedLink.linked_signal_ids)) {
    return rejected("QUARANTINED", "PROPOSED_LINK_INVALID");
  }

  const linkedIds = proposedLink.linked_signal_ids;
  if (linkedIds.length === 0) {
    return rejected("DEFERRED", "NO_EXISTING_SIGNAL_LINK");
  }
  if (linkedIds.some((id) => !nonEmptyString(id))) {
    return rejected("QUARANTINED", "PROPOSED_SIGNAL_ID_INVALID");
  }
  const uniqueIds = [...new Set(linkedIds)];
  if (uniqueIds.length !== 1 || linkedIds.length !== 1) {
    return rejected("QUARANTINED", "AMBIGUOUS_MULTIPLE_SIGNAL_LINKS");
  }

  const signalId = uniqueIds[0];
  const matches = existingSignals.filter(
    (signal) => signal && signal.source_signal_id === signalId,
  );
  if (matches.length === 0) {
    return rejected("QUARANTINED", "LINKED_SIGNAL_NOT_FOUND");
  }
  if (matches.length !== 1) {
    return rejected("QUARANTINED", "EXISTING_SIGNAL_ID_NOT_UNIQUE");
  }

  return Object.freeze({
    accepted: true,
    disposition: "LINKED_RAW_OBSERVATION",
    reason: null,
    sourceObservationId: observation.source_observation_id,
    sourceSignalId: signalId,
    sourceEvent: observation.source_event,
    sourceVersion: observation.source_version,
    canonical: false,
    rawPayload: observation.raw_payload,
    lifecycleStatus: null,
    publishNotification: false,
  });
}
