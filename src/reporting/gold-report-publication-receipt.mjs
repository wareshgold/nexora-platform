import { createHash } from "node:crypto";
import { telegramMessageIdentityKey } from "../signals/telegram-send-response-evidence.mjs";

const SHA256 = /^[a-f0-9]{64}$/;
function isRecord(value) { return value !== null && typeof value === "object" && !Array.isArray(value); }
function text(value) { return typeof value === "string" && value.length > 0 && value.trim() === value; }
function sha(value) { return typeof value === "string" && SHA256.test(value); }
function utc(value) {
  if (!text(value) || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value)) return false;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString().replace(/\.000Z$/, "Z") === value;
}
function stable(value) {
  if (Array.isArray(value)) return "[" + value.map(stable).join(",") + "]";
  if (isRecord(value)) return "{" + Object.keys(value).sort().map((key) => JSON.stringify(key) + ":" + stable(value[key])).join(",") + "}";
  return JSON.stringify(value);
}
function digest(value) { return createHash("sha256").update(stable(value), "utf8").digest("hex"); }
function blocked(state) {
  return { state, publicationConfirmed: false, maySupersedePriorReport: false, blockers: [state] };
}

/**
 * Evidence validator only. It never sends, persists, publishes, or changes report status.
 * The durable-store attestation must be supplied by the separately governed
 * persistence adapter and bind to the exact normalized Telegram receipt.
 */
export function validateGoldReportPublicationReceipt(input = {}) {
  const { validation, eligibility, authorization, telegramAcceptance, receipt, durabilityAttestation } = input;
  if (![validation, eligibility, authorization, telegramAcceptance, receipt, durabilityAttestation].every(isRecord)) {
    return blocked("BLOCKED_PUBLICATION_RECEIPT_INPUT_INVALID");
  }
  if (validation.state !== "REVISION_CANDIDATE_VALIDATED_NOT_PUBLISHABLE" ||
      validation.candidateValidated !== true ||
      !text(validation.candidateId) ||
      !sha(validation.candidateContentDigest) ||
      !text(validation.priorReportId) ||
      !sha(validation.validationDigest) ||
      eligibility.state !== "ELIGIBLE_FOR_SEPARATE_PUBLICATION_AUTHORIZATION" ||
      eligibility.publicationReady !== true ||
      eligibility.mayPublish !== false ||
      eligibility.candidateId !== validation.candidateId ||
      eligibility.validationDigest !== validation.validationDigest ||
      !sha(eligibility.publicationEvidenceDigest)) {
    return blocked("BLOCKED_CANDIDATE_OR_PUBLICATION_ELIGIBILITY_INVALID");
  }
  if (authorization.state !== "PUBLICATION_AUTHORIZED" ||
      authorization.mayPublish !== true ||
      authorization.candidateId !== validation.candidateId ||
      authorization.validationDigest !== validation.validationDigest ||
      authorization.publicationEvidenceDigest !== eligibility.publicationEvidenceDigest ||
      !text(authorization.authorizationId) ||
      !text(authorization.authorizedBy) ||
      !utc(authorization.authorizedAtUtc) ||
      !text(authorization.destinationKey) ||
      !text(authorization.deliveryId) ||
      !text(authorization.attemptId) ||
      !sha(authorization.renderedPayloadSha256)) {
    return blocked("BLOCKED_EXPLICIT_PUBLICATION_AUTHORIZATION_INVALID");
  }
  const identity = telegramAcceptance.identity;
  if (telegramAcceptance.outcome !== "ACCEPTED" ||
      !isRecord(identity) ||
      identity.deliveryId !== authorization.deliveryId ||
      identity.attemptId !== authorization.attemptId ||
      identity.destinationKey !== authorization.destinationKey ||
      identity.payloadSha256 !== authorization.renderedPayloadSha256 ||
      !Number.isSafeInteger(identity.chatId) ||
      !Number.isSafeInteger(identity.messageId) || identity.messageId <= 0 ||
      identity.chatType !== "channel" ||
      !Number.isSafeInteger(identity.date) || identity.date <= 0) {
    return blocked("BLOCKED_TELEGRAM_ACCEPTANCE_NOT_BOUND_TO_AUTHORIZED_SEND");
  }
  const messageKey = telegramMessageIdentityKey(identity.chatId, identity.messageId);
  const receiptBinding = {
    candidateId: validation.candidateId,
    candidateContentDigest: validation.candidateContentDigest,
    validationDigest: validation.validationDigest,
    authorizationId: authorization.authorizationId,
    deliveryId: identity.deliveryId,
    attemptId: identity.attemptId,
    destinationKey: identity.destinationKey,
    renderedPayloadSha256: identity.payloadSha256,
    telegramChatId: identity.chatId,
    telegramMessageId: identity.messageId,
    telegramMessageIdentityKey: messageKey,
    telegramDate: identity.date,
    responseBodySha256: receipt.responseBodySha256,
    responseReceivedAtUtc: receipt.responseReceivedAtUtc,
  };
  if (receipt.state !== "TELEGRAM_PUBLICATION_RECEIPT" ||
      !text(receipt.receiptId) ||
      !utc(receipt.responseReceivedAtUtc) ||
      !sha(receipt.responseBodySha256) ||
      receipt.candidateId !== validation.candidateId ||
      receipt.candidateContentDigest !== validation.candidateContentDigest ||
      receipt.validationDigest !== validation.validationDigest ||
      receipt.authorizationId !== authorization.authorizationId ||
      receipt.deliveryId !== identity.deliveryId ||
      receipt.attemptId !== identity.attemptId ||
      receipt.destinationKey !== identity.destinationKey ||
      receipt.renderedPayloadSha256 !== identity.payloadSha256 ||
      receipt.telegramChatId !== identity.chatId ||
      receipt.telegramMessageId !== identity.messageId ||
      receipt.telegramMessageIdentityKey !== messageKey ||
      receipt.telegramDate !== identity.date ||
      receipt.bindingDigest !== digest(receiptBinding)) {
    return blocked("BLOCKED_PUBLICATION_RECEIPT_BINDING_INVALID");
  }
  if (durabilityAttestation.state !== "DURABLY_STORED" ||
      !text(durabilityAttestation.storageRecordId) ||
      !text(durabilityAttestation.commitId) ||
      !text(durabilityAttestation.attestorId) ||
      !utc(durabilityAttestation.storedAtUtc) ||
      durabilityAttestation.receiptId !== receipt.receiptId ||
      durabilityAttestation.receiptBindingDigest !== receipt.bindingDigest ||
      !sha(durabilityAttestation.storageEvidenceDigest)) {
    return blocked("BLOCKED_DURABLE_STORAGE_EVIDENCE_MISSING_OR_UNBOUND");
  }
  const publicationDigest = digest({
    receiptBinding,
    receiptId: receipt.receiptId,
    responseBodySha256: receipt.responseBodySha256,
    responseReceivedAtUtc: receipt.responseReceivedAtUtc,
    storageRecordId: durabilityAttestation.storageRecordId,
    commitId: durabilityAttestation.commitId,
    storageEvidenceDigest: durabilityAttestation.storageEvidenceDigest,
    storedAtUtc: durabilityAttestation.storedAtUtc,
  });
  return {
    state: "REPORT_PUBLICATION_CONFIRMED_BY_SUPPLIED_DURABLE_EVIDENCE",
    publicationConfirmed: true,
    maySupersedePriorReport: false,
    candidateId: validation.candidateId,
    candidateContentDigest: validation.candidateContentDigest,
    priorReportId: validation.priorReportId,
    telegramMessageIdentityKey: messageKey,
    publicationDigest,
    storageRecordId: durabilityAttestation.storageRecordId,
    blockers: ["PRIOR_REPORT_SUPERSESSION_REQUIRES_SEPARATE_APPEND_ONLY_EVENT"],
  };
}

