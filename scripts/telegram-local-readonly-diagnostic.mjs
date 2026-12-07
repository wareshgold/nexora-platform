import { pathToFileURL } from "node:url";
import { resolve } from "node:path";

const DESTINATION_ENV = [
  ["PUBLIC_FA", "NEXORA_PUBLIC_FA_CHAT"],
  ["VIP_FA", "NEXORA_VIP_FA_CHAT"],
  ["PUBLIC_EN", "NEXORA_PUBLIC_EN_CHAT"],
  ["VIP_EN", "NEXORA_VIP_EN_CHAT"],
];

function isChannelReference(value) {
  if (typeof value !== "string") return false;
  if (/^-100\d{6,}$/.test(value)) return Number.isSafeInteger(Number(value));
  return /^@[A-Za-z0-9_]{5,32}$/.test(value);
}

function readDestinations(env) {
  const values = DESTINATION_ENV.map(([key, variable]) => ({ key, chatId: env[variable] }));
  const present = values.filter((item) => typeof item.chatId === "string" && item.chatId.length > 0);
  if (present.some((item) => !isChannelReference(item.chatId))) throw new Error("invalid_channel_reference_configuration");
  return present;
}

async function telegramCall({ token, method, params, fetchImpl, timeoutMs }) {
  let response;
  try {
    response = await fetchImpl("https://api.telegram.org/bot" + token + "/" + method, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(params || {}),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    return { ok: false, kind: error && (error.name === "TimeoutError" || error.name === "AbortError") ? "timeout" : "transport_error" };
  }
  let payload;
  try { payload = await response.json(); }
  catch { return { ok: false, kind: "invalid_telegram_response", http_status: response.status }; }
  if (!response.ok || !payload || payload.ok !== true) {
    const description = typeof payload?.description === "string" ? payload.description.toLowerCase() : "";
    let safe_reason = "unclassified";
    if (/member list is inaccessible/.test(description)) safe_reason = "bot_not_admin_or_member_list_inaccessible";
    else if (/user not found|participant_id_invalid/.test(description)) safe_reason = "bot_membership_not_found_or_not_visible";
    else if (/chat not found/.test(description)) safe_reason = "chat_not_found_or_not_accessible";
    else if (/not enough rights|have no rights/.test(description)) safe_reason = "insufficient_bot_rights";
    return { ok: false, kind: "telegram_api_error", safe_reason, http_status: response.status, error_code: Number.isInteger(payload && payload.error_code) ? payload.error_code : null };
  }
  if (!payload.result || typeof payload.result !== "object" || Array.isArray(payload.result)) {
    return { ok: false, kind: "invalid_telegram_response", http_status: response.status };
  }
  return { ok: true, result: payload.result, http_status: response.status };
}

export async function runTelegramReadOnlyDiagnostic({ token, destinations = [], fetchImpl = globalThis.fetch, timeoutMs = 10000 }) {
  if (typeof token !== "string" || token.length === 0) throw new Error("TELEGRAM_BOT_TOKEN_missing");
  if (typeof fetchImpl !== "function") throw new Error("fetch_unavailable");
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 30000) throw new Error("timeout_ms_out_of_range");
  if (!Array.isArray(destinations)) throw new Error("destinations_must_be_an_array");
  for (const item of destinations) {
    if (!item || typeof item.key !== "string" || !/^[A-Z0-9_]{1,32}$/.test(item.key) || !isChannelReference(item.chatId)) throw new Error("invalid_destination_configuration");
  }
  const methods = [];
  const identity = await telegramCall({ token, method: "getMe", params: {}, fetchImpl, timeoutMs });
  methods.push("getMe");
  if (!identity.ok) return { ok: false, mode: "read_only", methods_called: methods, bot_auth: identity, destinations: [] };
  if (!Number.isSafeInteger(identity.result.id) || identity.result.id <= 0 || identity.result.is_bot !== true) {
    return { ok: false, mode: "read_only", methods_called: methods, bot_auth: { ok: false, kind: "invalid_telegram_response", http_status: identity.http_status }, destinations: [] };
  }
  const results = [];
  for (const destination of destinations) {
    const chat = await telegramCall({ token, method: "getChat", params: { chat_id: destination.chatId }, fetchImpl, timeoutMs });
    methods.push("getChat");
    if (!chat.ok) { results.push({ destination: destination.key, chat, membership: { ok: false, kind: "not_checked" } }); continue; }
    const returnedIdIsValid = Number.isSafeInteger(chat.result.id) && chat.result.id < 0;
    const referenceMatches = destination.chatId.startsWith("@")
      ? typeof chat.result.username === "string" && chat.result.username.toLowerCase() === destination.chatId.slice(1).toLowerCase()
      : chat.result.id === Number(destination.chatId);
    if (!returnedIdIsValid || !referenceMatches) { results.push({ destination: destination.key, chat: { ok: false, kind: "chat_identity_mismatch" }, membership: { ok: false, kind: "not_checked" } }); continue; }
    if (chat.result.type !== "channel") { results.push({ destination: destination.key, chat: { ok: false, kind: "unexpected_chat_type" }, membership: { ok: false, kind: "not_checked" } }); continue; }
    const member = await telegramCall({ token, method: "getChatMember", params: { chat_id: chat.result.id, user_id: identity.result.id }, fetchImpl, timeoutMs });
    methods.push("getChatMember");
    if (!member.ok) { results.push({ destination: destination.key, chat: { ok: true, type: "channel" }, membership: member }); continue; }
    if (typeof member.result.status !== "string") { results.push({ destination: destination.key, chat: { ok: true, type: "channel" }, membership: { ok: false, kind: "invalid_telegram_response", http_status: member.http_status } }); continue; }
    const status = member.result.status;
    const isAdmin = status === "administrator" || status === "creator";
    // Telegram's ChatMemberAdministrator exposes can_post_messages.
    // ChatMemberOwner (creator) has full rights and does not expose that field.
    // Missing administrator permission data is unknown, never treated as granted.
    const canPostMessages = status === "creator"
      ? true
      : status === "administrator"
        ? (typeof member.result.can_post_messages === "boolean" ? member.result.can_post_messages : null)
        : false;
    results.push({
      destination: destination.key,
      chat: { ok: true, type: "channel" },
      membership: { ok: true, status, is_admin: isAdmin, can_post_messages: canPostMessages },
    });
  }
  const botAuth = { ok: true, username: typeof identity.result.username === "string" ? identity.result.username : null };
  return {
    ok: results.every((item) => item.chat.ok && item.membership.ok && item.membership.is_admin && item.membership.can_post_messages === true),
    mode: "read_only",
    methods_called: methods,
    bot_auth: botAuth,
    destinations: results,
  };
}

