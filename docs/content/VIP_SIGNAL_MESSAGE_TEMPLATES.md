# NEXORA VIP — Bilingual Message Templates

**Status:** Layout specification only; not connected to a signal source and not approved for live use.
**Destinations:** Persian VIP and English VIP channel identities are UNVERIFIED; populate only after owner-approved Telegram inventory.

## 1. Publication gate

These templates may be populated only from a source-originated event after the field mapping and publication policy in `docs/signals/SIGNAL_PUBLICATION_CONTRACT.md` are approved.

- Do not infer or calculate any value.
- Do not publish a candidate, pending order, broker deal, or research row as a signal unless the authoritative source defines that event as a publishable signal.
- Keep the exact source numeric representation in the machine payload.
- If any required source field is missing or ambiguous, do not publish; send the event to an internal quarantine path.
- Use only source-approved status labels. The examples below are placeholders, not a lifecycle definition.
- Persian and English variants must have identical structured values and source event identity.

## 2. New signal — Persian layout

```text
NEXORA | VIP SIGNAL
Reference: {{source_signal_reference}}
Instrument: {{source_instrument}}
Direction: {{source_direction_label}}
Entry: {{source_entry_value}}
Stop Loss: {{source_stop_value}}
Take Profit: {{source_target_value}}
Published: {{source_timestamp_with_timezone}}
Environment: {{source_environment_label}}

Risk Notice:
این اطلاعات صرفاً برای آگاهی و بررسی شخصی ارائه شده است. معامله در بازارهای مالی با ریسک همراه است. پیش از هر تصمیم، شرایط و میزان ریسک را شخصاً بررسی کنید.

Source Event: {{source_event_id}}
```

## 3. New signal — English layout

```text
NEXORA | VIP SIGNAL
Reference: {{source_signal_reference}}
Instrument: {{source_instrument}}
Direction: {{source_direction_label}}
Entry: {{source_entry_value}}
Stop Loss: {{source_stop_value}}
Take Profit: {{source_target_value}}
Published: {{source_timestamp_with_timezone}}
Environment: {{source_environment_label}}

Risk Notice:
This information is provided for informational purposes and personal review only. Trading financial markets involves risk. Review the conditions and your own risk exposure before making any decision.

Source Event: {{source_event_id}}
```

The placeholders above do not establish that the current source provides these fields or that their meanings are resolved. In particular, Entry, Stop Loss, Take Profit, and Direction remain blocked until source evidence and owner approval exist.

## 4. Lifecycle update — Persian layout

```text
NEXORA | VIP UPDATE
Reference: {{source_signal_reference}}
Update: {{source_defined_event_label}}
Source Time: {{source_timestamp_with_timezone}}
Details: {{source_approved_display_fields}}

این پیام به مرجع اصلی متصل است و جایگزین پیام اولیه نمی‌شود.
Source Event: {{source_event_id}}
```

## 5. Lifecycle update — English layout

```text
NEXORA | VIP UPDATE
Reference: {{source_signal_reference}}
Update: {{source_defined_event_label}}
Source Time: {{source_timestamp_with_timezone}}
Details: {{source_approved_display_fields}}

This update is linked to the original reference and does not replace the original message.
Source Event: {{source_event_id}}
```

## 6. Internal rejection / quarantine notice

Never post this to public or VIP channels. It is an internal operational event only.

- Missing source identity or version.
- Unknown event type.
- Unsupported instrument or environment.
- Duplicate or conflicting event identity.
- Missing timezone or invalid timestamp.
- Numeric mismatch between language variants.
- Unresolved lifecycle mapping.
- Destination not in the allowlist.

## 7. Rendering parity tests

For every synthetic event fixture, assert:
- Same source event ID in both languages.
- Same reference, instrument, numeric strings, timestamp, and environment.
- Only allowlisted labels and explanatory copy differ by language.
- No locale formatter mutates decimal precision or value representation.
- No message is sent when validation fails.

No real signal, order, deal, account, or customer data belongs in these fixtures.
