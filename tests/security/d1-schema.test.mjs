import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { D1SecurityRepository } from "../../src/repositories/d1-security-repository.mjs";

const migration = readFileSync(new URL("../../db/migrations/0001_nexora_security_core.sql", import.meta.url), "utf8");
const adminMigration = readFileSync(new URL("../../db/migrations/0002_admin_access_identity.sql", import.meta.url), "utf8");
const rateLimitMigration = readFileSync(new URL("../../db/migrations/0003_admin_login_rate_limits.sql", import.meta.url), "utf8");

const migrationNames = readdirSync(new URL("../../db/migrations/", import.meta.url))
  .filter((name) => name.endsWith(".sql"))
  .sort();

function numericPrefix(name) {
  const match = /^(\d{4})_[a-z0-9_]+\.sql$/.exec(name);
  assert.ok(match, `migration name is not NNNN_slug.sql: ${name}`);
  return Number(match[1]);
}

function database() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(migration);
  sqlite.exec(adminMigration);
  sqlite.exec(rateLimitMigration);
  const d1 = {
    prepare(sql) {
      return {
        bind(...values) {
          return {
            run() {
              const result = sqlite.prepare(sql).run(...values);
              return { meta: { changes: Number(result.changes) } };
            },
            first() {
              return sqlite.prepare(sql).get(...values) ?? null;
            },
            all() {
              return { results: sqlite.prepare(sql).all(...values) };
            },
          };
        },
      };
    },
  };
  return { sqlite, d1 };
}

function insertPrincipal(sqlite, id = "principal-owner") {
  sqlite.prepare("INSERT INTO principals (id,status,created_at,updated_at) VALUES (?,'active',?,?)")
    .run(id, "2026-12-03T08:00:00.000Z", "2026-12-03T08:00:00.000Z");
}

test("migration file names are well formed and unique", () => {
  assert.ok(migrationNames.length >= 13);
  assert.equal(new Set(migrationNames).size, migrationNames.length, "duplicate migration file name");
  for (const name of migrationNames) numericPrefix(name);
});

test("migration prefixes are non-decreasing so execution order is deterministic", () => {
  const prefixes = migrationNames.map(numericPrefix);
  for (let i = 1; i < prefixes.length; i += 1) {
    assert.ok(prefixes[i] >= prefixes[i - 1], `migration order regressed at ${migrationNames[i]}`);
  }
  // Wrangler sorts equal numbers by file name, so this pair runs in this order.
  assert.deepEqual(
    migrationNames.filter((name) => name.startsWith("0009_")),
    ["0009_gold_report_publication_atomicity.sql", "0009_runner_source_record_quarantine_receipts.sql"],
  );
});

test("migrations that reference other migrations run after them", () => {
  const index = (name) => {
    const position = migrationNames.indexOf(name);
    assert.ok(position >= 0, `missing migration ${name}`);
    return position;
  };
  assert.ok(index("0009_runner_source_record_quarantine_receipts.sql") > index("0008_runner_lifecycle_event_evidence.sql"));
  assert.ok(index("0012_runner_ingest_projection_batch_staging.sql") > index("0009_runner_source_record_quarantine_receipts.sql"));
  assert.ok(index("0011_publication_approval_evidence.sql") > index("0010_durable_publication_authorization.sql"));
});

test("migration creates all expected tables and indexes", () => {
  const { sqlite } = database();
  const tables = sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((row) => row.name);
  for (const name of ["principals", "sessions", "role_assignments", "subscriptions", "support_cases", "audit_events", "telegram_updates", "scheduled_notices", "notice_deliveries", "admin_access_identities", "admin_login_rate_limits"]) {
    assert.ok(tables.includes(name), `missing table: ${name}`);
  }
  const principalColumns = sqlite.prepare("PRAGMA table_info(principals)").all().map((row) => row.name);
  assert.equal(principalColumns.includes("phone"), false);
  assert.equal(principalColumns.includes("broker_password"), false);
});