/**
 * Prepare (do not append or persist) a supersession event after publication
 * evidence has been validated. The caller must append it to the immutable
 * report event ledger using a separately governed transaction.
 */
export function prepareGoldReportSupersessionEvent({ publicationConfirmation, priorReport, replacementReport, eventId, occurredAtUtc } = {}) {
  if (!isRecord(publicationConfirmation) ||
      publicationConfirmation.state !== "REPORT_PUBLICATION_CONFIRMED_BY_SUPPLIED_DURABLE_EVIDENCE" ||
      publicationConfirmation.publicationConfirmed !== true ||
      publicationConfirmation.maySupersedePriorReport !== false ||
      !sha(publicationConfirmation.publicationDigest)) {
    return blocked("BLOCKED_DURABLE_PUBLICATION_CONFIRMATION_REQUIRED");
  }
  if (!isRecord(priorReport) || !isRecord(replacementReport) ||
      !text(priorReport.reportId) || !sha(priorReport.reportDigest) ||
      priorReport.publicationStatus !== "CURRENT_AT_PUBLICATION" ||
      priorReport.reviewStatus !== "UNDER_REVIEW" ||
      replacementReport.reportId !== publicationConfirmation.candidateId ||
      replacementReport.reportDigest !== publicationConfirmation.candidateContentDigest ||
      replacementReport.priorReportId !== priorReport.reportId ||
      replacementReport.priorReportDigest !== priorReport.reportDigest ||
      replacementReport.publicationStatus !== "PUBLISHED" ||
      !sha(replacementReport.reportDigest) ||
      !text(eventId) || !utc(occurredAtUtc)) {
    return blocked("BLOCKED_REPORT_LINEAGE_OR_SUPERSESSION_SCOPE_INVALID");
  }
  const payload = {
    priorReportId: priorReport.reportId,
    priorReportDigest: priorReport.reportDigest,
    replacementReportId: replacementReport.reportId,
    replacementReportDigest: replacementReport.reportDigest,
    publicationDigest: publicationConfirmation.publicationDigest,
    telegramMessageIdentityKey: publicationConfirmation.telegramMessageIdentityKey,
    storageRecordId: publicationConfirmation.storageRecordId,
  };
  return {
    state: "REPORT_SUPERSESSION_EVENT_PREPARED_NOT_APPENDED",
    event: {
      eventId,
      type: "REPORT_SUPERSEDED_AFTER_CONFIRMED_PUBLICATION",
      occurredAtUtc,
      payload,
    },
    priorReportStatusAfterAppend: "SUPERSEDED",
    replacementReportStatusAfterAppend: "CURRENT_AT_PUBLICATION",
    mayPublish: false,
    maySupersedePriorReport: false,
    blockers: ["EVENT_MUST_BE_APPENDED_TO_DURABLE_APPEND_ONLY_LEDGER"],
  };
}
