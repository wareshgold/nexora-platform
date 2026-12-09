import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { D1GoldReportPublicationRepository } from "../../src/reporting/d1-gold-report-publication-repository.mjs";

const migration = readFileSync(new URL("../../db/migrations/0009_gold_report_publication_atomicity.sql", import.meta.url), "utf8");
const h = (char) => char.repeat(64);
const digestObject = (value) => {
  const stable = (item) => Array.isArray(item) ? "[" + item.map(stable).join(",") + "]" : item && typeof item === "object" ? "{" + Object.keys(item).sort().map((key) => JSON.stringify(key) + ":" + stable(item[key])).join(",") + "}" : JSON.stringify(item);
  return createHash("sha256").update(stable(value), "utf8").digest("hex");
};

function database() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(migration);
  const wrap = (sql, values = []) => ({
    run() { const result = sqlite.prepare(sql).run(...values); return { meta: { changes: Number(result.changes) } }; },
    first() { return sqlite.prepare(sql).get(...values) ?? null; },
    all() { return { results: sqlite.prepare(sql).all(...values) }; },
  });
  const d1 = {
    prepare(sql) {
      return { bind(...values) { return wrap(sql, values); } };
    },
    async batch(statements) {
      sqlite.exec("BEGIN IMMEDIATE");
      try {
        const results = statements.map((statement) => {
          const result = statement.run();
          return result;
        });
        sqlite.exec("COMMIT");
        return results;
      } catch (error) {
        sqlite.exec("ROLLBACK");
        throw error;
      }
    },
  };
  return { sqlite, d1 };
}

function makePublicationEvidence({
  candidateId = "candidate-02", candidateDigest = h("b"), receiptId = "receipt-02",
  authorizationId = "auth-02", deliveryId = "delivery-02", attemptId = "attempt-02",
  messageId = 88, responseBodySha256 = h("f"),
} = {}) {
  const validation = { state: "REVISION_CANDIDATE_VALIDATED_NOT_PUBLISHABLE", candidateValidated: true, validationDigest: h("d"), candidateId, candidateContentDigest: candidateDigest, priorReportId: "prior-01" };
  const eligibility = { state: "ELIGIBLE_FOR_SEPARATE_PUBLICATION_AUTHORIZATION", publicationReady: true, mayPublish: false, candidateId, validationDigest: validation.validationDigest, publicationEvidenceDigest: h("c") };
  const authorization = { state: "PUBLICATION_AUTHORIZED", mayPublish: true, authorizationId, authorizedBy: "release-owner", authorizedAtUtc: "2026-12-08T12:00:00Z", candidateId, validationDigest: validation.validationDigest, publicationEvidenceDigest: eligibility.publicationEvidenceDigest, deliveryId, attemptId, destinationKey: "PUBLIC_EN", renderedPayloadSha256: h("e") };
  const telegramAcceptance = { outcome: "ACCEPTED", identity: { deliveryId, attemptId, destinationKey: authorization.destinationKey, payloadSha256: authorization.renderedPayloadSha256, chatId: -1001234567890, messageId, chatType: "channel", date: 1796731200 } };
  const responseReceivedAtUtc = "2026-12-08T12:00:00Z";
  const receiptBinding = { candidateId, candidateContentDigest: candidateDigest, validationDigest: validation.validationDigest, authorizationId, deliveryId, attemptId, destinationKey: authorization.destinationKey, renderedPayloadSha256: authorization.renderedPayloadSha256, telegramChatId: telegramAcceptance.identity.chatId, telegramMessageId: messageId, telegramMessageIdentityKey: "-1001234567890:" + messageId, telegramDate: telegramAcceptance.identity.date, responseBodySha256, responseReceivedAtUtc };
  const receipt = { state: "TELEGRAM_PUBLICATION_RECEIPT", receiptId, ...receiptBinding, bindingDigest: digestObject(receiptBinding) };
  const durabilityAttestation = { state: "DURABLY_STORED", storageRecordId: "storage-02", commitId: "commit-02", attestorId: "synthetic-storage-adapter", storedAtUtc: "2026-12-08T12:00:01Z", receiptId, receiptBindingDigest: receipt.bindingDigest, storageEvidenceDigest: h("2") };
  return { validation, eligibility, authorization, telegramAcceptance, receipt, durabilityAttestation };
}

