import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  ROLES, PERMISSIONS, ROLE_PERMISSIONS, hasPermission, canAccessCustomer,
} from "../../src/security/access-control.mjs";

// Route policies are discovered from src/ so that a new admin route cannot
// escape the permission checks by being absent from a hand-written list.

const SRC_DIR = fileURLToPath(new URL("../../src/", import.meta.url));

// Options needed only so that existing factories can be built without side
// effects. A new route that needs another function option must be added here,
// which makes the omission visible instead of silent.
const SAFE_OPTIONS = Object.freeze({
  authorizeDelivery: () => false,
  verifyAccess: () => ({}),
  dispatchTelegramUpdate: () => undefined,
  fetchImpl: async () => new Response("{}"),
});

function listSourceModules(dir = SRC_DIR) {
  const found = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) found.push(...listSourceModules(full));
    else if (entry.isFile() && entry.name.endsWith(".mjs")) found.push(full);
  }
  return found.sort();
}

function isRoutePolicy(value) {
  return Boolean(value) && typeof value === "object" &&
    typeof value.permission === "string" &&
    Array.isArray(value.roles) &&
    typeof value.handler === "function";
}

function collectPolicies(value, sink) {
  if (!value || typeof value !== "object") return;
  if (isRoutePolicy(value)) { sink.push(value); return; }
  const children = Array.isArray(value) ? value : Object.values(value);
  for (const child of children) collectPolicies(child, sink);
}

const discoveredModules = [];
const discoveredPolicies = [];
const discoveryProblems = [];

for (const file of listSourceModules()) {
  const routeName = file.slice(SRC_DIR.length).replaceAll("\\", "/");
  let module;
  try {
    module = await import(pathToFileURL(file).href);
  } catch (error) {
    discoveryProblems.push(`src/${routeName}: import failed: ${error.message}`);
    continue;
  }
  const factories = Object.entries(module).filter(([name, value]) =>
    typeof value === "function" && /^create\w*(Route|Routes)$/.test(name));
  if (factories.length === 0) continue;

  const source = readFileSync(file, "utf8");
  discoveredModules.push({ routeName, source });
  for (const [name, factory] of factories) {
    let result;
    try {
      result = factory({ ...SAFE_OPTIONS });
    } catch (error) {
      discoveryProblems.push(`src/${routeName}#${name}: ${error.message}`);
      continue;
    }
    const found = [];
    collectPolicies(result, found);
    if (found.length === 0) discoveryProblems.push(`src/${routeName}#${name}: returned no route policy`);
    discoveredPolicies.push(...found);
  }
}

const ROUTE_POLICIES = [...new Map(discoveredPolicies
  .map((policy) => [`${policy.permission}|${[...policy.roles].sort().join(",")}`, policy])).values()];

function rolesGranting(permission) {
  return Object.entries(ROLE_PERMISSIONS)
    .filter(([, granted]) => granted.includes(permission))
    .map(([role]) => role)
    .sort();
}

test("admin route policy modules are discovered from src without a hardcoded list", () => {
  assert.deepEqual(discoveryProblems, [], `route discovery problems:\n${discoveryProblems.join("\n")}`);
  assert.ok(discoveredModules.length >= 5, `expected at least 5 route modules, found ${discoveredModules.length}`);
  assert.ok(ROUTE_POLICIES.length >= 7, `expected at least 7 route policies, found ${ROUTE_POLICIES.length}`);
});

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

test("every permission string declared by a discovered route module is defined and granted", () => {
  const declared = new Set();
  for (const { source } of discoveredModules) {
    for (const match of source.matchAll(/\"((?:signals|reporting):[a-z0-9:_-]+)\"/g)) {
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

test("each discovered route's allowed roles match the roles granted that permission", () => {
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
