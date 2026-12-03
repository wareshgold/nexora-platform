import test from "node:test";
import assert from "node:assert/strict";
import {
  ROLES, PERMISSIONS, hasPermission, canAccessCustomer,
} from "../../src/security/access-control.mjs";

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

test("no role has trading-account credential access", () => {
  for (const role of Object.values(ROLES)) {
    assert.equal(hasPermission(role, "trading:credentials:access"), false);
  }
  for (const role of [ROLES.OWNER, ROLES.OPERATIONS_ADMIN, ROLES.SUPPORT_AGENT, ROLES.BILLING_ADMIN, ROLES.CUSTOMER]) {
    assert.equal(hasPermission(role, PERMISSIONS.PRODUCTION_DEPLOY), false);
  }
});
