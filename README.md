# NEXORA Platform

**Precision. Intelligence. Infrastructure.**

Private source repository for NEXORA's Telegram assistant, administrative interface, subscription infrastructure, and Cloudflare services.

## Product boundaries

- The Telegram assistant provides navigation, service information, official-channel links, and support entry points.
- VIP Signals and automated account execution are separate products with separate authorization and operational controls.
- No MT5 connection, SP2L engine integration, or automated signal publication is enabled by this repository's initial setup.
- Trading signals, when separately authorized in a future phase, must originate from validated system events and retain traceable identifiers, timestamps, status, updates, and outcomes.
- Research, Demo, and Real environments must remain explicitly separated.
- AI may assist engineering, research, validation, documentation, and analytics; it must not autonomously define canonical trading rules or issue production BUY/SELL decisions.

## Repository workflow

- `main`: reviewed, stable integration branch.
- `develop`: active integration and engineering branch.
- Feature work should use short-lived branches and pull requests into `develop`.
- Production deployment requires explicit review and approval; no deployment is implied by a Git commit.

## Security

Never commit bot tokens, Cloudflare API tokens, webhook secrets, credentials, session files, customer personal data, or production exports. Store runtime secrets in Cloudflare Secrets and use local untracked environment files only when strictly necessary.

See [SECURITY.md](SECURITY.md) and [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Current status

The existing Cloudflare Worker `nexora-assistant` remains the active Telegram endpoint. The downloaded upstream template is under review and is not yet adopted or deployed from this repository.
