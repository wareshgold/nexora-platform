from __future__ import annotations
import hashlib, json, tempfile, unittest
from dataclasses import replace
from pathlib import Path
from scripts.reporting.v31_runner_jsonl_relay_core import (
    RelaySafetyError, acknowledgement_is_complete, build_batch_payload,
    deterministic_batch_id, make_checkpoint, parse_jsonl_chunk,
    validate_checkpoint, verify_consumed_prefix, write_checkpoint_atomic)

ACCOUNT = {"serverNamespace": "OtetGroup-MT5", "accountFingerprint": "sha256:" + "a" * 64}

class JsonlRelayCoreTests(unittest.TestCase):
    def test_complete_records_and_incomplete_tail(self):
        first = b'{"event":"TRAIL_UPDATE","symbol":"XAUUSD.ecn"}\r\n'
        second = b'{"event":"POSITION_LIFECYCLE","symbol":"XAUUSD.ecn"}\n'
        tail = b'{"event":'
        data = first + second + tail
        result = parse_jsonl_chunk(data, start_offset=100)
        self.assertEqual(len(result.records), 2)
        self.assertEqual(result.records[0].start_offset, 100)
        self.assertEqual(result.records[0].end_offset, 100 + len(first))
        self.assertEqual(result.consumed_bytes, len(first) + len(second))
        self.assertEqual(result.deferred_tail, tail)

    def test_malformed_complete_record_halts_without_skip(self):
        with self.assertRaisesRegex(RelaySafetyError, "malformed_complete_jsonl_record_at:7"):
            parse_jsonl_chunk(b'{"event":}\n{"event":"TRAIL_UPDATE"}\n', start_offset=7)

    def test_non_object_record_halts(self):
        with self.assertRaisesRegex(RelaySafetyError, "jsonl_record_must_be_object"):
            parse_jsonl_chunk(b'[1,2]\n', start_offset=0)

    def test_batch_id_deterministic_and_ordered(self):
        raw = b'{"event":"TRAIL_UPDATE","symbol":"XAUUSD.ecn"}\n{"event":"POSITION_LIFECYCLE","symbol":"XAUUSD.ecn"}\n'
        parsed = parse_jsonl_chunk(raw, start_offset=0)
        batch = build_batch_payload(account=ACCOUNT, source_identity="synthetic-file-id",
                                    framing_mode="JSONL", records=parsed.records)
        self.assertEqual(batch["events"][0]["event"], "TRAIL_UPDATE")
        self.assertEqual(batch["relay"]["batchId"], deterministic_batch_id(
            "synthetic-file-id", 0, len(raw), parsed.records))
        self.assertEqual(batch["relay"]["endOffset"], len(raw))

    def test_batch_rejects_non_contiguous_records(self):
        records = parse_jsonl_chunk(b'{"event":"A"}\n{"event":"B"}\n', start_offset=0).records
        broken = (records[0], replace(records[1], start_offset=records[1].start_offset + 1))
        with self.assertRaisesRegex(RelaySafetyError, "non_contiguous"):
            build_batch_payload(account=ACCOUNT, source_identity="id", framing_mode="JSONL", records=broken)

    def test_ack_requires_exact_complete_response(self):
        good = {"ok": True, "sourceStatus": "OK", "sourceReceived": 2, "sourceAccepted": 2,
                "sourceQuarantined": 0, "inserted": 1, "duplicates": 1, "conflicts": 0}
        self.assertTrue(acknowledgement_is_complete(200, good, 2))
        self.assertFalse(acknowledgement_is_complete(207, good, 2))
        self.assertFalse(acknowledgement_is_complete(200, {**good, "ok": False}, 2))
        self.assertFalse(acknowledgement_is_complete(200, {**good, "conflicts": 1}, 2))
        self.assertFalse(acknowledgement_is_complete(200, {**good, "sourceAccepted": 1}, 2))
        self.assertFalse(acknowledgement_is_complete(200, {**good, "inserted": True}, 2))

    def test_checkpoint_identity_and_truncation_guards(self):
        checkpoint = make_checkpoint(source_path="synthetic/events.jsonl", source_identity="file-1",
            consumed_offset=12, consumed_prefix_sha256=hashlib.sha256(b"prefix").hexdigest(),
            last_batch_id="b" * 64, last_batch_count=2)
        validate_checkpoint(checkpoint, source_path="synthetic/events.jsonl",
                            source_identity="file-1", current_size=12)
        verify_consumed_prefix(checkpoint, b"prefix" + b"\x00" * 6)
        with self.assertRaisesRegex(RelaySafetyError, "consumed_prefix_mutated"):
            verify_consumed_prefix(checkpoint, b"mutated" + b"\x00" * 5)
        with self.assertRaisesRegex(RelaySafetyError, "source_identity_changed"):
            validate_checkpoint(checkpoint, source_path="synthetic/events.jsonl",
                                source_identity="file-2", current_size=20)
        with self.assertRaisesRegex(RelaySafetyError, "source_truncated"):
            validate_checkpoint(checkpoint, source_path="synthetic/events.jsonl",
                                source_identity="file-1", current_size=11)

    def test_checkpoint_atomic_write_round_trip(self):
        checkpoint = make_checkpoint(source_path="synthetic/events.jsonl", source_identity="file-1",
            consumed_offset=0, consumed_prefix_sha256=hashlib.sha256(b"").hexdigest(),
            last_batch_id=None, last_batch_count=0)
        with tempfile.TemporaryDirectory() as directory:
            target = Path(directory) / "state.json"
            write_checkpoint_atomic(target, checkpoint)
            self.assertEqual(json.loads(target.read_text()), checkpoint)
            self.assertEqual(list(Path(directory).glob("*.tmp")), [])

if __name__ == "__main__":
    unittest.main()
