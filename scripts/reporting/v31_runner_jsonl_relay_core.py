"""Synthetic-first JSONL relay primitives; no network or Runner integration."""
from __future__ import annotations
from dataclasses import dataclass
import hashlib
import json
import os
from pathlib import Path
import tempfile
from typing import Any

CHECKPOINT_SCHEMA = 1
FRAMING_MODE = "JSONL"
MAX_EVENTS_PER_BATCH = 500
MAX_BATCH_BYTES = 1_500_000

class RelaySafetyError(RuntimeError):
    """Fail-closed condition requiring operator review."""

@dataclass(frozen=True)
class ParsedRecord:
    start_offset: int
    end_offset: int
    raw_line: bytes
    event: dict[str, Any]
    event_sha256: str

@dataclass(frozen=True)
class ParseResult:
    records: tuple[ParsedRecord, ...]
    consumed_bytes: int
    deferred_tail: bytes

def parse_jsonl_chunk(data: bytes, *, start_offset: int) -> ParseResult:
    """Parse newline-terminated JSON objects; defer incomplete tail bytes."""
    if not isinstance(data, bytes) or not isinstance(start_offset, int) or start_offset < 0:
        raise TypeError("invalid_jsonl_input")
    records: list[ParsedRecord] = []
    cursor = 0
    for segment in data.splitlines(keepends=True):
        if not segment.endswith(b"\n"):
            break
        line_start = cursor
        cursor += len(segment)
        raw = segment[:-1]
        if raw.endswith(b"\r"):
            raw = raw[:-1]
        try:
            value = json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError):
            raise RelaySafetyError(f"malformed_complete_jsonl_record_at:{start_offset + line_start}") from None
        if not isinstance(value, dict):
            raise RelaySafetyError(f"jsonl_record_must_be_object_at:{start_offset + line_start}")
        records.append(ParsedRecord(start_offset + line_start, start_offset + cursor, raw, value,
                                    hashlib.sha256(raw).hexdigest()))
    return ParseResult(tuple(records), cursor, data[cursor:])

def deterministic_batch_id(source_identity: str, start_offset: int, end_offset: int,
                           records: tuple[ParsedRecord, ...]) -> str:
    if not source_identity or start_offset < 0 or end_offset <= start_offset or not records:
        raise RelaySafetyError("invalid_batch_identity_inputs")
    material = {"sourceIdentity": source_identity, "startOffset": start_offset,
                "endOffset": end_offset, "eventSha256": [r.event_sha256 for r in records]}
    encoded = json.dumps(material, sort_keys=True, separators=(",", ":"), allow_nan=False).encode()
    return hashlib.sha256(encoded).hexdigest()

def build_batch_payload(*, account: dict[str, str], source_identity: str, framing_mode: str,
                        records: tuple[ParsedRecord, ...]) -> dict[str, Any]:
    if framing_mode != FRAMING_MODE:
        raise RelaySafetyError("framing_mode_mismatch")
    if not isinstance(account, dict) or not account:
        raise RelaySafetyError("account_identity_required")
    if not records or len(records) > MAX_EVENTS_PER_BATCH:
        raise RelaySafetyError("batch_event_count_out_of_bounds")
    start_offset, end_offset = records[0].start_offset, records[-1].end_offset
    if any(a.end_offset != b.start_offset for a, b in zip(records, records[1:])):
        raise RelaySafetyError("non_contiguous_batch_records")
    payload = {"account": account, "events": [r.event for r in records], "sourceQuarantined": [],
        "relay": {"protocolVersion": 1, "sourceIdentity": source_identity, "framingMode": framing_mode,
        "startOffset": start_offset, "endOffset": end_offset,
        "batchId": deterministic_batch_id(source_identity, start_offset, end_offset, records),
        "eventSha256": [r.event_sha256 for r in records]}}
    encoded = json.dumps(payload, ensure_ascii=False, separators=(",", ":"), allow_nan=False).encode("utf-8")
    if len(encoded) > MAX_BATCH_BYTES:
        raise RelaySafetyError("batch_body_exceeds_safe_limit")
    return payload

