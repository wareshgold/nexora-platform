import { createNexoraWorker } from "../../../src/worker/create-worker.mjs";

const encoder = new TextEncoder();
const sessionToken = "ci-atomic-runner-session-token";
const csrfToken = "ci-atomic-runner-csrf-token";
const principalId = "ci-atomic-runner-owner";
const sessionTokenHash = "1cee87f562edd4408b20578cb37f2c1358f695a0eb7d8d319ae09d0e6a7cf3cb";
const csrfTokenHash = "d79bea017f9aaf7b8f9d58d4ea6f325b75f5258fefd18b425b5c990afa9c8138";
const authCalls = [];

async function digest(bytes) {
  const value = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(value), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
function base64(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}
async function makeEnvelope() {
  const nonce = crypto.randomUUID().replaceAll("-", "");
  const acceptedEvent = {
    event: "TRAIL_UPDATE",
    symbol: "XAUUSD.ecn",
    ts_utc: "2026-12-12T00:00:00.000Z",
    synthetic_ci_nonce: nonce,
  };
  const quarantinedEvent = {
    event: "CANDIDATE",
    symbol: "XAUUSD.ecn",
    ts_utc: "2026-12-12T00:00:01.000Z",
    synthetic_ci_nonce: nonce,
  };
  const rawRecords = [acceptedEvent, quarantinedEvent].map((event) => encoder.encode(JSON.stringify(event) + "\n"));
  const sourceRecords = [];
  let cursor = 0;
  for (const raw of rawRecords) {
    const end = cursor + raw.byteLength;
    sourceRecords.push({
      byteStart: cursor,
      byteEnd: end,
      rawRecordBase64: base64(raw),
      rawRecordSha256: await digest(raw),
      event: JSON.parse(new TextDecoder().decode(raw.slice(0, -1))),
    });
    cursor = end;
  }
  return {
    account: {
      serverNamespace: "CI-LOCAL-WORKERS-D1",
      accountFingerprint: "sha256:" + "a".repeat(64),
    },
    relay: {
      protocolVersion: 1,
      batchId: await digest(encoder.encode("atomic-runner-worker-e2e:" + nonce)),
      sourceIdentity: "synthetic-worker-e2e-" + nonce,
      framingMode: "JSONL",
      startOffset: 0,
      endOffset: cursor,
    },
    sourceRecords,
  };
}

const worker = createNexoraWorker({
  async dispatchTelegramUpdate() {},
  repositoryFactory: () => ({
    async findActiveAdminByEmail(email) {
      authCalls.push("find_admin:" + String(email));
      return email === "ci-owner@nexora.invalid"
        ? { principalId, roles: ["owner"] }
        : null;
    },
    async findActiveSession(sessionHash) {
      authCalls.push("find_session");
      if (sessionHash !== sessionTokenHash) return null;
      return {
        principal_id: principalId,
        csrf_token_hash: csrfTokenHash,
      };
    },
    async writeAuditEvent() { authCalls.push("audit"); },
  }),
  async verifyAccessToken() {
    return { email: "ci-owner@nexora.invalid" };
  },
  enableAtomicRunnerIngest: true,
  atomicRunnerIngestOptions: {
    // The actual atomic repository uses the Wrangler-provided local D1 binding.
    securityRepositoryFactory: () => ({ async writeAuditEvent() {} }),
  },
});

export default {
  async fetch(incomingRequest, env) {
    if (new URL(incomingRequest.url).pathname !== "/ci/atomic-runner-worker-e2e") {
      return new Response("not_found", { status: 404 });
    }
    const bodyBytes = new Uint8Array(await incomingRequest.arrayBuffer());
    const payloadSha256 = incomingRequest.headers.get("X-NEXORA-Payload-SHA256");
    if (!payloadSha256) return Response.json({ state: "FAIL", error: "payload_digest_header_missing" }, { status: 400 });
    let envelope;
    try { envelope = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bodyBytes)); }
    catch { return Response.json({ state: "FAIL", error: "invalid_test_envelope" }, { status: 400 }); }
    const request = new Request("https://ci.local/admin/api/reporting/runner-source/atomic-ingest", {
      method: "POST",
      headers: {
        Origin: "https://admin.nexora.example",
        Cookie: "__Host-nexora-session=" + sessionToken,
        "X-CSRF-Token": csrfToken,
        "Cf-Access-Jwt-Assertion": "synthetic-ci-access-assertion",
        "X-NEXORA-Payload-SHA256": payloadSha256,
        "content-type": "application/json",
      },
      body: bodyBytes,
    });
    const response = await worker.fetch(request, {
      ...env,
      ACCESS_TEAM_DOMAIN: "ci.cloudflareaccess.invalid",
      ACCESS_AUD: "ci-audience-identifier",
      ADMIN_TRUSTED_ORIGIN: "https://admin.nexora.example",
    });
    const body = await response.json();
    const batchId = envelope.relay.batchId;
    const source = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM runner_source_record_evidence WHERE batch_id=?"
    ).bind(batchId).first();
    const projections = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM runner_lifecycle_event_evidence WHERE server_namespace=? AND account_fingerprint=?"
    ).bind(envelope.account.serverNamespace, envelope.account.accountFingerprint).first();
    const quarantines = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM runner_source_record_quarantine q JOIN runner_source_record_evidence s ON s.id=q.source_record_id WHERE s.batch_id=?"
    ).bind(batchId).first();
    const receipt = await env.DB.prepare(
      "SELECT * FROM runner_ingest_batch_receipts WHERE batch_id=?"
    ).bind(batchId).first();
    const staging = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM runner_ingest_projection_batch_staging WHERE batch_id=?"
    ).bind(batchId).first();

    const valid = response.status === 200 && body.ok === true && body.complete === true &&
      body.receipt?.batchId === batchId && body.receipt?.payloadSha256 === payloadSha256 &&
      body.receipt?.sourceReceived === 2 && body.receipt?.sourceAccepted === 1 &&
      body.receipt?.sourceQuarantined === 1 && source.n === 2 && projections.n === 1 &&
      quarantines.n === 1 && Boolean(receipt) && receipt.payload_sha256 === payloadSha256 &&
      receipt.source_received === 2 && receipt.source_accepted === 1 &&
      receipt.source_quarantined === 1 && staging.n === 0;
    return Response.json({
      state: valid ? "PASS" : "FAIL",
      httpStatus: response.status,
      authenticatedAdminAndCsrf: response.status !== 401 && response.status !== 403,
      sourceRecords: source.n,
      acceptedProjections: projections.n,
      quarantinedRecords: quarantines.n,
      receiptComplete: Boolean(receipt) && receipt.source_received === 2,
      payloadDigestMatched: receipt?.payload_sha256 === payloadSha256,
      stagingRowsAfterCommit: staging.n,
      routeError: body.error ?? null,
      authCalls,
      ack: body,
    }, { status: valid ? 200 : 500 });
  },
};