function fixture() {
  const { sqlite, d1 } = database();
  sqlite.prepare("INSERT INTO gold_report_revision_records (report_id,report_digest,publication_status,review_status,created_at_utc) VALUES (?,?,?,?,?)").run("prior-01",h("a"),"CURRENT_AT_PUBLICATION","UNDER_REVIEW","2026-12-01T00:00:00Z");
  sqlite.prepare("INSERT INTO gold_report_revision_records (report_id,report_digest,publication_status,review_status,prior_report_id,prior_report_digest,created_at_utc) VALUES (?,?,?,?,?,?,?)").run("candidate-02",h("b"),"UNPUBLISHED_CANDIDATE","NOT_REVIEWED","prior-01",h("a"),"2026-12-08T00:00:00Z");
  const input = { publicationEvidence: makePublicationEvidence(), priorReport: { reportId: "prior-01", reportDigest: h("a"), publicationStatus: "CURRENT_AT_PUBLICATION", reviewStatus: "UNDER_REVIEW" }, replacementReport: { reportId: "candidate-02", reportDigest: h("b"), priorReportId: "prior-01", priorReportDigest: h("a"), publicationStatus: "PUBLISHED" }, eventId: "supersede-02", occurredAtUtc: "2026-12-08T12:01:00Z" };
  return { sqlite, d1, input, repo: new D1GoldReportPublicationRepository(d1) };
}

test("migration creates receipt/event ledgers, guarded report projection and append-only triggers", () => {
  const { sqlite } = fixture();
  const names = sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((x) => x.name);
  assert.ok(names.includes("gold_report_publication_receipts"));
  assert.ok(names.includes("gold_report_supersession_events"));
  assert.ok(names.includes("gold_report_revision_records"));
});

test("receipt, supersession event and both status transitions commit atomically", async () => {
  const { sqlite, repo, input } = fixture();
  const result = await repo.commitPublicationAndSupersession(input);
  assert.equal(result.state, "COMMITTED_ATOMICALLY");
  assert.equal(result.sequence, 1);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM gold_report_publication_receipts").get().n, 1);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM gold_report_supersession_events").get().n, 1);
  assert.equal(sqlite.prepare("SELECT publication_status FROM gold_report_revision_records WHERE report_id='prior-01'").get().publication_status, "SUPERSEDED");
  assert.equal(sqlite.prepare("SELECT publication_status FROM gold_report_revision_records WHERE report_id='candidate-02'").get().publication_status, "CURRENT_AT_PUBLICATION");
});

test("exact replay is idempotent and does not append a second event", async () => {
  const { sqlite, repo, input } = fixture();
  const first = await repo.commitPublicationAndSupersession(input);
  const replay = await repo.commitPublicationAndSupersession(input);
  assert.equal(first.eventDigest, replay.eventDigest);
  assert.equal(replay.state, "ALREADY_COMMITTED_IDEMPOTENT_REPLAY");
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM gold_report_supersession_events").get().n, 1);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM gold_report_publication_receipts").get().n, 1);
});

test("event ID reuse for a different receipt is rejected", async () => {
  const { repo, input } = fixture();
  await repo.commitPublicationAndSupersession(input);
  const changed = { ...input, publicationEvidence: { ...input.publicationEvidence, receipt: { ...input.publicationEvidence.receipt, receiptId: "receipt-other" }, durabilityAttestation: { ...input.publicationEvidence.durabilityAttestation, receiptId: "receipt-other" } } };
  await assert.rejects(() => repo.commitPublicationAndSupersession(changed), /event_id_reused_with_different_publication/);
});

