# NEXORA Local Telegram Read-only Diagnostic

## Purpose

This local Node.js diagnostic isolates connectivity from Wrangler, Cloudflare Workers, and D1. It calls Telegram Bot API directly from the user's Windows machine using Node's built-in fetch.

It is diagnostic only. It is not the NEXORA delivery pipeline and must not be wired into Runner, MT5, the production Worker, Outbox, or Attempt Ledger.

## Cost and dependency boundary

- Requires an existing Node.js installation (Node 18+; Node 22+ recommended).
- Uses only built-in Node.js modules; no npm install, package, account, domain, server, paid plan, Wrangler, or Cloudflare resource is required.
- Does not change Windows proxy settings, v2rayN/Xray/TUN, certificates, or environment variables.
- Honors the Node process's existing networking configuration. The diagnostic does not try to bypass or reconfigure the proxy.
- Does not read local files or .env files. Credentials are read only from process environment variables.

## Safety contract

Allowed Telegram methods: getMe, getChat, getChatMember.

Forbidden: sendMessage, edit/delete/pin/unpin operations, webhook changes, membership or permission changes, Runner, MT5, Cloudflare, D1, or production Worker access.

The script contains no message-sending code path. It prints sanitized JSON: no token, full API URL, channel numeric IDs, or provider error descriptions.

## Configuration

Required: TELEGRAM_BOT_TOKEN.

Optional (configure all four channel IDs or none):
- NEXORA_PUBLIC_FA_CHAT_ID
- NEXORA_VIP_FA_CHAT_ID
- NEXORA_PUBLIC_EN_CHAT_ID
- NEXORA_VIP_EN_CHAT_ID

If no channel IDs are set, the diagnostic calls only getMe. If all four are set, it calls getChat and getChatMember for each exact configured channel ID. It verifies the returned chat ID and requires the chat type to be channel before checking membership.

Use a temporary process-scoped environment variable through the existing approved secret-handling method. Do not put the bot token in source control, command history, a plaintext file, or diagnostic output. Do not copy a production token into a new service. The script does not rotate or alter any token.

## Run

From the repository root:

```powershell
node .\scripts\telegram-local-readonly-diagnostic.mjs --help
node --test .\tests\diagnostics\\telegram-local-readonly-diagnostic.test.mjs
```

Set TELEGRAM_BOT_TOKEN in the current PowerShell process through your existing approved secret-handling method, then run:

```powershell
node .\scripts\telegram-local-readonly-diagnostic.mjs
```

To test channel access, set all four channel ID environment variables in the same process before running. The tool does not send any Telegram message.

## Result interpretation

- bot_auth.ok=true: Telegram accepted the token for getMe from this local Node process.
- chat.ok=true: Telegram resolved the exact numeric ID and confirmed it is a channel.
- membership.is_admin=true: Telegram reports the bot as an administrator. This is not proof of send permission; no message is sent in this diagnostic.
- timeout / transport_error: local Node-to-Telegram transport is not proven. Investigate process-level network/proxy behavior without changing machine-wide settings.
- telegram_api_error: Telegram returned an application/HTTP error; only status and numeric error code are retained.
- Exit code 0: all requested read-only checks passed.
- Exit code 1: a Telegram/network check failed.
- Exit code 2: local configuration or invocation is invalid.

## Verification recorded during implementation

- Node.js syntax check: PASS (Node v22.16.0).
- Offline synthetic test suite: PASS, 7/7 tests (Node v22.16.0).
- CLI help: PASS.
- Missing-token fail-closed check: PASS, exit code 2 and zero network calls.
- Live Telegram requests: NOT RUN. No bot token was supplied to the implementation environment.

The tests use a fake fetch implementation. They make no network calls and do not require a bot token, Telegram channel, Wrangler, Cloudflare, or D1.
