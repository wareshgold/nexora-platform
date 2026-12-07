import test from "node:test";
import assert from "node:assert/strict";
import { runTelegramReadOnlyDiagnostic } from "../../scripts/telegram-local-readonly-diagnostic.mjs";

const token = "test-token-must-never-appear-in-output";
const destinations = [
  { key: "PUBLIC_FA", chatId: "-1001234567890" },
  { key: "VIP_FA", chatId: "-1001234567891" },
  { key: "PUBLIC_EN", chatId: "-1001234567892" },
  { key: "VIP_EN", chatId: "-1001234567893" },
];

function ok(result, status = 200) {
  return new Response(JSON.stringify({ ok: true, result }), { status, headers: { "content-type": "application/json" } });
}

function fakeFetch({ wrongChatId = null, failMethod = null, canPostMessages = true, memberStatus = "administrator", omitPostPermission = false } = {}) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    const method = url.split("/").pop();
    const params = JSON.parse(init.body);
    calls.push({ method, params, url });
    if (failMethod === method) return new Response(JSON.stringify({ ok: false, error_code: 403, description: "sensitive provider detail" }), { status: 403 });
    if (method === "getMe") return ok({ id: 12345, is_bot: true, username: "NexoraTestBot" });
    if (method === "getChat") {
      if (typeof params.chat_id === "string" && params.chat_id.startsWith("@")) {
        return ok({ id: -1001234567890, type: "channel", username: params.chat_id.slice(1), title: "Test public channel" });
      }
      const id = params.chat_id === wrongChatId ? "-1001999999999" : params.chat_id;
      return ok({ id: Number(id), type: "channel", title: "Test channel" });
    }
    if (method === "getChatMember") {
      const member = { status: memberStatus };
      if (!omitPostPermission && memberStatus === "administrator") member.can_post_messages = canPostMessages;
      return ok(member);
    }
    throw new Error("unexpected_method");
  };
  return { calls, fetchImpl };
}

test("getMe-only mode is read-only and performs no channel or send operation", async () => {
  const { calls, fetchImpl } = fakeFetch();
  const result = await runTelegramReadOnlyDiagnostic({ token, fetchImpl });
  assert.equal(result.ok, true);
  assert.deepEqual(result.methods_called, ["getMe"]);
  assert.deepEqual(calls.map((item) => item.method), ["getMe"]);
});

test("checks all four configured channels with exact identity and membership", async () => {
  const { calls, fetchImpl } = fakeFetch();
  const result = await runTelegramReadOnlyDiagnostic({ token, destinations, fetchImpl });
  assert.equal(result.ok, true);
  assert.equal(result.bot_auth.username, "NexoraTestBot");
  assert.deepEqual(result.destinations.map((item) => item.destination), ["PUBLIC_FA", "VIP_FA", "PUBLIC_EN", "VIP_EN"]);
  assert.ok(result.destinations.every((item) => item.chat.ok && item.chat.type === "channel" && item.membership.ok && item.membership.is_admin));
  assert.deepEqual(result.methods_called, ["getMe", "getChat", "getChatMember", "getChat", "getChatMember", "getChat", "getChatMember", "getChat", "getChatMember"]);
  assert.ok(calls.every((item) => !item.method.toLowerCase().includes("send")));
  assert.ok(calls.every((item) => !JSON.stringify(item.params).includes(token)));
});


test("resolves a public channel username and checks membership using returned numeric ID", async () => {
  const { calls, fetchImpl } = fakeFetch();
  const result = await runTelegramReadOnlyDiagnostic({
    token,
    destinations: [{ key: "PUBLIC_FA", chatId: "@nexora_fa_official" }],
    fetchImpl,
  });
  assert.equal(result.ok, true);
  assert.deepEqual(result.destinations[0], {
    destination: "PUBLIC_FA",
    chat: { ok: true, type: "channel" },
    membership: { ok: true, status: "administrator", is_admin: true, can_post_messages: true },
  });
  const memberCall = calls.find((item) => item.method === "getChatMember");
  assert.equal(memberCall.params.chat_id, -1001234567890);
});

test("reports can_post_messages=true for channel administrators with posting permission", async () => {
  const { fetchImpl } = fakeFetch({ canPostMessages: true });
  const result = await runTelegramReadOnlyDiagnostic({
    token,
    destinations: [{ key: "PUBLIC_FA", chatId: "@nexora_fa_official" }],
    fetchImpl,
  });
  assert.equal(result.ok, true);
  assert.equal(result.destinations[0].membership.is_admin, true);
  assert.equal(result.destinations[0].membership.can_post_messages, true);
});

test("fails closed when a channel administrator cannot post messages", async () => {
  const { fetchImpl } = fakeFetch({ canPostMessages: false });
  const result = await runTelegramReadOnlyDiagnostic({
    token,
    destinations: [{ key: "PUBLIC_FA", chatId: "@nexora_fa_official" }],
    fetchImpl,
  });
  assert.equal(result.ok, false);
  assert.equal(result.destinations[0].membership.is_admin, true);
  assert.equal(result.destinations[0].membership.can_post_messages, false);
});

