import { createNexoraWorker } from "../worker/create-worker.mjs";
import { D1SignalOutboxRepository } from "../signals/d1-signal-outbox-repository.mjs";
import { createResultReplyAutoApprover } from "../signals/result-reply-auto-approval.mjs";
import { publishRunnerSignals } from "../signals/runner-signal-publication.mjs";
import { sweepResultReplies } from "../signals/result-reply-sweep.mjs";
import { runScheduledPerformanceReports } from "../signals/performance-report.mjs";
import { runScheduledOldSignalCleanup } from "../signals/old-signal-cleanup.mjs";
import { runScheduledPublicContent } from "../signals/public-content-campaign.mjs";
import { deliverTelegramOutboxItem } from "../signals/telegram-outbox-delivery-adapter.mjs";

/**
 * Isolated Worker entry for the signal result reply path.
 *
 * Admin routes:
 * - POST /admin/api/signals/results/replies/reserve
 * - POST /admin/api/signals/outbox/deliver
 *
 * Scheduled run:
 * - Set RESULT_REPLY_SERVER_NAMESPACE and RESULT_REPLY_ACCOUNT_FINGERPRINT to
 *   work on one account.
 * - Each run first publishes new accepted Runner signals to VIP, then reserves
 *   the result replies.
 * - Set RESULT_REPLY_AUTO_DELIVER to "true" to send the reserved messages in
 *   the same run. Set RESULT_REPLY_AUTO_PUBLISH to "false" to skip signal
 *   publication. Owner rule 2026-12-12: a signal and its result need no
 *   approval.
 *
 * It reads stored Runner evidence read-only. It does not call the Runner,
 * receive Telegram updates, or edit an earlier signal message.
 *
 * Bindings: DB (D1), TELEGRAM_BOT_TOKEN, TELEGRAM_PUBLIC_FA_CHAT_ID,
 * TELEGRAM_PUBLIC_EN_CHAT_ID, TELEGRAM_VIP_FA_CHAT_ID, TELEGRAM_VIP_EN_CHAT_ID,
 * and the Admin auth/Access values that createNexoraWorker already requires.
 */

const MAX_DELIVERIES_PER_RUN = 20;

function destinationChatIds(env) {
  return {
    PUBLIC_FA: env.TELEGRAM_PUBLIC_FA_CHAT_ID,
    PUBLIC_EN: env.TELEGRAM_PUBLIC_EN_CHAT_ID,
    VIP_FA: env.TELEGRAM_VIP_FA_CHAT_ID,
    VIP_EN: env.TELEGRAM_VIP_EN_CHAT_ID,
  };
}

