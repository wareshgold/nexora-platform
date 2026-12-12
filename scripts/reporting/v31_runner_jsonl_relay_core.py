"""Synthetic-first JSONL relay primitives; no network or Runner integration."""
from __future__ import annotations
from dataclasses import dataclass
import base64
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
    raw_record_bytes: bytes
    raw_record_sha256: str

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
                                    hashlib.sha256(raw).hexdigest(), segment,
                                    hashlib.sha256(segment).hexdigest()))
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


def checkpoint_after_complete_ack(*, current_checkpoint: dict[str, Any] | None,
                                  batch_payload: dict[str, Any], http_status: int,
                                  response: dict[str, Any], consumed_prefix: bytes,
                                  source_path: str, source_identity: str) -> dict[str, Any]:
    """Return the next checkpoint only after a complete ACK for this exact batch.

    On timeout/transport failure callers must retain and retry the exact same
    payload; on any incomplete response this function raises and yields no cursor.
    """
    events = batch_payload.get("events") if isinstance(batch_payload, dict) else None
    relay = batch_payload.get("relay") if isinstance(batch_payload, dict) else None
    if not isinstance(events, list) or not isinstance(relay, dict) or not events:
        raise RelaySafetyError("invalid_inflight_batch")
    batch_id = relay.get("batchId")
    start_offset = relay.get("startOffset")
    end_offset = relay.get("endOffset")
    relay_source = relay.get("sourceIdentity")
    event_hashes = relay.get("eventSha256")
    if not isinstance(batch_id, str) or len(batch_id) != 64 or any(c not in "0123456789abcdef" for c in batch_id):
        raise RelaySafetyError("invalid_inflight_batch_id")
    if not isinstance(start_offset, int) or isinstance(start_offset, bool) or start_offset < 0:
        raise RelaySafetyError("invalid_inflight_batch_start_offset")
    if not isinstance(end_offset, int) or isinstance(end_offset, bool) or end_offset <= start_offset:
        raise RelaySafetyError("invalid_inflight_batch_end_offset")
    if relay_source != source_identity or relay.get("framingMode") != FRAMING_MODE:
        raise RelaySafetyError("inflight_batch_source_or_framing_mismatch")
    if (not isinstance(event_hashes, list) or len(event_hashes) != len(events) or
        any(not isinstance(value, str) or len(value) != 64 or
            any(c not in "0123456789abcdef" for c in value) for value in event_hashes)):
        raise RelaySafetyError("invalid_inflight_event_hashes")
    batch_material = {"sourceIdentity": relay_source, "startOffset": start_offset,
                      "endOffset": end_offset, "eventSha256": event_hashes}
    expected_batch_id = hashlib.sha256(json.dumps(
        batch_material, sort_keys=True, separators=(",", ":"), allow_nan=False).encode()
    ).hexdigest()
    if batch_id != expected_batch_id:
        raise RelaySafetyError("inflight_batch_id_mismatch")
    if len(consumed_prefix) != end_offset:
        raise RelaySafetyError("consumed_prefix_length_mismatch")
    if not acknowledgement_is_complete(http_status, response, len(events)):
        raise RelaySafetyError("batch_acknowledgement_incomplete")
    if current_checkpoint is None:
        if start_offset != 0:
            raise RelaySafetyError("initial_batch_must_start_at_zero")
    else:
        validate_checkpoint(current_checkpoint, source_path=source_path,
                            source_identity=source_identity, current_size=end_offset)
        if current_checkpoint["consumedOffset"] != start_offset:
            raise RelaySafetyError("batch_start_must_match_checkpoint_offset")
        verify_consumed_prefix(current_checkpoint, consumed_prefix[:start_offset])
    return make_checkpoint(
        source_path=source_path,
        source_identity=source_identity,
        consumed_offset=end_offset,
        consumed_prefix_sha256=hashlib.sha256(consumed_prefix).hexdigest(),
        last_batch_id=batch_id,
        last_batch_count=len(events),
    )


