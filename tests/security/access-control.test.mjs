import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  ROLES, PERMISSIONS, ROLE_PERMISSIONS, hasPermission, canAccessCustomer,
} from "../../src/security/access-control.mjs";
import { createAtomicRunnerIngestAdminRoute } from "../../src/reporting/atomic-runner-ingestion-admin-route.mjs";
import { createMt5HistoryIngestAdminRoute } from "../../src/reporting/mt5-history-admin-route.mjs";
import {
  createRunnerLifecycleEventIngestAdminRoute,
  createRunnerLifecycleEventQueryAdminRoute,
} from "../../src/reporting/runner-lifecycle-event-admin-route.mjs";
import {
  createTelegramOutboxDeliveryAdminRoute,
} from "../../src/signals/telegram-outbox-delivery-adapter.mjs";
import {
  createPublicationApprovalAdminRoutes,
} from "../../src/signals/publication-approval-admin-route.mjs";

// Real route policies, built with defaults. These are the authorization source of
// truth today; the permission map must describe exactly the same grants.
const ROUTE_POLICIES = [
  createAtomicRunnerIngestAdminRoute(),
  createMt5HistoryIngestAdminRoute(),
  createRunnerLifecycleEventIngestAdminRoute(),
  createRunnerLifecycleEventQueryAdminRoute(),
  createTelegramOutboxDeliveryAdminRoute({ authorizeDelivery: () => false }),
  ...Object.values(createPublicationApprovalAdminRoutes()),
];

function rolesGranting(permission) {
  return Object.entries(ROLE_PERMISSIONS)
    .filter(([, granted]) => granted.includes(permission))
    .map(([role]) => role)
    .sort();
}

const ROUTE_SOURCES = [
  "../../src/reporting/atomic-runner-ingestion-admin-route.mjs",
  "../../src/reporting/mt5-history-admin-route.mjs",
  "../../src/reporting/runner-lifecycle-event-admin-route.mjs",
  "../../src/signals/publication-approval-admin-route.mjs",
  "../../src/signals/telegram-outbox-delivery-adapter.mjs",
];

test("unknown roles and permissions are denied", () => {
  assert.equal(hasPermission("root", PERMISSIONS.DASHBOARD_READ), false);
  assert.equal(hasPermission(ROLES.CUSTOMER, "unknown:permission"), false);
});

test("only owner can grant roles", () => {
  assert.equal(hasPermission(ROLES.OWNER, PERMISSIONS.ROLE_GRANT), true);
  assert.equal(hasPermission(ROLES.OWNER, PERMISSIONS.RELEASE_APPROVE), true);
  assert.equal(hasPermission(ROLES.OWNER, PERMISSIONS.PRODUCTION_DEPLOY), false);
  assert.equal(hasPermission(ROLES.DEPLOYMENT_SERVICE, PERMISSIONS.PRODUCTION_DEPLOY), true);
  for (const role of [ROLES.OPERATIONS_ADMIN, ROLES.SUPPORT_AGENT, ROLES.BILLING_ADMIN, ROLES.CUSTOMER]) {
    assert.equal(hasPermission(role, PERMISSIONS.ROLE_GRANT), false);
  }
});

test("support agent is restricted to assigned customer records", () => {
  const context = { role: ROLES.SUPPORT_AGENT, principalId: "agent-1", customerId: "customer-1", assignedCustomerIds: ["customer-1"] };
  assert.equal(canAccessCustomer(context, PERMISSIONS.CUSTOMER_READ_ASSIGNED), true);
  assert.equal(canAccessCustomer({ ...context, assignedCustomerIds: [] }, PERMISSIONS.CUSTOMER_READ_ASSIGNED), false);
  assert.equal(canAccessCustomer(context, PERMISSIONS.CUSTOMER_READ_ANY), false);
});

test("operations admin receives minimal customer scope, not unrestricted customer data", () => {
  const context = { role: ROLES.OPERATIONS_ADMIN, principalId: "ops-1", customerId: "customer-1" };
  assert.equal(canAccessCustomer(context, PERMISSIONS.CUSTOMER_READ_MINIMAL), true);
  assert.equal(canAccessCustomer(context, PERMISSIONS.CUSTOMER_READ_ANY), false);
});

test("billing admin is restricted to billing scope", () => {
  const context = { role: ROLES.BILLING_ADMIN, principalId: "billing-1", customerId: "customer-1", billingCustomerIds: ["customer-1"] };
  assert.equal(canAccessCustomer(context, PERMISSIONS.SUBSCRIPTION_READ_ANY), true);
  assert.equal(canAccessCustomer({ ...context, billingCustomerIds: [] }, PERMISSIONS.SUBSCRIPTION_READ_ANY), false);
  assert.equal(canAccessCustomer(context, PERMISSIONS.CUSTOMER_READ_ANY), false);
});

test("customer can access only its own record", () => {
  const context = { role: ROLES.CUSTOMER, principalId: "customer-1", customerId: "customer-1" };
  assert.equal(canAccessCustomer(context, PERMISSIONS.CUSTOMER_READ_OWN), true);
  assert.equal(canAccessCustomer({ ...context, customerId: "customer-2" }, PERMISSIONS.CUSTOMER_READ_OWN), false);
});

