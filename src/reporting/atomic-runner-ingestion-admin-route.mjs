import { D1AtomicRunnerIngestRepository } from "./d1-atomic-runner-ingest-repository.mjs";
import { ingestAtomicRunnerBatch } from "./atomic-runner-ingestion-service.mjs";
import { D1SecurityRepository } from "../repositories/d1-security-repository.mjs";

const MAX_BODY_BYTES = 2 * 1024 * 1024;
const MAX_RECORDS = 500;
const PERMISSION = "reporting:runner_source:ingest";

async function sha256Hex(bytes) {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", pragma: "no-cache" },
  });
}

/**
 * Research-only route factory. It is intentionally not mounted by this module;
 * existing Worker opt-in/routing remains the sole activation gate.
 */
export function createAtomicRunnerIngestAdminRoute(options = {}) {
  const repositoryFactory = options.repositoryFactory ?? ((db) => new D1AtomicRunnerIngestRepository(db));
  const securityRepositoryFactory = options.securityRepositoryFactory ?? ((db) => new D1SecurityRepository(db));
  const maxBodyBytes = options.maxBodyBytes ?? MAX_BODY_BYTES;
  if (!Number.isSafeInteger(maxBodyBytes) || maxBodyBytes < 1 || maxBodyBytes > MAX_BODY_BYTES) {
    throw new TypeError("invalid_atomic_runner_ingest_body_limit");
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
      const declaredLength = Number(request.headers.get("content-length") ?? 0);
      if (Number.isFinite(declaredLength) && declaredLength > maxBodyBytes) {
        return json({ ok: false, error: "request_too_large" }, 413);
      }

      let bodyBytes;
      try { bodyBytes = new Uint8Array(await request.arrayBuffer()); }
      catch { return json({ ok: false, error: "request_body_unreadable" }, 400); }
      if (bodyBytes.byteLength > maxBodyBytes) return json({ ok: false, error: "request_too_large" }, 413);

      const suppliedDigest = request.headers.get("X-NEXORA-Payload-SHA256");
      if (typeof suppliedDigest !== "string" || !/^[a-f0-9]{64}$/.test(suppliedDigest)) {
        return json({ ok: false, error: "payload_digest_header_required" }, 400);
      }
      const computedDigest = await sha256Hex(bodyBytes);
      if (computedDigest !== suppliedDigest) return json({ ok: false, error: "payload_digest_mismatch" }, 400);

      let envelope;
      try { envelope = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bodyBytes)); }
      catch { return json({ ok: false, error: "invalid_utf8_or_json" }, 400); }
      if (!envelope || typeof envelope !== "object" || Array.isArray(envelope) ||
          !envelope.account || typeof envelope.account !== "object" || Array.isArray(envelope.account) ||
          !envelope.relay || typeof envelope.relay !== "object" || Array.isArray(envelope.relay) ||
          !Array.isArray(envelope.sourceRecords) || envelope.sourceRecords.length < 1 ||
          envelope.sourceRecords.length > MAX_RECORDS) {
        return json({ ok: false, error: "invalid_atomic_runner_envelope" }, 422);
      }

      let result;
      try {
        result = await ingestAtomicRunnerBatch(repositoryFactory(env.DB), {
          ...envelope,
          payloadSha256: computedDigest,
        });
      } catch (error) {
        const reason = error instanceof Error ? error.message : "unknown_error";
        const conflict = /^(batch_id_reused_|source_range_overlap_|source_range_already_|source_cursor_discontinuity)/.test(reason);
        const invalid = error instanceof TypeError || /^(invalid_|unsupported_|source_|malformed_|jsonl_|parsed_event_)/.test(reason);
        const status = conflict ? 409 : (invalid ? 422 : 503);
        return json({ ok: false, error: conflict ? "source_conflict" : (invalid ? "invalid_source_batch" : "ingestion_unavailable") }, status);
      }

      try {
        await securityRepositoryFactory(env.DB).writeAuditEvent({
          action: "reporting.runner_lifecycle_event_ingest",
          outcome: "success",
          resourceType: "reporting",
          actorPrincipalId: context.principalId,
          correlationId: context.correlationId,
          metadata: { reason: "atomic_source_receipt_committed" },
        });
      } catch {
        return json({ ok: false, error: "reporting_audit_unavailable" }, 503);
      }
      return json({ ok: true, complete: true, receipt: result.receipt }, 200);
    },
  });
}