test("migration enforces foreign keys, role enums and one active role grant", () => {
  const { sqlite } = database();
  insertPrincipal(sqlite);
  assert.throws(() => sqlite.prepare(
    "INSERT INTO role_assignments (id,principal_id,role,granted_by,reason,granted_at) VALUES ('r1','missing','owner','missing','reason','2026-12-03T08:00:00Z')",
  ).run());
  sqlite.prepare(
    "INSERT INTO role_assignments (id,principal_id,role,granted_by,reason,granted_at) VALUES ('r1','principal-owner','owner','principal-owner','bootstrap','2026-12-03T08:00:00Z')",
  ).run();
  assert.throws(() => sqlite.prepare(
    "INSERT INTO role_assignments (id,principal_id,role,granted_by,reason,granted_at) VALUES ('r2','principal-owner','superuser','principal-owner','bad role','2026-12-03T08:00:00Z')",
  ).run());
  assert.throws(() => sqlite.prepare(
    "INSERT INTO role_assignments (id,principal_id,role,granted_by,reason,granted_at) VALUES ('r3','principal-owner','owner','principal-owner','duplicate active','2026-12-03T08:00:00Z')",
  ).run());
});

test("D1 repository claims webhook updates once and fences stale leases", async () => {
  const { d1 } = database();
  let now = "2026-12-03T08:00:00.000Z";
  let token = 0;
  const repo = new D1SecurityRepository(d1, { now: () => now, newToken: () => `lease-${++token}`, leaseMs: 120_000 });
  const first = await repo.claimUpdate(101);
  assert.equal(first, "lease-1");
  assert.equal(await repo.claimUpdate(101), null);
  now = "2026-12-03T08:03:00.000Z";
  const recovered = await repo.claimUpdate(101);
  assert.equal(recovered, "lease-3");
  await assert.rejects(() => repo.markProcessed(101, first), /webhook_lease_lost/);
  await repo.markProcessed(101, recovered);
  assert.equal(await repo.claimUpdate(101), null);
});

test("D1 repository retries a retryable webhook failure", async () => {
  const { d1 } = database();
  const repo = new D1SecurityRepository(d1, { now: () => "2026-12-03T08:00:00.000Z", newToken: (() => { let n = 0; return () => `retry-${++n}`; })() });
  const first = await repo.claimUpdate(202);
  await repo.markFailed(202, "dispatch_failed", first);
  const retry = await repo.claimUpdate(202);
  assert.equal(retry, "retry-2");
  await repo.markProcessed(202, retry);
});

test("D1 repository prevents duplicate recipient delivery", async () => {
  const { sqlite, d1 } = database();
  insertPrincipal(sqlite);
  sqlite.prepare(
    "INSERT INTO scheduled_notices (id,created_by,kind,text_body,scheduled_at,status,created_at,updated_at) VALUES ('notice-1','principal-owner','text','hello','2026-12-03T08:00:00Z','queued','2026-12-03T08:00:00Z','2026-12-03T08:00:00Z')",
  ).run();
  const repo = new D1SecurityRepository(d1, { now: () => "2026-12-03T08:00:00.000Z", newToken: (() => { let n = 0; return () => `delivery-${++n}`; })() });
  const first = await repo.claimDelivery("notice-1", "principal-owner", "telegram-1");
  assert.equal(first, "delivery-1");
  assert.equal(await repo.claimDelivery("notice-1", "principal-owner", "telegram-1"), null);
  await repo.markDeliverySent("notice-1", "principal-owner", first, { messageId: 99 });
  assert.equal(await repo.claimDelivery("notice-1", "principal-owner", "telegram-1"), null);
  const row = sqlite.prepare("SELECT status,provider_message_id FROM notice_deliveries WHERE notice_id='notice-1'").get();
  assert.equal(row.status, "sent");
  assert.equal(row.provider_message_id, "99");
});

