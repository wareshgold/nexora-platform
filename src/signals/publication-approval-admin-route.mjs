import { D1PublicationAuthorizationRepository } from "./d1-publication-authorization-repository.mjs";

const CONFIRMATION_PHRASE = "APPROVE EXACT PUBLICATION";
const DESTINATIONS = new Set(["PUBLIC_FA", "VIP_FA", "PUBLIC_EN", "VIP_EN"]);
const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", pragma: "no-cache" },
});

async function sha256Hex(value) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function validUtc(value) {
  if (typeof value !== "string" || value.length > 40 || !Number.isFinite(Date.parse(value))) return null;
  const normalized = new Date(Date.parse(value)).toISOString();
  return normalized === value ? normalized : null;
}

function actorAllowed(context, permission) {
  return Boolean(context && context.permission === permission &&
    typeof context.principalId === "string" && context.principalId.length > 0 &&
    Array.isArray(context.roles) && context.roles.includes("owner"));
}

async function loadCandidate(db, idempotencyKey) {
  const row = await db.prepare(
    `SELECT d.id AS delivery_id,d.idempotency_key,d.destination_key,d.status,
            e.source_system,e.source_version,e.source_event_id,
            e.payload_json,e.payload_sha256
       FROM signal_publication_deliveries d
       JOIN signal_publication_events e ON e.id=d.signal_id
      WHERE d.idempotency_key=?`,
  ).bind(idempotencyKey).first();
  if (!row) return { error: "candidate_not_found" };
  if (!DESTINATIONS.has(row.destination_key) || !["RESERVED", "FAILED_RETRYABLE"].includes(row.status)) {
    return { error: "candidate_not_eligible" };
  }
  const actualPayloadSha256 = await sha256Hex(row.payload_json);
  if (actualPayloadSha256 !== row.payload_sha256) return { error: "candidate_payload_integrity_failure" };
  let payload;
  try { payload = JSON.parse(row.payload_json); } catch { return { error: "candidate_payload_invalid" }; }
  if (!payload || typeof payload !== "object" || Array.isArray(payload) ||
      typeof payload.text !== "string" || payload.text.length < 1 || payload.text.length > 4096 ||
      Object.keys(payload).some((key) => !["text", "parseMode"].includes(key)) ||
      (payload.parseMode !== undefined && !["HTML", "Markdown", "MarkdownV2"].includes(payload.parseMode))) {
    return { error: "candidate_payload_invalid" };
  }
  const candidate = {
    deliveryId: row.delivery_id,
    idempotencyKey: row.idempotency_key,
    destinationKey: row.destination_key,
    status: row.status,
    sourceSystem: row.source_system,
    sourceVersion: row.source_version,
    sourceEventId: row.source_event_id,
    payloadSha256: row.payload_sha256,
    payloadJson: row.payload_json,
    payload,
  };
  const fingerprintInput = {
    deliveryId: candidate.deliveryId,
    idempotencyKey: candidate.idempotencyKey,
    destinationKey: candidate.destinationKey,
    status: candidate.status,
    sourceSystem: candidate.sourceSystem,
    sourceVersion: candidate.sourceVersion,
    sourceEventId: candidate.sourceEventId,
    payloadSha256: candidate.payloadSha256,
    payloadJson: candidate.payloadJson,
  };
  candidate.candidateFingerprint = await sha256Hex(JSON.stringify(fingerprintInput));
  return { candidate: Object.freeze(candidate) };
}

async function parseSmallJson(request, maxBytes = 2048) {
  if ((request.headers.get("content-type") ?? "").toLowerCase().split(";")[0] !== "application/json") {
    return { error: "application_json_required", status: 415 };
  }
  const declaredLength = Number(request.headers.get("content-length") ?? 0);
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) return { error: "request_too_large", status: 413 };
  let raw;
  try { raw = await request.text(); } catch { return { error: "request_body_unreadable", status: 400 }; }
  if (new TextEncoder().encode(raw).byteLength > maxBytes) return { error: "request_too_large", status: 413 };
  try { return { value: JSON.parse(raw) }; } catch { return { error: "invalid_json", status: 400 }; }
}

