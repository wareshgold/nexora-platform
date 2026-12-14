#!/usr/bin/env python3
"""Extract structured Runner lifecycle JSON objects from an existing local log.

Read-only with respect to the input and MT5. Writes a separate JSON export;
does not connect to MT5, upload data, or publish messages.
"""

from __future__ import annotations

import argparse
from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path
import re
import sys
from typing import Any

FINGERPRINT_RE = re.compile(r"^sha256:[a-f0-9]{64}$")
EVENT_KEY_RE = re.compile(r'"event"\s*:\s*"([^"\\]{1,120})"')
MAX_INPUT_BYTES = 128 * 1024 * 1024
MAX_OUTPUT_BYTES = 64 * 1024 * 1024
MAX_QUARANTINE_ITEMS = 100
MAX_QUARANTINE_EXCERPT = 1200
GOLD_SYMBOL_RE = re.compile(r"^XAUUSD(?:$|[._-][A-Za-z0-9][A-Za-z0-9._-]*)$", re.IGNORECASE)
SUPPORTED_EVENTS = {
    "PENDING_ORDER_LIFECYCLE",
    "PENDING_ORDER_EXPIRED",
    "MT5_DEAL_HISTORY_QUERY_FAILED",
    "POSITION_LIFECYCLE",
    "TELEGRAM_DEAL_LIFECYCLE",
    "TRAIL_UPDATE",
    "TRAIL_DEFERRED",
}


def _quarantine(reason: str, offset: int, event_type: str | None, excerpt: str,
                raw_event: dict[str, Any] | None = None) -> dict[str, Any]:
    item = {
        "reason": reason,
        "sourceOffset": offset,
        "eventType": event_type,
        "excerpt": excerpt[:MAX_QUARANTINE_EXCERPT],
    }
    if raw_event is not None:
        item["rawEvent"] = raw_event
    return item


