/**
 * Automatic cleanup of old signal and result messages from the channels.
 *
 * The owner asked the system to delete old signals by itself when the day is
 * over. Telegram lets a bot delete only messages younger than 48 hours, so the
 * Worker deletes every bot-sent signal and result reply that is older than the
 * current Tehran day in the first hour after Tehran midnight (while they are
 * still inside the delete window). Pinned reports live in
 * `performance_report_posts` and are not touched here.
 *
 * Each delivery is attempted once; the result is stored in
 * `telegram_message_cleanups` so a message is never deleted or retried twice.
 */
const TEHRAN_OFFSET_MS = (3 * 60 + 30) * 60 * 1000;
const DESTINATIONS = Object.freeze([
  Object.freeze({ destinationKey: "PUBLIC_FA", chatIdEnv: "TELEGRAM_PUBLIC_FA_CHAT_ID" }),
  Object.freeze({ destinationKey: "PUBLIC_EN", chatIdEnv: "TELEGRAM_PUBLIC_EN_CHAT_ID" }),
  Object.freeze({ destinationKey: "VIP_FA", chatIdEnv: "TELEGRAM_VIP_FA_CHAT_ID" }),
  Object.freeze({ destinationKey: "VIP_EN", chatIdEnv: "TELEGRAM_VIP_EN_CHAT_ID" }),
]);
const MAX_DELETES_PER_RUN = 25;
const TABLE_SQL = `CREATE TABLE IF NOT EXISTS telegram_message_cleanups (
  delivery_id TEXT PRIMARY KEY NOT NULL,
  cleanup_date TEXT NOT NULL,
  destination_key TEXT NOT NULL,
  message_id TEXT NOT NULL,
  status TEXT NOT NULL,
  error TEXT,
  attempted_at TEXT NOT NULL
)`;

function tehranParts(now) {
  const shifted = new Date(now.getTime() + TEHRAN_OFFSET_MS);
  return {
    date: shifted.toISOString().slice(0, 10),
    hour: shifted.getUTCHours(),
  };
}

async function callTelegram(fetchImpl, botToken, method, body) {
  if (typeof botToken !== "string" || !botToken) {
    return { ok: false, error: "TELEGRAM_BOT_TOKEN_MISSING" };
  }
  try {
    const response = await fetchImpl("https://api.telegram.org/bot" + botToken + "/" + method, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    let payload = null;
    try { payload = await response.json(); } catch { payload = null; }
    if (!response.ok || !payload?.ok) {
      return { ok: false, error: payload?.description ?? ("HTTP_" + response.status) };
    }
    return { ok: true, result: payload.result };
  } catch (error) {
    return { ok: false, error: error?.message ?? "FETCH_FAILED" };
  }
}

/**
 * Delete old bot messages in the first hour after Tehran midnight.
 * Returns NOT_DUE outside that hour.
 */
export async function runScheduledOldSignalCleanup(env, options = {}) {
  if (!env?.DB) return Object.freeze({ status: "DATABASE_NOT_CONFIGURED" });
  const now = options.now ? new Date(options.now) : new Date();
  const parts = tehranParts(now);
  if (parts.hour !== 0) return Object.freeze({ status: "NOT_DUE" });
  await env.DB.prepare(TABLE_SQL).run();
  const dayStartUtc = new Date(parts.date + "T00:00:00+03:30").toISOString();
  const candidates = await env.DB.prepare(
    `SELECT d.id, d.destination_key, d.telegram_message_id, d.sent_at
       FROM signal_publication_deliveries d
       LEFT JOIN telegram_message_cleanups c ON c.delivery_id = d.id
      WHERE d.status='SENT' AND d.telegram_message_id IS NOT NULL AND d.sent_at IS NOT NULL
        AND julianday(d.sent_at) < julianday(?)
        AND c.delivery_id IS NULL
      ORDER BY d.sent_at ASC
      LIMIT ${MAX_DELETES_PER_RUN}`,
  ).bind(dayStartUtc).all();
  const rows = candidates?.results ?? [];
  if (rows.length === 0) {
    return Object.freeze({ status: "NOTHING_TO_CLEAN", date: parts.date, deleted: 0, failed: 0 });
  }
  const fetchImpl = options.fetchImpl ?? ((url, init) => fetch(url, init));
  const failures = [];
  let deleted = 0;
  for (const row of rows) {
    const destination = DESTINATIONS.find((item) => item.destinationKey === row.destination_key);
    const chatId = destination ? env[destination.chatIdEnv] : null;
    let status = "FAILED";
    let error = "CHAT_ID_MISSING";
    if (chatId) {
      const result = await callTelegram(fetchImpl, env.TELEGRAM_BOT_TOKEN, "deleteMessage", {
        chat_id: chatId,
        message_id: Number(row.telegram_message_id),
      });
      if (result.ok || /message to delete not found/i.test(String(result.error ?? ""))) {
        // A message that is already gone counts as deleted.
        status = "DELETED";
        error = null;
      } else {
        error = result.error ?? "DELETE_FAILED";
      }
    }
    await env.DB.prepare(
      `INSERT OR REPLACE INTO telegram_message_cleanups
         (delivery_id, cleanup_date, destination_key, message_id, status, error, attempted_at)
       VALUES (?,?,?,?,?,?,?)`,
    ).bind(row.id, parts.date, row.destination_key, String(row.telegram_message_id),
      status, error, now.toISOString()).run();
    if (status === "DELETED") deleted += 1;
    else failures.push(Object.freeze({
      destination: row.destination_key, messageId: String(row.telegram_message_id), error,
    }));
  }
  return Object.freeze({
    status: "DONE",
    date: parts.date,
    deleted,
    failed: failures.length,
    failures: Object.freeze(failures),
  });
}
