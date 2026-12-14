/**
 * Read-only adapter for the Runner's JSON lifecycle event stream.
 *
 * It preserves source events and identifiers, exposes explicit signal/position
 * fields, and projects display RR prices only when the source supplies a
 * direction-bearing signal_id plus theoretical Entry/SL/TP. It does not infer
 * fills, target touches, risk-free activation, final outcomes, or publication.
 */
import { projectGoldRrPriceLevels } from "./gold-rr-price-projection.mjs";

const SUPPORTED_EVENTS = new Set([
  "PENDING_ORDER_LIFECYCLE",
  "PENDING_ORDER_EXPIRED",
  "MT5_DEAL_HISTORY_QUERY_FAILED",
  "POSITION_LIFECYCLE",
  "TELEGRAM_DEAL_LIFECYCLE",
  "TRAIL_UPDATE",
  "TRAIL_DEFERRED",
]);

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
}

function cloneJson(value, path = "event") {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new TypeError("non_finite_number:" + path);
    return value;
  }
  if (Array.isArray(value)) return value.map((item, index) => cloneJson(item, path + "[" + index + "]"));
  if (isRecord(value)) {
    const result = {};
    for (const [key, item] of Object.entries(value)) {
      if (item === undefined) throw new TypeError("undefined_value:" + path + "." + key);
      result[key] = cloneJson(item, path + "." + key);
    }
    return result;
  }
  throw new TypeError("unsupported_json_value:" + path);
}

function freezeDeep(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) freezeDeep(child);
    Object.freeze(value);
  }
  return value;
}

function parseInput(input) {
  if (Array.isArray(input)) return input.map((event, index) => ({ event, index }));
  if (typeof input !== "string") throw new TypeError("runner_events_must_be_array_or_jsonl");
  const rows = [];
  const lines = input.split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index].trim();
    if (!line) continue;
    try { rows.push({ event: JSON.parse(line), index }); }
    catch { rows.push({ parseError: true, index, rawLine: line }); }
  }
  return rows;
}

function signalDirection(signalId) {
  if (typeof signalId !== "string") return null;
  const match = signalId.match(/:(BUY|SELL)$/i);
  return match ? match[1].toUpperCase() : null;
}

function buildTargetProjection(event) {
  if (event.event !== "TELEGRAM_DEAL_LIFECYCLE") return { status: "NOT_APPLICABLE" };
  const direction = signalDirection(event.signal_id);
  if (!direction) return { status: "UNAVAILABLE", reason: "SIGNAL_DIRECTION_NOT_EXPLICIT" };
  const entry = event.theoretical_entry;
  const stopLoss = event.theoretical_sl;
  const takeProfit = event.theoretical_tp;
  if (![entry, stopLoss, takeProfit].every((value) => typeof value === "number" && Number.isFinite(value) && value > 0)) {
    return { status: "UNAVAILABLE", reason: "THEORETICAL_PRICE_FIELDS_MISSING" };
  }
  const digits = Number.isInteger(event.digits) ? event.digits : 2;
  try {
    const levels = projectGoldRrPriceLevels({
      direction,
      theoreticalEntry: entry,
      stopLoss,
      risk: Math.abs(entry - stopLoss),
      theoreticalTakeProfit: takeProfit,
      digits,
    });
    return { status: "AVAILABLE_DISPLAY_ONLY", direction, entry, stopLoss, takeProfit, levels };
  } catch (error) {
    return { status: "UNAVAILABLE", reason: error instanceof Error ? error.message : "PROJECTION_REJECTED" };
  }
}

/**
 * Adapt one JSONL payload or an array of already-parsed Runner events.
 * Malformed/unknown events are quarantined; no source event is silently dropped.
 */
