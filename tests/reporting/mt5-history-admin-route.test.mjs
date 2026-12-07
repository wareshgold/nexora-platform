import test from "node:test";
import assert from "node:assert/strict";
import { createMt5HistoryIngestAdminRoute } from "../../src/reporting/mt5-history-admin-route.mjs";
import { adaptMt5HistoryDeals } from "../../src/reporting/mt5-history-adapter.mjs";
import fixture from "../fixtures/reporting/mt5-history-adapter-fixtures.json" with { type: "json" };

function context(overrides = {}) {
  return {
    permission: "reporting:mt5_history:ingest",
    roles: ["owner"],
    principalId: "owner-1",
    correlationId: "correlation-reporting-0001",
    ...overrides,
  };
}
function request(body, headers = {}) {
  return new Request("https://isolated.example/admin/api/reporting/mt5-history/ingest", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}
function envelope() {
  return {
    status: "OK_WITH_ROWS",
    complete: true,
    reason: null,
    query: fixture.query,
    capturedAt: "2026-12-07T12:00:00.000Z",
    terminal: { build: 5500, connected: true },
    account: fixture.account,
    symbol: fixture.symbol,
    sourceRowCount: fixture.deals.length,
    rows: fixture.deals,
    quarantinedRows: [],
  };
}

test("admin ingestion route stores a collector envelope and writes a success audit", async () => {
  const calls = [];
  const route = createMt5HistoryIngestAdminRoute({
    evidenceRepositoryFactory: () => ({
      async ingestBatch(batch) {
        calls.push(["ingest", batch.status, batch.rows.length]);
        return { accepted: true, complete: true, inserted: 2, duplicates: 0, conflicts: 0, quarantined: 0 };
      },
    }),
    securityRepositoryFactory: () => ({
      async writeAuditEvent(event) { calls.push(["audit", event.action, event.outcome, event.actorPrincipalId]); },
    }),
  });
  const response = await route.handler(request(envelope()), { DB: {} }, context());
  assert.equal(response.status, 200);
  assert.equal((await response.json()).ok, true);
  assert.deepEqual(calls, [
    ["ingest", "OK_WITH_ROWS", 2],
    ["audit", "reporting.mt5_history_ingest", "success", "owner-1"],
  ]);
});

test("admin ingestion route rejects non-owner roles before persistence", async () => {
  let called = false;
  const route = createMt5HistoryIngestAdminRoute({
    evidenceRepositoryFactory: () => ({ async ingestBatch() { called = true; } }),
  });
  const response = await route.handler(request(envelope()), { DB: {} }, context({ roles: ["support_agent"] }));
  assert.equal(response.status, 403);
  assert.equal(called, false);
});

test("admin ingestion route rejects missing permission context", async () => {
  const route = createMt5HistoryIngestAdminRoute();
  const response = await route.handler(request(envelope()), { DB: {} }, context({ permission: "reports:read" }));
  assert.equal(response.status, 403);
});

test("admin ingestion route enforces JSON content type and body size", async () => {
  const route = createMt5HistoryIngestAdminRoute({ maxBodyBytes: 128 });
  const noJson = await route.handler(new Request("https://isolated.example/admin/api/reporting/mt5-history/ingest", { method: "POST", body: "{}" }), { DB: {} }, context());
  assert.equal(noJson.status, 415);
  const tooLarge = await route.handler(request({ value: "x".repeat(200) }), { DB: {} }, context());
  assert.equal(tooLarge.status, 413);
});

test("admin ingestion route rejects malformed and oversized deal envelopes", async () => {
  const route = createMt5HistoryIngestAdminRoute();
  const malformed = await route.handler(request("{"), { DB: {} }, context());
  assert.equal(malformed.status, 400);
  const oversizedCount = envelope();
  oversizedCount.rows = Array.from({ length: 5001 }, (_, i) => ({ ticket: i + 1 }));
  const invalid = await route.handler(request(oversizedCount), { DB: {} }, context());
  assert.equal(invalid.status, 422);
});

test("admin ingestion route audits and rejects upstream source errors", async () => {
  const audits = [];
  const route = createMt5HistoryIngestAdminRoute({
    evidenceRepositoryFactory: () => ({
      async ingestBatch(batch) {
        assert.equal(batch.status, "SOURCE_ERROR");
        return { accepted: false, reason: "HISTORY_API_RETURNED_NONE", inserted: 0, duplicates: 0, conflicts: 0, quarantined: 0 };
      },
    }),
    securityRepositoryFactory: () => ({
      async writeAuditEvent(event) { audits.push(event); },
    }),
  });
  const response = await route.handler(request({
    status: "SOURCE_ERROR", reason: "HISTORY_API_RETURNED_NONE",
    lastError: [-2, "unavailable"], rows: [], quarantinedRows: [],
  }), { DB: {} }, context());
  assert.equal(response.status, 422);
  assert.equal(audits[0].outcome, "failure");
});

test("admin ingestion route never responds success if audit persistence fails", async () => {
  const route = createMt5HistoryIngestAdminRoute({
    evidenceRepositoryFactory: () => ({
      async ingestBatch(batch) { return { accepted: true, complete: true, inserted: batch.rows.length, duplicates: 0, conflicts: 0, quarantined: 0 }; },
    }),
    securityRepositoryFactory: () => ({ async writeAuditEvent() { throw new Error("audit unavailable"); } }),
  });
  const response = await route.handler(request(envelope()), { DB: {} }, context());
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { ok: false, error: "reporting_audit_unavailable" });
});
