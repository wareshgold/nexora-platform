import { D1SignalOutboxRepository } from "./d1-signal-outbox-repository.mjs";
import { readRunnerResultReplyEvents } from "./runner-result-reply-source.mjs";
import { RESULT_REPLY_DESTINATIONS, resultReplyTextFor } from "./signal-result-reply-text.mjs";
import { reserveResultReplies } from "./verified-result-reply-reservation.mjs";

const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
});

function allowed(context, permission) {
  return Boolean(context && context.permission === permission &&
    typeof context.principalId === "string" && context.principalId.length > 0 &&
    Array.isArray(context.roles) && context.roles.includes("owner"));
}

async function parseBody(request, maxBytes = 8192) {
  if ((request.headers.get("content-type") ?? "").toLowerCase().split(";")[0] !== "application/json") {
    return { error: "application_json_required", status: 415 };
  }
  let raw;
  try { raw = await request.text(); } catch { return { error: "request_body_unreadable", status: 400 }; }
  if (new TextEncoder().encode(raw).byteLength > maxBytes) return { error: "request_too_large", status: 413 };
  try { return { value: JSON.parse(raw) }; } catch { return { error: "invalid_json", status: 400 }; }
}

/**
 * Resolve the published signal id of one source event and pair it with the
 * Runner signal id. When the two ids are the same, the caller may leave out
 * `runnerSignalId`; otherwise it names both.
 */
export async function resolvePublishedSignalLinks(db, signals) {
  if (!db || typeof db.prepare !== "function") throw new TypeError("d1_binding_required");
  if (!Array.isArray(signals) || signals.length < 1 || signals.length > 50) {
    throw new TypeError("invalid_result_reply_request");
  }
  const links = [];
  for (const item of signals) {
    const rows = await db.prepare(
      `SELECT id FROM signal_publication_events WHERE source_event_id=? LIMIT 2`,
    ).bind(item.sourceEventId).all();
    const found = rows?.results ?? [];
    if (found.length === 0) return { error: "published_signal_not_found" };
    if (found.length > 1) return { error: "published_signal_not_unique" };
    links.push({
      originalSignalId: found[0].id,
      runnerSignalId: item.runnerSignalId ?? item.sourceEventId,
    });
  }
  return { links };
}

/**
 * Admin route that records the result of already-sent signals as replies.
 *
 * It reads the stored Runner events (read-only), resolves the best result,
 * applies the publication filter, and reserves one reply per destination. It
 * never edits the original message and never sends a message itself.
 *
 * The caller states the link between a published signal and its Runner signal
 * id. Owner decision 2026-12-12: recording a result and sending its reply needs
 * no owner approval; the delivery step authorizes a result reply automatically,
 * see `result-reply-auto-approval.mjs`.
 */
export function createResultReplyAdminRoutes(options = {}) {
  const permission = "signals:results:reserve";
  const destinations = options.destinations ?? RESULT_REPLY_DESTINATIONS;
  const repositoryFactory = options.repositoryFactory
    ?? ((db) => new D1SignalOutboxRepository(db, options.repositoryOptions));

  return Object.freeze({
    "POST /admin/api/signals/results/replies/reserve": Object.freeze({
      permission,
      roles: Object.freeze(["owner"]),
      handler: async (request, env, context) => {
        if (!allowed(context, permission)) return json({ ok: false, error: "permission_denied" }, 403);
        if (!env?.DB) return json({ ok: false, error: "database_not_configured" }, 503);
        const parsed = await parseBody(request);
        if (parsed.error) return json({ ok: false, error: parsed.error }, parsed.status);
        const input = parsed.value;
        const validSignals = Array.isArray(input?.signals) && input.signals.length >= 1 &&
          input.signals.length <= 50 &&
          input.signals.every((item) => item && typeof item === "object" && !Array.isArray(item) &&
            Object.keys(item).every((key) => ["sourceEventId", "runnerSignalId"].includes(key)) &&
            typeof item.sourceEventId === "string" && item.sourceEventId.length >= 1 &&
            item.sourceEventId.length <= 200 &&
            (item.runnerSignalId === undefined ||
              (typeof item.runnerSignalId === "string" && item.runnerSignalId.length >= 1 &&
                item.runnerSignalId.length <= 256)));
        if (!input || typeof input !== "object" || Array.isArray(input) ||
            Object.keys(input).some((key) => !["serverNamespace", "accountFingerprint", "signals"].includes(key)) ||
            !validSignals) {
          return json({ ok: false, error: "invalid_result_reply_request" }, 422);
        }
        try {
          const resolved = await resolvePublishedSignalLinks(env.DB, input.signals);
          if (resolved.error) {
            const status = resolved.error === "published_signal_not_found" ? 404 : 422;
            return json({ ok: false, error: resolved.error }, status);
          }
          const source = await readRunnerResultReplyEvents(env.DB, {
            serverNamespace: input.serverNamespace,
            accountFingerprint: input.accountFingerprint,
            links: resolved.links,
          });
          if (source.events.length === 0) {
            return json({
              ok: true,
              source: { status: source.status, accepted: 0, unclassified: source.unclassified },
              replies: [],
            });
          }
          const replies = await reserveResultReplies({
            db: env.DB,
            repository: repositoryFactory(env.DB),
            destinations,
            events: source.events,
            textFor: resultReplyTextFor,
          });
          return json({
            ok: true,
            source: {
              status: source.status,
              accepted: source.events.length,
              unclassified: source.unclassified,
            },
            replies,
          });
        } catch (error) {
          const code = typeof error?.message === "string" && /^[a-z0-9_]+$/.test(error.message)
            ? error.message
            : "result_reply_reservation_unavailable";
          return json({ ok: false, error: code }, 503);
        }
      },
    }),
  });
}
