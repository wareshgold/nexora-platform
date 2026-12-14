/**
 * Resolve V3.1 linked-order metadata without inheriting the Runner's
 * first-item Set iteration behavior.
 *
 * This helper consumes broker-linkage output from an adapter. It does not
 * query MT5, derive event IDs, create signals, or publish notifications.
 */

function result(disposition, reason, extra = {}) {
  return Object.freeze({
    disposition,
    reason,
    publishNotification: false,
    ...extra,
  });
}

function positiveInteger(value) {
  return Number.isSafeInteger(value) && value > 0;
}

/**
 * @param {number[]} linkedOrderIds Broker order IDs already linked to one position.
 * @param {Record<string, object>} signalOrdersByOrder Existing Runner signal metadata.
 * @returns {object} LINKED, DEFERRED, or QUARANTINED resolution.
 */
export function resolveV31SignalMetadataLink(
  linkedOrderIds,
  signalOrdersByOrder,
) {
  if (!Array.isArray(linkedOrderIds)) {
    return result("QUARANTINED", "LINKED_ORDER_IDS_INVALID");
  }
  if (!signalOrdersByOrder || typeof signalOrdersByOrder !== "object" ||
      Array.isArray(signalOrdersByOrder)) {
    return result("QUARANTINED", "SIGNAL_ORDER_INDEX_INVALID");
  }
  if (linkedOrderIds.length === 0) {
    return result("DEFERRED", "NO_LINKED_ORDERS");
  }
  if (linkedOrderIds.some((id) => !positiveInteger(id))) {
    return result("QUARANTINED", "LINKED_ORDER_ID_INVALID");
  }
  if (new Set(linkedOrderIds).size !== linkedOrderIds.length) {
    return result("QUARANTINED", "DUPLICATE_LINKED_ORDER_ID");
  }

  const candidates = [];
  for (const orderId of linkedOrderIds) {
    const metadata = signalOrdersByOrder[String(orderId)];
    if (metadata === undefined || metadata === null) continue;
    if (typeof metadata !== "object" || Array.isArray(metadata) ||
        typeof metadata.signal_id !== "string" ||
        metadata.signal_id.trim().length === 0) {
      return result("QUARANTINED", "SIGNAL_METADATA_MALFORMED", {
        linkedOrderId: orderId,
      });
    }
    candidates.push({ linkedOrderId: orderId, metadata });
  }

  if (candidates.length === 0) {
    return result("DEFERRED", "NO_SIGNAL_METADATA_FOR_LINKED_ORDERS");
  }
  if (candidates.length !== 1) {
    return result("QUARANTINED", "MULTIPLE_SIGNAL_METADATA_RECORDS", {
      candidateOrderIds: candidates.map((item) => item.linkedOrderId),
      candidateSignalIds: candidates.map((item) => item.metadata.signal_id),
    });
  }

  const candidate = candidates[0];
  return result("LINKED", null, {
    linkedOrderId: candidate.linkedOrderId,
    sourceSignalId: candidate.metadata.signal_id,
    signalMetadata: candidate.metadata,
  });
}
