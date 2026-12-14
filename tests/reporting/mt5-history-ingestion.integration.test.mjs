import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { createMt5HistoryIngestAdminRoute } from "../../src/reporting/mt5-history-admin-route.mjs";
import { D1Mt5HistoryEvidenceRepository } from "../../src/reporting/d1-mt5-history-evidence-repository.mjs";

const migration = readFileSync(new URL("../../db/migrations/0007_mt5_history_deal_evidence.sql", import.meta.url), "utf8");
const fixture = JSON.parse(readFileSync(new URL("../fixtures/reporting/mt5-history-adapter-fixtures.json", import.meta.url), "utf8"));

function makeD1() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(migration);
  const d1 = {
    prepare(sql) {
      return {
        bind(...values) {
          return {
            async run() {
              const result = sqlite.prepare(sql).run(...values);
              return { meta: { changes: Number(result.changes) } };
            },
            async first() { return sqlite.prepare(sql).get(...values) ?? null; },
            async all() { return { results: sqlite.prepare(sql).all(...values) }; },
          };
        },
      };
    },
  };
  return { sqlite, d1 };
}

function collectorEnvelope(overrides = {}) {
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
    ...overrides,
  };
}

function request(body) {
  return new Request("https://isolated.example/admin/api/reporting/mt5-history/ingest", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

function authContext() {
  return {
    permission: "reporting:mt5_history:ingest",
    roles: ["owner"],
    principalId: "synthetic-owner",
    correlationId: "synthetic-reporting-integration-001",
  };
}

function makeRoute(d1, auditEvents) {
  return createMt5HistoryIngestAdminRoute({
    evidenceRepositoryFactory: (db) => new D1Mt5HistoryEvidenceRepository(db, {
      now: () => "2026-12-07T12:00:00.000Z",
    }),
    securityRepositoryFactory: () => ({
      async writeAuditEvent(event) { auditEvents.push(event); },
    }),
  });
}

test("collector envelope traverses protected route, ingestion service and isolated D1", async () => {
  const { sqlite, d1 } = makeD1();
  const audits = [];
  const route = makeRoute(d1, audits);
  const response = await route.handler(request(collectorEnvelope()), { DB: d1 }, authContext());
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.equal(body.ok, true);
  assert.equal(body.inserted, fixture.deals.length);
  assert.equal(body.duplicates, 0);
  assert.equal(body.conflicts, 0);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM mt5_history_deal_evidence").get().n, fixture.deals.length);
  assert.equal(audits.length, 1);
  assert.equal(audits[0].action, "reporting.mt5_history_ingest");
  assert.equal(audits[0].outcome, "success");
});

test("replaying an overlapping collector export is idempotent end to end", async () => {
  const { sqlite, d1 } = makeD1();
  const audits = [];
  const route = makeRoute(d1, audits);
  const first = await route.handler(request(collectorEnvelope()), { DB: d1 }, authContext());
  assert.equal(first.status, 200);

  const replayEnvelope = collectorEnvelope({
    rows: [fixture.deals[1]],
    sourceRowCount: 1,
  });
  const replay = await route.handler(request(replayEnvelope), { DB: d1 }, authContext());
  const body = await replay.json();

  assert.equal(replay.status, 200);
  assert.equal(body.inserted, 0);
  assert.equal(body.duplicates, 1);
  assert.equal(body.conflicts, 0);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM mt5_history_deal_evidence").get().n, fixture.deals.length);
  assert.equal(audits.length, 2);
});

test("conflicting duplicate is preserved as conflict evidence and route reports partial", async () => {
  const { sqlite, d1 } = makeD1();
  const audits = [];
  const route = makeRoute(d1, audits);
  const first = await route.handler(request(collectorEnvelope({ rows: [fixture.deals[0]], sourceRowCount: 1 })), { DB: d1 }, authContext());
  assert.equal(first.status, 200);

  const changed = { ...fixture.deals[0], profit: 12345 };
  const response = await route.handler(request(collectorEnvelope({ rows: [changed], sourceRowCount: 1 })), { DB: d1 }, authContext());
  const body = await response.json();

  assert.equal(response.status, 207);
  assert.equal(body.ok, false);
  assert.equal(body.conflicts, 1);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM mt5_history_deal_conflicts").get().n, 1);
  const original = JSON.parse(sqlite.prepare("SELECT raw_deal_json FROM mt5_history_deal_evidence").get().raw_deal_json);
  assert.equal(original.profit, fixture.deals[0].profit);
  assert.equal(audits.at(-1).outcome, "failure");
});

test("valid empty history is distinct from source error through the route", async () => {
  const { sqlite, d1 } = makeD1();
  const audits = [];
  const route = makeRoute(d1, audits);

  const empty = await route.handler(request(collectorEnvelope({
    status: "OK_EMPTY",
    rows: [],
    sourceRowCount: 0,
  })), { DB: d1 }, authContext());
  assert.equal(empty.status, 200);
  assert.equal((await empty.json()).ok, true);

  const sourceError = await route.handler(request({
    status: "SOURCE_ERROR",
    complete: false,
    reason: "HISTORY_API_RETURNED_NONE",
    rows: [],
    quarantinedRows: [],
  }), { DB: d1 }, authContext());
  assert.equal(sourceError.status, 422);
  assert.equal((await sourceError.json()).error, "history_source_error");
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM mt5_history_deal_evidence").get().n, 0);
  assert.deepEqual(audits.map((event) => event.outcome), ["success", "failure"]);
});

test("same deal ticket is isolated by privacy-safe account namespace end to end", async () => {
  const { sqlite, d1 } = makeD1();
  const audits = [];
  const route = makeRoute(d1, audits);
  const deal = fixture.deals[0];

  const first = await route.handler(request(collectorEnvelope({ rows: [deal], sourceRowCount: 1 })), { DB: d1 }, authContext());
  const second = await route.handler(request(collectorEnvelope({
    rows: [deal],
    sourceRowCount: 1,
    account: {
      ...fixture.account,
      accountFingerprint: "sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    },
  })), { DB: d1 }, authContext());

  assert.equal(first.status, 200);
  assert.equal(second.status, 200);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM mt5_history_deal_evidence").get().n, 2);
  assert.equal(audits.length, 2);
});

test("audit persistence failure prevents a successful ingestion acknowledgement", async () => {
  const { sqlite, d1 } = makeD1();
  const route = createMt5HistoryIngestAdminRoute({
    evidenceRepositoryFactory: (db) => new D1Mt5HistoryEvidenceRepository(db, { now: () => "2026-12-07T12:00:00.000Z" }),
    securityRepositoryFactory: () => ({ async writeAuditEvent() { throw new Error("synthetic audit failure"); } }),
  });

  const response = await route.handler(request(collectorEnvelope()), { DB: d1 }, authContext());
  assert.equal(response.status, 503);
  assert.equal((await response.json()).error, "reporting_audit_unavailable");
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM mt5_history_deal_evidence").get().n, fixture.deals.length);
});

test("quarantined rows and unverified source completeness stay partial", async () => {
  const { sqlite, d1 } = makeD1();
  const audits = [];
  const route = makeRoute(d1, audits);
  const response = await route.handler(request(collectorEnvelope({
    complete: false,
    rows: [{ ticket: 0, symbol: fixture.symbol.name, profit: 1 }],
    sourceRowCount: 1,
  })), { DB: d1 }, authContext());
  const body = await response.json();

  assert.equal(response.status, 207);
  assert.equal(body.ok, false);
  assert.equal(body.sourceRows, 1);
  assert.equal(body.sourceQuarantined, 1);
  assert.equal(body.quarantined, 1);
  assert.equal(body.inserted, 0);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM mt5_history_deal_evidence").get().n, 0);
  assert.equal(audits[0].outcome, "failure");
});
