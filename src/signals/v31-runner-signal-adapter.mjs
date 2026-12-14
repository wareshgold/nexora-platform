/**
 * Read-only adapter for the inspected V3.1 Runner signal lifecycle.
 *
 * Source boundary:
 * - CANDIDATE records carry the exact proposed signal levels.
 * - ORDER_RESULT records establish whether the Runner accepted its broker
 *   order submission. Only a successful, Demo-only, ticket-backed pending-limit
 *   result can become an order-accepted signal candidate.
 *
 * Model M1 (owner decision 2026-12-13):
 *   When more than one candidate or more than one order result exists for the
 *   same signal_id, exactly one publication is produced: the first candidate
 *   paired with the first accepted order result, by source order. The
 *   remaining pairs stay in source evidence but are not published.
 *
 * This module never connects to MT5, infers fills/outcomes, calculates pips,
 * renders a customer message, writes D1, authorizes publication, or sends.
 */

const XAUUSD_SYMBOL = /^XAUUSD(?:$|[._-][A-Za-z0-9][A-Za-z0-9._-]*)$/i;

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
}

function finitePositive(value) {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

function positiveTicket(value) {
  return Number.isSafeInteger(value) && value > 0;
}

function parseRows(input) {
  if (Array.isArray(input)) return input.map((event, index) => ({ event, index }));
  if (typeof input !== "string") throw new TypeError("runner_signal_events_must_be_array_or_jsonl");
  const rows = [];
  for (const [index, raw] of input.split(/\r?\n/).entries()) {
    const line = raw.trim();
    if (!line) continue;
    try {
      rows.push({ event: JSON.parse(line), index });
    } catch {
      rows.push({ parseError: true, index });
    }
  }
  return rows;
}

function rejected(signalId, reason, sourceIndexes = []) {
  return Object.freeze({
    signalId,
    status: "QUARANTINED",
    reason,
    sourceIndexes: Object.freeze([...sourceIndexes]),
    publicationAuthorized: false,
    publishNotification: false,
  });
}

function validateCandidate(event) {
  const candidate = event.candidate;
  if (!isRecord(candidate)) return "CANDIDATE_PAYLOAD_MISSING";
  if (typeof event.signal_id !== "string" || !event.signal_id.trim() ||
      candidate.signal_id !== event.signal_id) return "SIGNAL_ID_MISMATCH";
  if (typeof event.symbol !== "string" || !XAUUSD_SYMBOL.test(event.symbol) ||
      candidate.symbol !== event.symbol) return "EXACT_XAUUSD_SYMBOL_REQUIRED";
  if (!["BUY", "SELL"].includes(candidate.direction)) return "SOURCE_DIRECTION_INVALID";
  if (!Number.isSafeInteger(candidate.trigger_time) || candidate.trigger_time <= 0) {
    return "SOURCE_TRIGGER_TIME_INVALID";
  }
  if (![candidate.theoretical_entry, candidate.sl, candidate.tp, candidate.risk, candidate.volume]
    .every(finitePositive)) return "SOURCE_LEVELS_OR_VOLUME_INVALID";
  if (event.execution_semantics !== "PENDING_LIMIT_RESEARCH") {
    return "UNSUPPORTED_EXECUTION_SEMANTICS";
  }
  return null;
}

function validateAcceptedOrder(event, signalId, symbol) {
  if (event.signal_id !== signalId || event.symbol !== symbol) return "ORDER_RESULT_SIGNAL_OR_SYMBOL_MISMATCH";
  if (event.success !== true || event.demo_only !== true || !isRecord(event.result) ||
      event.result.ok !== true) return "ORDER_NOT_CONFIRMED_SUCCESSFUL_DEMO_RESULT";
  if (!positiveTicket(event.tracked_order)) return "TRACKED_BROKER_ORDER_TICKET_MISSING";
  if (event.result.order !== undefined && event.result.order !== event.tracked_order) {
    return "BROKER_ORDER_TICKET_CONFLICT";
  }
  return null;
}

/**
 * @param {string|Array<object>} input Runner JSONL export or parsed event array.
 * @returns deterministic source-backed candidates; never publication commands.
 */
export function adaptV31RunnerSignalCandidates(input) {
  const rows = parseRows(input);
  const groups = new Map();
  const quarantined = [];
  let ignored = 0;

  for (const row of rows) {
    if (row.parseError) {
      quarantined.push(Object.freeze({ sourceIndex: row.index, reason: "INVALID_JSON_LINE" }));
      continue;
    }
    if (!isRecord(row.event)) {
      quarantined.push(Object.freeze({ sourceIndex: row.index, reason: "EVENT_NOT_OBJECT" }));
      continue;
    }
    const event = row.event;
    if (!["CANDIDATE", "ORDER_RESULT"].includes(event.event)) {
      ignored += 1;
      continue;
    }
    if (typeof event.signal_id !== "string" || !event.signal_id.trim()) {
      quarantined.push(Object.freeze({ sourceIndex: row.index, reason: "SOURCE_SIGNAL_ID_MISSING" }));
      continue;
    }
    if (!groups.has(event.signal_id)) groups.set(event.signal_id, { candidates: [], orders: [] });
    const group = groups.get(event.signal_id);
    group[event.event === "CANDIDATE" ? "candidates" : "orders"].push({ event, index: row.index });
  }

  const signals = [...groups.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([signalId, group]) => {
    const indexes = [...group.candidates, ...group.orders].map((item) => item.index).sort((a, b) => a - b);

    if (group.candidates.length === 0) {
      return rejected(signalId, "CANDIDATE_EVENT_MISSING", indexes);
    }
    if (group.orders.length === 0) {
      return Object.freeze({
        signalId,
        status: "AWAITING_ORDER_RESULT",
        reason: "BROKER_ORDER_RESULT_NOT_YET_OBSERVED",
        sourceIndexes: Object.freeze(indexes),
        publicationAuthorized: false,
        publishNotification: false,
      });
    }

    // M1: pair candidates and orders by source index. Iterate in source order;
    // use the first pair where BOTH the candidate and order pass validation.
    const sortedCandidates = [...group.candidates].sort((a, b) => a.index - b.index);
    const sortedOrders = [...group.orders].sort((a, b) => a.index - b.index);
    const pairCount = Math.min(sortedCandidates.length, sortedOrders.length);
    let chosen = null;
    let lastError = null;
    for (let i = 0; i < pairCount; i++) {
      const candidateError = validateCandidate(sortedCandidates[i].event);
      if (candidateError) { lastError = candidateError; continue; }
      const orderError = validateAcceptedOrder(
        sortedOrders[i].event, signalId, sortedCandidates[i].event.symbol);
      if (orderError === null) { chosen = { candidate: sortedCandidates[i], order: sortedOrders[i] }; break; }
      lastError = orderError;
    }

    if (chosen === null) {
      const firstOrder = sortedOrders[0].event;
      const notAccepted = firstOrder.success === false || firstOrder.result?.ok === false;
      return Object.freeze({
        signalId,
        status: notAccepted ? "ORDER_NOT_ACCEPTED" : "QUARANTINED",
        reason: lastError || "NO_ACCEPTED_ORDER",
        sourceIndexes: Object.freeze(indexes),
        publicationAuthorized: false,
        publishNotification: false,
      });
    }

    const candidateRecord = chosen.candidate.event;
    const orderRecord = chosen.order.event;
    const sourceCandidate = candidateRecord.candidate;
    return Object.freeze({
      signalId,
      status: "ORDER_ACCEPTED_SIGNAL_CANDIDATE",
      entryStatus: "ENTRY_PENDING",
      reason: null,
      source: Object.freeze({
        eventType: "CANDIDATE+ORDER_RESULT",
        symbol: candidateRecord.symbol,
        sourceTimestampUtc: typeof candidateRecord.ts_utc === "string" ? candidateRecord.ts_utc : null,
        executionSemantics: candidateRecord.execution_semantics,
        brokerOrderTicket: orderRecord.tracked_order,
        demoOnly: true,
      }),
      signal: Object.freeze({
        direction: sourceCandidate.direction,
        symbol: sourceCandidate.symbol,
        entry: sourceCandidate.theoretical_entry,
        sl: sourceCandidate.sl,
        tp: sourceCandidate.tp,
        risk: sourceCandidate.risk,
        volume: sourceCandidate.volume,
        triggerTime: sourceCandidate.trigger_time,
      }),
      sourceIndexes: Object.freeze(indexes),
      publicationAuthorized: false,
      publishNotification: false,
    });
  });

  return Object.freeze({
    schema: "nexora-v31-runner-signal-adapter-v1",
    sourceSystem: "SP2L_V3_1_RUNNER",
    dataClass: "RUNNER_SOURCE_EXPORT",
    mode: "INGESTION_PROJECTION_ONLY_NO_DELIVERY",
    receivedEventCount: rows.length,
    relevantSignalEventCount: groups.size,
    ignoredEventCount: ignored,
    quarantined: Object.freeze(quarantined),
    signals: Object.freeze(signals),
    summary: Object.freeze({
      orderAcceptedCandidates: signals.filter((item) => item.status === "ORDER_ACCEPTED_SIGNAL_CANDIDATE").length,
      awaitingOrderResult: signals.filter((item) => item.status === "AWAITING_ORDER_RESULT").length,
      notAccepted: signals.filter((item) => item.status === "ORDER_NOT_ACCEPTED").length,
      quarantinedSignals: signals.filter((item) => item.status === "QUARANTINED").length,
    }),
  });
}