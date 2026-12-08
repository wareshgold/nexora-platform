const H = (char) => char.repeat(64);

export default {
  async fetch(request, env) {
    if (request.method !== "POST" || new URL(request.url).pathname !== "/test/d1-batch-rollback") {
      return new Response("not_found", { status: 404 });
    }
    const suffix = crypto.randomUUID();
    const priorId = "batch-prior-" + suffix;
    const candidateId = "batch-candidate-" + suffix;
    const receiptId = "batch-receipt-" + suffix;
    const eventId = "batch-event-" + suffix;
    const priorDigest = H("a");
    const candidateDigest = H("b");
    const publicationDigest = H("c");
    const chatId = "-1001234567890";
    const messageId = Math.floor(Date.now() / 1000);

    await env.DB.batch([
      env.DB.prepare(`INSERT INTO gold_report_revision_records
        (report_id,report_digest,publication_status,review_status,created_at_utc)
        VALUES (?,?,'CURRENT_AT_PUBLICATION','UNDER_REVIEW','2026-12-08T00:00:00Z')`).bind(priorId, priorDigest),
      env.DB.prepare(`INSERT INTO gold_report_revision_records
        (report_id,report_digest,publication_status,review_status,prior_report_id,prior_report_digest,created_at_utc)
        VALUES (?,?,'UNPUBLISHED_CANDIDATE','NOT_REVIEWED',?,?,'2026-12-08T00:01:00Z')`).bind(candidateId, candidateDigest, priorId, priorDigest),
    ]);

    const receipt = env.DB.prepare(`INSERT INTO gold_report_publication_receipts
      (receipt_id,candidate_id,candidate_content_digest,validation_digest,authorization_id,delivery_id,attempt_id,
       destination_key,rendered_payload_sha256,telegram_chat_id,telegram_message_id,telegram_date,response_body_sha256,
       response_received_at_utc,receipt_binding_digest,storage_record_id,storage_commit_id,storage_evidence_digest,
       stored_at_utc,publication_digest)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(
        receiptId,candidateId,candidateDigest,H("d"),"auth-"+suffix,"delivery-"+suffix,"attempt-"+suffix,
        "PUBLIC_EN",H("e"),chatId,messageId,messageId,H("f"),"2026-12-08T00:02:00Z",H("1"),
        "storage-"+suffix,"commit-"+suffix,H("2"),"2026-12-08T00:02:01Z",publicationDigest,
      );
    const invalidEvent = env.DB.prepare(`INSERT INTO gold_report_supersession_events
      (sequence,event_id,event_type,occurred_at_utc,previous_event_digest,prior_report_id,prior_report_digest,
       replacement_report_id,replacement_report_digest,receipt_id,publication_digest,telegram_message_identity_key,event_digest)
      VALUES (1,?,'REPORT_SUPERSEDED_AFTER_CONFIRMED_PUBLICATION','2026-12-08T00:03:00Z',NULL,?,?,?,?,?,?,?,?)`).bind(
        eventId,priorId,H("9"),candidateId,candidateDigest,receiptId,publicationDigest,
        chatId+":"+messageId,H("3"),
      );

    let rejected = false;
    try {
      await env.DB.batch([receipt, invalidEvent]);
    } catch {
      rejected = true;
    }
    const afterFailure = await env.DB.prepare(`SELECT
      (SELECT COUNT(*) FROM gold_report_publication_receipts WHERE receipt_id=?) AS receipts,
      (SELECT COUNT(*) FROM gold_report_supersession_events WHERE event_id=?) AS events,
      (SELECT publication_status FROM gold_report_revision_records WHERE report_id=?) AS prior_status,
      (SELECT publication_status FROM gold_report_revision_records WHERE report_id=?) AS candidate_status`)
      .bind(receiptId,eventId,priorId,candidateId).first();

    if (!rejected || afterFailure.receipts !== 0 || afterFailure.events !== 0 ||
        afterFailure.prior_status !== "CURRENT_AT_PUBLICATION" ||
        afterFailure.candidate_status !== "UNPUBLISHED_CANDIDATE") {
      return Response.json({ state: "FAIL", rejected, afterFailure }, { status: 500 });
    }
    return Response.json({ state: "PASS", rejected, afterFailure });
  },
};
