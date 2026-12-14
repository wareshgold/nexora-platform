# NEXORA Local Telegram Diagnostic — Verification Record

Date: 2026-12-07
Branch: feature/local-telegram-readonly-diagnostic-20261207
Base: 57f7ab6e5c0b073eeec40b8235e03305cbc5a3d63987677881e98c47b6abe99a

## Scope

- Added a local Node.js read-only Telegram diagnostic using built-in modules only.
- Allowed API methods are getMe, getChat, and getChatMember.
- No sendMessage, webhook changes, Runner/MT5 integration, Cloudflare, D1, or production Worker access.
- No npm installation, paid service, new account, server, domain, or Wrangler dependency.
- No message-send or Cloudflare request was made.
- The user subsequently ran the initial read-only client locally: getMe returned HTTP-successful Telegram JSON with ok=true and bot username NEXORA_officialVIPBot. The report contained no token.

## Verification

- Initial Node.js syntax check: PASS on Node v26.13.1.
- Initial offline synthetic tests: PASS, 7 tests, 0 failures, using a mocked fetch implementation.
- CLI help: PASS.
- Missing-token fail-closed behavior: PASS, exit code 2; no network request.
- Live Telegram getMe: PASS from the user's local Windows Node.js process; bot identity NEXORA_officialVIPBot confirmed.
- No message was sent; no channel access was tested in that run.
- Follow-up change adds support for public @usernames and private numeric channel IDs. The updated 8-test suite has not yet been run; this is the next local verification gate.

## Files

- scripts/telegram-local-readonly-diagnostic.mjs
- tests/diagnostics/telegram-local-readonly-diagnostic.test.mjs
- docs/operations/NEXORA_LOCAL_TELEGRAM_READONLY_DIAGNOSTIC.md

## Next gate

Run the updated committed test file in a fresh Windows worktree. Then perform read-only checks for the two public channels using their established @usernames. Private VIP channels remain blocked until their numeric IDs are obtained from the existing authorized configuration. Do not send a message.

## Public-channel audit evidence — 2026-12-07 11:44 +03:30

- Updated client test suite: PASS, 8/8 before the latest safe-error-classification patch.
- Live local Telegram calls: getMe PASS; getChat PASS for both @nexora_fa_official and @nexora_en_official; getChatMember returned HTTP 400 for both.
- No message was sent; no Cloudflare request was made.
- The previous client intentionally discarded Telegram's error description, so the exact cause of the two HTTP 400 responses is unknown.
- The client was updated to map a small allowlist of Telegram error-description patterns into coarse safe_reason values, without returning the raw provider description. Added two synthetic tests for membership-not-found and inaccessible-member-list cases.
- Latest synthetic test count is expected to be 10; NOT YET EXECUTED after this patch.
- Next gate: run syntax + 10 offline tests, then repeat only the same read-only checks for the two public channels. No Telegram message-send method is included.


## Public-channel administrator verification — 2026-12-07 11:48 +03:30

The user ran the committed read-only diagnostic locally on Node v26.13.1 against the two public channels:

- getMe: PASS; bot identity NEXORA_officialVIPBot.
- getChat: PASS for PUBLIC_FA and PUBLIC_EN; both resolved as channel.
- getChatMember: PASS for both; Telegram returned status administrator.
- Diagnostic exit code: 0.
- No Telegram message was sent; no Cloudflare request was made.

This evidence confirms administrator membership only. The then-current diagnostic did not return the channel administrator's can_post_messages property, so posting permission was not yet established.

## Posting-permission probe change — 2026-12-07

Branch: feature/telegram-post-permission-probe-20261207
Base: 5e0f5775197bea76a9581369f430196deb552b04f1c637a886aeb862ea91389a

- The read-only getChatMember result now includes membership.can_post_messages.
- For administrator status, the value is taken directly from Telegram's boolean can_post_messages field.
- For creator status, the probe reports true because the creator has full channel rights; the ChatMemberOwner object does not expose can_post_messages.
- If an administrator response omits the field, the result is null and overall status fails closed.
- An administrator explicitly reporting false also fails the overall permission gate.
- No sendMessage or other write method was added.
- Four synthetic tests were added for permission granted, permission denied, missing permission data, and creator status.
- Expected suite size: 14 tests. The new implementation and tests have NOT YET BEEN EXECUTED locally; run syntax check and the complete test suite before the next live read-only check.
