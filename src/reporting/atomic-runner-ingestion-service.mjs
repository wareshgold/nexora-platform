const SHA256 = /^[a-f0-9]{64}$/;

function sameReceipt(receipt, input) {
  return receipt && receipt.batchId === input.relay.batchId &&
    receipt.payloadSha256 === input.payloadSha256 &&
    receipt.serverNamespace === input.account.serverNamespace &&
    receipt.accountFingerprint === input.account.accountFingerprint &&
    receipt.sourceIdentity === input.relay.sourceIdentity &&
    receipt.framingMode === input.relay.framingMode &&
    receipt.startOffset === input.relay.startOffset &&
    receipt.endOffset === input.relay.endOffset &&
    receipt.sourceReceived === input.sourceRecords.length &&
    receipt.sourceAccepted + receipt.sourceQuarantined === receipt.sourceReceived &&
    receipt.sourceRecordsInserted + receipt.sourceRecordsDuplicated === receipt.sourceReceived &&
    receipt.projectionsInserted + receipt.projectionsDuplicated === receipt.sourceAccepted &&
    receipt.quarantinesInserted + receipt.quarantinesDuplicated === receipt.sourceQuarantined &&
    receipt.conflicts === 0;
}

/** Validate the durable repository receipt before the route may emit a complete ACK. */
export async function ingestAtomicRunnerBatch(repository, input) {
  if (!repository || typeof repository.ingest !== "function") {
    throw new TypeError("atomic_runner_ingest_repository_required");
  }
  if (!input || typeof input !== "object" || Array.isArray(input) ||
      !input.account || !input.relay || !Array.isArray(input.sourceRecords) ||
      typeof input.payloadSha256 !== "string" || !SHA256.test(input.payloadSha256)) {
    throw new TypeError("invalid_atomic_runner_ingest_input");
  }
  const result = await repository.ingest(input);
  if (!result || result.complete !== true || !sameReceipt(result.receipt, input)) {
    throw new Error("durable_runner_receipt_validation_failed");
  }
  return Object.freeze({ state: result.state, complete: true, receipt: Object.freeze({ ...result.receipt }) });
}
