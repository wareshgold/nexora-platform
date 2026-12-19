/**
 * Read-only source of result evidence for the reply path.
 *
 * It reads Runner lifecycle events that are already stored in
 * `runner_lifecycle_event_evidence`. It never contacts the Runner, never writes
 * to D1, and never adds an event to the Runner.
 *
 * The Runner signal id and the published NEXORA signal id are different
 * namespaces and no approved rule maps one to the other, so the caller states
 * the link explicitly: one pair per already-published signal.
 *
 * Owner rules used here:
 * - 10 points of gold is 1 pip, so 3001.00 after 3000.00 entry is 10 pips
 *   (`gold-pip-convention.mjs`).
 * - A reached target comes from price. The CANDIDATE record of the same signal
 *   gives Entry, SL and TP, and the RR1-RR4 prices follow from them. A recorded
 *   price at or past a target records that target. For trail updates the best
 *   observed price (`favorable_extreme`) is used before the stop level, so the
 *   highest TP actually reached becomes the best result.
 * - A trailing price at or past the entry, with no target reached, records Risk
 *   Free with 0 pips.
 *
 * A record that carries its own `result_pips` and `pip_convention_id` keeps
 * them. Nothing is calculated without the candidate levels.
 */
import { projectGoldRrPriceLevels } from "../reporting/gold-rr-price-projection.mjs";
import {
  XAUUSD_PIP_CONVENTION_ID,
  pipsBetweenPrices,
} from "./gold-pip-convention.mjs";

const TRAILING_EVENT_TYPES = new Set([
  "TRAIL_UPDATE",
  "TRAILING_EXIT",
  "RISK_FREE_REACHED",
  "RISK_FREE_FINAL_EXIT",
]);
const FINAL_EXIT_EVENT_TYPE = "TELEGRAM_DEAL_LIFECYCLE";
const RESULT_EVENT_TYPES = new Set([...TRAILING_EVENT_TYPES, "RR_REACHED", FINAL_EXIT_EVENT_TYPE]);
// `favorable_extreme` is the best price the trade actually reached on a
// TRAIL_UPDATE (Runner reports it as the extreme in the favorable direction),
// so a target reached there counts as the best result even when the trailing
// stop level (new_sl) stayed at a lower target or at break-even.
const PRICE_FIELDS = Object.freeze(["close_price", "exit_price", "price", "favorable_extreme", "new_sl", "normalized_sl"]);
const MAX_EVENTS = 5000;