test("fails closed when Telegram omits the administrator post permission field", async () => {
  const { fetchImpl } = fakeFetch({ omitPostPermission: true });
  const result = await runTelegramReadOnlyDiagnostic({
    token,
    destinations: [{ key: "PUBLIC_FA", chatId: "@nexora_fa_official" }],
    fetchImpl,
  });
  assert.equal(result.ok, false);
  assert.equal(result.destinations[0].membership.can_post_messages, null);
});

test("treats a channel creator as having posting permission", async () => {
  const { fetchImpl } = fakeFetch({ memberStatus: "creator" });
  const result = await runTelegramReadOnlyDiagnostic({
    token,
    destinations: [{ key: "PUBLIC_FA", chatId: "@nexora_fa_official" }],
    fetchImpl,
  });
  assert.equal(result.ok, true);
  assert.deepEqual(result.destinations[0].membership, {
    ok: true,
    status: "creator",
    is_admin: true,
    can_post_messages: true,
  });
});

test("does not check membership if getChat identity differs", async () => {
  const { calls, fetchImpl } = fakeFetch({ wrongChatId: destinations[0].chatId });
  const result = await runTelegramReadOnlyDiagnostic({ token, destinations, fetchImpl });
  assert.deepEqual(result.destinations[0].chat, { ok: false, kind: "chat_identity_mismatch" });
  assert.deepEqual(result.destinations[0].membership, { ok: false, kind: "not_checked" });
  assert.equal(calls.filter((item) => item.method === "getChatMember").length, 3);
});

test("sanitizes Telegram API failures and never returns provider descriptions or token", async () => {
  const { fetchImpl } = fakeFetch({ failMethod: "getMe" });
  const result = await runTelegramReadOnlyDiagnostic({ token, fetchImpl });
  const serialized = JSON.stringify(result);
  assert.equal(result.ok, false);
  assert.equal(result.bot_auth.kind, "telegram_api_error");
  assert.equal(serialized.includes("sensitive provider detail"), false);
  assert.equal(serialized.includes(token), false);
});


test("maps Telegram membership errors to safe categories without exposing descriptions", async () => {
  const fetchImpl = async (url) => {
    const method = url.split("/").pop();
    if (method === "getMe") return ok({ id: 12345, is_bot: true, username: "NexoraTestBot" });
    if (method === "getChat") return ok({ id: -1001234567890, type: "channel", username: "nexora_fa_official" });
    return new Response(JSON.stringify({ ok: false, error_code: 400, description: "Bad Request: user not found" }), { status: 400 });
  };
  const result = await runTelegramReadOnlyDiagnostic({
    token,
    destinations: [{ key: "PUBLIC_FA", chatId: "@nexora_fa_official" }],
    fetchImpl,
  });
  const membership = result.destinations[0].membership;
  assert.equal(membership.safe_reason, "bot_membership_not_found_or_not_visible");
  assert.equal(JSON.stringify(result).includes("user not found"), false);
  assert.equal(JSON.stringify(result).includes(token), false);
});

test("classifies inaccessible administrator list without leaking Telegram text", async () => {
  const fetchImpl = async (url) => {
    const method = url.split("/").pop();
    if (method === "getMe") return ok({ id: 12345, is_bot: true, username: "NexoraTestBot" });
    if (method === "getChat") return ok({ id: -1001234567890, type: "channel", username: "nexora_fa_official" });
    return new Response(JSON.stringify({ ok: false, error_code: 400, description: "Bad Request: member list is inaccessible" }), { status: 400 });
  };
  const result = await runTelegramReadOnlyDiagnostic({
    token,
    destinations: [{ key: "PUBLIC_FA", chatId: "@nexora_fa_official" }],
    fetchImpl,
  });
  assert.equal(result.destinations[0].membership.safe_reason, "bot_not_admin_or_member_list_inaccessible");
  assert.equal(JSON.stringify(result).includes("member list is inaccessible"), false);
});

test("sanitizes transport failures", async () => {
  const result = await runTelegramReadOnlyDiagnostic({ token, fetchImpl: async () => { throw new Error("network failure " + token); } });
  assert.equal(result.bot_auth.kind, "transport_error");
  assert.equal(JSON.stringify(result).includes(token), false);
});

test("rejects malformed destination configuration before making a request", async () => {
  let calls = 0;
  await assert.rejects(() => runTelegramReadOnlyDiagnostic({ token, destinations: [{ key: "BAD", chatId: "not-a-channel-id" }], fetchImpl: async () => { calls += 1; throw new Error("must_not_call"); } }), /invalid_destination_configuration/);
  assert.equal(calls, 0);
});

test("rejects missing token before making a request", async () => {
  let calls = 0;
  await assert.rejects(() => runTelegramReadOnlyDiagnostic({ token: "", fetchImpl: async () => { calls += 1; throw new Error("must_not_call"); } }), /TELEGRAM_BOT_TOKEN_missing/);
  assert.equal(calls, 0);
});
