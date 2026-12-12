/**
 * NEXORA role permissions. Server-side policy only; never use UI visibility
 * as an authorization boundary.
 *
 * This map is a first implementation baseline and must be applied at every
 * API route before business logic. It does not create or provision accounts.
 */
export const ROLES = Object.freeze({
  OWNER: "owner",
  OPERATIONS_ADMIN: "operations_admin",
  SUPPORT_AGENT: "support_agent",
  BILLING_ADMIN: "billing_admin",
  CUSTOMER: "customer",
  DEPLOYMENT_SERVICE: "deployment_service",
});

export const PERMISSIONS = Object.freeze({
  DASHBOARD_READ: "dashboard:read",
  CUSTOMER_READ_ANY: "customer:read:any",
  CUSTOMER_READ_MINIMAL: "customer:read:minimal",
  CUSTOMER_READ_ASSIGNED: "customer:read:assigned",
  CUSTOMER_READ_OWN: "customer:read:own",
  CUSTOMER_UPDATE_LIMITED: "customer:update:limited",
  CUSTOMER_SUSPEND: "customer:suspend",
  SUBSCRIPTION_READ_ANY: "subscription:read:any",
  SUBSCRIPTION_READ_OWN: "subscription:read:own",
  SUBSCRIPTION_WRITE: "subscription:write",
  SUPPORT_REPLY_ASSIGNED: "support:reply:assigned",
  SUPPORT_CREATE_OWN: "support:create:own",
  NOTICE_SEND_APPROVED: "notice:send:approved",
  NOTICE_BROADCAST_ARBITRARY: "notice:broadcast:arbitrary",
  NOTICE_SCHEDULE_APPROVED: "notice:schedule:approved",
  ROLE_GRANT: "role:grant",
  DATA_EXPORT_ALL: "data:export:all",
  SECRET_MANAGE: "secret:manage",
  RELEASE_APPROVE: "release:approve",
  PRODUCTION_DEPLOY: "production:deploy",
  // Signal publication and reporting routes. These strings must stay identical
  // to the permission declared by each admin route policy.
  SIGNAL_PUBLICATION_PREVIEW: "signals:publication:preview",
  SIGNAL_PUBLICATION_AUTHORIZE: "signals:publication:authorize",
  SIGNAL_DELIVERY_EXECUTE: "signals:delivery:execute",
  SIGNAL_RESULT_REPLY_RESERVE: "signals:results:reserve",
  REPORTING_RUNNER_SOURCE_INGEST: "reporting:runner_source:ingest",
  REPORTING_RUNNER_EVENTS_INGEST: "reporting:runner_events:ingest",
  REPORTING_RUNNER_EVENTS_READ: "reporting:runner_events:read",
  REPORTING_MT5_HISTORY_INGEST: "reporting:mt5_history:ingest",
});