def extract_events(source_text: str) -> tuple[list[dict[str, Any]], list[dict[str, Any]], int]:
    """Find complete JSON objects carrying a root event field in mixed/pretty logs."""
    decoder = json.JSONDecoder()
    events: list[dict[str, Any]] = []
    quarantined: list[dict[str, Any]] = []
    quarantine_total = 0
    cursor = 0

    for match in EVENT_KEY_RE.finditer(source_text):
        if match.start() < cursor:
            continue
        event_type = match.group(1)
        object_start = source_text.rfind("{", 0, match.start() + 1)
        if object_start < 0:
            quarantine_total += 1
            if len(quarantined) < MAX_QUARANTINE_ITEMS:
                quarantined.append(_quarantine("EVENT_OBJECT_START_NOT_FOUND", match.start(), event_type,
                                               source_text[match.start():match.end() + 200]))
            cursor = match.end()
            continue
        try:
            value, end = decoder.raw_decode(source_text, object_start)
        except json.JSONDecodeError:
            quarantine_total += 1
            if len(quarantined) < MAX_QUARANTINE_ITEMS:
                quarantined.append(_quarantine("MALFORMED_OR_TRUNCATED_EVENT_JSON", object_start, event_type,
                                               source_text[object_start:object_start + MAX_QUARANTINE_EXCERPT]))
            cursor = match.end()
            continue

        if not isinstance(value, dict) or value.get("event") != event_type:
            quarantine_total += 1
            if len(quarantined) < MAX_QUARANTINE_ITEMS:
                quarantined.append(_quarantine("EVENT_ROOT_OBJECT_MISMATCH", object_start, event_type,
                                               source_text[object_start:min(end, object_start + MAX_QUARANTINE_EXCERPT)]))
            cursor = end
            continue

        if event_type not in SUPPORTED_EVENTS:
            quarantine_total += 1
            if len(quarantined) < MAX_QUARANTINE_ITEMS:
                quarantined.append(_quarantine("UNSUPPORTED_EVENT_TYPE", object_start, event_type,
                                               source_text[object_start:min(end, object_start + MAX_QUARANTINE_EXCERPT)], value))
            cursor = end
            continue
        symbol_name = value.get("symbol")
        if not isinstance(symbol_name, str) or not GOLD_SYMBOL_RE.fullmatch(symbol_name):
            quarantine_total += 1
            if len(quarantined) < MAX_QUARANTINE_ITEMS:
                quarantined.append(_quarantine("EXACT_XAUUSD_SYMBOL_REQUIRED", object_start, event_type,
                                               source_text[object_start:min(end, object_start + MAX_QUARANTINE_EXCERPT)], value))
            cursor = end
            continue

        events.append(value)
        cursor = end

    if quarantine_total > len(quarantined):
        quarantined.append({
            "reason": "QUARANTINE_LIST_TRUNCATED",
            "omittedCount": quarantine_total - len(quarantined),
        })
    return events, quarantined, quarantine_total


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="Extract Runner lifecycle events from an existing log file")
    parser.add_argument("--input", required=True, help="Existing Runner log or event export; read-only")
    parser.add_argument("--output", required=True, help="New JSON export path; must differ from input")
    parser.add_argument("--server-namespace", required=True, help="Exact MT5 server namespace")
    parser.add_argument("--account-fingerprint", required=True, help="Privacy-safe sha256:<64 lowercase hex> account fingerprint")
    return parser


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    source_path = Path(args.input).resolve()
    output_path = Path(args.output).resolve()
    if source_path == output_path:
        print(json.dumps({"status": "FAILED", "error": "input_and_output_must_differ"}))
        return 2
    if not args.server_namespace or args.server_namespace.strip() != args.server_namespace or len(args.server_namespace) > 160:
        print(json.dumps({"status": "FAILED", "error": "invalid_server_namespace"}))
        return 2
    if not FINGERPRINT_RE.fullmatch(args.account_fingerprint):
        print(json.dumps({"status": "FAILED", "error": "invalid_account_fingerprint"}))
        return 2

    try:
        size = source_path.stat().st_size
        if size <= 0 or size > MAX_INPUT_BYTES:
            raise ValueError("input_file_size_invalid")
        raw = source_path.read_bytes()
        source_text = raw.decode("utf-8-sig")
        events, quarantined, quarantine_total = extract_events(source_text)
        if not events and not quarantined:
            raise ValueError("no_runner_event_objects_found")
        envelope = {
            "schemaVersion": 1,
            "status": "OK" if quarantine_total == 0 else "PARTIAL",
            "complete": quarantine_total == 0,
            "capturedAt": datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z"),
            "source": {
                "fileName": source_path.name,
                "fileSizeBytes": len(raw),
                "sha256": hashlib.sha256(raw).hexdigest(),
                "format": "MIXED_OR_PRETTY_JSON_EVENT_OBJECTS",
            },
            "account": {
                "serverNamespace": args.server_namespace,
                "accountFingerprint": args.account_fingerprint,
            },
            "eventCount": len(events),
            "sourceQuarantineCount": quarantine_total,
            "sourceQuarantined": quarantined,
            "events": events,
        }
        encoded = json.dumps(envelope, ensure_ascii=False, separators=(",", ":"), allow_nan=False).encode("utf-8")
        if len(encoded) > MAX_OUTPUT_BYTES:
            raise ValueError("output_export_exceeds_limit")
        output_path.parent.mkdir(parents=True, exist_ok=True)
        temporary = output_path.with_name(output_path.name + ".tmp")
        if output_path.exists() or temporary.exists():
            raise ValueError("output_file_already_exists")
        with temporary.open("xb") as stream:
            stream.write(encoded + b"\n")
        if output_path.exists():
            temporary.unlink(missing_ok=True)
            raise ValueError("output_file_already_exists")
        temporary.replace(output_path)
        print(json.dumps({
            "status": envelope["status"],
            "events": len(events),
            "sourceQuarantineCount": quarantine_total,
            "sourceSha256": envelope["source"]["sha256"],
            "output": str(output_path),
        }, ensure_ascii=False, separators=(",", ":")))
        return 0 if quarantine_total == 0 else 3
    except (OSError, UnicodeDecodeError, ValueError) as exc:
        reason = str(exc) if isinstance(exc, ValueError) else "input_or_output_file_error"
        print(json.dumps({"status": "FAILED", "error": reason}, separators=(",", ":")))
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
