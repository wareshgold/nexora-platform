import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { appendMt5ReportReconciliationEvent } from "../../src/reporting/mt5-report-reconciliation-policy.mjs";
import {
  validateGoldReportPublicationReceipt,
  prepareGoldReportSupersessionEvent,
} from "../../src/reporting/gold-report-publication-receipt.mjs";

const hash = (value) => createHash("sha256").update(value).digest("hex");
const digestObject = (value) => {
  const stable = (item) => Array.isArray(item) ? "[" + item.map(stable).join(",") + "]" :
    item && typeof item === "object" ? "{" + Object.keys(item).sort().map((key) =>
      JSON.stringify(key) + ":" + stable(item[key])).join(",") + "}" : JSON.stringify(item);
  return hash(stable(value));
};
function fixture() {
  const validation = {
    state: "REVISION_CANDIDATE_VALIDATED_NOT_PUBLISHABLE",
    candidateValidated: true, validationDigest: "a".repeat(64),
    candidateId: "report-revision-02", candidateContentDigest: "b".repeat(64),
    priorReportId: "report-prior-01",
  };
  const eligibility = {
    state: "ELIGIBLE_FOR_SEPARATE_PUBLICATION_AUTHORIZATION",
    publicationReady: true, mayPublish: false,
    candidateId: validation.candidateId, validationDigest: validation.validationDigest,
    publicationEvidenceDigest: "c".repeat(64),
  };
  const authorization = {
    state: "PUBLICATION_AUTHORIZED", mayPublish: true,
    authorizationId: "auth-01", authorizedBy: "release-owner",
    authorizedAtUtc: "2026-12-08T12:00:00Z",
    candidateId: validation.candidateId, validationDigest: validation.validationDigest,
    publicationEvidenceDigest: eligibility.publicationEvidenceDigest,
    deliveryId: "delivery-01", attemptId: "attempt-01",
    destinationKey: "PUBLIC_EN", renderedPayloadSha256: "d".repeat(64),
  };
  const telegramAcceptance = {
    outcome: "ACCEPTED",
    identity: {
      deliveryId: authorization.deliveryId, attemptId: authorization.attemptId,
      destinationKey: authorization.destinationKey,
      payloadSha256: authorization.renderedPayloadSha256,
      chatId: -1001234567890, messageId: 501, chatType: "channel", date: 1796731200,
    },
  };
  const receiptBinding = {
    candidateId: validation.candidateId,
    candidateContentDigest: validation.candidateContentDigest,
    validationDigest: validation.validationDigest,
    authorizationId: authorization.authorizationId,
    deliveryId: telegramAcceptance.identity.deliveryId,
    attemptId: telegramAcceptance.identity.attemptId,
    destinationKey: telegramAcceptance.identity.destinationKey,
    renderedPayloadSha256: telegramAcceptance.identity.payloadSha256,
    telegramChatId: telegramAcceptance.identity.chatId,
    telegramMessageId: telegramAcceptance.identity.messageId,
    telegramMessageIdentityKey: "-1001234567890:501",
    telegramDate: telegramAcceptance.identity.date,
    responseBodySha256: "e".repeat(64),
    responseReceivedAtUtc: "2026-12-08T12:01:00Z",
  };
  const receipt = {
    state: "TELEGRAM_PUBLICATION_RECEIPT", receiptId: "receipt-01",
    responseReceivedAtUtc: "2026-12-08T12:01:00Z",
    responseBodySha256: "e".repeat(64),
    ...receiptBinding,
    bindingDigest: digestObject(receiptBinding),
  };
  const durabilityAttestation = {
    state: "DURABLY_STORED", storageRecordId: "record-01",
    commitId: "commit-01", attestorId: "storage-adapter",
    storedAtUtc: "2026-12-08T12:01:01Z",
    receiptId: receipt.receiptId, receiptBindingDigest: receipt.bindingDigest,
    storageEvidenceDigest: "f".repeat(64),
  };
  const priorReport = {
    reportId: validation.priorReportId, reportDigest: "1".repeat(64),
    publicationStatus: "CURRENT_AT_PUBLICATION", reviewStatus: "UNDER_REVIEW",
  };
  const replacementReport = {
    reportId: validation.candidateId, reportDigest: validation.candidateContentDigest,
    priorReportId: priorReport.reportId, priorReportDigest: priorReport.reportDigest,
    publicationStatus: "PUBLISHED",
  };
  return { validation, eligibility, authorization, telegramAcceptance, receipt, durabilityAttestation, priorReport, replacementReport };
}
const confirm = (input = fixture()) => validateGoldReportPublicationReceipt(input);

