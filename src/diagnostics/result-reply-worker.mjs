import { createNexoraWorker } from "../worker/create-worker.mjs";
import { D1SignalOutboxRepository } from "../signals/d1-signal-outbox-repository.mjs";
import { createResultReplyAutoApprover } from "../signals/result-reply-auto-approval.mjs";
import { sweepResultReplies } from "../signals/result-reply-sweep.mjs";
import { deliverTelegramOutboxItem } from "../signals/telegram-outbox-delivery-adapter.mjs";

/**
 * Isolated Worker entry for the signal result reply path.
 *
 * Admin routes:
 * - POST /admin/api/signals/results/replies/reserve
 * - POST /admin/api/signals/outbox/deliver
 *
 * Scheduled sweep (optional):
 * - Set RESULT_REPLY_SERVER_NAMESPACE and RESULT_REPLY_ACCOUNT_FINGERPRINT to
 *   reserve replies for stored Runner signals of one account.
 * - Set RESULT_REPLY_AUTO_DELIVER to "true" to send the reserved replies in the
 *   same run. Owner rule 2026-12-12: a result reply needs no approval.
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
  const sweep = await sweepResultReplies({
    db: env.DB,
    serverNamespace: env.RESULT_REPLY_SERVER_NAMESPACE,
    accountFingerprint: env.RESULT_REPLY_ACCOUNT_FINGERPRINT,
  });
  const reserved = sweep.replies.filter((reply) => reply.reserved === true)
    .map((reply) => reply.idempotencyKey);
  if (env.RESULT_REPLY_AUTO_DELIVER !== "true" || reserved.length === 0) {
    return Object.freeze({ ...sweep, delivered: 0 });
  }

  const autoApprove = createResultReplyAutoApprover({ db: env.DB });
  const fetchImpl = options.fetchImpl ?? ((input, init) => fetch(input, init));
  const deliveries = [];
  for (const idempotencyKey of reserved.slice(0, MAX_DELIVERIES_PER_RUN)) {
    deliveries.push(await deliverTelegramOutboxItem({
      db: env.DB,
      repository: new D1SignalOutboxRepository(env.DB),
      idempotencyKey,
      botToken: env.TELEGRAM_BOT_TOKEN,
      destinationChatIds: destinationChatIds(env),
      fetchImpl,
      authorizeDelivery: (delivery) => autoApprove(delivery),
    }));
  }
  return Object.freeze({ ...sweep, delivered: deliveries.length, deliveries: Object.freeze(deliveries) });
}

const worker = createNexoraWorker({
  async dispatchTelegramUpdate() {},
  enableResultReply: true,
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