test("owner can preview, authorize and execute signal publication", () => {
  assert.equal(hasPermission(ROLES.OWNER, PERMISSIONS.SIGNAL_PUBLICATION_PREVIEW), true);
  assert.equal(hasPermission(ROLES.OWNER, PERMISSIONS.SIGNAL_PUBLICATION_AUTHORIZE), true);
  assert.equal(hasPermission(ROLES.OWNER, PERMISSIONS.SIGNAL_DELIVERY_EXECUTE), true);
});

test("operations admin can ingest and read reporting data but cannot publish signals", () => {
  assert.equal(hasPermission(ROLES.OPERATIONS_ADMIN, PERMISSIONS.REPORTING_RUNNER_SOURCE_INGEST), true);
  assert.equal(hasPermission(ROLES.OPERATIONS_ADMIN, PERMISSIONS.REPORTING_RUNNER_EVENTS_INGEST), true);
  assert.equal(hasPermission(ROLES.OPERATIONS_ADMIN, PERMISSIONS.REPORTING_RUNNER_EVENTS_READ), true);
  assert.equal(hasPermission(ROLES.OPERATIONS_ADMIN, PERMISSIONS.REPORTING_MT5_HISTORY_INGEST), true);
  assert.equal(hasPermission(ROLES.OPERATIONS_ADMIN, PERMISSIONS.SIGNAL_PUBLICATION_PREVIEW), false);
  assert.equal(hasPermission(ROLES.OPERATIONS_ADMIN, PERMISSIONS.SIGNAL_PUBLICATION_AUTHORIZE), false);
  assert.equal(hasPermission(ROLES.OPERATIONS_ADMIN, PERMISSIONS.SIGNAL_DELIVERY_EXECUTE), false);
});

test("support, billing and customer roles get no signal or reporting permission", () => {
  for (const role of [ROLES.SUPPORT_AGENT, ROLES.BILLING_ADMIN, ROLES.CUSTOMER]) {
    for (const permission of Object.values(PERMISSIONS)) {
      if (!permission.startsWith("signals:") && !permission.startsWith("reporting:")) continue;
      assert.equal(hasPermission(role, permission), false, `${role} must not hold ${permission}`);
    }
  }
});

test("every permission string declared by an admin route is defined and granted", () => {
  const declared = new Set();
  for (const relative of ROUTE_SOURCES) {
    const source = readFileSync(new URL(relative, import.meta.url), "utf8");
    for (const match of source.matchAll(/"((?:signals|reporting):[a-z0-9:_-]+)"/g)) {
      declared.add(match[1]);
    }
  }
  assert.ok(declared.size >= 7, `expected at least 7 route permissions, found ${declared.size}`);
  const defined = new Set(Object.values(PERMISSIONS));
  for (const permission of declared) {
    assert.ok(defined.has(permission), `route permission not defined in PERMISSIONS: ${permission}`);
    const granted = Object.values(ROLE_PERMISSIONS).some((list) => list.includes(permission));
    assert.ok(granted, `route permission granted to no role: ${permission}`);
  }
});

test("each route's allowed roles match the roles granted that permission", () => {
  assert.ok(ROUTE_POLICIES.length >= 7, `expected at least 7 route policies, found ${ROUTE_POLICIES.length}`);
  for (const policy of ROUTE_POLICIES) {
    const declaredRoles = [...policy.roles].sort();
    const grantedRoles = rolesGranting(policy.permission);
    assert.deepEqual(
      grantedRoles,
      declaredRoles,
      `role mismatch for ${policy.permission}: route allows [${declaredRoles}], map grants [${grantedRoles}]`,
    );
  }
});

test("no role is granted a signal or reporting permission through another role", () => {
  // Guard against accidental inheritance: every grant must be explicit per role.
  for (const role of Object.values(ROLES)) {
    for (const permission of ROLE_PERMISSIONS[role] ?? []) {
      if (!permission.startsWith("signals:") && !permission.startsWith("reporting:")) continue;
      assert.ok(
        ROUTE_POLICIES.some((policy) => policy.permission === permission && policy.roles.includes(role)),
        `${role} holds ${permission} but no route policy allows that role`,
      );
    }
  }
});

test("default deny for empty, null and unknown permission input", () => {
  for (const role of Object.values(ROLES)) {
    assert.equal(hasPermission(role, ""), false);
    assert.equal(hasPermission(role, null), false);
    assert.equal(hasPermission(role, "signals:publication:unknown"), false);
  }
  assert.equal(hasPermission(null, PERMISSIONS.SIGNAL_DELIVERY_EXECUTE), false);
  assert.equal(hasPermission(undefined, PERMISSIONS.REPORTING_RUNNER_SOURCE_INGEST), false);
});

test("no role has trading-account credential access", () => {
  for (const role of Object.values(ROLES)) {
    assert.equal(hasPermission(role, "trading:credentials:access"), false);
  }
  for (const role of [ROLES.OWNER, ROLES.OPERATIONS_ADMIN, ROLES.SUPPORT_AGENT, ROLES.BILLING_ADMIN, ROLES.CUSTOMER]) {
    assert.equal(hasPermission(role, PERMISSIONS.PRODUCTION_DEPLOY), false);
  }
});