export function adaptRunnerLifecycleEvents(input) {
  const parsed = parseInput(input);
  const events = [];
  const quarantined = [];

  for (const item of parsed) {
    if (item.parseError) {
      quarantined.push({ index: item.index, reason: "INVALID_JSON_LINE", rawLine: item.rawLine });
      continue;
    }
    if (!isRecord(item.event)) {
      quarantined.push({ index: item.index, reason: "EVENT_NOT_OBJECT", rawEvent: null });
      continue;
    }
    let rawEvent;
    try { rawEvent = cloneJson(item.event); }
    catch (error) {
      quarantined.push({ index: item.index, reason: "EVENT_NOT_JSON_SAFE", detail: error instanceof Error ? error.message : "unknown_error" });
      continue;
    }
    if (typeof rawEvent.event !== "string" || !SUPPORTED_EVENTS.has(rawEvent.event)) {
      quarantined.push({ index: item.index, reason: "UNSUPPORTED_EVENT_TYPE", rawEvent });
      continue;
    }
    if (typeof rawEvent.symbol !== "string" ||
        !/^XAUUSD(?:$|[._-][A-Za-z0-9][A-Za-z0-9._-]*)$/i.test(rawEvent.symbol)) {
      quarantined.push({ index: item.index, reason: "EXACT_XAUUSD_SYMBOL_REQUIRED", rawEvent });
      continue;
    }

    events.push(freezeDeep({
      sourceIndex: item.index,
      eventType: rawEvent.event,
      tsUtc: typeof rawEvent.ts_utc === "string" ? rawEvent.ts_utc : null,
      symbol: typeof rawEvent.symbol === "string" ? rawEvent.symbol : null,
      signalId: typeof rawEvent.signal_id === "string" ? rawEvent.signal_id : null,
      orderId: Number.isSafeInteger(rawEvent.order) && rawEvent.order > 0 ? rawEvent.order : null,
      positionId: Number.isSafeInteger(rawEvent.position) && rawEvent.position > 0 ? rawEvent.position
        : (Number.isSafeInteger(rawEvent.position_id) && rawEvent.position_id > 0 ? rawEvent.position_id : null),
      dealId: Number.isSafeInteger(rawEvent.deal) && rawEvent.deal > 0 ? rawEvent.deal : null,
      targetProjection: buildTargetProjection(rawEvent),
      rawEvent,
    }));
  }

  return freezeDeep({
    status: quarantined.length === 0 ? "OK" : (events.length > 0 ? "PARTIAL" : "QUARANTINED"),
    complete: quarantined.length === 0,
    received: parsed.length,
    accepted: events.length,
    quarantined,
    events,
  });
}


/**
 * Link accepted events only through explicit same-namespace identifiers.
 * Numeric order and position IDs are intentionally different key namespaces;
 * an event carrying both identifiers is the only bridge between them.
 */
export function correlateRunnerLifecycleEvents(adapted) {
  if (!adapted || !Array.isArray(adapted.events)) throw new TypeError("invalid_adapted_runner_events");
  const events = adapted.events;
  const parent = events.map((_, index) => index);
  const find = (value) => {
    let root = value;
    while (parent[root] !== root) root = parent[root];
    while (parent[value] !== value) {
      const next = parent[value];
      parent[value] = root;
      value = next;
    }
    return root;
  };
  const union = (left, right) => {
    const a = find(left), b = find(right);
    if (a !== b) parent[b] = a;
  };
  const seen = new Map();
  for (let index = 0; index < events.length; index += 1) {
    const event = events[index];
    const keys = [];
    if (event.signalId) keys.push("signal:" + event.signalId);
    if (event.orderId !== null) keys.push("order:" + event.orderId);
    if (event.positionId !== null) keys.push("position:" + event.positionId);
    if (event.dealId !== null) keys.push("deal:" + event.dealId);
    for (const key of keys) {
      if (seen.has(key)) union(index, seen.get(key));
      else seen.set(key, index);
    }
  }

  const components = new Map();
  for (let index = 0; index < events.length; index += 1) {
    const root = find(index);
    if (!components.has(root)) components.set(root, []);
    components.get(root).push(index);
  }
  const groups = [...components.values()].map((eventIndexes) => {
    const members = eventIndexes.map((index) => events[index]);
    const unique = (values) => [...new Set(values.filter((value) => value !== null))].sort();
    const signalIds = unique(members.map((event) => event.signalId));
    return freezeDeep({
      status: signalIds.length === 1 ? "LINKED" : (signalIds.length > 1 ? "AMBIGUOUS_SIGNAL_LINK" : "UNLINKED"),
      signalId: signalIds.length === 1 ? signalIds[0] : null,
      conflictingSignalIds: signalIds.length > 1 ? signalIds : [],
      eventIndexes,
      orderIds: unique(members.map((event) => event.orderId)),
      positionIds: unique(members.map((event) => event.positionId)),
      dealIds: unique(members.map((event) => event.dealId)),
      eventTypes: unique(members.map((event) => event.eventType)),
    });
  });
  return freezeDeep({ groups, linked: groups.filter((group) => group.status === "LINKED").length,
    unlinked: groups.filter((group) => group.status === "UNLINKED").length,
    ambiguous: groups.filter((group) => group.status === "AMBIGUOUS_SIGNAL_LINK").length });
}
