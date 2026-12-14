import { D1RunnerLifecycleEventEvidenceRepository } from "./d1-runner-lifecycle-event-evidence-repository.mjs";
import { ingestRunnerLifecycleEventExport } from "./runner-lifecycle-event-ingestion-service.mjs";
import { D1SecurityRepository } from "../repositories/d1-security-repository.mjs";

const MAX_BODY_BYTES = 2 * 1024 * 1024;
const MAX_EVENTS_PER_REQUEST = 500;
const PERMISSION = "reporting:runner_events:ingest";

const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    pragma: "no-cache",
  },
});

/** Admin-only, opt-in route for an already-exported Runner lifecycle event batch. */
export function createRunnerLifecycleEventIngestAdminRoute(options = {}) {
  const evidenceRepositoryFactory = options.evidenceRepositoryFactory
    ?? ((db) => new D1RunnerLifecycleEventEvidenceRepository(db));
  const securityRepositoryFactory = options.securityRepositoryFactory
    ?? ((db) => new D1SecurityRepository(db));
  const maxBodyBytes = options.maxBodyBytes ?? MAX_BODY_BYTES;

  if (!Number.isSafeInteger(maxBodyBytes) || maxBodyBytes < 1 || maxBodyBytes > MAX_BODY_BYTES) {
    throw new TypeError("invalid_runner_event_ingest_body_limit");
  }

  return Object.freeze({
    permission: PERMISSION,
    roles: Object.freeze(["owner", "operations_admin"]),
    handler: async (request, env, context) => {
      if (!context || context.permission !== PERMISSION ||
          !["owner", "operations_admin"].some((role) => context.roles?.includes(role))) {
        return json({ ok: false, error: "permission_denied" }, 403);
      }
      if (!env?.DB) return json({ ok: false, error: "database_not_configured" }, 503);
      if (!(request.headers.get("content-type") ?? "").toLowerCase().startsWith("application/json")) {
        return json({ ok: false, error: "application_json_required" }, 415);
      }
      const contentLength = Number(request.headers.get("content-length") ?? 0);
      if (Number.isFinite(contentLength) && contentLength > maxBodyBytes) {
        return json({ ok: false, error: "request_too_large" }, 413);
      }
      let bodyText;
      try { bodyText = await request.text(); }
      catch { return json({ ok: false, error: "request_body_unreadable" }, 400); }
      if (new TextEncoder().encode(bodyText).byteLength > maxBodyBytes) {
        return json({ ok: false, error: "request_too_large" }, 413);
      }

      let envelope;
      try { envelope = JSON.parse(bodyText); }
      catch { return json({ ok: false, error: "invalid_json" }, 400); }
      if (!envelope || typeof envelope !== "object" || Array.isArray(envelope) ||
          !envelope.account || typeof envelope.account !== "object" || Array.isArray(envelope.account) ||
          !(typeof envelope.events === "string" || Array.isArray(envelope.events)) ||
          (Array.isArray(envelope.events) && envelope.events.length > MAX_EVENTS_PER_REQUEST)) {
        return json({ ok: false, error: "invalid_runner_event_envelope" }, 422);
      }

      let result;
      try {
        result = await ingestRunnerLifecycleEventExport(
          evidenceRepositoryFactory(env.DB),
          envelope,
        );
      } catch {
        return json({ ok: false, error: "runner_event_ingestion_unavailable" }, 503);
      }

      try {
        await securityRepositoryFactory(env.DB).writeAuditEvent({
          action: "reporting.runner_lifecycle_event_ingest",
          outcome: result.persistence.accepted && result.persistence.complete ? "success" : "failure",
          resourceType: "reporting",
          actorPrincipalId: context.principalId,
          correlationId: context.correlationId,
          metadata: {
            reason: result.persistence.accepted
              ? (result.persistence.complete ? "ingest_complete" : "ingest_partial")
              : "no_accepted_events",
          },
        });
      } catch {
        return json({ ok: false, error: "reporting_audit_unavailable" }, 503);
      }

      if (!result.persistence.accepted) {
        return json({
          ok: false,
          error: "runner_event_batch_rejected",
          sourceStatus: result.sourceStatus,
          sourceQuarantined: result.sourceQuarantined,
        }, 422);
      }
      return json({
        ok: result.persistence.complete,
        sourceStatus: result.sourceStatus,
        sourceReceived: result.sourceReceived,
        sourceAccepted: result.sourceAccepted,
        sourceQuarantined: result.sourceQuarantined,
        inserted: result.persistence.inserted,
        duplicates: result.persistence.duplicates,
        conflicts: result.persistence.conflicts,
      }, result.persistence.complete ? 200 : 207);
    },
  });
}

export function createRunnerLifecycleEventAdminRoutes(options = {}) {
  return Object.freeze({
    "POST /admin/api/reporting/runner-events/ingest": createRunnerLifecycleEventIngestAdminRoute(options),
    "POST /admin/api/reporting/runner-events/signal-query": createRunnerLifecycleEventQueryAdminRoute(options),
  });
}