function requiredString(value, field, max) {
  if (typeof value !== "string" || value.length === 0 || value.trim() !== value || value.length > max) {
    throw new TypeError(`invalid_${field}`);
  }
  return value;
}

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function finiteNumber(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function explicitResultPips(raw) {
  const pips = finiteNumber(raw?.result_pips);
  const convention = typeof raw?.pip_convention_id === "string" &&
    raw.pip_convention_id.trim() === raw.pip_convention_id &&
    raw.pip_convention_id.length > 0 && raw.pip_convention_id.length <= 120
    ? raw.pip_convention_id
    : null;
  return pips !== null && convention !== null ? { pips, convention } : null;
}

/** Entry, direction and RR1-RR4 prices from the CANDIDATE record of one signal. */
function buildCandidateProfile(raw) {
  const candidate = raw?.candidate;
  if (!isRecord(candidate)) return null;
  const entry = finiteNumber(candidate.theoretical_entry);
  const stopLoss = finiteNumber(candidate.sl);
  const takeProfit = finiteNumber(candidate.tp);
  const direction = candidate.direction === "BUY" || candidate.direction === "SELL"
    ? candidate.direction
    : null;
  if (entry === null || stopLoss === null || takeProfit === null || direction === null) return null;
  const risk = finiteNumber(candidate.risk) ?? Math.abs(entry - stopLoss);
  const digits = Number.isInteger(raw.digits) ? raw.digits : 2;
  try {
    const levels = projectGoldRrPriceLevels({
      direction,
      theoreticalEntry: entry,
      stopLoss,
      risk,
      theoreticalTakeProfit: takeProfit,
      digits,
    });
    return Object.freeze({
      entry,
      direction,
      digits,
      prices: Object.freeze([
        { level: 1, price: Number(levels.rr1) },
        { level: 2, price: Number(levels.rr2) },
        { level: 3, price: Number(levels.rr3) },
        { level: 4, price: Number(levels.rr4) },
      ]),
    });
  } catch {
    return null;
  }
}

function observedPrice(raw) {
  for (const field of PRICE_FIELDS) {
    const value = finiteNumber(raw?.[field]);
    if (value !== null && value > 0) return value;
  }
  return null;
}

/** Highest target whose price the observed price reached. */
function reachedLevel(profile, price) {
  const tolerance = Math.max(1e-9, 0.5 * (10 ** -profile.digits));
  let highest = 0;
  for (const target of profile.prices) {
    const reached = profile.direction === "BUY"
      ? price >= target.price - tolerance
      : price <= target.price + tolerance;
    if (reached) highest = Math.max(highest, target.level);
  }
  return highest;
}

function rrLevelOf(raw) {
  return Number.isInteger(raw?.rr_level) && raw.rr_level >= 1 && raw.rr_level <= 4 ? raw.rr_level : null;
}

function normalizeLinks(links) {
  if (!Array.isArray(links) || links.length < 1 || links.length > 50) {
    throw new TypeError("invalid_runner_result_links");
  }
  const originals = new Set();
  return links.map((link) => {
    const originalSignalId = requiredString(link?.originalSignalId, "original_signal_id", 200);
    const runnerSignalId = requiredString(link?.runnerSignalId, "runner_signal_id", 256);
    if (originals.has(originalSignalId)) throw new TypeError("invalid_runner_result_links");
    originals.add(originalSignalId);
    return Object.freeze({ originalSignalId, runnerSignalId });
  });
}

function classifyRow(row, raw, profile) {
  if ((row.event_type === "TRAIL_UPDATE" || row.event_type === "TRAILING_EXIT") && raw?.success === false) {
    return { reason: "TRAIL_UPDATE_FAILED" };
  }
  if (!RESULT_EVENT_TYPES.has(row.event_type)) {
    return { reason: "RUNNER_EVENT_TYPE_NOT_APPROVED_AS_RESULT" };
  }
  const isFinalExit = row.event_type === FINAL_EXIT_EVENT_TYPE;
  if (isFinalExit && raw?.reason !== 4) {
    // reason 3 is the opening deal; only the closing deal (4) is a result.
    return { reason: "TELEGRAM_DEAL_NOT_FINAL_EXIT" };
  }
  const explicit = explicitResultPips(raw);
  if (explicit) {
    return { kind: row.event_type, rrLevel: rrLevelOf(raw), resultPips: explicit.pips,
      pipConventionId: explicit.convention };
  }
  const price = observedPrice(raw);
  if (price === null) return { reason: "RUNNER_RESULT_PRICE_MISSING" };
  if (profile === null) return { reason: "RUNNER_RESULT_PIPS_NOT_IN_SOURCE_RECORD" };

  const level = reachedLevel(profile, price);
  if (level >= 1) {
    const target = profile.prices.find((item) => item.level === level);
    const pips = pipsBetweenPrices({ entry: profile.entry, price: target.price,
      direction: profile.direction });
    if (pips > 0) {
      return { kind: "RR_REACHED", rrLevel: level, resultPips: pips,
        pipConventionId: XAUUSD_PIP_CONVENTION_ID };
    }
  }
  if (TRAILING_EVENT_TYPES.has(row.event_type)) {
    const pips = pipsBetweenPrices({ entry: profile.entry, price, direction: profile.direction });
    if (pips >= 0) {
      // A risk-free result means no loss, so it records 0 pips whatever the
      // small positive trailing difference is.
      return { kind: "RISK_FREE", rrLevel: null, resultPips: 0,
        pipConventionId: XAUUSD_PIP_CONVENTION_ID };
    }
    return { reason: "TRAILING_PRICE_BELOW_ENTRY" };
  }
  if (isFinalExit) {
    const pips = pipsBetweenPrices({ entry: profile.entry, price, direction: profile.direction });
    if (pips >= 0) {
      return { kind: "RISK_FREE", rrLevel: null, resultPips: 0,
        pipConventionId: XAUUSD_PIP_CONVENTION_ID };
    }
    // A closing deal below the entry is the stop loss result.
    return { kind: "STOP_LOSS_REACHED", rrLevel: null, resultPips: pips,
      pipConventionId: XAUUSD_PIP_CONVENTION_ID };
  }
  return { reason: "RUNNER_EVENT_PRICE_DOES_NOT_REACH_A_TARGET" };
}

/**
 * Read stored Runner events for the given links and map them to reply-path
 * events. Nothing is written. Events that cannot be a verified result are
 * returned as unclassified evidence with a reason.
 */
export async function readRunnerResultReplyEvents(db, input) {
  if (!db || typeof db.prepare !== "function") throw new TypeError("d1_binding_required");
  if (!isRecord(input)) throw new TypeError("invalid_runner_result_request");
  const serverNamespace = requiredString(input.serverNamespace, "server_namespace", 160);
  const accountFingerprint = requiredString(input.accountFingerprint, "account_fingerprint", 128);
  if (!/^sha256:[a-f0-9]{64}$/.test(accountFingerprint)) throw new TypeError("invalid_account_fingerprint");
  const links = normalizeLinks(input.links);
  const originalByRunnerSignal = new Map(links.map((link) => [link.runnerSignalId, link.originalSignalId]));

  const placeholders = links.map(() => "?").join(",");
  const result = await db.prepare(
    `SELECT event_type,source_ts_utc,signal_id,event_sha256,raw_event_json
       FROM runner_lifecycle_event_evidence
      WHERE server_namespace=? AND account_fingerprint=? AND signal_id IN (${placeholders})
      ORDER BY source_ts_utc,id
      LIMIT ${MAX_EVENTS + 1}`,
  ).bind(serverNamespace, accountFingerprint, ...links.map((link) => link.runnerSignalId)).all();
  const rows = result?.results ?? [];
  if (rows.length > MAX_EVENTS) {
    return Object.freeze({
      status: "QUERY_LIMIT_EXCEEDED",
      events: Object.freeze([]),
      unclassified: Object.freeze([{ reason: "RUNNER_RESULT_QUERY_LIMIT_EXCEEDED" }]),
    });
  }

  const parsedRows = rows.map((row) => {
    try { return { row, raw: JSON.parse(row.raw_event_json) }; }
    catch { return { row, raw: null }; }
  });
  const profiles = new Map();
  for (const { raw } of parsedRows) {
    if (isRecord(raw) && raw.event === "CANDIDATE" && typeof raw.signal_id === "string" &&
        !profiles.has(raw.signal_id)) {
      const profile = buildCandidateProfile(raw);
      if (profile) profiles.set(raw.signal_id, profile);
    }
  }

  const events = [];
  const unclassified = [];
  for (const { row, raw } of parsedRows) {
    const originalSignalId = originalByRunnerSignal.get(row.signal_id) ?? null;
    const eventId = "runner_lifecycle_event_evidence:" + String(row.event_sha256);
    if (originalSignalId === null) {
      unclassified.push(Object.freeze({
        eventId, runnerSignalId: row.signal_id, eventType: row.event_type,
        reason: "RUNNER_SIGNAL_NOT_LINKED_TO_PUBLISHED_SIGNAL",
      }));
      continue;
    }
    const occurredAtUtc = typeof row.source_ts_utc === "string" && Number.isFinite(Date.parse(row.source_ts_utc))
      ? row.source_ts_utc
      : null;
    const classified = classifyRow(row, raw, profiles.get(row.signal_id) ?? null);
    if (classified.reason !== undefined) {
      unclassified.push(Object.freeze({
        eventId, signalId: originalSignalId, runnerSignalId: row.signal_id,
        eventType: row.event_type, reason: classified.reason,
      }));
      continue;
    }
    if (occurredAtUtc === null) {
      unclassified.push(Object.freeze({
        eventId, signalId: originalSignalId, runnerSignalId: row.signal_id,
        eventType: row.event_type, reason: "RUNNER_RESULT_TIMESTAMP_MISSING",
      }));
      continue;
    }
    events.push(Object.freeze({
      dataClass: "RUNNER_LIFECYCLE",
      eventId,
      sourceRef: eventId,
      signalId: originalSignalId,
      runnerSignalId: row.signal_id,
      eventType: row.event_type,
      kind: classified.kind,
      rrLevel: classified.rrLevel,
      status: "VERIFIED",
      resultPips: classified.resultPips,
      pipConventionId: classified.pipConventionId,
      evidenceRefs: Object.freeze([eventId]),
      occurredAtUtc,
    }));
  }

  return Object.freeze({
    status: "OK",
    events: Object.freeze(events),
    unclassified: Object.freeze(unclassified),
  });
}