test("same event and receipt IDs with altered receipt evidence are not treated as an idempotent replay", async () => {
  const { repo, input } = fixture();
  await repo.commitPublicationAndSupersession(input);
  const tampered = { ...input, publicationEvidence: { ...input.publicationEvidence, receipt: { ...input.publicationEvidence.receipt, responseBodySha256: h("9") } } };
  await assert.rejects(() => repo.commitPublicationAndSupersession(tampered), /publication_receipt_validation_failed:BLOCKED_PUBLICATION_RECEIPT_BINDING_INVALID/);
});

test("stale report state or lineage causes full rollback including receipt insert", async () => {
  const { sqlite, repo, input } = fixture();
  sqlite.prepare("UPDATE gold_report_revision_records SET review_status='CLEAR' WHERE report_id='prior-01'").run();
  await assert.rejects(() => repo.commitPublicationAndSupersession(input), /gold_report_revision_lineage_or_state_mismatch/);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM gold_report_publication_receipts").get().n, 0);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM gold_report_supersession_events").get().n, 0);
  assert.equal(sqlite.prepare("SELECT publication_status FROM gold_report_revision_records WHERE report_id='prior-01'").get().publication_status, "CURRENT_AT_PUBLICATION");
});

test("competing revisions against one prior report serialize to one winner", async () => {
  const { sqlite, repo, input } = fixture();
  sqlite.prepare("INSERT INTO gold_report_revision_records (report_id,report_digest,publication_status,review_status,prior_report_id,prior_report_digest,created_at_utc) VALUES (?,?,?,?,?,?,?)").run("candidate-03",h("3"),"UNPUBLISHED_CANDIDATE","NOT_REVIEWED","prior-01",h("a"),"2026-12-08T00:02:00Z");
  const competing = {
    ...input,
    publicationEvidence: makePublicationEvidence({ candidateId: "candidate-03", candidateDigest: h("3"), receiptId: "receipt-03", authorizationId: "auth-03", deliveryId: "delivery-03", attemptId: "attempt-03", messageId: 89, responseBodySha256: h("5") }),
    replacementReport: { reportId: "candidate-03", reportDigest: h("3"), priorReportId: "prior-01", priorReportDigest: h("a"), publicationStatus: "PUBLISHED" },
    eventId: "supersede-03",
  };
  const outcomes = await Promise.allSettled([
    repo.commitPublicationAndSupersession(input),
    repo.commitPublicationAndSupersession(competing),
  ]);
  assert.equal(outcomes.filter((x) => x.status === "fulfilled").length, 1);
  assert.equal(outcomes.filter((x) => x.status === "rejected").length, 1);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM gold_report_supersession_events").get().n, 1);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM gold_report_publication_receipts").get().n, 1);
  assert.equal(sqlite.prepare("SELECT publication_status FROM gold_report_revision_records WHERE report_id='prior-01'").get().publication_status, "SUPERSEDED");
  const candidates = sqlite.prepare("SELECT publication_status FROM gold_report_revision_records WHERE report_id IN ('candidate-02','candidate-03') ORDER BY report_id").all();
  assert.equal(candidates.filter((x) => x.publication_status === "CURRENT_AT_PUBLICATION").length, 1);
  assert.equal(candidates.filter((x) => x.publication_status === "UNPUBLISHED_CANDIDATE").length, 1);
});