/** @type {Readonly<Record<string, readonly string[]>>} */
export const ROLE_PERMISSIONS = Object.freeze({
  [ROLES.OWNER]: Object.freeze([
    PERMISSIONS.DASHBOARD_READ,
    PERMISSIONS.CUSTOMER_READ_ANY,
    PERMISSIONS.CUSTOMER_READ_MINIMAL,
    PERMISSIONS.CUSTOMER_UPDATE_LIMITED,
    PERMISSIONS.CUSTOMER_SUSPEND,
    PERMISSIONS.SUBSCRIPTION_READ_ANY,
    PERMISSIONS.SUBSCRIPTION_WRITE,
    PERMISSIONS.SUPPORT_REPLY_ASSIGNED,
    PERMISSIONS.NOTICE_SEND_APPROVED,
    PERMISSIONS.NOTICE_BROADCAST_ARBITRARY,
    PERMISSIONS.NOTICE_SCHEDULE_APPROVED,
    PERMISSIONS.ROLE_GRANT,
    PERMISSIONS.DATA_EXPORT_ALL,
    PERMISSIONS.SECRET_MANAGE,
    PERMISSIONS.RELEASE_APPROVE,
    PERMISSIONS.SIGNAL_PUBLICATION_PREVIEW,
    PERMISSIONS.SIGNAL_PUBLICATION_AUTHORIZE,
    PERMISSIONS.SIGNAL_DELIVERY_EXECUTE,
    PERMISSIONS.SIGNAL_RESULT_REPLY_RESERVE,
    PERMISSIONS.REPORTING_RUNNER_SOURCE_INGEST,
    PERMISSIONS.REPORTING_RUNNER_EVENTS_INGEST,
    PERMISSIONS.REPORTING_RUNNER_EVENTS_READ,
    PERMISSIONS.REPORTING_MT5_HISTORY_INGEST,
  ]),
  [ROLES.OPERATIONS_ADMIN]: Object.freeze([
    PERMISSIONS.DASHBOARD_READ,
    PERMISSIONS.CUSTOMER_READ_MINIMAL,
    PERMISSIONS.CUSTOMER_UPDATE_LIMITED,
    PERMISSIONS.CUSTOMER_SUSPEND,
    PERMISSIONS.SUPPORT_REPLY_ASSIGNED,
    PERMISSIONS.NOTICE_SEND_APPROVED,
    PERMISSIONS.NOTICE_SCHEDULE_APPROVED,
    PERMISSIONS.REPORTING_RUNNER_SOURCE_INGEST,
    PERMISSIONS.REPORTING_RUNNER_EVENTS_INGEST,
    PERMISSIONS.REPORTING_RUNNER_EVENTS_READ,
    PERMISSIONS.REPORTING_MT5_HISTORY_INGEST,
  ]),
  [ROLES.SUPPORT_AGENT]: Object.freeze([
    PERMISSIONS.CUSTOMER_READ_ASSIGNED,
    PERMISSIONS.SUPPORT_REPLY_ASSIGNED,
  ]),
  [ROLES.BILLING_ADMIN]: Object.freeze([
    PERMISSIONS.SUBSCRIPTION_READ_ANY,
    PERMISSIONS.SUBSCRIPTION_WRITE,
  ]),
  [ROLES.CUSTOMER]: Object.freeze([
    PERMISSIONS.CUSTOMER_READ_OWN,
    PERMISSIONS.SUBSCRIPTION_READ_OWN,
    PERMISSIONS.SUPPORT_CREATE_OWN,
  ]),
  // Deployment authority belongs to a separately scoped CI principal, never a human app role.
  [ROLES.DEPLOYMENT_SERVICE]: Object.freeze([
    PERMISSIONS.PRODUCTION_DEPLOY,
  ]),
});

/**
 * Unknown roles and permissions are denied.
 * @param {string | null | undefined} role
 * @param {string | null | undefined} permission
 */
export function hasPermission(role, permission) {
  if (typeof role !== "string" || typeof permission !== "string") return false;
  const granted = ROLE_PERMISSIONS[role];
  return Array.isArray(granted) && granted.includes(permission);
}

/**
 * Resource scope is checked separately from role permission.
 * Support agents need an assigned case; billing admins need billing scope;
 * customers can only access their own customer record.
 *
 * @param {{ role: string, principalId: string, customerId: string, assignedCustomerIds?: string[], billingCustomerIds?: string[] }} context
 * @param {string} permission
 */
export function canAccessCustomer(context, permission) {
  if (!context || !hasPermission(context.role, permission)) return false;
  if (context.role === ROLES.OWNER) return true;
  if (context.role === ROLES.OPERATIONS_ADMIN) {
    return permission === PERMISSIONS.CUSTOMER_READ_MINIMAL
      || permission === PERMISSIONS.CUSTOMER_UPDATE_LIMITED;
  }
  if (context.role === ROLES.CUSTOMER) return context.principalId === context.customerId;
  if (context.role === ROLES.SUPPORT_AGENT) {
    return permission === PERMISSIONS.CUSTOMER_READ_ASSIGNED
      && Array.isArray(context.assignedCustomerIds)
      && context.assignedCustomerIds.includes(context.customerId);
  }
  if (context.role === ROLES.BILLING_ADMIN) {
    return permission === PERMISSIONS.SUBSCRIPTION_READ_ANY
      && Array.isArray(context.billingCustomerIds)
      && context.billingCustomerIds.includes(context.customerId);
  }
  return false;
}
