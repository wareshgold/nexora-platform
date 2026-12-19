import { D1SignalOutboxRepository } from "./d1-signal-outbox-repository.mjs";
import { readRunnerResultReplyEvents } from "./runner-result-reply-source.mjs";
import { RESULT_REPLY_DESTINATIONS, resultReplyTextFor } from "./signal-result-reply-text.mjs";
import { reserveResultReplies } from "./verified-result-reply-reservation.mjs";

/**
 * Reserve result replies for every stored Runner signal of one account.
 *
 * Publication creates one event per destination, named
 * `<runnerSignalId>:SIGNAL:v1:<destination>`. This module finds those events,
 * so each reply replies to the message of its own channel.
 *
 * It is read-only on Runner evidence and sends nothing.
 */

const MAX_SIGNALS = 200;
const DESTINATION_KEYS = new Set(["PUBLIC_FA", "PUBLIC_EN", "VIP_FA", "VIP_EN"]);

function requiredString(value, field, max) {
  if (typeof value !== "string" || value.length === 0 || value.trim() !== value || value.length > max) {
    throw new TypeError(`invalid_${field}`);
  }
  return value;
}

function destinationOf(sourceEventId, runnerSignalId) {
  if (sourceEventId === runnerSignalId) return null;
  const prefix = runnerSignalId + ":SIGNAL:v1:";
  if (!sourceEventId.startsWith(prefix)) return null;
  const key = sourceEventId.slice(prefix.length);
  return DESTINATION_KEYS.has(key) ? key : null;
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

  // D1 allows at most 100 bound variables per query, so the published lookup
  // runs in chunks of 40 signals (80 bound values per chunk).
  const PUBLISHED_QUERY_CHUNK = 40;
  const publishedRows = [];
  for (let i = 0; i < runnerSignalIds.length; i += PUBLISHED_QUERY_CHUNK) {
    const idChunk = runnerSignalIds.slice(i, i + PUBLISHED_QUERY_CHUNK);
    const clauses = idChunk.map(() => "(source_event_id=? OR source_event_id LIKE ?)").join(" OR ");
    const params = idChunk.flatMap((signalId) => [signalId, signalId + ":SIGNAL:v1:%"]);
    const chunkPublished = await db.prepare(
      `SELECT id,source_event_id FROM signal_publication_events WHERE (${clauses}) AND source_event_id NOT LIKE '%:RESULT:%'`,
    ).bind(...params).all();
    publishedRows.push(...(chunkPublished?.results ?? []));
  }
  const published = { results: publishedRows };

  const originsByRunner = new Map();
  for (const row of published?.results ?? []) {
    const runnerSignalId = runnerSignalIds.find((signalId) =>
      row.source_event_id === signalId || row.source_event_id.startsWith(signalId + ":SIGNAL:v1:"));
    if (runnerSignalId === undefined) continue;
    const destinationKey = destinationOf(row.source_event_id, runnerSignalId);
    if (!originsByRunner.has(runnerSignalId)) {
      originsByRunner.set(runnerSignalId, { byDestination: new Map(), fallback: row.id });
    }
    const entry = originsByRunner.get(runnerSignalId);
    if (destinationKey === null) {
      for (const key of DESTINATION_KEYS) entry.byDestination.set(key, row.id);
    } else {
      entry.byDestination.set(destinationKey, row.id);
    }
  }

  const links = [];
  const unlinked = [];
  for (const runnerSignalId of runnerSignalIds) {
    if (!originsByRunner.has(runnerSignalId)) {
      unlinked.push(Object.freeze({ runnerSignalId, reason: "PUBLISHED_SIGNAL_NOT_FOUND" }));
      continue;
    }
    links.push({ originalSignalId: runnerSignalId, runnerSignalId });
  }
  if (links.length === 0) {
    return Object.freeze({
      status: "NO_LINKED_SIGNALS", linked: 0, unlinked: Object.freeze(unlinked),
      replies: Object.freeze([]),
    });
  }

  // readRunnerResultReplyEvents accepts at most 50 links per call. Sweep all
  // linked signals in chunks so more than 50 stored signals still resolve.
  const LINK_CHUNK_SIZE = 50;
  const sourceEvents = [];
  const sourceUnclassified = [];
  for (let i = 0; i < links.length; i += LINK_CHUNK_SIZE) {
    const chunk = await readRunnerResultReplyEvents(db, {
      serverNamespace,
      accountFingerprint,
      links: links.slice(i, i + LINK_CHUNK_SIZE),
    });
    if (chunk.status !== "OK") {
      return Object.freeze({
        status: chunk.status,
        linked: links.length,
        unlinked: Object.freeze(unlinked),
        unclassified: chunk.unclassified,
        replies: Object.freeze([]),
      });
    }
    sourceEvents.push(...chunk.events);
    sourceUnclassified.push(...chunk.unclassified);
  }
  const source = { events: sourceEvents, unclassified: sourceUnclassified };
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
    originSignalIdFor: (outcome, destinationKey) => {
      const entry = originsByRunner.get(outcome.signalId);
      if (!entry) return undefined;
      return entry.byDestination.get(destinationKey) ?? entry.fallback;
    },
  });
  return Object.freeze({
    status: "OK",
    linked: links.length,
    unlinked: Object.freeze(unlinked),
    unclassified: source.unclassified,
    replies,
  });
}
