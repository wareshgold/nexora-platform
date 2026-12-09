import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { D1SignalOutboxRepository } from "../../src/signals/d1-signal-outbox-repository.mjs";
import { D1GoldReportPublicationRepository } from "../../src/reporting/d1-gold-report-publication-repository.mjs";
import { renderGoldMessage } from "../../src/reporting/gold-message-renderer.mjs";

const migrationPaths = [
  "../../db/migrations/0004_signal_publication_outbox.sql",
  "../../db/migrations/0005_signal_publication_attempt_ledger.sql",
  "../../db/migrations/0006_attempt_ledger_evidence_transition_guard.sql",
  "../../db/migrations/0009_gold_report_publication_atomicity.sql",
];
const migrations = migrationPaths.map((path) =>
  readFileSync(new URL(path, import.meta.url), "utf8")
);
const h = (char) => char.repeat(64);
const isoUtc = (value) => value.toISOString().replace(".000Z", "Z");
const sha256 = (value) => createHash("sha256").update(value, "utf8").digest("hex");
function stable(value) {
  if (Array.isArray(value)) return "[" + value.map(stable).join(",") + "]";
  if (value && typeof value === "object") {
    return "{" + Object.keys(value).sort().map((key) =>
      JSON.stringify(key) + ":" + stable(value[key])).join(",") + "}";
  }
  return JSON.stringify(value);
}
const digestObject = (value) => sha256(stable(value));

function makeD1() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON");
  for (const migration of migrations) sqlite.exec(migration);
  const db = {
    prepare(sql) {
      let values = [];
      const statement = {
        bind(...args) { values = args; return statement; },
        run() {
          const result = sqlite.prepare(sql).run(...values);
          return { meta: { changes: Number(result.changes) } };
        },
        first() { return sqlite.prepare(sql).get(...values) ?? null; },
        all() { return { results: sqlite.prepare(sql).all(...values) }; },
      };
      return statement;
    },
    async batch(statements) {
      sqlite.exec("BEGIN IMMEDIATE");
      try {
        const results = statements.map((statement) => statement.run());
        sqlite.exec("COMMIT");
        return results;
      } catch (error) {
        sqlite.exec("ROLLBACK");
        throw error;
      }
    },
    close() { sqlite.close(); },
  };
  return { sqlite, db };
}