def build_atomic_batch_payload(*, account: dict[str, str], source_identity: str,
                               framing_mode: str, records: tuple[ParsedRecord, ...]) -> dict[str, Any]:
    """Build the exact byte-preserving envelope for the atomic source-evidence endpoint.

    The returned payload digest is for the exact encoded body and must be sent
    separately as X-NEXORA-Payload-SHA256. Server-side adapter rules own disposition.
    """
    if framing_mode != FRAMING_MODE:
        raise RelaySafetyError("framing_mode_mismatch")
    if not isinstance(account, dict) or not account:
        raise RelaySafetyError("account_identity_required")
    if not source_identity or not records or len(records) > MAX_EVENTS_PER_BATCH:
        raise RelaySafetyError("batch_event_count_out_of_bounds")
    start_offset, end_offset = records[0].start_offset, records[-1].end_offset
    if any(left.end_offset != right.start_offset for left, right in zip(records, records[1:])):
        raise RelaySafetyError("non_contiguous_batch_records")
    source_records = []
    for item in records:
        if len(item.raw_record_bytes) != item.end_offset - item.start_offset:
            raise RelaySafetyError("source_record_byte_length_mismatch")
        if not item.raw_record_bytes.endswith(b"\n"):
            raise RelaySafetyError("source_record_must_be_newline_terminated")
        if hashlib.sha256(item.raw_record_bytes).hexdigest() != item.raw_record_sha256:
            raise RelaySafetyError("source_record_digest_mismatch")
        source_records.append({
            "byteStart": item.start_offset,
            "byteEnd": item.end_offset,
            "rawRecordBase64": base64.b64encode(item.raw_record_bytes).decode("ascii"),
            "rawRecordSha256": item.raw_record_sha256,
            "event": item.event,
        })
    envelope = {
        "account": account,
        "relay": {
            "protocolVersion": 1,
            "batchId": deterministic_batch_id(source_identity, start_offset, end_offset, records),
            "sourceIdentity": source_identity,
            "framingMode": framing_mode,
            "startOffset": start_offset,
            "endOffset": end_offset,
        },
        "sourceRecords": source_records,
    }
    body_bytes = json.dumps(envelope, ensure_ascii=False, separators=(",", ":"),
                            allow_nan=False).encode("utf-8")
    if len(body_bytes) > MAX_BATCH_BYTES:
        raise RelaySafetyError("batch_body_exceeds_safe_limit")
    payload_digest = hashlib.sha256(body_bytes).hexdigest()
    return {
        "envelope": envelope,
        "bodyBytes": body_bytes,
        "payloadSha256": payload_digest,
        "payloadDigestHeader": payload_digest,
    }


def atomic_acknowledgement_is_complete(http_status: int, response: dict[str, Any],
                                       *, batch: dict[str, Any], payload_sha256: str) -> bool:
    """Verify the full server receipt against one exact in-flight request."""
    if http_status != 200 or not isinstance(response, dict):
        return False
    if response.get("ok") is not True or response.get("complete") is not True:
        return False
    envelope = batch.get("envelope") if isinstance(batch, dict) else None
    relay = envelope.get("relay") if isinstance(envelope, dict) else None
    account = envelope.get("account") if isinstance(envelope, dict) else None
    receipt = response.get("receipt")
    body_bytes = batch.get("bodyBytes") if isinstance(batch, dict) else None
    if not isinstance(relay, dict) or not isinstance(account, dict) or not isinstance(receipt, dict):
        return False
    if not isinstance(body_bytes, bytes) or hashlib.sha256(body_bytes).hexdigest() != payload_sha256:
        return False
    source_records = envelope.get("sourceRecords")
    if not isinstance(source_records, list) or not source_records:
        return False
    try:
        if json.loads(body_bytes.decode("utf-8")) != envelope:
            return False
        event_hashes = []
        cursor = relay["startOffset"]
        for item in source_records:
            if not isinstance(item, dict) or item.get("byteStart") != cursor:
                return False
            raw = base64.b64decode(item["rawRecordBase64"], validate=True)
            if not raw.endswith(b"\n") or item.get("byteEnd") != cursor + len(raw):
                return False
            if hashlib.sha256(raw).hexdigest() != item.get("rawRecordSha256"):
                return False
            raw_json = raw[:-1]
            if raw_json.endswith(b"\r"):
                raw_json = raw_json[:-1]
            if json.loads(raw_json.decode("utf-8")) != item.get("event"):
                return False
            event_hashes.append(hashlib.sha256(raw_json).hexdigest())
            cursor = item["byteEnd"]
        if cursor != relay["endOffset"]:
            return False
        batch_material = {"sourceIdentity": relay["sourceIdentity"],
                          "startOffset": relay["startOffset"], "endOffset": relay["endOffset"],
                          "eventSha256": event_hashes}
        expected_batch_id = hashlib.sha256(json.dumps(
            batch_material, sort_keys=True, separators=(",", ":"), allow_nan=False).encode()
        ).hexdigest()
    except (KeyError, TypeError, ValueError, UnicodeDecodeError):
        return False
    if relay.get("batchId") != expected_batch_id:
        return False
    expected = {
        "batchId": relay.get("batchId"),
        "payloadSha256": payload_sha256,
        "serverNamespace": account.get("serverNamespace"),
        "accountFingerprint": account.get("accountFingerprint"),
        "sourceIdentity": relay.get("sourceIdentity"),
        "framingMode": relay.get("framingMode"),
        "startOffset": relay.get("startOffset"),
        "endOffset": relay.get("endOffset"),
        "sourceReceived": len(envelope.get("sourceRecords", [])),
    }
    if any(receipt.get(key) != value for key, value in expected.items()):
        return False
    counters = ("sourceReceived", "sourceAccepted", "sourceQuarantined",
                "sourceRecordsInserted", "sourceRecordsDuplicated",
                "projectionsInserted", "projectionsDuplicated",
                "quarantinesInserted", "quarantinesDuplicated", "conflicts")
    if any(not isinstance(receipt.get(key), int) or isinstance(receipt.get(key), bool)
           for key in counters):
        return False
    return (
        receipt["sourceReceived"] == receipt["sourceAccepted"] + receipt["sourceQuarantined"]
        and receipt["sourceRecordsInserted"] + receipt["sourceRecordsDuplicated"] == receipt["sourceReceived"]
        and receipt["projectionsInserted"] + receipt["projectionsDuplicated"] == receipt["sourceAccepted"]
        and receipt["quarantinesInserted"] + receipt["quarantinesDuplicated"] == receipt["sourceQuarantined"]
        and receipt["conflicts"] == 0
    )


