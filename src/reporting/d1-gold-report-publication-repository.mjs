import { appendMt5ReportReconciliationEvent } from "./mt5-report-reconciliation-policy.mjs";
import { validateGoldReportPublicationReceipt } from "./gold-report-publication-receipt.mjs";

const SHA256 = /^[a-f0-9]{64}$/;
function required(value, name) {
  if (typeof value !== "string" || !value || value.trim() !== value) throw new TypeError("invalid_" + name);
  return value;
}
function sha(value, name) {
  if (typeof value !== "string" || !SHA256.test(value)) throw new TypeError("invalid_" + name);
  return value;
}
function utc(value, name) {
  required(value, name);
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value) || !Number.isFinite(Date.parse(value))) {
    throw new TypeError("invalid_" + name);
  }
  return value;
}
function serialize(value) {
  if (Array.isArray(value)) return "[" + value.map(serialize).join(",") + "]";
  if (value && typeof value === "object") return "{" + Object.keys(value).sort().map((k) => JSON.stringify(k) + ":" + serialize(value[k])).join(",") + "}";
  return JSON.stringify(value);
}
function publicationDigest(input) {
  return sha(input.publicationDigest, "publication_digest");
}
function sameReceipt(row, expected) {
  return Boolean(row) && Object.entries(expected).every(([key, value]) => String(row[key]) === String(value));
}

/**
 * Atomic D1 transaction: persist the exact receipt only after this repository
 * independently validates the complete evidence bundle, append the supersession
 * event, and transition both report projections in one db.batch(). Database
 * triggers validate lineage and the current hash-chain head. No Telegram send,
 * source collection, report calculation, or remote environment selection.
 */
export class D1GoldReportPublicationRepository {
  constructor(db) {
    if (!db || typeof db.prepare !== "function" || typeof db.batch !== "function") {
      throw new TypeError("D1_binding_with_prepare_and_batch_required");
    }
    this.db = db;
  }

