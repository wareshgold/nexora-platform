import { D1SignalOutboxRepository } from "./d1-signal-outbox-repository.mjs";
import { readRunnerResultReplyEvents } from "./runner-result-reply-source.mjs";
import { RESULT_REPLY_DESTINATIONS, resultReplyTextFor } from "./signal-result-reply-text.mjs";
import { reserveResultReplies } from "./verified-result-reply-reservation.mjs";

/**
 * Reserve result replies for every stored Runner signal of one account.
 *
 * It is read-only on Runner evidence. It links a stored Runner signal id to a
 * published signal only when the publication `source_event_id` is exactly the
 * same string. Nothing is sent here.
 */

const MAX_SIGNALS = 200;

function requiredString(value, field, max) {
  if (typeof value !== "string" || value.length === 0 || value.trim() !== value || value.length > max) {
    throw new TypeError(`invalid_${field}`);
  }
  return value;
}

function placeholders(count) {
  return new Array(count).fill("?").join(",");
}

export async function sweepResultReplies(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new TypeError("invalid_result_reply_sweep");
  }
  const db = input.db;
  if (!db || typeof db.prepare !== "function") throw new TypeError("d1_binding_required");
  const serverNamespace = requiredString(input.serverNamespace, "server_namespace", 160);
  const accountFingerprint = requiredString(input.accountFingerprint, "account_fingerprint", 128);
  if (!/^sha256:[a-f0-9]{64}$/.test(accountFingerprint)) throw new TypeError("invalid_account_fingerprint");
  const destinations = input.destinations ?? RESULT_REPLY_DESTINATIONS;

  const runnerRows = await db.prepare(
    `SELECT DISTINCT signal_id FROM runner_lifecycle_event_evidence
      WHERE server_namespace=? AND account_fingerprint=? AND signal_id IS NOT NULL
      ORDER BY signal_id LIMIT ${MAX_SIGNALS + 1}`,
  ).bind(serverNamespace, accountFingerprint).all();
  const runnerSignalIds = (runnerRows?.results ?? []).map((row) => row.signal_id);
  if (runnerSignalIds.length === 0) {
    return Object.freeze({ status: "NO_RUNNER_SIGNALS", linked: 0, replies: Object.freeze([]) });
  }
  if (runnerSignalIds.length > MAX_SIGNALS) {
    return Object.freeze({ status: "SWEEP_LIMIT_EXCEEDED", linked: 0, replies: Object.freeze([]) });
  }

  const published = await db.prepare(
    `SELECT id,source_event_id FROM signal_publication_events
      WHERE source_event_id IN (${placeholders(runnerSignalIds.length)})`,
  ).bind(...runnerSignalIds).all();
  const bySourceEventId = new Map();
  for (const row of published?.results ?? []) {
    const list = bySourceEventId.get(row.source_event_id) ?? [];
    list.push(row.id);
    bySourceEventId.set(row.source_event_id, list);
  }
  const links = [];
  const unlinked = [];
  for (const runnerSignalId of runnerSignalIds) {
    const matches = bySourceEventId.get(runnerSignalId) ?? [];
    if (matches.length !== 1) {
      unlinked.push(Object.freeze({
        runnerSignalId,
        reason: matches.length === 0 ? "PUBLISHED_SIGNAL_NOT_FOUND" : "PUBLISHED_SIGNAL_NOT_UNIQUE",
      }));
      continue;
    }
    links.push({ originalSignalId: matches[0], runnerSignalId });
  }
  if (links.length === 0) {
    return Object.freeze({
      status: "NO_LINKED_SIGNALS", linked: 0, unlinked: Object.freeze(unlinked),
      replies: Object.freeze([]),
    });
  }

  const source = await readRunnerResultReplyEvents(db, {
    serverNamespace,
    accountFingerprint,
    links,
  });
  if (source.events.length === 0) {
    return Object.freeze({
      status: "NO_RESULT_EVENTS",
      linked: links.length,
      unlinked: Object.freeze(unlinked),
      unclassified: source.unclassified,
      replies: Object.freeze([]),
    });
  }

  const repository = input.repository
    ?? new D1SignalOutboxRepository(db, input.repositoryOptions);
  const replies = await reserveResultReplies({
    db,
    repository,
    destinations,
    events: source.events,
    textFor: resultReplyTextFor,
  });
  return Object.freeze({
    status: "OK",
    linked: links.length,
    unlinked: Object.freeze(unlinked),
    unclassified: source.unclassified,
    replies,
  });
}