test("synthetic report traverses Outbox, Attempt, mock Telegram acceptance, Receipt and atomic D1 evidence", async () => {
  const { sqlite, db } = makeD1();
  try {
    let clock = Date.parse("2026-12-09T08:00:00.000Z");
    let nextId = 0;
    const outbox = new D1SignalOutboxRepository(db, {
      now: () => new Date(clock).toISOString(),
      newId: () => "synthetic-e2e-" + (++nextId),
      leaseMs: 30_000,
      retryDelayMs: 60_000,
      maxAttempts: 2,
    });

    // Stage 1 — report renderer: source values are synthetic and presentation-only.
    const rendered = renderGoldMessage({
      locale: "en",
      messageType: "dailyPublicReport",
      viewModel: { periodLabel: "2026-12-08", closedPositions: "0" },
    });
    const renderedPayload = { text: rendered.text, parseMode: rendered.parseMode };
    const renderedPayloadJson = JSON.stringify(renderedPayload);

    // Stage 2 — reserve the report in the real Outbox repository.
    const reservation = await outbox.reserveSignal({
      sourceSystem: "NEXORA_SYNTHETIC_GOLD_REPORT",
      sourceVersion: "e2e-lab-v1",
      sourceEventId: "synthetic-gold-report-20261208",
      payload: renderedPayload,
    }, ["PUBLIC_EN"]);
    assert.equal(reservation.deliveries.length, 1);
    const idempotencyKey = reservation.deliveries[0].idempotency_key;
    const delivery = await db.prepare(
      "SELECT id,status FROM signal_publication_deliveries WHERE idempotency_key=?"
    ).bind(idempotencyKey).first();
    assert.equal(delivery.status, "RESERVED");
    assert.equal(reservation.payloadSha256, sha256(renderedPayloadJson));

    // Stage 3 — claim creates the immutable Attempt and CLAIMED audit through DB triggers.
    const lease = await outbox.claimDelivery(idempotencyKey);
    assert.ok(lease?.attemptId);
    assert.ok(lease?.invocationId);
    const claimedAttempt = await db.prepare(
      "SELECT outcome,attempt_number,invocation_id,payload_sha256 FROM signal_publication_attempts WHERE id=?"
    ).bind(lease.attemptId).first();
    assert.equal(claimedAttempt.outcome, "IN_FLIGHT");
    assert.equal(claimedAttempt.attempt_number, 1);
    assert.equal(claimedAttempt.invocation_id, lease.invocationId);
    assert.equal(claimedAttempt.payload_sha256, reservation.payloadSha256);

    // Stage 4 — deterministic mock transport. This function has no network access.
    let mockSendCalls = 0;
    const mockTelegramSend = async (payload) => {
      mockSendCalls += 1;
      assert.deepEqual(payload, renderedPayload);
      return {
        httpStatus: 200,
        body: {
          ok: true,
          result: {
            message_id: 78123,
            date: 1796803200,
            chat: { id: -1001234567890, type: "channel" },
          },
        },
      };
    };
    const mockResponse = await mockTelegramSend(renderedPayload);
    assert.equal(mockSendCalls, 1);
    assert.equal(mockResponse.httpStatus, 200);
    assert.equal(mockResponse.body.ok, true);
    const telegramIdentity = {
      deliveryId: delivery.id,
      attemptId: lease.attemptId,
      destinationKey: "PUBLIC_EN",
      payloadSha256: reservation.payloadSha256,
      chatId: mockResponse.body.result.chat.id,
      messageId: mockResponse.body.result.message_id,
      chatType: mockResponse.body.result.chat.type,
      date: mockResponse.body.result.date,
    };
    const responseBody = JSON.stringify(mockResponse.body);
    const responseBodySha256 = sha256(responseBody);
    await outbox.markSent(
      idempotencyKey,
      lease.leaseToken,
      telegramIdentity.messageId,
      String(telegramIdentity.chatId),
      mockResponse.httpStatus,
      responseBodySha256,
    );
    clock += 1_000;
    const acceptedAttempt = await db.prepare(
      "SELECT outcome,telegram_chat_id,telegram_message_id,response_http_status,response_sha256 FROM signal_publication_attempts WHERE id=?"
    ).bind(lease.attemptId).first();
    assert.equal(acceptedAttempt.outcome, "ACCEPTED");
    assert.equal(acceptedAttempt.telegram_chat_id, String(telegramIdentity.chatId));
    assert.equal(acceptedAttempt.telegram_message_id, String(telegramIdentity.messageId));
    assert.equal(acceptedAttempt.response_http_status, 200);
    assert.equal(acceptedAttempt.response_sha256, responseBodySha256);

    // Stage 5 — construct a receipt bound to the exact mock acceptance and response bytes.
    const candidateId = "synthetic-report-candidate-02";
    const candidateContentDigest = h("b");
    const validationDigest = h("d");
    const authorizationId = "synthetic-authorization-02";
    const receiptId = "synthetic-receipt-02";
    const responseReceivedAtUtc = isoUtc(new Date(clock));
    const validation = {
      state: "REVISION_CANDIDATE_VALIDATED_NOT_PUBLISHABLE",
      candidateValidated: true,
      validationDigest,
      candidateId,
      candidateContentDigest,
      priorReportId: "synthetic-report-prior-01",
    };
    const eligibility = {
      state: "ELIGIBLE_FOR_SEPARATE_PUBLICATION_AUTHORIZATION",
      publicationReady: true,
      mayPublish: false,
      candidateId,
      validationDigest,
      publicationEvidenceDigest: h("c"),
    };
    const authorization = {
      state: "PUBLICATION_AUTHORIZED",
      mayPublish: true,
      authorizationId,
      authorizedBy: "synthetic-test-owner",
      authorizedAtUtc: "2026-12-09T08:00:00Z",
      candidateId,
      validationDigest,
      publicationEvidenceDigest: eligibility.publicationEvidenceDigest,
      deliveryId: delivery.id,
      attemptId: lease.attemptId,
      destinationKey: "PUBLIC_EN",
      renderedPayloadSha256: reservation.payloadSha256,
    };
    const messageIdentityKey = String(telegramIdentity.chatId) + ":" + telegramIdentity.messageId;
    const receiptBinding = {
      candidateId,
      candidateContentDigest,
      validationDigest,
      authorizationId,
      deliveryId: delivery.id,
      attemptId: lease.attemptId,
      destinationKey: "PUBLIC_EN",
      renderedPayloadSha256: reservation.payloadSha256,
      telegramChatId: telegramIdentity.chatId,
      telegramMessageId: telegramIdentity.messageId,
      telegramMessageIdentityKey: messageIdentityKey,
      telegramDate: telegramIdentity.date,
      responseBodySha256,
      responseReceivedAtUtc,
    };
    const receipt = {
      state: "TELEGRAM_PUBLICATION_RECEIPT",
      receiptId,
      ...receiptBinding,
      bindingDigest: digestObject(receiptBinding),
    };
    const durabilityAttestation = {
      state: "DURABLY_STORED",
      storageRecordId: "synthetic-storage-record-02",
      commitId: "synthetic-storage-commit-02",
      attestorId: "synthetic-local-d1-test-adapter",
      storedAtUtc: isoUtc(new Date(clock + 1_000)),
      receiptId,
      receiptBindingDigest: receipt.bindingDigest,
      storageEvidenceDigest: h("2"),
    };

    // Stage 6 — persist receipt + supersession through the actual repository boundary.
    sqlite.prepare(
      "INSERT INTO gold_report_revision_records (report_id,report_digest,publication_status,review_status,created_at_utc) VALUES (?,?,?,?,?)"
    ).run("synthetic-report-prior-01", h("a"), "CURRENT_AT_PUBLICATION", "UNDER_REVIEW", "2026-12-01T00:00:00Z");
    sqlite.prepare(
      "INSERT INTO gold_report_revision_records (report_id,report_digest,publication_status,review_status,prior_report_id,prior_report_digest,created_at_utc) VALUES (?,?,?,?,?,?,?)"
    ).run(candidateId, candidateContentDigest, "UNPUBLISHED_CANDIDATE", "NOT_REVIEWED",
      "synthetic-report-prior-01", h("a"), "2026-12-09T08:00:00Z");

    const publicationRepository = new D1GoldReportPublicationRepository(db);
    const committed = await publicationRepository.commitPublicationAndSupersession({
      publicationEvidence: { validation, eligibility, authorization,
        telegramAcceptance: { outcome: "ACCEPTED", identity: telegramIdentity },
        receipt, durabilityAttestation },
      priorReport: {
        reportId: "synthetic-report-prior-01",
        reportDigest: h("a"),
        publicationStatus: "CURRENT_AT_PUBLICATION",
        reviewStatus: "UNDER_REVIEW",
      },
      replacementReport: {
        reportId: candidateId,
        reportDigest: candidateContentDigest,
        priorReportId: "synthetic-report-prior-01",
        priorReportDigest: h("a"),
        publicationStatus: "PUBLISHED",
      },
      eventId: "synthetic-report-supersession-event-02",
      occurredAtUtc: isoUtc(new Date(clock + 2_000)),
    });
    assert.equal(committed.state, "COMMITTED_ATOMICALLY");
    assert.equal(mockSendCalls, 1, "only the explicit mock transport was invoked");
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM gold_report_publication_receipts").get().n, 1);
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM gold_report_supersession_events").get().n, 1);
    assert.equal(sqlite.prepare("SELECT publication_status FROM gold_report_revision_records WHERE report_id='synthetic-report-prior-01'").get().publication_status, "SUPERSEDED");
    assert.equal(sqlite.prepare("SELECT publication_status FROM gold_report_revision_records WHERE report_id=?").get(candidateId).publication_status, "CURRENT_AT_PUBLICATION");
  } finally {
    sqlite.close();
  }
});
