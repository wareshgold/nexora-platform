import { createNexoraWorker } from "../worker/create-worker.mjs";

/**
 * Isolated Worker entry for the signal result reply path.
 *
 * It serves two Admin routes:
 * - POST /admin/api/signals/results/replies/reserve
 * - POST /admin/api/signals/outbox/deliver
 *
 * It reads stored Runner evidence read-only. It does not call the Runner,
 * receive Telegram updates, or edit an earlier signal message.
 *
 * Bindings: DB (D1), TELEGRAM_BOT_TOKEN, TELEGRAM_PUBLIC_FA_CHAT_ID,
 * TELEGRAM_PUBLIC_EN_CHAT_ID, TELEGRAM_VIP_FA_CHAT_ID, TELEGRAM_VIP_EN_CHAT_ID,
 * and the Admin auth/Access values that createNexoraWorker already requires.
 */
const worker = createNexoraWorker({
  async dispatchTelegramUpdate() {},
  enableResultReply: true,
  resultReplyOptions: {
    delivery: { fetchImpl: (input, init) => fetch(input, init) },
  },
});

export default Object.freeze({
  fetch: (request, env) => worker.fetch(request, env),
});
