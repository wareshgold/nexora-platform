import { createNexoraWorker } from "../worker/create-worker.mjs";
import { D1SignalOutboxRepository } from "../signals/d1-signal-outbox-repository.mjs";
import { createResultReplyAutoApprover } from "../signals/result-reply-auto-approval.mjs";
import { publishRunnerSignals } from "../signals/runner-signal-publication.mjs";
import { sweepResultReplies } from "../signals/result-reply-sweep.mjs";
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
  const sweep = await sweepResultReplies({
    db: env.DB,
    repository,
    serverNamespace: env.RESULT_REPLY_SERVER_NAMESPACE,
    accountFingerprint: env.RESULT_REPLY_ACCOUNT_FINGERPRINT,
  });
  const reserved = [
    ...publication.published
      .filter((item) => ["RESERVED", "FAILED_RETRYABLE"].includes(item.status))
      .map((item) => item.idempotencyKey),
    ...sweep.replies.filter((reply) => reply.reserved === true).map((reply) => reply.idempotencyKey),
  ];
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
    const run = () => runResultReplySweep(env).catch(() => ({ status: "SWEEP_FAILED" }));
    if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(run());
    else await run();
  },
});