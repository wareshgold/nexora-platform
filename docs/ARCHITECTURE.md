# NEXORA Platform — Initial Architecture

## Product identity

NEXORA is an intelligent trading technology and account infrastructure service.

**Precision. Intelligence. Infrastructure.**

The platform is intended to separate customer-facing communication, administration, subscription records, and any future trading infrastructure.

## Current deployed state

- A Cloudflare Worker named `nexora-assistant` serves the Telegram webhook.
- Telegram commands currently provide start, help, services, channels, about, and contact responses.
- The Worker validates Telegram's webhook secret header.
- Bot token and webhook secret are stored as Cloudflare Secrets.
- Persian and English public Telegram channels are configured.
- VIP channels are private.
- The current Worker is operational and must not be overwritten during repository bootstrap or template evaluation.

## Target logical components

1. **Telegram Assistant** — private-chat navigation, service information, channel links, and support entry points.
2. **Admin Dashboard** — restricted internal administration; not a customer-facing Mini App unless separately designed and approved.
3. **Application API / Cloudflare Worker** — authenticated server-side operations and Telegram webhook handling.
4. **Cloudflare D1** — users, subscription state, audit metadata, and application records, subject to a reviewed data model.
5. **Observability and audit** — structured operational events without secrets or unnecessary personal data.

## Product and execution boundaries

- VIP Signals are a distinct manual-execution service.
- Automated account execution is a separate product and requires independent legal, statistical, security, and operational approval.
- Customers retain ownership of their accounts, capital, credentials, and account history.
- NEXORA owns its core engine and infrastructure.
- Signal reference outcomes must remain separate from individual customer account execution outcomes.
- Research, Demo, and Real must never be conflated.
- No SP2L engine connection, MT5 integration, or automated signal publishing is enabled in the current phase.

## Trust boundaries

- Telegram webhook requests must be authenticated using the configured Telegram secret header.
- Administrative routes require a reviewed authentication and authorization design before exposure.
- Database access must be server-side and least-privilege.
- Secrets must remain in Cloudflare Secrets or an approved secret store.
- External template code and dependencies require source review before adoption.

## Deployment principle

The existing production Worker is the protected baseline. Development and testing must occur in a separate environment or Worker. Cutover requires explicit owner approval and a documented rollback plan.
