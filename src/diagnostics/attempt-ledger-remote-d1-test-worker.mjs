import { D1SignalOutboxRepository } from "../signals/d1-signal-outbox-repository.mjs";

const PATH = "/__test/attempt-ledger";
const JSON_HEADERS = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" };

function response(body, status = 200) {
  return new Response(JSON.stringify(body, null, 2), { status, headers: JSON_HEADERS });
}

function assert(condition, message) {
  if (!condition) throw new Error(`REMOTE_D1_ASSERTION_FAILED: ${message}`);
}

async function one(db, sql, ...values) {
  return db.prepare(sql).bind(...values).first();
}

async function all(db, sql, ...values) {
  const result = await db.prepare(sql).bind(...values).all();
  return result.results;
}

function syntheticSignal(sourceEventId) {
  return {
    sourceSystem: "NEXORA_REMOTE_D1_WORKER_TEST",
    sourceVersion: "ATTEMPT_LEDGER_BINDING_V1",
    sourceEventId,
    payload: {
      fixture: "synthetic-only",
      symbol: "XAUUSD",
      direction: "BUY",
      entry: 4324.5,
      sl: 4320.5,
      tp: 4340.5,
    },
  };
}

async function runRepositoryChecks(db) {
  const runId = `remote-d1-worker-${crypto.randomUUID()}`;
  let clock = Date.now();
  const repository = new D1SignalOutboxRepository(db, {
    now: () => new Date(clock).toISOString(),
    leaseMs: 1_000,
    retryDelayMs: 1_000,
    maxAttempts: 3,
  });
  const checks = [];

  // The expiry repository method is intentionally global. Refuse to run if any
  // pre-existing SENDING row could expire during this synthetic test window.
  const expiryGuard = new Date(clock + 2_000).toISOString();
  const preExistingExpiringLeases = await all(
    db,
    "SELECT id FROM signal_publication_deliveries WHERE status='SENDING' AND lease_expires_at <= ?",
    expiryGuard,
  );
  assert(
    preExistingExpiringLeases.length === 0,
    "pre-existing SENDING lease expires within the test window; refusing to run the global expiry sweep",
  );

  // 1. Definite rejection -> retry -> second attempt -> accepted synthetic evidence.
  const retryReservation = await repository.reserveSignal(
    syntheticSignal(`${runId}:retry`),
    ["PUBLIC_FA"],
  );
  const retryKey = retryReservation.deliveries[0].idempotency_key;
  const firstLease = await repository.claimDelivery(retryKey);
  assert(firstLease?.attemptId && firstLease?.invocationId, "first repository claim must return attempt identity");
  await repository.markFailed(retryKey, firstLease.leaseToken, "telegram_rate_limited");
  clock += 1_001;
  const secondLease = await repository.claimDelivery(retryKey);
  assert(secondLease?.attemptId && secondLease.attemptId !== firstLease.attemptId, "retry must create a distinct attempt");
  await repository.markSent(
    retryKey,
    secondLease.leaseToken,
    String(Date.now()),
    "-1001234567890",
    200,
    "a".repeat(64),
  );

  const retryDelivery = await one(
    db,
    "SELECT id,status,attempts FROM signal_publication_deliveries WHERE idempotency_key=?",
    retryKey,
  );
  const retryAttempts = await all(
    db,
    "SELECT attempt_number,outcome FROM signal_publication_attempts WHERE idempotency_key=? ORDER BY attempt_number",
    retryKey,
  );
  const retryAudit = await all(
    db,
    "SELECT event_type FROM signal_publication_attempt_audit WHERE delivery_id=? ORDER BY created_at,id",
    retryDelivery.id,
  );
  assert(retryDelivery.status === "SENT" && retryDelivery.attempts === 2, "retry delivery must finish SENT at attempt 2");
  assert(
    retryAttempts.length === 2 &&
    retryAttempts[0].attempt_number === 1 && retryAttempts[0].outcome === "DEFINITELY_REJECTED" &&
    retryAttempts[1].attempt_number === 2 && retryAttempts[1].outcome === "ACCEPTED",
    "retry history must preserve rejected attempt 1 and accepted attempt 2",
  );
  assert(
    retryAudit.map((row) => row.event_type).join(",") === "CLAIMED,DEFINITELY_REJECTED,CLAIMED,SEND_ACCEPTED",
    "retry audit sequence must contain exactly the expected four events",
  );

  // Migration 0006 must prevent post-acceptance evidence rewriting.
  let evidenceGuardRejected = false;
  try {
    await db.prepare(
      "UPDATE signal_publication_attempts SET response_sha256=? WHERE id=?",
    ).bind("f".repeat(64), secondLease.attemptId).run();
  } catch (error) {
    if (!String(error?.message ?? error).includes("attempt_evidence_requires_outcome_transition")) throw error;
    evidenceGuardRejected = true;
  }
  const acceptedEvidence = await one(
    db,
    "SELECT outcome,response_sha256 FROM signal_publication_attempts WHERE id=?",
    secondLease.attemptId,
  );
  assert(evidenceGuardRejected, "migration 0006 must reject rewriting accepted response evidence");
  assert(acceptedEvidence.outcome === "ACCEPTED" && acceptedEvidence.response_sha256 === "a".repeat(64),
    "rejected evidence rewrite must leave accepted evidence unchanged");
  checks.push("migration 0006 rejects post-acceptance response-evidence rewriting");

  // 2. Two repository claims race through the real Worker D1 binding.
  const raceReservation = await repository.reserveSignal(
    syntheticSignal(`${runId}:claim-race`),
    ["VIP_FA"],
  );
  const raceKey = raceReservation.deliveries[0].idempotency_key;
  const raceResults = await Promise.all([
    repository.claimDelivery(raceKey),
    repository.claimDelivery(raceKey),
  ]);
  const raceWinners = raceResults.filter(Boolean);
  assert(raceWinners.length === 1, "concurrent repository claims must have exactly one lease winner");
  const raceDelivery = await one(
    db,
    "SELECT id,status,attempts FROM signal_publication_deliveries WHERE idempotency_key=?",
    raceKey,
  );
  const raceAttempts = await all(
    db,
    "SELECT id,outcome FROM signal_publication_attempts WHERE idempotency_key=?",
    raceKey,
  );
  const raceAudit = await all(
    db,
    "SELECT event_type FROM signal_publication_attempt_audit WHERE delivery_id=?",
    raceDelivery.id,
  );
  assert(raceDelivery.status === "SENDING" && raceDelivery.attempts === 1, "race must increment delivery attempts once");
  assert(raceAttempts.length === 1 && raceAttempts[0].outcome === "IN_FLIGHT", "race must create exactly one in-flight attempt");
  assert(raceAudit.length === 1 && raceAudit[0].event_type === "CLAIMED", "race must create exactly one claim audit");
  await repository.markUnknown(raceKey, raceWinners[0].leaseToken, "remote_binding_race_probe_complete");
  assert(await repository.claimDelivery(raceKey) === null, "UNKNOWN race fixture must not be reclaimed");
  checks.push("concurrent repository claims through Worker D1 binding produce one lease, attempt, and audit");

  // 3. Lease expiry -> UNKNOWN -> no reclaim -> exact late success -> duplicate is a no-op.
  const unknownReservation = await repository.reserveSignal(
    syntheticSignal(`${runId}:lease-expiry`),
    ["PUBLIC_EN"],
  );
  const unknownKey = unknownReservation.deliveries[0].idempotency_key;
  const unknownLease = await repository.claimDelivery(unknownKey);
  assert(unknownLease?.attemptId && unknownLease?.invocationId, "lease-expiry claim must return attempt identity");
  clock += 1_001;
  const expiredCount = await repository.expireSendingLeasesToUnknown();
  assert(expiredCount === 1, "exactly one expired lease must transition to UNKNOWN");

  const unknownAttempt = await one(
    db,
    "SELECT outcome FROM signal_publication_attempts WHERE id=? AND delivery_id=(SELECT id FROM signal_publication_deliveries WHERE idempotency_key=?)",
    unknownLease.attemptId,
    unknownKey,
  );
  const unknownDelivery = await one(
    db,
    "SELECT id,status,attempts FROM signal_publication_deliveries WHERE idempotency_key=?",
    unknownKey,
  );
  assert(unknownDelivery.status === "UNKNOWN" && unknownAttempt?.outcome === "UNKNOWN", "lease expiry must persist UNKNOWN on delivery and exact attempt");
  assert(await repository.claimDelivery(unknownKey) === null, "UNKNOWN delivery must not be automatically reclaimed");

  const evidence = {
    idempotencyKey: unknownKey,
    attemptId: unknownLease.attemptId,
    invocationId: unknownLease.invocationId,
    telegramChatId: "-1001234567890",
    telegramMessageId: String(Date.now() + 1),
    httpStatus: 200,
    responseSha256: "b".repeat(64),
  };
  assert(
    await repository.reconcileLateSuccess({ ...evidence, invocationId: `${unknownLease.invocationId}-wrong` }) === false,
    "wrong invocation must not reconcile UNKNOWN",
  );
  assert(await repository.reconcileLateSuccess(evidence) === true, "exact attempt and invocation must reconcile late success");
  assert(await repository.reconcileLateSuccess(evidence) === false, "duplicate reconciliation must be idempotent");

  const finalDelivery = await one(
    db,
    "SELECT id,status,attempts FROM signal_publication_deliveries WHERE idempotency_key=?",
    unknownKey,
  );
  const finalAttempt = await one(
    db,
    "SELECT outcome,telegram_chat_id,telegram_message_id,response_http_status,response_sha256 FROM signal_publication_attempts WHERE id=?",
    unknownLease.attemptId,
  );
  const lateAudit = await all(
    db,
    "SELECT event_type FROM signal_publication_attempt_audit WHERE attempt_id=? AND event_type='LATE_SUCCESS_RECONCILED'",
    unknownLease.attemptId,
  );
  assert(finalDelivery.status === "SENT" && finalDelivery.attempts === 1, "late success must resolve the same delivery without a new attempt");
  assert(
    finalAttempt.outcome === "ACCEPTED" &&
    finalAttempt.telegram_chat_id === evidence.telegramChatId &&
    finalAttempt.telegram_message_id === evidence.telegramMessageId &&
    finalAttempt.response_http_status === 200 &&
    finalAttempt.response_sha256 === evidence.responseSha256,
    "normalized late-success evidence must persist on the exact attempt",
  );
  assert(lateAudit.length === 1, "duplicate reconciliation must write exactly one late-success audit event");
  checks.push("repository lease expiry, UNKNOWN no-reclaim, exact late success, and duplicate idempotency");

  return {
    status: "PASS",
    runId,
    checks,
    evidence: {
      retry: {
        deliveryStatus: retryDelivery.status,
        deliveryAttempts: retryDelivery.attempts,
        attempts: retryAttempts,
        auditEvents: retryAudit.map((row) => row.event_type),
      },
      leaseExpiry: {
        statusAfterExpiry: "UNKNOWN",
        automaticReclaim: false,
        wrongInvocationAccepted: false,
        exactLateSuccessAccepted: true,
        duplicateLateSuccessAccepted: false,
        finalDeliveryStatus: finalDelivery.status,
        attemptCount: finalDelivery.attempts,
        attemptOutcome: finalAttempt.outcome,
        lateSuccessAuditCount: lateAudit.length,
      },
    },
    safety: {
      telegramApiCalled: false,
      telegramMessageSent: false,
      workerDeploymentPerformed: false,
      productionDatabaseTargeted: false,
      fixtureData: "synthetic-only",
    },
  };
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname !== PATH + "/health" && url.pathname !== PATH + "/run") return response({ error: "not_found" }, 404);
    if (env.ATTEMPT_LEDGER_TEST_MODE !== "enabled" || !env.ATTEMPT_LEDGER_TEST_TOKEN) {
      return response({ error: "test_worker_disabled" }, 404);
    }
    if (request.headers.get("authorization") !== `Bearer ${env.ATTEMPT_LEDGER_TEST_TOKEN}`) {
      return response({ error: "unauthorized" }, 401);
    }
    if (!env.DB || typeof env.DB.prepare !== "function" || typeof env.DB.batch !== "function") {
      return response({ error: "remote_d1_binding_missing" }, 503);
    }

    if (request.method === "GET" && url.pathname === `${PATH}/health`) {
      const startedAt = Date.now();
      try {
        const probe = await env.DB.prepare("SELECT 1 AS binding_ok").first();
        return response({
          ready: probe?.binding_ok === 1,
          binding: "DB",
          workerExecution: "local",
          databaseBinding: "remote",
          probeDurationMs: Date.now() - startedAt,
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return response({
          error: "remote_d1_binding_probe_failed",
          diagnostic: {
            errorName: error instanceof Error ? error.name : "UnknownError",
            errorMessage: message.slice(0, 400),
            probeDurationMs: Date.now() - startedAt,
          },
        }, 503);
      }
    }

    if (request.method !== "POST" || url.pathname !== `${PATH}/run`) {
      return response({ error: "method_or_path_not_allowed" }, 405);
    }

    try {
      return response(await runRepositoryChecks(env.DB));
    } catch (error) {
      return response({
        status: "FAIL",
        error: error instanceof Error ? error.message : "unknown_test_error",
        safety: {
          telegramApiCalled: false,
          telegramMessageSent: false,
          workerDeploymentPerformed: false,
          productionDatabaseTargeted: false,
          fixtureData: "synthetic-only",
        },
      }, 500);
    }
  },
};