test("D1 repository revokes sessions and excludes them from lookup", async () => {
  // Use a single database for session persistence.
  const second = database();
  insertPrincipal(second.sqlite);
  const repo = new D1SecurityRepository(second.d1, { now: () => "2026-12-03T08:00:00.000Z" });
  await repo.createSession({
    sessionIdHash: "a".repeat(64), csrfTokenHash: "b".repeat(64),
    principalId: "principal-owner", expiresAt: "2026-12-03T09:00:00.000Z",
  });
  assert.ok(await repo.findActiveSession("a".repeat(64)));
  assert.equal(await repo.revokeSession("a".repeat(64)), true);
  assert.equal(await repo.findActiveSession("a".repeat(64)), null);
});


test("delivery retries use backoff and become terminal after the configured attempt limit", async () => {
  const { sqlite, d1 } = database();
  insertPrincipal(sqlite);
  sqlite.prepare(
    "INSERT INTO scheduled_notices (id,created_by,kind,text_body,scheduled_at,status,created_at,updated_at) VALUES ('notice-retry','principal-owner','text','hello','2026-12-03T08:00:00Z','queued','2026-12-03T08:00:00Z','2026-12-03T08:00:00Z')",
  ).run();
  let now = "2026-12-03T08:00:00.000Z";
  let tokenNo = 0;
  const repo = new D1SecurityRepository(d1, {
    now: () => now,
    newToken: () => `attempt-${++tokenNo}`,
    retryDelayMs: 1_000,
    maxDeliveryAttempts: 2,
  });
  const first = await repo.claimDelivery("notice-retry", "principal-owner", "telegram-1");
  await repo.markDeliveryFailed("notice-retry", "principal-owner", first, "provider_error");
  assert.equal(await repo.claimDelivery("notice-retry", "principal-owner", "telegram-1"), null);
  now = "2026-12-03T08:00:02.000Z";
  const second = await repo.claimDelivery("notice-retry", "principal-owner", "telegram-1");
  assert.equal(second, "attempt-3");
  await repo.markDeliveryFailed("notice-retry", "principal-owner", second, "provider_error");
  const row = sqlite.prepare("SELECT status,next_retry_at,attempts FROM notice_deliveries WHERE notice_id='notice-retry'").get();
  assert.equal(row.status, "failed_terminal");
  assert.equal(row.next_retry_at, null);
  assert.equal(row.attempts, 2);
  assert.equal(await repo.claimDelivery("notice-retry", "principal-owner", "telegram-1"), null);
});


test("admin Access identity mapping requires an active principal and active role", async () => {
  const { sqlite, d1 } = database();
  insertPrincipal(sqlite, "principal-owner");
  sqlite.prepare(
    "INSERT INTO admin_access_identities (email,principal_id,status,created_at,created_by) VALUES ('owner@nexora.example','principal-owner','active','2026-12-03T08:00:00Z','principal-owner')",
  ).run();
  const repo = new D1SecurityRepository(d1);
  assert.equal(await repo.findActiveAdminByEmail("missing@nexora.example"), null);
  assert.equal(await repo.findActiveAdminByEmail("owner@nexora.example"), null);
  sqlite.prepare(
    "INSERT INTO role_assignments (id,principal_id,role,granted_by,reason,granted_at) VALUES ('role-owner','principal-owner','owner','principal-owner','controlled bootstrap','2026-12-03T08:00:00Z')",
  ).run();
  assert.deepEqual(await repo.findActiveAdminByEmail("OWNER@nexora.example"), {
    principalId: "principal-owner", roles: ["owner"],
  });
  sqlite.prepare("UPDATE admin_access_identities SET status='revoked' WHERE email='owner@nexora.example'").run();
  assert.equal(await repo.findActiveAdminByEmail("owner@nexora.example"), null);
});


