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

Optional (configure any subset of channel references):
- NEXORA_PUBLIC_FA_CHAT
- NEXORA_VIP_FA_CHAT
- NEXORA_PUBLIC_EN_CHAT
- NEXORA_VIP_EN_CHAT

If no channel references are set, the diagnostic calls only getMe. Any subset may be configured. Public channels can use their @username; private channels require their numeric -100... chat ID. For every configured destination it calls getChat, verifies the returned identity and channel type, then calls getChatMember using the numeric ID returned by Telegram. The four known NEXORA channels are Persian public @nexora_fa_official, English public @nexora_en_official, Persian VIP @nexora_fa_VIP (private), and English VIP @nexora_en_VIP (private). The two private channel numeric IDs are not yet established in the available evidence.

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
- membership.is_admin=true: Telegram reports the bot as an administrator.
- membership.can_post_messages=true: Telegram reports that this channel administrator is allowed to publish messages. For a channel creator, the probe reports true because the creator has full rights and the ChatMemberOwner object does not expose can_post_messages.
- membership.can_post_messages=false: Telegram explicitly reports that the administrator cannot publish messages.
- membership.can_post_messages=null: Telegram did not provide the administrator permission field; the probe fails closed and does not infer permission.
- Overall exit code 0 now requires every configured destination to resolve as a channel, the bot to be an administrator/creator, and can_post_messages=true. This is a read-only permission check, not proof that a future send request will succeed; no message is sent.
- Public usernames are matched against Telegram's returned username, and membership is checked using the returned numeric channel ID.
- `getChatMember` error descriptions are reduced to safe categories; raw descriptions, token, API URL, and numeric channel IDs are not output.
- timeout / transport_error: local Node-to-Telegram transport is not proven. Investigate process-level network/proxy behavior without changing machine-wide settings.
- telegram_api_error: Telegram returned an application/HTTP error; only status and numeric error code are retained.
- Exit code 0: all requested read-only checks passed.
- Exit code 1: a Telegram/network check failed.
- Exit code 2: local configuration or invocation is invalid.

## Tests

The tests use a fake fetch implementation. They make no network calls and do not require a bot token, Telegram channel, Wrangler, Cloudflare, or D1.