def checkpoint_after_atomic_complete_ack(*, current_checkpoint: dict[str, Any] | None,
                                         batch: dict[str, Any], payload_sha256: str,
                                         http_status: int, response: dict[str, Any],
                                         consumed_prefix: bytes, source_path: str,
                                         source_identity: str) -> dict[str, Any]:
    """Advance only when the durable receipt exactly attests the serialized in-flight body."""
    envelope = batch.get("envelope") if isinstance(batch, dict) else None
    relay = envelope.get("relay") if isinstance(envelope, dict) else None
    if not isinstance(relay, dict):
        raise RelaySafetyError("invalid_atomic_inflight_batch")
    start_offset, end_offset = relay.get("startOffset"), relay.get("endOffset")
    if (not isinstance(start_offset, int) or isinstance(start_offset, bool) or start_offset < 0
            or not isinstance(end_offset, int) or isinstance(end_offset, bool) or end_offset <= start_offset):
        raise RelaySafetyError("invalid_atomic_inflight_offsets")
    if relay.get("sourceIdentity") != source_identity or relay.get("framingMode") != FRAMING_MODE:
        raise RelaySafetyError("inflight_batch_source_or_framing_mismatch")
    if len(consumed_prefix) != end_offset:
        raise RelaySafetyError("consumed_prefix_length_mismatch")
    if not atomic_acknowledgement_is_complete(http_status, response, batch=batch,
                                              payload_sha256=payload_sha256):
        raise RelaySafetyError("atomic_batch_acknowledgement_incomplete")
    if current_checkpoint is None:
        if start_offset != 0:
            raise RelaySafetyError("initial_batch_must_start_at_zero")
    else:
        validate_checkpoint(current_checkpoint, source_path=source_path,
                            source_identity=source_identity, current_size=end_offset)
        if current_checkpoint["consumedOffset"] != start_offset:
            raise RelaySafetyError("batch_start_must_match_checkpoint_offset")
        verify_consumed_prefix(current_checkpoint, consumed_prefix[:start_offset])
    return make_checkpoint(
        source_path=source_path,
        source_identity=source_identity,
        consumed_offset=end_offset,
        consumed_prefix_sha256=hashlib.sha256(consumed_prefix).hexdigest(),
        last_batch_id=relay["batchId"],
        last_batch_count=len(envelope["sourceRecords"]),
    )