function printHelp() {
  const lines = ["NEXORA Local Telegram Read-only Diagnostic", "", "Required: TELEGRAM_BOT_TOKEN", "Optional channel references (any subset; numeric private IDs or @public usernames):", ...DESTINATION_ENV.map((item) => "  " + item[1]), "", "Read-only methods: getMe, getChat, getChatMember.", "Never sends messages or changes Telegram configuration.", "No Wrangler, Cloudflare account, paid service, or npm package required.", ""];
  process.stdout.write(lines.join("\n"));
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length === 1 && (args[0] === "--help" || args[0] === "-h")) { printHelp(); return; }
  if (args.length !== 0) { process.stderr.write("ERROR=unsupported_argument\n"); process.exitCode = 2; return; }
  let destinations;
  try { destinations = readDestinations(process.env); }
  catch (error) { process.stderr.write("ERROR=" + error.message + "\n"); process.exitCode = 2; return; }
  let result;
  try { result = await runTelegramReadOnlyDiagnostic({ token: process.env.TELEGRAM_BOT_TOKEN, destinations }); }
  catch (error) { process.stderr.write("ERROR=" + error.message + "\n"); process.exitCode = 2; return; }
  process.stdout.write(JSON.stringify(result, null, 2) + "\n");
  if (!result.ok) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch(() => { process.stderr.write("ERROR=unexpected_diagnostic_failure\n"); process.exitCode = 2; });
}