def acknowledgement_is_complete(http_status: int, response: dict[str, Any],
                                expected_events: int) -> bool:
    """Match the existing Admin route's flattened complete-success response."""
    if http_status != 200 or not isinstance(response, dict):
        return False
    if response.get("ok") is not True or response.get("sourceStatus") != "OK":
        return False
    names = ("sourceReceived", "sourceAccepted", "sourceQuarantined", "inserted", "duplicates", "conflicts")
    values = [response.get(name) for name in names]
    if any(not isinstance(v, int) or isinstance(v, bool) for v in values):
        return False
    received, accepted, quarantined, inserted, duplicates, conflicts = values
    return (received == expected_events and accepted == received and quarantined == 0
            and conflicts == 0 and inserted + duplicates == accepted)

def make_checkpoint(*, source_path: str, source_identity: str, consumed_offset: int,
                    consumed_prefix_sha256: str, last_batch_id: str | None,
                    last_batch_count: int) -> dict[str, Any]:
    if not source_path or not source_identity or consumed_offset < 0:
        raise RelaySafetyError("invalid_checkpoint_identity_or_offset")
    if len(consumed_prefix_sha256) != 64 or any(c not in "0123456789abcdef" for c in consumed_prefix_sha256):
        raise RelaySafetyError("invalid_consumed_prefix_fingerprint")
    if last_batch_count < 0 or (last_batch_id is None and last_batch_count != 0):
        raise RelaySafetyError("invalid_checkpoint_batch_metadata")
    return {"schemaVersion": CHECKPOINT_SCHEMA, "sourcePath": str(Path(source_path).resolve()),
        "sourceIdentity": source_identity, "framingMode": FRAMING_MODE, "consumedOffset": consumed_offset,
        "consumedPrefixSha256": consumed_prefix_sha256, "lastAcknowledgedBatchId": last_batch_id,
        "lastAcknowledgedBatchCount": last_batch_count}

def validate_checkpoint(checkpoint: dict[str, Any], *, source_path: str,
                        source_identity: str, current_size: int) -> None:
    if not isinstance(checkpoint, dict) or checkpoint.get("schemaVersion") != CHECKPOINT_SCHEMA:
        raise RelaySafetyError("checkpoint_missing_corrupt_or_unsupported")
    if checkpoint.get("framingMode") != FRAMING_MODE:
        raise RelaySafetyError("checkpoint_framing_mode_mismatch")
    if checkpoint.get("sourcePath") != str(Path(source_path).resolve()):
        raise RelaySafetyError("checkpoint_source_path_mismatch")
    if checkpoint.get("sourceIdentity") != source_identity:
        raise RelaySafetyError("source_identity_changed")
    offset = checkpoint.get("consumedOffset")
    if not isinstance(offset, int) or isinstance(offset, bool) or offset < 0 or current_size < offset:
        raise RelaySafetyError("source_truncated_below_checkpoint")
    fingerprint = checkpoint.get("consumedPrefixSha256")
    if not isinstance(fingerprint, str) or len(fingerprint) != 64:
        raise RelaySafetyError("checkpoint_prefix_fingerprint_invalid")

def verify_consumed_prefix(checkpoint: dict[str, Any], consumed_prefix: bytes) -> None:
    """Fail closed when bytes already covered by the cursor have changed."""
    if not isinstance(consumed_prefix, bytes):
        raise TypeError("consumed_prefix_bytes_required")
    expected_offset = checkpoint.get("consumedOffset") if isinstance(checkpoint, dict) else None
    if not isinstance(expected_offset, int) or len(consumed_prefix) != expected_offset:
        raise RelaySafetyError("consumed_prefix_length_mismatch")
    actual = hashlib.sha256(consumed_prefix).hexdigest()
    if actual != checkpoint.get("consumedPrefixSha256"):
        raise RelaySafetyError("consumed_prefix_mutated")


def write_checkpoint_atomic(path: str | Path, checkpoint: dict[str, Any]) -> None:
    """Atomic persistence primitive; caller must verify complete ACK first."""
    target = Path(path)
    target.parent.mkdir(parents=True, exist_ok=True)
    encoded = json.dumps(checkpoint, sort_keys=True, separators=(",", ":"), allow_nan=False).encode()
    fd, temp_name = tempfile.mkstemp(prefix=target.name + ".", suffix=".tmp", dir=str(target.parent))
    try:
        with os.fdopen(fd, "wb") as stream:
            stream.write(encoded)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temp_name, target)
    except Exception:
        try:
            os.unlink(temp_name)
        except OSError:
            pass
        raise
