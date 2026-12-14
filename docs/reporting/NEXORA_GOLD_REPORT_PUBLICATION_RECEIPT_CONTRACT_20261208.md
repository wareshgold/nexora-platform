# Gold Report Publication Receipt and Supersession Contract

Date: 2026-12-09  
Status: SYNTHETIC RESEARCH ONLY — NO SEND, PERSISTENCE, OR CUSTOMER PUBLICATION

## Purpose

Define the evidence boundary between a validated report candidate, a real Telegram publication, and superseding the prior report. The pure evidence validator and event preparer do not call Telegram, persist a receipt, publish a report, or update report status. The D1 publication repository must invoke the validator itself from the complete evidence bundle; callers cannot supply a precomputed confirmation as authority.

## Publication confirmation requires all four layers

1. **Candidate validation:** exact candidate ID, content digest, and validation digest.
2. **Publication eligibility:** the separate readiness result bound to that candidate and validation digest.
3. **Explicit publication authorization:** an independently supplied authorization ID, authorizer, UTC time, destination key, attempt/delivery identity, and exact rendered-payload SHA-256. Eligibility is not authorization.
4. **Telegram acceptance and durable receipt:** the existing Telegram classifier must say `ACCEPTED`; attempt, delivery, destination, payload digest, channel identity, positive message ID, and Telegram date must match. A normalized receipt must bind those fields, response-body SHA-256, and response time. A separate storage attestation must bind the receipt ID and binding digest to a durable storage record and commit.

Telegram message identity is composite `(chat_id, message_id)`; message ID alone is not globally unique. The normalized receipt must not contain bot tokens or unnecessary message text.

The receipt binding digest now covers the exact Telegram identity, response-body SHA-256, and response-received timestamp. A valid result means only that the supplied evidence is internally consistent: `REPORT_PUBLICATION_CONFIRMED_BY_SUPPLIED_DURABLE_EVIDENCE`. It does not independently prove that an external storage adapter told the truth; the adapter and its transaction contract require their own audit and tests.

## Repository enforcement

`D1GoldReportPublicationRepository.commitPublicationAndSupersession` accepts the complete evidence bundle and invokes `validateGoldReportPublicationReceipt` internally before any database reads or writes. A caller-supplied `publicationConfirmation` object is not accepted as an authority input. Blocked evidence fails before receipt insertion, event append, or report status transition.

## Supersession requires a distinct event

Only after a confirmed publication may the event preparer produce `REPORT_SUPERSEDED_AFTER_CONFIRMED_PUBLICATION`. It checks:
- prior report identity and digest, with the prior report still `CURRENT_AT_PUBLICATION` and `UNDER_REVIEW`;
- replacement report ID and digest, with exact prior-report lineage;
- replacement status `PUBLISHED`;
- publication confirmation digest and Telegram message identity.

The function returns `REPORT_SUPERSESSION_EVENT_PREPARED_NOT_APPENDED`. It does not mutate either report. A separate append-only ledger transaction must append the event before status projections can show the prior report as `SUPERSEDED` and replacement as `CURRENT_AT_PUBLICATION`. The append must be idempotent and reject duplicate event IDs, stale lineage, and concurrent conflicting supersession.

## Failure and ambiguity

- Telegram `AMBIGUOUS`, `QUARANTINED`, or missing response context never confirms publication.
- A successful Telegram response without durable receipt storage remains unconfirmed.
- A durable receipt for another candidate, payload, destination, attempt, or chat is rejected.
- Publication confirmation alone does not supersede the prior report.
- No retry is inferred. An ambiguous send must follow the existing Telegram evidence contract.

## Explicit non-goals

No Telegram API call, D1 write, Worker integration, migration, outbox integration, report status mutation, Runner/MT5/HCC access, or customer publication. All test evidence is synthetic.
