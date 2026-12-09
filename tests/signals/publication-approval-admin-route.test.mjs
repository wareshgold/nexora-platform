import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { D1SignalOutboxRepository } from "../../src/signals/d1-signal-outbox-repository.mjs";
import { createPublicationApprovalAdminRoutes } from "../../src/signals/publication-approval-admin-route.mjs";

const migrations = await Promise.all([
  "../../db/migrations/0004_signal_publication_outbox.sql",
  "../../db/migrations/0005_signal_publication_attempt_ledger.sql",
  "../../db/migrations/0006_attempt_ledger_evidence_transition_guard.sql",
  "../../db/migrations/0010_durable_publication_authorization.sql",
  "../../db/migrations/0011_publication_approval_evidence.sql",
].map((path) => readFile(new URL(path, import.meta.url), "utf8")));

function makeD1() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON");
  for (const migration of migrations) sqlite.exec(migration);
  const db = {
    prepare(sql) {
      let values = [];
      const statement = {
        bind(...args) { values = args; return statement; },
        run() { const result = sqlite.prepare(sql).run(...values); return { meta: { changes: Number(result.changes) }; },
        first() { return sqlite.prepare(sql).get(...values) ?? null; },
        all() { return { results: sqlite.prepare(sql).all(...values) }; },
      };
      return statement;
    },
    async batch(statements) {
      sqlite.exec("BEGIN IMMEDIATE");
      try { const results = statements.map((statement) => statement.run()); sqlite.exec("COMMIT"); return results; }
      catch (error) { sqlite.exec("ROLLBACK"); throw error; }
    },
    close() { sqlite.close(); },
  };
  return { sqlite, db };
}

async function setup() {
  const { sqlite, db } = makeD1();
  const outbox = new D1SignalOutboxRepository(db, {
    now: () => "2026-12-09T10:00:00.000Z",
    newId: (() => { let id = 0; return () => "approval-route-" + (++id); })(),
  });
  const reserved = await outbox.reserveSignal({
    sourceSystem: "NEXORA_SYNTHETIC_TEST",
    sourceVersion: "approval-route-v1",
    sourceEventId: "approval-route-event-1",
    payload: { text: "Exact synthetic preview content", parseMode: "HTML" },
  }, ["PUBLIC_FA"]);
  const idempotencyKey = reserved.deliveries[0].idempotency_key;
  const routes = createPublicationApprovalAdminRoutes({
    now: () => "2026-12-09T10:00:00.000Z",
    authorizationRepositoryFactory: (binding) => new (class {
      constructor() {
        this.repository = new (requireAuthorizationRepository())(binding, {
          now: () => "2026-12-09T10:00:00.000Z",
          newId: () => "approval-route-authorization-1",
        });
      }
      createAuthorization(input) { return this.repository.createAuthorization(input); }
    })(),
  });
  return { sqlite, db, routes, idempotencyKey };
}

function requireAuthorizationRepository() {
  return AuthorizationRepository;
}
import { D1PublicationAuthorizationRepository as AuthorizationRepository } from "../../src/signals/d1-publication-authorization-repository.mjs";

const ownerPreview = { permission: "signals:publication:preview", roles: ["owner"], principalId: "owner-server-principal-1" };
const ownerApprove = { permission: "signals:publication:authorize", roles: ["owner"], principalId: "owner-server-principal-1" };

test("owner preview returns exact content, destination and candidate fingerprint without creating authorization", async () => {
  const ctx = await setup();
  try {
    const route = ctx.routes["GET /admin/api/signals/outbox/candidate"];
    const response = await route.handler(new Request("https://isolated.example/admin/api/signals/outbox/candidate?idempotencyKey=" + encodeURIComponent(ctx.idempotencyKey)), { DB: ctx.db }, ownerPreview);
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.candidate.destinationKey, "PUBLIC_FA");
    assert.equal(body.candidate.payload.text, "Exact synthetic preview content");
    assert.equal(body.candidate.payload.parseMode, "HTML");
    assert.match(body.candidate.payloadSha256, /^[a-f0-9]{64}$/);
    assert.match(body.candidate.candidateFingerprint, /^[a-f0-9]{64}$/);
    const count = await ctx.db.prepare("SELECT COUNT(*) AS count FROM signal_publication_authorizations").first();
    assert.equal(count.count, 0);
  } finally { ctx.sqlite.close(); }
});

