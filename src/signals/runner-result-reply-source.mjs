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
 * Only evidence the owner rule already accepts becomes a result event:
 * `TRAIL_UPDATE`, `TRAILING_EXIT`, `RISK_FREE_REACHED`, and
 * `RISK_FREE_FINAL_EXIT`. Every other Runner event stays unclassified.
 *
 * A result pip value and its convention must come from the stored source
 * record. This module does not calculate pips, so a record without both
 * fields stays UNKNOWN and reserves no reply.
 */

const RESULT_EVENT_TYPES = new Set([
  "TRAIL_UPDATE",
  "TRAILING_EXIT",
  "RISK_FREE_REACHED",
  "RISK_FREE_FINAL_EXIT",
]);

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

function resultPipsOf(raw) {
  return typeof raw?.result_pips === "number" && Number.isFinite(raw.result_pips)
    ? raw.result_pips
    : null;
}

function pipConventionOf(raw) {
  return typeof raw?.pip_convention_id === "string" &&
    raw.pip_convention_id.trim() === raw.pip_convention_id &&
    raw.pip_convention_id.length > 0 && raw.pip_convention_id.length <= 120
    ? raw.pip_convention_id
    : null;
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

  const events = [];
  const unclassified = [];
  for (const row of rows) {
    let raw;
    try { raw = JSON.parse(row.raw_event_json); }
    catch { raw = null; }
    const originalSignalId = originalByRunnerSignal.get(row.signal_id) ?? null;
    const eventId = "runner_lifecycle_event_evidence:" + String(row.event_sha256);
    if (originalSignalId === null) {
      unclassified.push(Object.freeze({
        eventId, runnerSignalId: row.signal_id, eventType: row.event_type,
        reason: "RUNNER_SIGNAL_NOT_LINKED_TO_PUBLISHED_SIGNAL",
      }));
      continue;
    }
    if (!RESULT_EVENT_TYPES.has(row.event_type)) {
      unclassified.push(Object.freeze({
        eventId, signalId: originalSignalId, runnerSignalId: row.signal_id,
        eventType: row.event_type, reason: "RUNNER_EVENT_TYPE_NOT_APPROVED_AS_RESULT",
      }));
      continue;
    }
    const resultPips = resultPipsOf(raw);
    const pipConventionId = pipConventionOf(raw);
    if (resultPips === null || pipConventionId === null) {
      unclassified.push(Object.freeze({
        eventId, signalId: originalSignalId, runnerSignalId: row.signal_id,
        eventType: row.event_type, reason: "RUNNER_RESULT_PIPS_NOT_IN_SOURCE_RECORD",
      }));
      continue;
    }
    const occurredAtUtc = typeof row.source_ts_utc === "string" && Number.isFinite(Date.parse(row.source_ts_utc))
      ? row.source_ts_utc
      : null;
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
      kind: row.event_type,
      rrLevel: rrLevelOf(raw),
      status: "VERIFIED",
      resultPips,
      pipConventionId,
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