  async commitPublicationAndSupersession({ publicationEvidence, priorReport, replacementReport, eventId, occurredAtUtc } = {}) {
    const publicationConfirmation = validateGoldReportPublicationReceipt(publicationEvidence);
    if (publicationConfirmation.state !== "REPORT_PUBLICATION_CONFIRMED_BY_SUPPLIED_DURABLE_EVIDENCE" ||
        publicationConfirmation.publicationConfirmed !== true ||
        publicationConfirmation.maySupersedePriorReport !== false) {
      throw new Error("publication_receipt_validation_failed:" + publicationConfirmation.state);
    }
    const receipt = publicationEvidence.receipt;
    const durabilityAttestation = publicationEvidence.durabilityAttestation;
    required(receipt?.receiptId, "receipt_id");
    required(publicationConfirmation.candidateId, "candidate_id");
    sha(publicationConfirmation.candidateContentDigest, "candidate_content_digest");
    sha(publicationDigest(publicationConfirmation), "publication_digest");
    required(eventId, "event_id");
    utc(occurredAtUtc, "occurred_at_utc");
    if (priorReport?.reportId !== publicationConfirmation.priorReportId ||
        replacementReport?.reportId !== publicationConfirmation.candidateId ||
        replacementReport?.reportDigest !== publicationConfirmation.candidateContentDigest ||
        replacementReport?.priorReportId !== priorReport?.reportId ||
        replacementReport?.priorReportDigest !== priorReport?.reportDigest ||
        replacementReport?.publicationStatus !== "PUBLISHED" ||
        priorReport?.publicationStatus !== "CURRENT_AT_PUBLICATION" ||
        priorReport?.reviewStatus !== "UNDER_REVIEW") {
      throw new Error("report_lineage_mismatch");
    }

    const receiptRow = {
      receipt_id: required(receipt.receiptId, "receipt_id"),
      candidate_id: required(publicationConfirmation.candidateId, "candidate_id"),
      candidate_content_digest: sha(publicationConfirmation.candidateContentDigest, "candidate_content_digest"),
      validation_digest: sha(publicationEvidence.validation.validationDigest, "validation_digest"),
      authorization_id: required(publicationEvidence.authorization.authorizationId, "authorization_id"),
      delivery_id: required(receipt.deliveryId, "delivery_id"),
      attempt_id: required(receipt.attemptId, "attempt_id"),
      destination_key: required(receipt.destinationKey, "destination_key"),
      rendered_payload_sha256: sha(receipt.renderedPayloadSha256, "rendered_payload_sha256"),
      telegram_chat_id: String(receipt.telegramChatId),
      telegram_message_id: receipt.telegramMessageId,
      telegram_date: receipt.telegramDate,
      response_body_sha256: sha(receipt.responseBodySha256, "response_body_sha256"),
      response_received_at_utc: utc(receipt.responseReceivedAtUtc, "response_received_at_utc"),
      receipt_binding_digest: sha(receipt.bindingDigest, "receipt_binding_digest"),
      storage_record_id: required(durabilityAttestation.storageRecordId, "storage_record_id"),
      storage_commit_id: required(durabilityAttestation.commitId, "storage_commit_id"),
      storage_evidence_digest: sha(durabilityAttestation.storageEvidenceDigest, "storage_evidence_digest"),
      stored_at_utc: utc(durabilityAttestation.storedAtUtc, "stored_at_utc"),
      publication_digest: publicationDigest(publicationConfirmation),
    };
    if (!Number.isSafeInteger(receiptRow.telegram_message_id) || receiptRow.telegram_message_id <= 0 ||
        !Number.isSafeInteger(receiptRow.telegram_date) || receiptRow.telegram_date <= 0) {
      throw new TypeError("invalid_telegram_message_identity");
    }

    const existing = await this.db.prepare(
      "SELECT sequence,event_id,event_digest,receipt_id,publication_digest FROM gold_report_supersession_events WHERE event_id=?"
    ).bind(eventId).first();
    if (existing) {
      const priorReceipt = await this.db.prepare(
        "SELECT * FROM gold_report_publication_receipts WHERE receipt_id=?"
      ).bind(receiptRow.receipt_id).first();
      if (existing.receipt_id === receiptRow.receipt_id &&
          existing.publication_digest === receiptRow.publication_digest &&
          priorReceipt?.candidate_id === receiptRow.candidate_id &&
          priorReceipt?.publication_digest === receiptRow.publication_digest && sameReceipt(priorReceipt, receiptRow)) {
        return { state: "ALREADY_COMMITTED_IDEMPOTENT_REPLAY", sequence: existing.sequence, eventDigest: existing.event_digest };
      }
      throw new Error("event_id_reused_with_different_publication");
    }

    const chainRows = await this.db.prepare(
      "SELECT sequence,event_id,event_type,occurred_at_utc,previous_event_digest,prior_report_id,prior_report_digest,replacement_report_id,replacement_report_digest,receipt_id,publication_digest,telegram_message_identity_key,event_digest FROM gold_report_supersession_events ORDER BY sequence"
    ).bind().all();
    const ledger = (chainRows.results ?? []).map((row) => ({
      sequence: row.sequence, eventId: row.event_id, type: row.event_type,
      occurredAtUtc: row.occurred_at_utc, previousEventDigest: row.previous_event_digest,
      payload: {
        priorReportId: row.prior_report_id, priorReportDigest: row.prior_report_digest,
        replacementReportId: row.replacement_report_id, replacementReportDigest: row.replacement_report_digest,
        receiptId: row.receipt_id, publicationDigest: row.publication_digest,
        telegramMessageIdentityKey: row.telegram_message_identity_key,
      },
      eventDigest: row.event_digest,
    }));
    const appended = appendMt5ReportReconciliationEvent({
      ledger,
      event: {
        eventId, type: "REPORT_SUPERSEDED_AFTER_CONFIRMED_PUBLICATION",
        occurredAtUtc,
        payload: {
          priorReportId: priorReport.reportId, priorReportDigest: priorReport.reportDigest,
          replacementReportId: replacementReport.reportId, replacementReportDigest: replacementReport.reportDigest,
          receiptId: receiptRow.receipt_id, publicationDigest: receiptRow.publication_digest,
          telegramMessageIdentityKey: String(receiptRow.telegram_chat_id) + ":" + receiptRow.telegram_message_id,
        },
      },
    });
    if (appended.state !== "APPENDED_IN_MEMORY") throw new Error(appended.state);
    const entry = appended.ledger[appended.ledger.length - 1];

    const receiptInsert = this.db.prepare(`INSERT INTO gold_report_publication_receipts
      (receipt_id,candidate_id,candidate_content_digest,validation_digest,authorization_id,delivery_id,attempt_id,
       destination_key,rendered_payload_sha256,telegram_chat_id,telegram_message_id,telegram_date,response_body_sha256,
       response_received_at_utc,receipt_binding_digest,storage_record_id,storage_commit_id,storage_evidence_digest,
       stored_at_utc,publication_digest)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(...Object.values(receiptRow));
    const eventInsert = this.db.prepare(`INSERT INTO gold_report_supersession_events
      (sequence,event_id,event_type,occurred_at_utc,previous_event_digest,prior_report_id,prior_report_digest,
       replacement_report_id,replacement_report_digest,receipt_id,publication_digest,telegram_message_identity_key,event_digest)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(
        entry.sequence, entry.eventId, entry.type, entry.occurredAtUtc, entry.previousEventDigest,
        entry.payload.priorReportId, entry.payload.priorReportDigest,
        entry.payload.replacementReportId, entry.payload.replacementReportDigest,
        entry.payload.receiptId, entry.payload.publicationDigest,
        entry.payload.telegramMessageIdentityKey, entry.eventDigest,
      );
    try {
      await this.db.batch([receiptInsert, eventInsert]);
    } catch (error) {
      const replay = await this.db.prepare(
        "SELECT sequence,event_digest,receipt_id,publication_digest FROM gold_report_supersession_events WHERE event_id=?"
      ).bind(eventId).first();
      const replayReceipt = replay ? await this.db.prepare(
        "SELECT * FROM gold_report_publication_receipts WHERE receipt_id=?"
      ).bind(replay.receipt_id).first() : null;
      if (replay && replay.receipt_id === receiptRow.receipt_id &&
          replay.publication_digest === receiptRow.publication_digest &&
          sameReceipt(replayReceipt, receiptRow)) {
        return { state: "ALREADY_COMMITTED_IDEMPOTENT_REPLAY", sequence: replay.sequence, eventDigest: replay.event_digest };
      }
      throw error;
    }
    const committed = await this.db.prepare(
      "SELECT e.sequence,e.event_digest,p.publication_status AS prior_status,n.publication_status AS replacement_status FROM gold_report_supersession_events e JOIN gold_report_revision_records p ON p.report_id=e.prior_report_id JOIN gold_report_revision_records n ON n.report_id=e.replacement_report_id WHERE e.event_id=?"
    ).bind(eventId).first();
    if (!committed || committed.prior_status !== "SUPERSEDED" ||
        committed.replacement_status !== "CURRENT_AT_PUBLICATION") {
      throw new Error("atomic_publication_commit_postcondition_failed");
    }
    return { state: "COMMITTED_ATOMICALLY", sequence: committed.sequence, eventDigest: committed.event_digest };
  }
}