/** Owner-only preview and explicit approval. This module never sends messages. */
export function createPublicationApprovalAdminRoutes(options = {}) {
  const now = options.now ?? (() => new Date().toISOString());
  const repositoryFactory = options.authorizationRepositoryFactory
    ?? ((db) => new D1PublicationAuthorizationRepository(db, { now }));
  const candidatePath = "GET /admin/api/signals/outbox/candidate";
  const approvePath = "POST /admin/api/signals/outbox/authorize";

  return Object.freeze({
    [candidatePath]: Object.freeze({
      permission: "signals:publication:preview",
      roles: Object.freeze(["owner"]),
      handler: async (request, env, context) => {
        if (!actorAllowed(context, "signals:publication:preview")) return json({ ok: false, error: "permission_denied" }, 403);
        if (!env?.DB) return json({ ok: false, error: "database_not_configured" }, 503);
        const key = new URL(request.url).searchParams.get("idempotencyKey");
        if (typeof key !== "string" || !/^nexora-delivery-v1:[a-f0-9]{64}$/.test(key)) {
          return json({ ok: false, error: "invalid_idempotency_key" }, 422);
        }
        try {
          const result = await loadCandidate(env.DB, key);
          if (result.error) {
            const status = result.error === "candidate_not_found" ? 404
              : result.error === "candidate_not_eligible" ? 409 : 422;
            return json({ ok: false, error: result.error }, status);
          }
          return json({ ok: true, candidate: {
            deliveryId: result.candidate.deliveryId,
            idempotencyKey: result.candidate.idempotencyKey,
            destinationKey: result.candidate.destinationKey,
            status: result.candidate.status,
            sourceSystem: result.candidate.sourceSystem,
            sourceVersion: result.candidate.sourceVersion,
            sourceEventId: result.candidate.sourceEventId,
            payloadSha256: result.candidate.payloadSha256,
            payload: result.candidate.payload,
            candidateFingerprint: result.candidate.candidateFingerprint,
          } });
        } catch {
          return json({ ok: false, error: "publication_candidate_unavailable" }, 503);
        }
      },
    }),
    [approvePath]: Object.freeze({
      permission: "signals:publication:authorize",
      roles: Object.freeze(["owner"]),
      handler: async (request, env, context) => {
        if (!actorAllowed(context, "signals:publication:authorize")) return json({ ok: false, error: "permission_denied" }, 403);
        if (!env?.DB) return json({ ok: false, error: "database_not_configured" }, 503);
        const parsed = await parseSmallJson(request);
        if (parsed.error) return json({ ok: false, error: parsed.error }, parsed.status);
        const input = parsed.value;
        if (!input || typeof input !== "object" || Array.isArray(input) ||
            Object.keys(input).some((key) => !["idempotencyKey", "candidateFingerprint", "confirmationPhrase", "reason", "expiresAtUtc"].includes(key)) ||
            typeof input.idempotencyKey !== "string" ||
            typeof input.candidateFingerprint !== "string" || !/^[a-f0-9]{64}$/.test(input.candidateFingerprint) ||
            input.confirmationPhrase !== CONFIRMATION_PHRASE ||
            typeof input.reason !== "string" || input.reason.trim() !== input.reason || input.reason.length < 3 || input.reason.length > 240) {
          return json({ ok: false, error: "invalid_publication_approval_request" }, 422);
        }
        const expiresAtUtc = validUtc(input.expiresAtUtc);
        const approvedAtUtc = validUtc(now());
        if (!expiresAtUtc || !approvedAtUtc || Date.parse(expiresAtUtc) <= Date.parse(approvedAtUtc)) {
          return json({ ok: false, error: "invalid_authorization_expiry" }, 422);
        }
        try {
          const loaded = await loadCandidate(env.DB, input.idempotencyKey);
          if (loaded.error) {
            const status = loaded.error === "candidate_not_found" ? 404
              : loaded.error === "candidate_not_eligible" ? 409 : 422;
            return json({ ok: false, error: loaded.error }, status);
          }
          const candidate = loaded.candidate;
          if (candidate.candidateFingerprint !== input.candidateFingerprint) {
            return json({ ok: false, error: "candidate_changed_since_preview" }, 409);
          }
          const evidence = {
            schema: "nexora-publication-approval-evidence-v1",
            operatorConfirmed: true,
            confirmationPhrase: CONFIRMATION_PHRASE,
            reason: input.reason,
            approvedAtUtc,
            expiresAtUtc,
            authenticatedPrincipalId: context.principalId,
            candidate: {
              deliveryId: candidate.deliveryId,
              idempotencyKey: candidate.idempotencyKey,
              destinationKey: candidate.destinationKey,
              sourceSystem: candidate.sourceSystem,
              sourceVersion: candidate.sourceVersion,
              sourceEventId: candidate.sourceEventId,
              payloadSha256: candidate.payloadSha256,
              payload: candidate.payload,
              candidateFingerprint: candidate.candidateFingerprint,
            },
          };
          const approvalEvidenceJson = JSON.stringify(evidence);
          const approvalEvidenceSha256 = await sha256Hex(approvalEvidenceJson);
          const authorizationRepository = repositoryFactory(env.DB);
          const authorization = await authorizationRepository.createAuthorization({
            deliveryId: candidate.deliveryId,
            idempotencyKey: candidate.idempotencyKey,
            destinationKey: candidate.destinationKey,
            sourceSystem: candidate.sourceSystem,
            sourceVersion: candidate.sourceVersion,
            sourceEventId: candidate.sourceEventId,
            payloadSha256: candidate.payloadSha256,
            authorizedByPrincipalId: context.principalId,
            authorizedAtUtc: approvedAtUtc,
            expectedDeliveryStatus: candidate.status,
            approvalEvidenceJson,
            approvalEvidenceSha256,
            expiresAtUtc,
          });
          return json({ ok: true, authorization: {
            authorizationId: authorization.authorizationId,
            state: authorization.state,
            authorizedAtUtc: authorization.authorizedAtUtc,
            expiresAtUtc: authorization.expiresAtUtc,
            approvalEvidenceSha256,
            deliveryId: candidate.deliveryId,
            destinationKey: candidate.destinationKey,
            payloadSha256: candidate.payloadSha256,
          } }, 201);
        } catch {
          return json({ ok: false, error: "publication_authorization_unavailable" }, 503);
        }
      },
    }),
  });
}
