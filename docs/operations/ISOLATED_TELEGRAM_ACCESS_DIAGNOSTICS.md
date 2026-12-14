# Isolated Telegram access diagnostics

## Scope and safety

This is a standalone, read-only diagnostic Worker. It is not imported by the production assistant and must be deployed under the separate name `nexora-telegram-diagnostics-isolated` using `wrangler.telegram-diagnostics.toml`.

The endpoint is `POST /diagnostics/telegram-access`, protected by an independent bearer secret of at least 32 characters. Responses use `Cache-Control: no-store` and omit bot tokens, diagnostic secrets, and Telegram error descriptions.

The diagnostic checks exactly four configured destinations:

| Destination key | Language | Audience | Required variable |
|---|---|---|---|
| `PUBLIC_FA` | Persian | Public | `NEXORA_PUBLIC_FA_CHAT_ID` |
| `VIP_FA` | Persian | VIP | `NEXORA_VIP_FA_CHAT_ID` |
| `PUBLIC_EN` | English | Public | `NEXORA_PUBLIC_EN_CHAT_ID` |
| `VIP_EN` | English | VIP | `NEXORA_VIP_EN_CHAT_ID` |

For every destination, the diagnostic verifies that the `getChat` response ID exactly matches the configured numeric chat ID and that Telegram reports the chat type as `channel`. It does not call `getChatMember` for a mismatched ID or a non-channel chat.

## Telegram API scope

The only Telegram API methods called are:

- `getMe`
- `getChat`
- `getChatMember`

It never sends messages, edits channel state, reads member lists, changes webhook configuration, or changes bot permissions. The result reports the bot username, each destination's lookup result, channel title/type, membership status, and whether the bot is an administrator. A successful read-only check does not prove that the bot has permission to publish messages; send permissions must be verified separately through an approved method.

## Required bindings on the isolated Worker only

Secrets:

- `TELEGRAM_BOT_TOKEN`
- `NEXORA_DIAGNOSTIC_SECRET` (independent random secret, minimum 32 characters)

Non-secret variables:

- `NEXORA_PUBLIC_FA_CHAT_ID`
- `NEXORA_VIP_FA_CHAT_ID`
- `NEXORA_PUBLIC_EN_CHAT_ID`
- `NEXORA_VIP_EN_CHAT_ID`

All four destination IDs must be exact numeric Telegram channel IDs in the `-100...` format and must fit within JavaScript's safe integer range. The numeric ID format applies to public and private Telegram channels; it does not imply that a destination is private. Do not infer IDs from usernames or screenshots. Do not put secret values in Wrangler vars, source control, logs, chat, or request bodies.

## Important: the production token cannot be copied

Cloudflare displays a stored Worker Secret as encrypted and does not provide an API to read its plaintext value. A secret configured on `nexora-assistant` cannot be automatically inherited by this separate Worker.

Therefore, the isolated Worker cannot check the exact production bot until its token is made available to the isolated environment through an explicitly approved process. Do not reveal or attempt to extract the production secret.

Options:

1. Create a coordinated replacement token for the same bot through BotFather, then update the production Worker Secret and configure the same new token on this isolated Worker. Token rotation can invalidate the previous token and changes Production configuration, so this requires a separate explicit approval and a planned update.
2. Use a separate test bot and add it to four isolated test channels that represent the four destination classes. This validates the diagnostic implementation and channel access for that test bot, but does **not** prove the production bot's access.
3. Do not deploy the isolated Worker until one of the above is approved.

Do not add this diagnostic route to `nexora-assistant` as a workaround; that would modify the production Worker and is outside this isolated change.

## Deploying after approval

1. Create a new Worker named `nexora-telegram-diagnostics-isolated` from this branch/config. Do not select or overwrite `nexora-assistant`.
2. Configure all four numeric destination variables and the two Secrets listed above in the isolated Worker only.
3. Deploy with the separate config: `wrangler deploy --config wrangler.telegram-diagnostics.toml`.
4. Call `POST /diagnostics/telegram-access` with `Authorization: Bearer <NEXORA_DIAGNOSTIC_SECRET>`. Send no request body.
5. Confirm that the response contains exactly the four expected destination keys. Treat every failed lookup, identity mismatch, unexpected chat type, or failed membership check as unverified. Do not infer posting permission from membership alone.

## Local tests

From the repository root:

```powershell
node --test tests/security/telegram-access-diagnostic.test.mjs
```

These tests use a mocked Telegram API. They do not contact Telegram, Cloudflare, or the production Worker.
