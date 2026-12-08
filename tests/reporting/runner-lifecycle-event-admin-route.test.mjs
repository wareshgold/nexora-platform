import test from "node:test";
import assert from "node:assert/strict";
import { createRunnerLifecycleEventIngestAdminRoute } from "../../src/reporting/runner-lifecycle-event-admin-route.mjs";

const account = {
  serverNamespace: "OtetGroup-MT5",
  accountFingerprint: "sha256:" + "a".repeat(64),
};
const event = {
  ts_utc: "2026-12-07T11:19:32.938193+00:00",
  event: "TELEGRAM_DEAL_LIFECYCLE",
  symbol: "XAUUSD.ecn",
  deal: 66415507,
  order: 67511907,
  position: 67511907,
  signal_id: "XAUUSD.ecn:1796649540:BUY",
  theoretical_entry: 3770.97,
  theoretical_sl: 3767.55,
  theoretical_tp: 3784.6499999999983,
  canonical: false,
};

function setup(overrides = {}) {
  const calls = [];
  const route = createRunnerLifecycleEventIngestAdminRoute({
    evidenceRepositoryFactory: () => ({
      async ingestBatch(batch) {
        calls.push(["ingest", batch.status, batch.events.length, batch.account.serverNamespace]);
        return overrides.persistence ?? {
          accepted: true, complete: batch.status === "OK", inserted: batch.events.length,
          duplicates: 0, conflicts: 0, quarantined: batch.quarantined.length,
        };
      },
    }),
    securityRepositoryFactory: () => ({
      async writeAuditEvent(audit) { calls.push(["audit", audit.action, audit.outcome]); },
    }),
  });
  return { calls, route };
}
function request(body) {
  return new Request("https://isolated.example/admin/api/reporting/runner-events/ingest", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
}
const context = { permission: "reporting:runner_events:ingest", roles: ["owner"],
  principalId: "owner-1", correlationId: "corr-1" };

test("Admin route persists already-exported Runner JSON events and writes audit evidence", async () => {
  const { route, calls } = setup();
  const response = await route.handler(request({ account, events: [event] }), { DB: {} }, context);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.ok, true);
  assert.equal(body.sourceAccepted, 1);
  assert.equal(body.inserted, 1);
  assert.deepEqual(calls.map((item) => item[0]), ["ingest", "audit"]);
  assert.deepEqual(calls[0], ["ingest", "OK", 1, "OtetGroup-MT5"]);
});

test("Admin route accepts JSONL strings and reports partial input as 207", async () => {
  const { route } = setup({ persistence: {
    accepted: true, complete: false, inserted: 1, duplicates: 0, conflicts: 0, quarantined: 1,
  } });
  const response = await route.handler(request({ account, events: JSON.stringify(event) + "\n{bad" }), { DB: {} }, context);
  assert.equal(response.status, 207);
  const body = await response.json();
  assert.equal(body.ok, false);
  assert.equal(body.sourceAccepted, 1);
  assert.equal(body.sourceQuarantined, 1);
});

test("Admin route rejects missing account, unsupported body, and unauthorized role", async () => {
  const { route } = setup();
  assert.equal((await route.handler(request({ events: [event] }), { DB: {} }, context)).status, 422);
  assert.equal((await route.handler(new Request("https://isolated.example/x", {
    method: "POST", headers: { "content-type": "text/plain" }, body: "x",
  }), { DB: {} }, context)).status, 415);
  assert.equal((await route.handler(request({ account, events: [event] }), { DB: {} },
    { ...context, roles: ["viewer"] })).status, 403);
});

test("Admin route fails closed when D1 or audit persistence is unavailable", async () => {
  const { route } = setup();
  assert.equal((await route.handler(request({ account, events: [event] }), {}, context)).status, 503);
  const auditFailure = createRunnerLifecycleEventIngestAdminRoute({
    evidenceRepositoryFactory: () => ({ async ingestBatch(batch) {
      return { accepted: true, complete: true, inserted: batch.events.length, duplicates: 0, conflicts: 0, quarantined: 0 };
    } }),
    securityRepositoryFactory: () => ({ async writeAuditEvent() { throw new Error("audit unavailable"); } }),
  });
  assert.equal((await auditFailure.handler(request({ account, events: [event] }), { DB: {} }, context)).status, 503);
});


test("Admin route returns partial status when local extraction found malformed event records", async () => {
  const { route } = setup();
  const response = await route.handler(request({
    account,
    events: [event],
    sourceQuarantined: [{ reason: "MALFORMED_OR_TRUNCATED_EVENT_JSON", sourceOffset: 500 }],
  }), { DB: {} }, context);
  assert.equal(response.status, 207);
  const body = await response.json();
  assert.equal(body.ok, false);
  assert.equal(body.sourceStatus, "PARTIAL");
  assert.equal(body.sourceAccepted, 1);
  assert.equal(body.sourceQuarantined, 1);
});
