from __future__ import annotations
import hashlib, json, tempfile, unittest
from dataclasses import replace
from pathlib import Path
from scripts.reporting.v31_runner_jsonl_relay_core import (
    RelaySafetyError, acknowledgement_is_complete, build_batch_payload,
    deterministic_batch_id, make_checkpoint, parse_jsonl_chunk,
    checkpoint_after_complete_ack, validate_checkpoint, verify_consumed_prefix, write_checkpoint_atomic)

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
            consumed_offset=6, consumed_prefix_sha256=hashlib.sha256(b"prefix").hexdigest(),
            last_batch_id="b" * 64, last_batch_count=2)
        validate_checkpoint(checkpoint, source_path="synthetic/events.jsonl",
                            source_identity="file-1", current_size=6)
        verify_consumed_prefix(checkpoint, b"prefix")
        with self.assertRaisesRegex(RelaySafetyError, "consumed_prefix_mutated"):
            verify_consumed_prefix(checkpoint, b"mutate")
        with self.assertRaisesRegex(RelaySafetyError, "source_identity_changed"):
            validate_checkpoint(checkpoint, source_path="synthetic/events.jsonl",
                                source_identity="file-2", current_size=20)
        with self.assertRaisesRegex(RelaySafetyError, "source_truncated"):
            validate_checkpoint(checkpoint, source_path="synthetic/events.jsonl",
                                source_identity="file-1", current_size=5)

    def test_checkpoint_atomic_write_round_trip(self):
        checkpoint = make_checkpoint(source_path="synthetic/events.jsonl", source_identity="file-1",
            consumed_offset=0, consumed_prefix_sha256=hashlib.sha256(b"").hexdigest(),
            last_batch_id=None, last_batch_count=0)
        with tempfile.TemporaryDirectory() as directory:
            target = Path(directory) / "state.json"
            write_checkpoint_atomic(target, checkpoint)
            self.assertEqual(json.loads(target.read_text()), checkpoint)
            self.assertEqual(list(Path(directory).glob("*.tmp")), [])

    
    def test_timeout_or_incomplete_ack_never_returns_advanced_checkpoint(self):
        raw = b'{"event":"A"}\n{"event":"B"}\n'
        parsed = parse_jsonl_chunk(raw, start_offset=0)
        payload = build_batch_payload(account=ACCOUNT, source_identity="synthetic-id",
                                      framing_mode="JSONL", records=parsed.records)
        incomplete = {"ok": True, "sourceStatus": "OK", "sourceReceived": 2,
                      "sourceAccepted": 2, "sourceQuarantined": 0,
                      "inserted": 1, "duplicates": 0, "conflicts": 0}
        for status, response in ((599, incomplete), (500, incomplete), (207, incomplete),
                                 (200, {**incomplete, "sourceAccepted": 1})):
            with self.subTest(status=status, response=response):
                with self.assertRaisesRegex(RelaySafetyError, "batch_acknowledgement_incomplete"):
                    checkpoint_after_complete_ack(current_checkpoint=None, batch_payload=payload,
                        http_status=status, response=response, consumed_prefix=raw,
                        source_path="synthetic/events.jsonl", source_identity="synthetic-id")
        # Rebuilding after an uncertain result must reproduce the identical retry identity/body.
        rebuilt = build_batch_payload(account=ACCOUNT, source_identity="synthetic-id",
                                       framing_mode="JSONL", records=parse_jsonl_chunk(raw, start_offset=0).records)
        self.assertEqual(payload, rebuilt)
        self.assertEqual(payload["relay"]["batchId"], rebuilt["relay"]["batchId"])

    def test_complete_duplicate_ack_advances_checkpoint_once(self):
        raw = b'{"event":"A"}\n{"event":"B"}\n'
        records = parse_jsonl_chunk(raw, start_offset=0).records
        payload = build_batch_payload(account=ACCOUNT, source_identity="synthetic-id",
                                      framing_mode="JSONL", records=records)
        duplicate_ack = {"ok": True, "sourceStatus": "OK", "sourceReceived": 2,
                         "sourceAccepted": 2, "sourceQuarantined": 0,
                         "inserted": 0, "duplicates": 2, "conflicts": 0}
        checkpoint = checkpoint_after_complete_ack(current_checkpoint=None, batch_payload=payload,
            http_status=200, response=duplicate_ack, consumed_prefix=raw,
            source_path="synthetic/events.jsonl", source_identity="synthetic-id")
        self.assertEqual(checkpoint["consumedOffset"], len(raw))
        self.assertEqual(checkpoint["lastAcknowledgedBatchId"], payload["relay"]["batchId"])
        self.assertEqual(checkpoint["lastAcknowledgedBatchCount"], 2)
        verify_consumed_prefix(checkpoint, raw)

    def test_ack_cannot_move_checkpoint_backwards_or_accept_mutated_prefix(self):
        first = b'{"event":"A"}\n'
        all_bytes = first + b'{"event":"B"}\n'
        first_records = parse_jsonl_chunk(first, start_offset=0).records
        first_payload = build_batch_payload(account=ACCOUNT, source_identity="synthetic-id",
            framing_mode="JSONL", records=first_records)
        ack_one = {"ok": True, "sourceStatus": "OK", "sourceReceived": 1,
                   "sourceAccepted": 1, "sourceQuarantined": 0, "inserted": 1,
                   "duplicates": 0, "conflicts": 0}
        current = checkpoint_after_complete_ack(current_checkpoint=None, batch_payload=first_payload,
            http_status=200, response=ack_one, consumed_prefix=first,
            source_path="synthetic/events.jsonl", source_identity="synthetic-id")
        second_records = parse_jsonl_chunk(all_bytes[len(first):], start_offset=len(first)).records
        second_payload = build_batch_payload(account=ACCOUNT, source_identity="synthetic-id",
            framing_mode="JSONL", records=second_records)
        ack_two = {"ok": True, "sourceStatus": "OK", "sourceReceived": 1,
                   "sourceAccepted": 1, "sourceQuarantined": 0, "inserted": 1,
                   "duplicates": 0, "conflicts": 0}
        advanced = checkpoint_after_complete_ack(current_checkpoint=current, batch_payload=second_payload,
            http_status=200, response=ack_two, consumed_prefix=all_bytes,
            source_path="synthetic/events.jsonl", source_identity="synthetic-id")
        self.assertEqual(advanced["consumedOffset"], len(all_bytes))
        with self.assertRaisesRegex(RelaySafetyError, "consumed_prefix_mutated"):
            checkpoint_after_complete_ack(current_checkpoint=current, batch_payload=second_payload,
                http_status=200, response=ack_two, consumed_prefix=b'X' + all_bytes[1:],
                source_path="synthetic/events.jsonl", source_identity="synthetic-id")


    def test_complete_ack_with_wrong_prefix_length_is_rejected(self):
        raw = b'{"event":"A"}\n'
        records = parse_jsonl_chunk(raw, start_offset=0).records
        payload = build_batch_payload(account=ACCOUNT, source_identity="synthetic-id",
            framing_mode="JSONL", records=records)
        ack = {"ok": True, "sourceStatus": "OK", "sourceReceived": 1,
               "sourceAccepted": 1, "sourceQuarantined": 0,
               "inserted": 1, "duplicates": 0, "conflicts": 0}
        with self.assertRaisesRegex(RelaySafetyError, "consumed_prefix_length_mismatch"):
            checkpoint_after_complete_ack(current_checkpoint=None, batch_payload=payload,
                http_status=200, response=ack, consumed_prefix=raw[:-1],
                source_path="synthetic/events.jsonl", source_identity="synthetic-id")


    def test_checkpoint_requires_exact_contiguous_batch_start(self):
        first = b'{"event":"A"}\n'
        second = b'{"event":"B"}\n'
        records = parse_jsonl_chunk(first, start_offset=0).records
        payload = build_batch_payload(account=ACCOUNT, source_identity="synthetic-id",
            framing_mode="JSONL", records=records)
        ack = {"ok": True, "sourceStatus": "OK", "sourceReceived": 1,
               "sourceAccepted": 1, "sourceQuarantined": 0,
               "inserted": 1, "duplicates": 0, "conflicts": 0}
        checkpoint = checkpoint_after_complete_ack(current_checkpoint=None, batch_payload=payload,
            http_status=200, response=ack, consumed_prefix=first,
            source_path="synthetic/events.jsonl", source_identity="synthetic-id")
        gap_prefix = first + b" " + second
        next_payload = build_batch_payload(account=ACCOUNT, source_identity="synthetic-id",
            framing_mode="JSONL", records=parse_jsonl_chunk(second, start_offset=len(first) + 1).records)
        with self.assertRaisesRegex(RelaySafetyError, "batch_start_must_match_checkpoint_offset"):
            checkpoint_after_complete_ack(current_checkpoint=checkpoint, batch_payload=next_payload,
                http_status=200, response=ack, consumed_prefix=gap_prefix,
                source_path="synthetic/events.jsonl", source_identity="synthetic-id")
        with self.assertRaisesRegex(RelaySafetyError, "initial_batch_must_start_at_zero"):
            checkpoint_after_complete_ack(current_checkpoint=None, batch_payload=next_payload,
                http_status=200, response=ack, consumed_prefix=first + second,
                source_path="synthetic/events.jsonl", source_identity="synthetic-id")

    def test_ack_transition_rejects_tampered_batch_identity_metadata(self):
        raw = b'{"event":"A"}\n'
        payload = build_batch_payload(account=ACCOUNT, source_identity="synthetic-id",
            framing_mode="JSONL", records=parse_jsonl_chunk(raw, start_offset=0).records)
        ack = {"ok": True, "sourceStatus": "OK", "sourceReceived": 1,
               "sourceAccepted": 1, "sourceQuarantined": 0,
               "inserted": 1, "duplicates": 0, "conflicts": 0}
        tampered = {**payload, "relay": {**payload["relay"], "endOffset": len(raw) + 1}}
        with self.assertRaisesRegex(RelaySafetyError, "inflight_batch_id_mismatch"):
            checkpoint_after_complete_ack(current_checkpoint=None, batch_payload=tampered,
                http_status=200, response=ack, consumed_prefix=raw,
                source_path="synthetic/events.jsonl", source_identity="synthetic-id")
        wrong_source = {**payload, "relay": {**payload["relay"], "sourceIdentity": "other-file"}}
        with self.assertRaisesRegex(RelaySafetyError, "inflight_batch_source_or_framing_mismatch"):
            checkpoint_after_complete_ack(current_checkpoint=None, batch_payload=wrong_source,
                http_status=200, response=ack, consumed_prefix=raw,
                source_path="synthetic/events.jsonl", source_identity="synthetic-id")

if __name__ == "__main__":
    unittest.main()