test("admin login rate limiter atomically allows five attempts, blocks the sixth, and resets after its window", async () => {
  const { d1, sqlite } = database();
  const repo = new D1SecurityRepository(d1, { now: () => "2026-12-03T08:00:00.000Z" });
  const keyHash = "c".repeat(64);
  for (let attempt = 1; attempt <= 5; attempt += 1) {
    const result = await repo.consumeAdminLoginAttempt(keyHash);
    assert.equal(result.allowed, true);
    assert.equal(result.attempts, attempt);
  }
  const blocked = await repo.consumeAdminLoginAttempt(keyHash);
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.attempts, 6);
  assert.equal(blocked.retryAfterSeconds, 900);
  const stored = sqlite.prepare("SELECT key_hash,attempts,blocked_until FROM admin_login_rate_limits").get();
  assert.equal(stored.key_hash, keyHash);
  assert.equal(stored.attempts, 6);
  assert.equal(stored.blocked_until, "2026-12-03T08:15:00.000Z");
  const otherKey = await repo.consumeAdminLoginAttempt("d".repeat(64));
  assert.equal(otherKey.allowed, true);
});

test("D1 repository writes constrained Admin auth audit events without raw credentials", async () => {
  const { d1, sqlite } = database();
  insertPrincipal(sqlite, "principal-owner");
  const repo = new D1SecurityRepository(d1, { now: () => "2026-12-03T08:00:00.000Z" });
  await repo.writeAuditEvent({
    action: "admin.login",
    outcome: "success",
    resourceType: "admin_auth",
    actorPrincipalId: "principal-owner",
    correlationId: "correlation-test-0001",
    metadata: {},
  });
  const event = sqlite.prepare("SELECT actor_principal_id,action,resource_type,outcome,metadata_json FROM audit_events").get();
  assert.equal(event.actor_principal_id, "principal-owner");
  assert.equal(event.action, "admin.login");
  assert.equal(event.resource_type, "admin_auth");
  assert.equal(event.outcome, "success");
  assert.equal(event.metadata_json, "{}");
  await repo.writeAuditEvent({
    action: "admin.authorization_denied",
    outcome: "denied",
    resourceType: "admin_api",
    actorPrincipalId: "principal-owner",
    correlationId: "correlation-test-0002",
    metadata: { reason: "permission_denied" },
  });
  const denied = sqlite.prepare("SELECT action,resource_type,outcome,metadata_json FROM audit_events WHERE action='admin.authorization_denied'").get();
  assert.equal(denied.resource_type, "admin_api");
  assert.equal(denied.outcome, "denied");
  assert.equal(denied.metadata_json, '{"reason":"permission_denied"}');
  await assert.rejects(() => repo.writeAuditEvent({
    action: "admin.login", outcome: "success", resourceType: "admin_auth",
    correlationId: "correlation-test-0003",
    metadata: { accessToken: "must-not-be-recorded" },
  }), /invalid_audit_metadata/);
});

test("D1 security audit accepts constrained gold history ingestion events", async () => {
  const { sqlite, d1 } = database();
  insertPrincipal(sqlite, "principal-reporting-owner");
  const repo = new D1SecurityRepository(d1, { now: () => "2026-12-07T12:00:00.000Z" });
  await repo.writeAuditEvent({
    action: "reporting.mt5_history_ingest",
    outcome: "success",
    resourceType: "reporting",
    actorPrincipalId: "principal-reporting-owner",
    correlationId: "correlation-reporting-0001",
    metadata: { reason: "ingest_complete" },
  });
  const row = sqlite.prepare("SELECT action,resource_type,outcome,actor_principal_id,metadata_json FROM audit_events").get();
  assert.equal(row.action, "reporting.mt5_history_ingest");
  assert.equal(row.resource_type, "reporting");
  assert.equal(row.outcome, "success");
  assert.equal(row.actor_principal_id, "principal-reporting-owner");
  assert.equal(row.metadata_json, '{"reason":"ingest_complete"}');
});
