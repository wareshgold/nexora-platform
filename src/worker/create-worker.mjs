import { D1SecurityRepository } from "../repositories/d1-security-repository.mjs";
import { createTelegramWebhookHandler } from "../security/webhook-handler.mjs";
import { createAdminAuthHandler } from "../security/admin-auth-handler.mjs";
import { createAdminAuthorizationMiddleware } from "../security/admin-authorization-middleware.mjs";
import { createGoldReportingAdminRoutes } from "../reporting/mt5-history-admin-route.mjs";
import { createRunnerLifecycleEventAdminRoutes } from "../reporting/runner-lifecycle-event-admin-route.mjs";
import { createAtomicRunnerIngestAdminRoute } from "../reporting/atomic-runner-ingestion-admin-route.mjs";
import { createTelegramOutboxDeliveryAdminRoutes } from "../signals/telegram-outbox-delivery-adapter.mjs";
import { createPublicationApprovalAdminRoutes } from "../signals/publication-approval-admin-route.mjs";
import { createResultReplyAdminRoutes } from "../signals/result-reply-admin-route.mjs";
import { createResultReplyDeliveryAuthorizer } from "../signals/result-reply-auto-approval.mjs";

const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
});

/**
 * Create an isolated Worker fetch handler. The caller supplies the actual
 * Telegram update dispatcher; this module never connects to the active Worker.
 *
 * Required bindings:
 * - TELEGRAM_WEBHOOK_SECRET: Cloudflare Secret
 * - DB: isolated Cloudflare D1 binding
 *
 * @param {{dispatchTelegramUpdate:(update:object,env:object)=>Promise<void>,repositoryFactory?:(db:object)=>object,maxWebhookBodyBytes?:number}} options
 */
export function createNexoraWorker(options) {
  if (typeof options?.dispatchTelegramUpdate !== "function") {
    throw new TypeError("dispatchTelegramUpdate function required");
  }
  const repositoryFactory = options.repositoryFactory ?? ((db) => new D1SecurityRepository(db));
  const reportingRoutes = options.enableGoldReportingIngest === true
    ? { ...createGoldReportingAdminRoutes(options.goldReportingOptions), ...createRunnerLifecycleEventAdminRoutes(options.runnerLifecycleEventOptions) }
    : {};
  const atomicRunnerIngestRoutes = options.enableAtomicRunnerIngest === true
    ? { "POST /admin/api/reporting/runner-source/atomic-ingest": createAtomicRunnerIngestAdminRoute(options.atomicRunnerIngestOptions) }
    : {};
  const telegramOutboxRoutes = options.enableTelegramOutboxDelivery === true
    ? createTelegramOutboxDeliveryAdminRoutes(options.telegramOutboxDeliveryOptions)
    : {};
  const publicationApprovalRoutes = options.enablePublicationApproval === true
    ? createPublicationApprovalAdminRoutes(options.publicationApprovalOptions)
    : {};
  const resultReplyOptions = options.resultReplyOptions ?? {};
  // A result reply needs no owner approval (owner rule 2026-12-12), so this
  // opt-in serves the reservation route and the delivery route with the
  // automatic result-reply authorizer.
  const resultReplyRoutes = options.enableResultReply === true
    ? {
        ...createResultReplyAdminRoutes(resultReplyOptions),
        ...createTelegramOutboxDeliveryAdminRoutes({
          ...(resultReplyOptions.delivery ?? {}),
          authorizeDelivery: createResultReplyDeliveryAuthorizer(resultReplyOptions.authorizer ?? {}),
        }),
      }
    : {};
  const adminRoutes = { ...reportingRoutes, ...atomicRunnerIngestRoutes, ...telegramOutboxRoutes, ...publicationApprovalRoutes, ...resultReplyRoutes, ...(options.adminRoutes ?? {}) };

  return {
    async fetch(request, env) {
      const url = new URL(request.url);
      if (request.method === "GET" && url.pathname === "/health") {
        return json({ service: "nexora-isolated-worker", status: "ok" });
      }

      if (url.pathname.startsWith("/admin/auth/")) {
        if (!env?.DB) return json({ ok: false, error: "database_not_configured" }, 503);
        const handler = createAdminAuthHandler({
          repository: repositoryFactory(env.DB),
          verifyAccess: options.verifyAccessToken,
        });
        return handler(request, env);
      }

      if (url.pathname.startsWith("/admin/api/")) {
        if (!env?.DB) return json({ ok: false, error: "database_not_configured" }, 503);
        const authorize = createAdminAuthorizationMiddleware({
          repository: repositoryFactory(env.DB),
          verifyAccess: options.verifyAccessToken,
          routes: adminRoutes,
        });
        return authorize(request, env);
      }

      if (request.method === "POST" && url.pathname === "/telegram/webhook") {
        if (typeof env?.TELEGRAM_WEBHOOK_SECRET !== "string" || env.TELEGRAM_WEBHOOK_SECRET.length === 0) {
          return json({ ok: false, error: "webhook_not_configured" }, 503);
        }
        if (!env?.DB) return json({ ok: false, error: "database_not_configured" }, 503);

        const handler = createTelegramWebhookHandler({
          secret: env.TELEGRAM_WEBHOOK_SECRET,
          repository: repositoryFactory(env.DB),
          dispatch: (update) => options.dispatchTelegramUpdate(update, env),
          maxBodyBytes: options.maxWebhookBodyBytes,
        });
        return handler(request);
      }

      return json({ ok: false, error: "not_found" }, 404);
    },
  };
}