test("crash before transaction leaves no partial state and retry commits normally", async () => {
  const { sqlite, d1, input } = fixture();
  let failBeforeBatch = true;
  const faultDb = {
    prepare: d1.prepare.bind(d1),
    async batch(statements) {
      if (failBeforeBatch) {
        failBeforeBatch = false;
        throw new Error("simulated_process_crash_before_batch");
      }
      return d1.batch(statements);
    },
  };
  const faultRepo = new D1GoldReportPublicationRepository(faultDb);
  await assert.rejects(() => faultRepo.commitPublicationAndSupersession(input), /simulated_process_crash_before_batch/);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM gold_report_publication_receipts").get().n, 0);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM gold_report_supersession_events").get().n, 0);
  assert.equal(sqlite.prepare("SELECT publication_status FROM gold_report_revision_records WHERE report_id='prior-01'").get().publication_status, "CURRENT_AT_PUBLICATION");
  const recovered = await faultRepo.commitPublicationAndSupersession(input);
  assert.equal(recovered.state, "COMMITTED_ATOMICALLY");
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM gold_report_publication_receipts").get().n, 1);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM gold_report_supersession_events").get().n, 1);
});

test("crash after receipt insert but before event insert rolls back the entire batch", async () => {
  const { sqlite, d1, input } = fixture();
  let inject = true;
  const faultDb = {
    prepare: d1.prepare.bind(d1),
    async batch(statements) {
      if (!inject) return d1.batch(statements);
      inject = false;
      sqlite.exec("BEGIN IMMEDIATE");
      try {
        statements[0].run();
        throw new Error("simulated_process_crash_between_batch_statements");
      } catch (error) {
        sqlite.exec("ROLLBACK");
        throw error;
      }
    },
  };
  const faultRepo = new D1GoldReportPublicationRepository(faultDb);
  await assert.rejects(() => faultRepo.commitPublicationAndSupersession(input), /simulated_process_crash_between_batch_statements/);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM gold_report_publication_receipts").get().n, 0);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM gold_report_supersession_events").get().n, 0);
  assert.equal(sqlite.prepare("SELECT publication_status FROM gold_report_revision_records WHERE report_id='prior-01'").get().publication_status, "CURRENT_AT_PUBLICATION");
  const recovered = await faultRepo.commitPublicationAndSupersession(input);
  assert.equal(recovered.state, "COMMITTED_ATOMICALLY");
});

test("crash after database commit but before response is recovered as exact idempotent replay", async () => {
  const { sqlite, d1, input } = fixture();
  let loseFirstResponse = true;
  const faultDb = {
    prepare: d1.prepare.bind(d1),
    async batch(statements) {
      const result = await d1.batch(statements);
      if (loseFirstResponse) {
        loseFirstResponse = false;
        throw new Error("simulated_process_crash_after_commit_before_ack");
      }
      return result;
    },
  };
  const faultRepo = new D1GoldReportPublicationRepository(faultDb);
  const recoveredInsideCall = await faultRepo.commitPublicationAndSupersession(input);
  assert.equal(recoveredInsideCall.state, "ALREADY_COMMITTED_IDEMPOTENT_REPLAY");
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM gold_report_publication_receipts").get().n, 1);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM gold_report_supersession_events").get().n, 1);
  assert.equal(sqlite.prepare("SELECT publication_status FROM gold_report_revision_records WHERE report_id='prior-01'").get().publication_status, "SUPERSEDED");
  const recovered = await faultRepo.commitPublicationAndSupersession(input);
  assert.equal(recovered.state, "ALREADY_COMMITTED_IDEMPOTENT_REPLAY");
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM gold_report_publication_receipts").get().n, 1);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM gold_report_supersession_events").get().n, 1);
});

test("unique Telegram identity and append-only receipt/event constraints reject tampering", async () => {
  const { sqlite, repo, input } = fixture();
  await repo.commitPublicationAndSupersession(input);
  assert.throws(() => sqlite.prepare("UPDATE gold_report_publication_receipts SET response_body_sha256=?").run(h("9")), /gold_report_publication_receipts_immutable/);
  assert.throws(() => sqlite.prepare("DELETE FROM gold_report_supersession_events").run(), /gold_report_supersession_events_append_only/);
  assert.throws(() => sqlite.prepare("DELETE FROM gold_report_publication_receipts").run(), /gold_report_publication_receipts_immutable/);
});