test("only exact authorized Telegram acceptance plus durable receipt confirms publication", () => {
  const result = confirm();
  assert.equal(result.state, "REPORT_PUBLICATION_CONFIRMED_BY_SUPPLIED_DURABLE_EVIDENCE");
  assert.equal(result.publicationConfirmed, true);
  assert.equal(result.maySupersedePriorReport, false);
  assert.equal(result.telegramMessageIdentityKey, "-1001234567890:501");
});

test("eligibility, authorization, accepted Telegram identity and durable storage are each mandatory", () => {
  const input = fixture();
  input.eligibility.publicationReady = false;
  assert.equal(confirm(input).state, "BLOCKED_CANDIDATE_OR_PUBLICATION_ELIGIBILITY_INVALID");
  const noAuth = fixture();
  noAuth.authorization.mayPublish = false;
  assert.equal(confirm(noAuth).state, "BLOCKED_EXPLICIT_PUBLICATION_AUTHORIZATION_INVALID");
  const notAccepted = fixture();
  notAccepted.telegramAcceptance.outcome = "AMBIGUOUS";
  assert.equal(confirm(notAccepted).state, "BLOCKED_TELEGRAM_ACCEPTANCE_NOT_BOUND_TO_AUTHORIZED_SEND");
  const notDurable = fixture();
  notDurable.durabilityAttestation.state = "PENDING";
  assert.equal(confirm(notDurable).state, "BLOCKED_DURABLE_STORAGE_EVIDENCE_MISSING_OR_UNBOUND");
});

test("wrong payload, delivery, attempt, destination, or Telegram chat identity blocks", () => {
  for (const mutate of [
    (x) => { x.telegramAcceptance.identity.payloadSha256 = "9".repeat(64); },
    (x) => { x.telegramAcceptance.identity.deliveryId = "other"; },
    (x) => { x.telegramAcceptance.identity.attemptId = "other"; },
    (x) => { x.telegramAcceptance.identity.destinationKey = "other"; },
    (x) => { x.telegramAcceptance.identity.chatType = "group"; },
    (x) => { x.telegramAcceptance.identity.messageId = 0; },
  ]) {
    const input = fixture(); mutate(input);
    assert.equal(confirm(input).state, "BLOCKED_TELEGRAM_ACCEPTANCE_NOT_BOUND_TO_AUTHORIZED_SEND");
  }
});

test("response body hash and receive timestamp are cryptographically bound into the receipt", () => {
  const changedHash = fixture(); changedHash.receipt.responseBodySha256 = "9".repeat(64);
  assert.equal(confirm(changedHash).state, "BLOCKED_PUBLICATION_RECEIPT_BINDING_INVALID");
  const changedTime = fixture(); changedTime.receipt.responseReceivedAtUtc = "2026-12-08T12:01:02Z";
  assert.equal(confirm(changedTime).state, "BLOCKED_PUBLICATION_RECEIPT_BINDING_INVALID");
});

test("candidate content and validation digests are explicitly bound to the receipt", () => {
  const changedCandidate = fixture(); changedCandidate.receipt.candidateContentDigest = "9".repeat(64);
  assert.equal(confirm(changedCandidate).state, "BLOCKED_PUBLICATION_RECEIPT_BINDING_INVALID");
  const changedValidation = fixture(); changedValidation.receipt.validationDigest = "9".repeat(64);
  assert.equal(confirm(changedValidation).state, "BLOCKED_PUBLICATION_RECEIPT_BINDING_INVALID");
  const invalidCandidateDigest = fixture(); invalidCandidateDigest.validation.candidateContentDigest = "not-a-sha256";
  assert.equal(confirm(invalidCandidateDigest).state, "BLOCKED_CANDIDATE_OR_PUBLICATION_ELIGIBILITY_INVALID");
});

test("tampered or mismatched receipt and storage evidence cannot confirm publication", () => {
  const input = fixture();
  input.receipt.telegramMessageId = 999;
  assert.equal(confirm(input).state, "BLOCKED_PUBLICATION_RECEIPT_BINDING_INVALID");
  const missing = fixture();
  missing.durabilityAttestation.receiptBindingDigest = "0".repeat(64);
  assert.equal(confirm(missing).state, "BLOCKED_DURABLE_STORAGE_EVIDENCE_MISSING_OR_UNBOUND");
});

test("publication confirmation alone cannot supersede a prior report", () => {
  const input = fixture();
  const confirmation = confirm(input);
  const result = prepareGoldReportSupersessionEvent({
    publicationConfirmation: confirmation,
    priorReport: input.priorReport,
    replacementReport: input.replacementReport,
    eventId: "event-supersede-01",
    occurredAtUtc: "2026-12-08T12:02:00Z",
  });
  assert.equal(result.state, "REPORT_SUPERSESSION_EVENT_PREPARED_NOT_APPENDED");
  assert.equal(result.maySupersedePriorReport, false);
  assert.equal(result.event.type, "REPORT_SUPERSEDED_AFTER_CONFIRMED_PUBLICATION");
});

