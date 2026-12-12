import { D1AtomicRunnerIngestRepository } from "../../../src/reporting/d1-atomic-runner-ingest-repository.mjs";

const encoder = new TextEncoder();
async function sha256(bytes) {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
function base64(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}
function stableJson(value) {
  if (Array.isArray(value)) return "[" + value.map(stableJson).join(",") + "]";
  if (value && typeof value === "object") return "{" + Object.keys(value).sort()
    .map((key) => JSON.stringify(key) + ":" + stableJson(value[key])).join(",") + "}";
  return JSON.stringify(value);
}
async function makeBatch(nonce) {
  const event = {
    event: "TRAIL_UPDATE",
    symbol: "XAUUSD.ecn",
    ts_utc: "2026-12-12T00:00:00.000Z",
    synthetic_ci_nonce: nonce,
  };
  const raw = encoder.encode(JSON.stringify(event) + "\n");
  const rawDigest = await sha256(raw);
  const batchId = await sha256(encoder.encode("atomic-runner-ci:" + nonce));
  const envelope = {
    account: {
      serverNamespace: "CI-LOCAL-WORKERS-D1",
      accountFingerprint: "sha256:" + "a".repeat(64),
    },
    relay: {
      protocolVersion: 1,
      batchId,
      sourceIdentity: "synthetic-ci-source-" + nonce,
      framingMode: "JSONL",
      startOffset: 0,
      endOffset: raw.byteLength * 2,
    },
    sourceRecords: [0, 1].map((index) => ({
      byteStart: index * raw.byteLength,
      byteEnd: (index + 1) * raw.byteLength,
      rawRecordBase64: base64(raw),
      rawRecordSha256: rawDigest,
      event,
    })),
  };
  const bodyBytes = encoder.encode(JSON.stringify(envelope));
  return { ...envelope, payloadSha256: await sha256(bodyBytes) };
}

export default {
  async fetch(request, env) {
    if (request.method !== "POST") return new Response("method_not_allowed", { status: 405 });
    const path = new URL(request.url).pathname;
    const nonce = crypto.randomUUID().replaceAll("-", "");
    const batch = await makeBatch(nonce);
    const repository = new D1AtomicRunnerIngestRepository(env.DB, {
      now: () => "2026-12-12T00:00:00.000Z",
    });

    if (path === "/test/atomic-runner-batch-commit") {
      const result = await repository.ingest(batch);
      const row = await env.DB.prepare(
        "SELECT raw_record_bytes,raw_record_sha256,disposition FROM runner_source_record_evidence WHERE batch_id=? ORDER BY byte_start LIMIT 1"
      ).bind(batch.relay.batchId).first();
      const receipt = await env.DB.prepare(
        "SELECT * FROM runner_ingest_batch_receipts WHERE batch_id=?"
      ).bind(batch.relay.batchId).first();
      const rawStored = row?.raw_record_bytes instanceof ArrayBuffer
        ? new Uint8Array(row.raw_record_bytes)
        : new Uint8Array(row?.raw_record_bytes ?? []);
      const expectedRaw = Uint8Array.from(atob(batch.sourceRecords[0].rawRecordBase64), (c) => c.charCodeAt(0));
      const exact = rawStored.length === expectedRaw.length &&
        rawStored.every((value, index) => value === expectedRaw[index]);
      const sourceCount = await env.DB.prepare("SELECT COUNT(*) AS n FROM runner_source_record_evidence WHERE batch_id=?")
        .bind(batch.relay.batchId).first();
      const projectionCount = await env.DB.prepare("SELECT COUNT(*) AS n FROM runner_lifecycle_event_evidence WHERE server_namespace=? AND account_fingerprint=?")
        .bind(batch.account.serverNamespace, batch.account.accountFingerprint).first();
      const stagingCount = await env.DB.prepare("SELECT COUNT(*) AS n FROM runner_ingest_projection_batch_staging WHERE batch_id=?")
        .bind(batch.relay.batchId).first();
      if (result.state !== "COMMITTED" || !receipt || !exact || sourceCount.n !== 2 ||
          projectionCount.n !== 1 || stagingCount.n !== 0 ||
          row.disposition !== "ACCEPTED_PROJECTION" || receipt.payload_sha256 !== batch.payloadSha256 ||
          receipt.projections_inserted !== 1 || receipt.projections_duplicated !== 1) {
        return Response.json({ state: "FAIL", exact, receipt: Boolean(receipt), disposition: row?.disposition,
          sourceCount: sourceCount.n, projectionCount: projectionCount.n, stagingCount: stagingCount.n,
          projectionsInserted: receipt?.projections_inserted, projectionsDuplicated: receipt?.projections_duplicated }, { status: 500 });
      }
      return Response.json({ state: "PASS", exactRawBytes: true, sourceRecords: 2,
        projectionsInserted: 1, projectionsDuplicated: 1, stagingRowsAfterCommit: 0 });
    }

    if (path === "/test/atomic-runner-batch-rollback") {
      const triggerName = "ci_abort_receipt_" + nonce;
      const createTrigger = "CREATE TRIGGER " + triggerName +
        " BEFORE INSERT ON runner_ingest_batch_receipts WHEN NEW.batch_id='" + batch.relay.batchId +
        "' BEGIN SELECT RAISE(ABORT, 'ci_forced_receipt_abort'); END";
      await env.DB.prepare(createTrigger).run();
      let rejected = false;
      try { await repository.ingest(batch); }
      catch { rejected = true; }
      await env.DB.prepare("DROP TRIGGER " + triggerName).run();
      const eventJson = stableJson(batch.sourceRecords[0].event);
      const eventSha = await sha256(encoder.encode(eventJson));
      const counts = await env.DB.prepare("SELECT " +
        "(SELECT COUNT(*) FROM runner_source_record_evidence WHERE batch_id=?) AS source_rows," +
        "(SELECT COUNT(*) FROM runner_ingest_batch_receipts WHERE batch_id=?) AS receipts," +
        "(SELECT COUNT(*) FROM runner_lifecycle_event_evidence WHERE server_namespace=? " +
        "AND account_fingerprint=? AND event_sha256=?) AS projections")
        .bind(batch.relay.batchId, batch.relay.batchId, batch.account.serverNamespace,
          batch.account.accountFingerprint, eventSha).first();
      if (!rejected || counts.source_rows !== 0 || counts.receipts !== 0 || counts.projections !== 0) {
        return Response.json({ state: "FAIL", rejected, counts }, { status: 500 });
      }
      return Response.json({ state: "PASS", rejected, counts });
    }
    return new Response("not_found", { status: 404 });
  },
};