test("repository refuses caller-supplied confirmation without validator evidence", async () => {
  const { repo, input } = fixture();
  const forged = { ...input, publicationConfirmation: { state: "REPORT_PUBLICATION_CONFIRMED_BY_SUPPLIED_DURABLE_EVIDENCE", publicationConfirmed: true, maySupersedePriorReport: false, candidateId: "candidate-02", candidateContentDigest: h("b"), priorReportId: "prior-01", publicationDigest: h("c") } };
  delete forged.publicationEvidence;
  await assert.rejects(() => repo.commitPublicationAndSupersession(forged), /publication_receipt_validation_failed:BLOCKED_PUBLICATION_RECEIPT_INPUT_INVALID/);
});

test("repository revalidates Telegram identity and receipt binding before any write", async () => {
  const { sqlite, repo, input } = fixture();
  const changed = { ...input, publicationEvidence: { ...input.publicationEvidence, telegramAcceptance: { ...input.publicationEvidence.telegramAcceptance, identity: { ...input.publicationEvidence.telegramAcceptance.identity, messageId: 999 } } } };
  await assert.rejects(() => repo.commitPublicationAndSupersession(changed), /publication_receipt_validation_failed:BLOCKED_PUBLICATION_RECEIPT_BINDING_INVALID/);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM gold_report_publication_receipts").get().n, 0);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM gold_report_supersession_events").get().n, 0);
});

test("repository rejects a receipt whose candidate content digest differs from validation", async () => {
  const { sqlite, repo, input } = fixture();
  const changed = { ...input, publicationEvidence: { ...input.publicationEvidence, receipt: { ...input.publicationEvidence.receipt, candidateContentDigest: h("9") } } };
  await assert.rejects(() => repo.commitPublicationAndSupersession(changed), /publication_receipt_validation_failed:BLOCKED_PUBLICATION_RECEIPT_BINDING_INVALID/);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM gold_report_publication_receipts").get().n, 0);
});

test("repository rejects changed response hash when receipt binding digest is not recomputed", async () => {
  const { sqlite, repo, input } = fixture();
  const changed = { ...input, publicationEvidence: { ...input.publicationEvidence, receipt: { ...input.publicationEvidence.receipt, responseBodySha256: h("9") } } };
  await assert.rejects(() => repo.commitPublicationAndSupersession(changed), /publication_receipt_validation_failed:BLOCKED_PUBLICATION_RECEIPT_BINDING_INVALID/);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM gold_report_publication_receipts").get().n, 0);
});

test("repository rejects changed payload authorization or unbound durability attestation", async () => {
  const { repo, input } = fixture();
  const payloadMismatch = { ...input, publicationEvidence: { ...input.publicationEvidence, authorization: { ...input.publicationEvidence.authorization, renderedPayloadSha256: h("9") } } };
  await assert.rejects(() => repo.commitPublicationAndSupersession(payloadMismatch), /publication_receipt_validation_failed:BLOCKED_TELEGRAM_ACCEPTANCE_NOT_BOUND_TO_AUTHORIZED_SEND/);
  const storageMismatch = { ...input, publicationEvidence: { ...input.publicationEvidence, durabilityAttestation: { ...input.publicationEvidence.durabilityAttestation, receiptBindingDigest: h("9") } } };
  await assert.rejects(() => repo.commitPublicationAndSupersession(storageMismatch), /publication_receipt_validation_failed:BLOCKED_DURABLE_STORAGE_EVIDENCE_MISSING_OR_UNBOUND/);
});

test("direct report status mutation cannot bypass supersession event", () => {
  const { sqlite } = fixture();
  assert.throws(
    () => sqlite.prepare("UPDATE gold_report_revision_records SET publication_status='SUPERSEDED' WHERE report_id='prior-01'").run(),
    /gold_report_status_requires_supersession_event/,
  );
});