test("wrong lineage, unpublished replacement, stale report state, or missing confirmation blocks", () => {
  const input = fixture();
  const confirmation = confirm(input);
  assert.equal(prepareGoldReportSupersessionEvent({
    publicationConfirmation: {}, priorReport: input.priorReport,
    replacementReport: input.replacementReport,
    eventId: "event-1", occurredAtUtc: "2026-12-08T12:02:00Z",
  }).state, "BLOCKED_DURABLE_PUBLICATION_CONFIRMATION_REQUIRED");
  const wrongLineage = { ...input.replacementReport, priorReportId: "wrong" };
  assert.equal(prepareGoldReportSupersessionEvent({
    publicationConfirmation: confirmation, priorReport: input.priorReport,
    replacementReport: wrongLineage, eventId: "event-2",
    occurredAtUtc: "2026-12-08T12:02:00Z",
  }).state, "BLOCKED_REPORT_LINEAGE_OR_SUPERSESSION_SCOPE_INVALID");
  const wrongDigest = { ...input.replacementReport, reportDigest: "9".repeat(64) };
  assert.equal(prepareGoldReportSupersessionEvent({
    publicationConfirmation: confirmation, priorReport: input.priorReport,
    replacementReport: wrongDigest, eventId: "event-wrong-digest",
    occurredAtUtc: "2026-12-08T12:02:00Z",
  }).state, "BLOCKED_REPORT_LINEAGE_OR_SUPERSESSION_SCOPE_INVALID");
  const unpublished = { ...input.replacementReport, publicationStatus: "UNPUBLISHED_CANDIDATE" };
  assert.equal(prepareGoldReportSupersessionEvent({
    publicationConfirmation: confirmation, priorReport: input.priorReport,
    replacementReport: unpublished, eventId: "event-3",
    occurredAtUtc: "2026-12-08T12:02:00Z",
  }).state, "BLOCKED_REPORT_LINEAGE_OR_SUPERSESSION_SCOPE_INVALID");
  const stale = { ...input.priorReport, reviewStatus: "CLOSED" };
  assert.equal(prepareGoldReportSupersessionEvent({
    publicationConfirmation: confirmation, priorReport: stale,
    replacementReport: input.replacementReport, eventId: "event-4",
    occurredAtUtc: "2026-12-08T12:02:00Z",
  }).state, "BLOCKED_REPORT_LINEAGE_OR_SUPERSESSION_SCOPE_INVALID");
});

test("prepared event is deterministic and never mutates prior report or publication evidence", () => {
  const input = fixture(), confirmation = confirm(input);
  const args = {
    publicationConfirmation: confirmation, priorReport: input.priorReport,
    replacementReport: input.replacementReport, eventId: "event-5",
    occurredAtUtc: "2026-12-08T12:02:00Z",
  };
  const first = prepareGoldReportSupersessionEvent(args);
  const second = prepareGoldReportSupersessionEvent(args);
  assert.deepEqual(first, second);
  assert.equal(input.priorReport.publicationStatus, "CURRENT_AT_PUBLICATION");
  assert.equal(input.priorReport.reviewStatus, "UNDER_REVIEW");
});

test("supersession event can be appended to immutable hash chain only after confirmed publication", () => {
  const input = fixture();
  const confirmation = confirm(input);
  const prepared = prepareGoldReportSupersessionEvent({
    publicationConfirmation: confirmation,
    priorReport: input.priorReport,
    replacementReport: input.replacementReport,
    eventId: "event-supersede-ledger-01",
    occurredAtUtc: "2026-12-08T12:02:00Z",
  });
  const first = appendMt5ReportReconciliationEvent({ ledger: [], event: prepared.event });
  assert.equal(first.state, "APPENDED_IN_MEMORY");
  assert.equal(first.ledger[0].type, "REPORT_SUPERSEDED_AFTER_CONFIRMED_PUBLICATION");
  assert.equal(first.ledger[0].payload.publicationDigest, confirmation.publicationDigest);
  assert.equal(first.ledger[0].payload.replacementReportDigest, input.replacementReport.reportDigest);
  assert.equal(input.priorReport.publicationStatus, "CURRENT_AT_PUBLICATION");
  assert.equal(input.priorReport.reviewStatus, "UNDER_REVIEW");
  const duplicate = appendMt5ReportReconciliationEvent({ ledger: first.ledger, event: prepared.event });
  assert.equal(duplicate.state, "BLOCKED_DUPLICATE_EVENT_ID");
});