export async function runResultReplySweep(env, options = {}) {
  if (!env?.DB) return Object.freeze({ status: "DATABASE_NOT_CONFIGURED" });
  if (!env.RESULT_REPLY_SERVER_NAMESPACE || !env.RESULT_REPLY_ACCOUNT_FINGERPRINT) {
    return Object.freeze({ status: "SWEEP_NOT_CONFIGURED" });
  }
  const repository = new D1SignalOutboxRepository(env.DB);
  const publication = env.RESULT_REPLY_AUTO_PUBLISH === "false"
    ? Object.freeze({ status: "PUBLICATION_DISABLED", published: Object.freeze([]) })
    : await publishRunnerSignals({
        db: env.DB,
        repository,
        serverNamespace: env.RESULT_REPLY_SERVER_NAMESPACE,
        accountFingerprint: env.RESULT_REPLY_ACCOUNT_FINGERPRINT,
      });
  let sweep = { replies: [], status: "SWEEP_SKIPPED" };
  try {
    sweep = await sweepResultReplies({
      db: env.DB,
      repository,
      serverNamespace: env.RESULT_REPLY_SERVER_NAMESPACE,
      accountFingerprint: env.RESULT_REPLY_ACCOUNT_FINGERPRINT,
    });
  } catch (e) {
    console.error("REPLY_SWEEP_ERR", e?.message, "| continuing with publications only");
  }
  const reserved = [
    ...publication.published
      .filter((item) => ["RESERVED", "FAILED_RETRYABLE"].includes(item.status))
      .map((item) => item.idempotencyKey),
    ...sweep.replies.filter((reply) => reply.reserved === true).map((reply) => reply.idempotencyKey),
  ];

  // Backfill: if nothing to reserve from this run, pick up any RESERVED deliveries
  // directly from DB. This breaks the circular dependency where publications
  // were created in a previous cron run and are waiting for send.
  if (env.RESULT_REPLY_AUTO_DELIVER === "true" && reserved.length === 0) {
    try {
      const pending = await env.DB.prepare(
        "SELECT idempotency_key FROM signal_publication_deliveries WHERE status='RESERVED' ORDER BY created_at ASC LIMIT 20"
      ).all();
      const pendingKeys = (pending?.results ?? []).map((r) => r.idempotency_key);
      if (pendingKeys.length > 0) {
        console.error("BACKFILL_PICKED_UP", pendingKeys.length);
        reserved.push(...pendingKeys);
      } else {
        console.error("BACKFILL_EMPTY");
      }
    } catch (e) {
      console.error("BACKFILL_ERR", e?.message);
    }
  }
  if (env.RESULT_REPLY_AUTO_DELIVER !== "true" || reserved.length === 0) {
    return Object.freeze({ ...sweep, publication, delivered: 0 });
  }

  const autoApprove = createResultReplyAutoApprover({ db: env.DB });
  const fetchImpl = options.fetchImpl ?? ((input, init) => fetch(input, init));
  const deliveries = [];
  for (const idempotencyKey of reserved.slice(0, MAX_DELIVERIES_PER_RUN)) {
    deliveries.push(await deliverTelegramOutboxItem({
      db: env.DB,
      repository,
      idempotencyKey,
      botToken: env.TELEGRAM_BOT_TOKEN,
      destinationChatIds: destinationChatIds(env),
      fetchImpl,
      authorizeDelivery: (delivery) => autoApprove(delivery),
    }));
  }
  return Object.freeze({
    ...sweep, publication, delivered: deliveries.length, deliveries: Object.freeze(deliveries),
  });
}

const worker = createNexoraWorker({
  async dispatchTelegramUpdate() {},
  enableResultReply: true,
  enableAtomicRunnerIngest: true,
  resultReplyOptions: {
    delivery: { fetchImpl: (input, init) => fetch(input, init) },
  },
});

export default Object.freeze({
  fetch: (request, env) => worker.fetch(request, env),
  async scheduled(_controller, env, ctx) {
    const run = async () => {
      let r;
      try {
        r = await runResultReplySweep(env);
        console.error("SCHEDULED_OK", JSON.stringify({delivered: r?.delivered, pubStatus: r?.publication?.status, pubCount: r?.publication?.published?.length ?? 0, autoDeliver: env.RESULT_REPLY_AUTO_DELIVER, autoPublish: env.RESULT_REPLY_AUTO_PUBLISH}));
      } catch (e) {
        console.error("SCHEDULED_ERR", e?.message, "| STACK:", (e?.stack||"").substring(0,400));
        r = { status: "SWEEP_FAILED", error: e?.message };
      }
      try {
        const reports = await runScheduledPerformanceReports(env);
        if (reports.status === "DONE") console.error("REPORT_SCHEDULED_OK", JSON.stringify(reports));
      } catch (e) {
        console.error("REPORT_SCHEDULED_ERR", e?.message);
      }
      try {
        const cleanup = await runScheduledOldSignalCleanup(env);
        if (cleanup.status === "DONE" || cleanup.status === "NOTHING_TO_CLEAN") {
          console.error("CLEANUP_OK", JSON.stringify({ date: cleanup.date, deleted: cleanup.deleted, failed: cleanup.failed }));
        }
      } catch (e) {
        console.error("CLEANUP_ERR", e?.message);
      }
      try {
        const content = await runScheduledPublicContent(env);
        if (content.status === "DONE" && (content.posted.length > 0 || content.errors.length > 0)) {
          console.error("CONTENT_OK", JSON.stringify(content));
        }
      } catch (e) {
        console.error("CONTENT_ERR", e?.message);
      }
      return r;
    };
    if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(run());
    else await run();
  },
});