test("explicit owner approval persists canonical server-derived evidence bound to exact preview", async () => {
  const ctx = await setup();
  try {
    const preview = await ctx.routes["GET /admin/api/signals/outbox/candidate"].handler(
      new Request("https://isolated.example/admin/api/signals/outbox/candidate?idempotencyKey=" + encodeURIComponent(ctx.idempotencyKey)),
      { DB: ctx.db }, ownerPreview,
    );
    const candidate = (await preview.json()).candidate;
    const response = await ctx.routes["POST /admin/api/signals/outbox/authorize"].handler(
      new Request("https://isolated.example/admin/api/signals/outbox/authorize", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          idempotencyKey: ctx.idempotencyKey,
          candidateFingerprint: candidate.candidateFingerprint,
          confirmationPhrase: "APPROVE EXACT PUBLICATION",
          reason: "Approved exact synthetic test content",
          expiresAtUtc: "2026-12-09T10:05:00.000Z",
        }),
      }),
      { DB: ctx.db }, ownerApprove,
    );
    assert.equal(response.status, 201);
    const body = await response.json();
    assert.equal(body.authorization.state, "ACTIVE");
    assert.equal(body.authorization.deliveryId, candidate.deliveryId);
    assert.equal(body.authorization.destinationKey, "PUBLIC_FA");
    const row = await ctx.db.prepare(
      "SELECT authorized_by_principal_id,approval_evidence_sha256,approval_evidence_json FROM signal_publication_authorizations",
    ).first();
    assert.equal(row.authorized_by_principal_id, "owner-server-principal-1");
    assert.equal(createHash("sha256").update(row.approval_evidence_json).digest("hex"), row.approval_evidence_sha256);
    const evidence = JSON.parse(row.approval_evidence_json);
    assert.equal(evidence.authenticatedPrincipalId, "owner-server-principal-1");
    assert.equal(evidence.candidate.payload.text, "Exact synthetic preview content");
    assert.equal(evidence.candidate.destinationKey, "PUBLIC_FA");
    assert.equal(evidence.operatorConfirmed, true);
    assert.equal(evidence.confirmationPhrase, "APPROVE EXACT PUBLICATION");
    assert.equal(evidence.reason, "Approved exact synthetic test content");
    const delivery = await ctx.db.prepare("SELECT status,attempts FROM signal_publication_deliveries WHERE idempotency_key=?").bind(ctx.idempotencyKey).first();
    assert.equal(delivery.status, "RESERVED");
    assert.equal(delivery.attempts, 0);
  } finally { ctx.sqlite.close(); }
});

test("approval fails closed for stale candidate fingerprints, wrong phrase and expired timestamps", async () => {
  const ctx = await setup();
  try {
    const invoke = (overrides = {}) => ctx.routes["POST /admin/api/signals/outbox/authorize"].handler(
      new Request("https://isolated.example/admin/api/signals/outbox/authorize", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          idempotencyKey: ctx.idempotencyKey,
          candidateFingerprint: "0".repeat(64),
          confirmationPhrase: "APPROVE EXACT PUBLICATION",
          reason: "Synthetic approval",
          expiresAtUtc: "2026-12-09T10:05:00.000Z",
          ...overrides,
        }),
      }),
      { DB: ctx.db }, ownerApprove,
    );
    assert.equal((await invoke()).status, 409);
    const preview = await ctx.routes["GET /admin/api/signals/outbox/candidate"].handler(
      new Request("https://isolated.example/admin/api/signals/outbox/candidate?idempotencyKey=" + encodeURIComponent(ctx.idempotencyKey)),
      { DB: ctx.db }, ownerPreview,
    );
    const fingerprint = (await preview.json()).candidate.candidateFingerprint;
    assert.equal((await invoke({ candidateFingerprint: fingerprint, confirmationPhrase: "approve" })).status, 422);
    assert.equal((await invoke({ candidateFingerprint: fingerprint, expiresAtUtc: "2026-12-09T09:59:59.000Z" })).status, 422);
    const count = await ctx.db.prepare("SELECT COUNT(*) AS count FROM signal_publication_authorizations").first();
    assert.equal(count.count, 0);
  } finally { ctx.sqlite.close(); }
});

test("publication preview and approval reject non-owner or forged actor contexts", async () => {
  const ctx = await setup();
  try {
    const preview = await ctx.routes["GET /admin/api/signals/outbox/candidate"].handler(
      new Request("https://isolated.example/admin/api/signals/outbox/candidate?idempotencyKey=" + encodeURIComponent(ctx.idempotencyKey)),
      { DB: ctx.db }, { ...ownerPreview, roles: ["support_agent"] },
    );
    assert.equal(preview.status, 403);
    const approve = await ctx.routes["POST /admin/api/signals/outbox/authorize"].handler(
      new Request("https://isolated.example/admin/api/signals/outbox/authorize", {
        method: "POST", headers: { "content-type": "application/json" }, body: "{}",
      }),
      { DB: ctx.db }, { ...ownerApprove, principalId: "" },
    );
    assert.equal(approve.status, 403);
  } finally { ctx.sqlite.close(); }
});
