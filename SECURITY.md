# Security Policy

## Scope

This repository contains source code and documentation for NEXORA platform services. It is not a place to store runtime secrets, customer records, or trading account credentials.

## Never commit

- Telegram Bot API tokens.
- Cloudflare API tokens, account credentials, or deployment secrets.
- Telegram webhook secret tokens.
- Passwords, private keys, certificates, session files, or authentication cookies.
- Customer personal data, account identifiers, broker credentials, or private support conversations.
- Unredacted production logs, database exports, or backups.

## Secret handling

- Store deployed Worker secrets using Cloudflare Secrets.
- Keep local development secrets in ignored files such as `.dev.vars`; use placeholders only in tracked example files.
- Rotate any secret that may have been exposed. Removing a secret from the latest commit does not erase it from Git history.
- Grant the minimum permissions required to each integration.

## Operational boundaries

- No production deployment without explicit owner approval.
- No MT5 or SP2L integration is authorized by repository creation or template review.
- Do not enable automatic signal publication or automated account execution as part of routine UI development.
- Keep Demo, Research, and Real environments distinct.
- Treat external templates and dependencies as untrusted until reviewed.

## Reporting

Report suspected vulnerabilities privately to the repository owner. Do not publish tokens, exploit details, or customer data in public issues.
