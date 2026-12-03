/**
 * Per-recipient scheduled delivery orchestration.
 *
 * Repository contract:
 * - claimDelivery(noticeId, recipientId) atomically returns an opaque lease
 *   token or null when already sent/owned by another worker.
 * - markDeliverySent/Failed verify the lease token and persist state.
 * - markNoticeSummary recomputes aggregate state from persisted recipient rows.
 *
 * Exactly-once external delivery cannot be guaranteed when a provider accepts
 * a send and the worker crashes before persisting success. This module prevents
 * ordinary partial-failure retries from resending recipients already recorded
 * as sent, but providers without idempotency keys retain an ambiguity window.
 */

/**
 * @param {{notice:{id:string|number,kind:"text"|"photo"|"audio",text?:string,fileId?:string|null,recipients:Array<string|number>},repository:{claimDelivery:(noticeId:any,recipientId:any)=>Promise<boolean>,markDeliverySent:(noticeId:any,recipientId:any,metadata?:object)=>Promise<void>,markDeliveryFailed:(noticeId:any,recipientId:any,code:string)=>Promise<void>,markNoticeSummary:(noticeId:any)=>Promise<void>},sender:{send:(recipientId:any,notice:object)=>Promise<{messageId?:string|number}|void>}}} input
 */
export async function deliverScheduledNotice(input) {
  const { notice, repository, sender } = input;
  if (!notice || !Array.isArray(notice.recipients) || notice.recipients.length === 0) {
    throw new TypeError("notice recipients are required");
  }
  if (!["text", "photo", "audio"].includes(notice.kind)) {
    throw new TypeError("unsupported notice kind");
  }
  if (notice.kind !== "text" && (typeof notice.fileId !== "string" || notice.fileId.length === 0)) {
    throw new TypeError("media notice requires fileId");
  }

  const results = [];
  for (const recipientId of [...new Set(notice.recipients)]) {
    let claimed;
    try {
      claimed = await repository.claimDelivery(notice.id, recipientId);
    } catch {
      results.push({ recipientId, status: "claim_failed" });
      continue;
    }
    if (!claimed) {
      results.push({ recipientId, status: "already_claimed" });
      continue;
    }
    const leaseToken = typeof claimed === "string" ? claimed : null;

    try {
      const providerResult = await sender.send(recipientId, notice);
      await repository.markDeliverySent(notice.id, recipientId, leaseToken, {
        messageId: providerResult?.messageId ?? null,
      });
      results.push({ recipientId, status: "sent" });
    } catch {
      try {
        await repository.markDeliveryFailed(notice.id, recipientId, leaseToken, "provider_delivery_failed");
      } catch {
        // The persisted claim remains visible for operational reconciliation.
      }
      results.push({ recipientId, status: "failed" });
    }
  }

  await repository.markNoticeSummary(notice.id);
  return {
    noticeId: notice.id,
    sent: results.filter((item) => item.status === "sent").length,
    failed: results.filter((item) => item.status === "failed" || item.status === "claim_failed").length,
    skipped: results.filter((item) => item.status === "already_claimed").length,
    results,
  };
}
