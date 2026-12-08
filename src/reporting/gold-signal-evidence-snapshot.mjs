const PRICE_FIELDS = Object.freeze({
  entry: Object.freeze(["theoretical_entry", "entry_price", "price_open"]),
  stopLoss: Object.freeze(["theoretical_sl", "sl"]),
  takeProfit: Object.freeze(["theoretical_tp", "tp"]),
  trailingStopLoss: Object.freeze(["old_sl", "new_sl", "proposed_sl", "normalized_sl"]),
});

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function deepFreeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

function cloneJson(value, path = "source") {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new TypeError("non_finite_source_value:" + path);
    return value;
  }
  if (Array.isArray(value)) return value.map((item, index) => cloneJson(item, path + "[" + index + "]"));
  if (isRecord(value)) {
    const copy = {};
    for (const [key, item] of Object.entries(value)) {
      if (item === undefined) throw new TypeError("undefined_source_value:" + path + "." + key);
      copy[key] = cloneJson(item, path + "." + key);
    }
    return copy;
  }
  throw new TypeError("non_json_source_value:" + path);
}


function sourceIdentity(event, index) {
  const raw = event.rawEvent;
  return {
    evidenceId: Number.isSafeInteger(event.id) && event.id > 0 ? event.id : null,
    sourceIndex: Number.isSafeInteger(event.sourceIndex) ? event.sourceIndex : index,
    eventType: event.eventType ?? raw.event ?? null,
    sourceTsUtc: event.sourceTsUtc ?? event.tsUtc ?? raw.ts_utc ?? null,
    symbol: raw.symbol ?? event.symbol ?? null,
    signalId: raw.signal_id ?? event.signalId ?? null,
    orderId: raw.order ?? event.orderId ?? null,
    positionId: raw.position ?? raw.position_id ?? event.positionId ?? null,
    dealId: raw.deal ?? event.dealId ?? null,
    canonical: Object.hasOwn(raw, "canonical") ? raw.canonical : null,
  };
}

function collectPriceEvidence(events, category, fields) {
  const evidence = [];
  for (let index = 0; index < events.length; index += 1) {
    const event = events[index];
    const raw = event.rawEvent;
    for (const field of Object.keys(raw)) {
      if (!fields.includes(field) || raw[field] === null || raw[field] === undefined) continue;
      evidence.push({
        ...sourceIdentity(event, index),
        category,
        sourceField: field,
        value: cloneJson(raw[field], field),
      });
    }
  }
  return evidence;
}

/**
 * Build a report-ready, evidence-only snapshot for one exact signal lookup.
 *
 * It preserves theoretical and broker price observations as separate source
 * facts. It deliberately does not classify fills, target touches, closure,
 * trailing outcomes, pips, P/L, or publication eligibility.
 */
export function buildGoldSignalEvidenceSnapshot(queryResult, signalId) {
  if (!isRecord(queryResult) ||
      !["LINKED", "AMBIGUOUS", "NO_LINK", "QUERY_LIMIT_EXCEEDED"].includes(queryResult.status) ||
      !Array.isArray(queryResult.events)) {
    throw new TypeError("invalid_signal_event_query_result");
  }
  if (typeof signalId !== "string" || !signalId || signalId.trim() !== signalId) {
    throw new TypeError("invalid_signal_id");
  }

  if (queryResult.status !== "LINKED") {
    if (queryResult.events.length !== 0) throw new TypeError("unlinked_signal_must_not_expose_events");
    return deepFreeze({
      schemaVersion: 1,
      signalId,
      linkStatus: queryResult.status,
      evidenceCount: 0,
      identities: [],
      prices: { entry: [], stopLoss: [], takeProfit: [], trailingStopLoss: [] },
      sourceEvents: [],
      lifecycleClassification: "UNCLASSIFIED",
      outcomeClassification: "UNCLASSIFIED",
      reportingEligibility: "NOT_ESTABLISHED",
    });
  }

  if (queryResult.events.length === 0) {
    throw new TypeError("linked_signal_requires_evidence");
  }
  const events = queryResult.events.map((event) => {
    if (!isRecord(event) || !isRecord(event.rawEvent)) throw new TypeError("invalid_signal_event_row");
    const rawSignalId = event.rawEvent.signal_id;
    if (rawSignalId != null && rawSignalId !== signalId) {
      throw new TypeError("signal_event_identity_mismatch");
    }
    return event;
  });

  const identities = events.map(sourceIdentity);
  const prices = {
    entry: collectPriceEvidence(events, "entry", PRICE_FIELDS.entry),
    stopLoss: collectPriceEvidence(events, "stop_loss", PRICE_FIELDS.stopLoss),
    takeProfit: collectPriceEvidence(events, "take_profit", PRICE_FIELDS.takeProfit),
    trailingStopLoss: collectPriceEvidence(events, "trailing_stop_loss", PRICE_FIELDS.trailingStopLoss),
  };

  return deepFreeze({
    schemaVersion: 1,
    signalId,
    linkStatus: "LINKED",
    evidenceCount: events.length,
    identities,
    prices,
    sourceEvents: events.map((event, index) => ({
      ...sourceIdentity(event, index),
      rawEvent: cloneJson(event.rawEvent, "rawEvent"),
    })),
    lifecycleClassification: "UNCLASSIFIED",
    outcomeClassification: "UNCLASSIFIED",
    reportingEligibility: "NOT_ESTABLISHED",
  });
}