const QUERY_MAX_BODY_BYTES = 16 * 1024;
const QUERY_MAX_RESPONSE_BYTES = 1024 * 1024;
const READ_PERMISSION = "reporting:runner_events:read";

/** Read-only, Admin-authorized lookup of one explicit signal event group. */
export function createRunnerLifecycleEventQueryAdminRoute(options = {}) {
  const evidenceRepositoryFactory = options.evidenceRepositoryFactory
    ?? ((db) => new D1RunnerLifecycleEventEvidenceRepository(db));
  const securityRepositoryFactory = options.securityRepositoryFactory
    ?? ((db) => new D1SecurityRepository(db));

  return Object.freeze({
    permission: READ_PERMISSION,
    roles: Object.freeze(["owner", "operations_admin"]),
    handler: async (request, env, context) => {
      if (!context || context.permission !== READ_PERMISSION ||
          !["owner", "operations_admin"].some((role) => context.roles?.includes(role))) {
        return json({ ok: false, error: "permission_denied" }, 403);
      }
      if (!env?.DB) return json({ ok: false, error: "database_not_configured" }, 503);
      if (!(request.headers.get("content-type") ?? "").toLowerCase().startsWith("application/json")) {
        return json({ ok: false, error: "application_json_required" }, 415);
      }
      let bodyText;
      try { bodyText = await request.text(); }
      catch { return json({ ok: false, error: "request_body_unreadable" }, 400); }
      if (new TextEncoder().encode(bodyText).byteLength > QUERY_MAX_BODY_BYTES) {
        return json({ ok: false, error: "request_too_large" }, 413);
      }
      let input;
      try { input = JSON.parse(bodyText); }
      catch { return json({ ok: false, error: "invalid_json" }, 400); }
      if (!input || typeof input !== "object" || Array.isArray(input) ||
          typeof input.serverNamespace !== "string" || !input.serverNamespace ||
          input.serverNamespace.trim() !== input.serverNamespace || input.serverNamespace.length > 160 ||
          typeof input.accountFingerprint !== "string" ||
          !/^sha256:[a-f0-9]{64}$/.test(input.accountFingerprint) ||
          typeof input.signalId !== "string" || !input.signalId ||
          input.signalId.trim() !== input.signalId || input.signalId.length > 256) {
        return json({ ok: false, error: "invalid_runner_signal_lookup" }, 422);
      }

      let result;
      try {
        result = await evidenceRepositoryFactory(env.DB).listBySignal(input);
      } catch {
        return json({ ok: false, error: "runner_event_query_unavailable" }, 503);
      }
      const allowedStatuses = new Set(["LINKED", "AMBIGUOUS", "NO_LINK", "QUERY_LIMIT_EXCEEDED"]);
      if (!result || !allowedStatuses.has(result.status) || !Array.isArray(result.events)) {
        return json({ ok: false, error: "runner_event_query_invalid_result" }, 503);
      }

      const eventRows = result.status === "LINKED"
        ? result.events.map((row) => ({
            id: row.id,
            eventType: row.event_type,
            sourceTsUtc: row.source_ts_utc,
            rawEvent: row.rawEvent,
          }))
        : [];
      const responseBody = {
        ok: result.status !== "QUERY_LIMIT_EXCEEDED",
        status: result.status,
        signalId: input.signalId,
        eventCount: eventRows.length,
        events: eventRows,
      };
      const responseText = JSON.stringify(responseBody);
      const tooLarge = new TextEncoder().encode(responseText).byteLength > QUERY_MAX_RESPONSE_BYTES;

      try {
        await securityRepositoryFactory(env.DB).writeAuditEvent({
          action: "reporting.runner_lifecycle_event_read",
          outcome: result.status === "QUERY_LIMIT_EXCEEDED" || tooLarge ? "failure" : "success",
          resourceType: "reporting",
          actorPrincipalId: context.principalId,
          correlationId: context.correlationId,
          metadata: {
            reason: tooLarge ? "response_too_large" : ({
              LINKED: "signal_events_linked",
              AMBIGUOUS: "signal_link_ambiguous",
              NO_LINK: "signal_not_found",
              QUERY_LIMIT_EXCEEDED: "query_limit_exceeded",
            })[result.status],
          },
        });
      } catch {
        return json({ ok: false, error: "reporting_audit_unavailable" }, 503);
      }
      if (tooLarge) return json({ ok: false, error: "runner_event_query_response_too_large" }, 413);
      return new Response(responseText, {
        status: result.status === "QUERY_LIMIT_EXCEEDED" ? 413 : 200,
        headers: {
          "content-type": "application/json; charset=utf-8",
          "cache-control": "no-store",
          pragma: "no-cache",
        },
      });
    },
  });
}
