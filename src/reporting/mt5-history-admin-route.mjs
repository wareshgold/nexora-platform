import { D1Mt5HistoryEvidenceRepository } from "./d1-mt5-history-evidence-repository.mjs";
import { ingestMt5HistoryResult } from "./mt5-history-ingestion-service.mjs";
import { D1SecurityRepository } from "../repositories/d1-security-repository.mjs";

const MAX_BODY_BYTES = 2 * 1024 * 1024;
const MAX_DEALS_PER_REQUEST = 5_000;
const PERMISSION = "reporting:mt5_history:ingest";

const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    pragma: "no-cache",
  },
});

/**
 * Admin-only ingestion policy for the local Python collector's JSON envelope.
 * Register the returned policy under the exact POST route in createNexoraWorker
 * adminRoutes. It is not exposed unless a caller explicitly registers it.
 */
export function createMt5HistoryIngestAdminRoute(options = {}) {
  const evidenceRepositoryFactory = options.evidenceRepositoryFactory
    ?? ((db) => new D1Mt5HistoryEvidenceRepository(db));
  const securityRepositoryFactory = options.securityRepositoryFactory
    ?? ((db) => new D1SecurityRepository(db));
  const maxBodyBytes = options.maxBodyBytes ?? MAX_BODY_BYTES;

  if (!Number.isSafeInteger(maxBodyBytes) || maxBodyBytes < 1 || maxBodyBytes > MAX_BODY_BYTES) {
    throw new TypeError("invalid_reporting_ingest_body_limit");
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

      let text;
      try { text = await request.text(); }
      catch { return json({ ok: false, error: "request_body_unreadable" }, 400); }
      if (new TextEncoder().encode(text).byteLength > maxBodyBytes) {
        return json({ ok: false, error: "request_too_large" }, 413);
      }

      let envelope;
      try { envelope = JSON.parse(text); }
      catch { return json({ ok: false, error: "invalid_json" }, 400); }
      if (!envelope || typeof envelope !== "object" || Array.isArray(envelope) ||
          !["OK_EMPTY", "OK_WITH_ROWS", "SOURCE_ERROR"].includes(envelope.status) ||
          !Array.isArray(envelope.rows) || envelope.rows.length > MAX_DEALS_PER_REQUEST) {
        return json({ ok: false, error: "invalid_mt5_history_envelope" }, 422);
      }
      if (envelope.status === "SOURCE_ERROR" && envelope.rows.length !== 0) {
        return json({ ok: false, error: "source_error_must_not_include_rows" }, 422);
      }

      let result;
      try {
        const evidenceRepository = evidenceRepositoryFactory(env.DB);
        result = await ingestMt5HistoryResult(evidenceRepository, envelope);
      } catch {
        return json({ ok: false, error: "reporting_ingestion_unavailable" }, 503);
      }

      try {
        await securityRepositoryFactory(env.DB).writeAuditEvent({
          action: "reporting.mt5_history_ingest",
          outcome: result.persistence.accepted && result.persistence.complete ? "success" : "failure",
          resourceType: "reporting",
          actorPrincipalId: context.principalId,
          correlationId: context.correlationId,
          metadata: {
            reason: result.persistence.accepted
              ? (result.persistence.complete ? "ingest_complete" : "ingest_partial")
              : "source_error",
          },
        });
      } catch {
        // If audit persistence fails, do not report a successful ingestion response.
        return json({ ok: false, error: "reporting_audit_unavailable" }, 503);
      }

      if (!result.persistence.accepted) {
        return json({
          ok: false,
          error: "history_source_error",
          sourceStatus: result.sourceStatus,
          reason: result.persistence.reason,
        }, 422);
      }

      return json({
        ok: result.persistence.complete,
        sourceStatus: result.sourceStatus,
        sourceRows: result.sourceRows,
        sourceQuarantined: result.sourceQuarantined,
        inserted: result.persistence.inserted,
        duplicates: result.persistence.duplicates,
        conflicts: result.persistence.conflicts,
        quarantined: result.persistence.quarantined,
      }, result.persistence.complete ? 200 : 207);
    },
  });
}

/** Exact route registry fragment for createNexoraWorker({ adminRoutes }). */
export function createGoldReportingAdminRoutes(options = {}) {
  return Object.freeze({
    "POST /admin/api/reporting/mt5-history/ingest": createMt5HistoryIngestAdminRoute(options),
  });
}
