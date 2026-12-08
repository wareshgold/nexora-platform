import importlib.util
import json
from pathlib import Path
import tempfile
import unittest
from argparse import Namespace

MODULE_PATH = Path(__file__).resolve().parents[2] / "scripts" / "reporting" / "extract_runner_lifecycle_events.py"
SPEC = importlib.util.spec_from_file_location("nexora_runner_event_extractor", MODULE_PATH)
MODULE = importlib.util.module_from_spec(SPEC)
assert SPEC.loader is not None
SPEC.loader.exec_module(MODULE)

FINGERPRINT = "sha256:" + "a" * 64


class RunnerEventExtractorTests(unittest.TestCase):
    def test_extracts_concatenated_pretty_printed_event_objects(self):
        source = """
2026-12-07 11:19:11 INFO
{
  "ts_utc": "2026-12-07T11:19:11.534676+00:00",
  "event": "PENDING_ORDER_LIFECYCLE",
  "symbol": "XAUUSD.ecn",
  "order": 67511907,
  "state": "PLACED",
  "price_open": 3770.97,
  "sl": 3767.55,
  "tp": 3784.65,
  "canonical": false
}
2026-12-07 11:27:14 INFO
{
  "ts_utc": "2026-12-07T11:27:14.929883+00:00",
  "event": "TRAIL_UPDATE",
  "symbol": "XAUUSD.ecn",
  "position": 67511907,
  "new_sl": 3772.16,
  "success": true,
  "retcode": 10009,
  "canonical": false
}
"""
        events, quarantined, total = MODULE.extract_events(source)
        self.assertEqual(len(events), 2)
        self.assertEqual(events[0]["order"], 67511907)
        self.assertEqual(events[1]["new_sl"], 3772.16)
        self.assertEqual(quarantined, [])
        self.assertEqual(total, 0)

    def test_extracts_compact_jsonl_and_ignores_non_event_json(self):
        source = (
            '{"level":"INFO","message":"heartbeat"}\n'
            + json.dumps({"event": "POSITION_LIFECYCLE", "symbol": "XAUUSD.ecn", "position": 123})
            + "\n"
            + json.dumps({"meta": {"ok": True}, "message": "no event"})
        )
        events, quarantined, total = MODULE.extract_events(source)
        self.assertEqual(len(events), 1)
        self.assertEqual(events[0]["event"], "POSITION_LIFECYCLE")
        self.assertEqual(quarantined, [])
        self.assertEqual(total, 0)

    def test_malformed_or_truncated_event_is_quarantined_not_silently_dropped(self):
        source = '{"event":"TRAIL_UPDATE","symbol":"XAUUSD.ecn","position":123'
        events, quarantined, total = MODULE.extract_events(source)
        self.assertEqual(events, [])
        self.assertEqual(total, 1)
        self.assertEqual(quarantined[0]["reason"], "MALFORMED_OR_TRUNCATED_EVENT_JSON")

    def test_multiple_events_and_malformed_tail_are_separated(self):
        source = (
            json.dumps({"event": "TRAIL_UPDATE", "symbol": "XAUUSD.ecn", "position": 123})
            + "\n"
            + '{"event":"POSITION_LIFECYCLE","symbol":"XAUUSD.ecn"'
        )
        events, quarantined, total = MODULE.extract_events(source)
        self.assertEqual(len(events), 1)
        self.assertEqual(total, 1)
        self.assertEqual(quarantined[0]["eventType"], "POSITION_LIFECYCLE")

    def test_export_contains_account_namespace_and_source_hash_without_login(self):
        with tempfile.TemporaryDirectory() as directory:
            source = Path(directory) / "runner.log"
            output = Path(directory) / "runner-events.json"
            source.write_text(json.dumps({"event": "TRAIL_UPDATE", "symbol": "XAUUSD.ecn", "position": 123}), encoding="utf-8")
            code = MODULE.main([
                "--input", str(source), "--output", str(output),
                "--server-namespace", "OtetGroup-MT5",
                "--account-fingerprint", FINGERPRINT,
            ])
            self.assertEqual(code, 0)
            envelope = json.loads(output.read_text(encoding="utf-8"))
            self.assertEqual(envelope["account"]["serverNamespace"], "OtetGroup-MT5")
            self.assertEqual(envelope["account"]["accountFingerprint"], FINGERPRINT)
            self.assertEqual(len(envelope["source"]["sha256"]), 64)
            self.assertNotIn("login", json.dumps(envelope).lower())
            self.assertEqual(envelope["events"][0]["position"], 123)

    def test_input_and_output_must_be_distinct(self):
        with tempfile.TemporaryDirectory() as directory:
            source = Path(directory) / "same.log"
            source.write_text("{}", encoding="utf-8")
            code = MODULE.main([
                "--input", str(source), "--output", str(source),
                "--server-namespace", "OtetGroup-MT5",
                "--account-fingerprint", FINGERPRINT,
            ])
            self.assertEqual(code, 2)


    def test_unsupported_and_non_gold_records_are_preserved_in_local_quarantine(self):
        source = "\\n".join([
            json.dumps({"event": "UNSUPPORTED_EVENT", "symbol": "XAUUSD.ecn", "payload": 1}),
            json.dumps({"event": "TRAIL_UPDATE", "symbol": "EURUSD", "position": 123}),
        ])
        events, quarantined, total = MODULE.extract_events(source)
        self.assertEqual(events, [])
        self.assertEqual(total, 2)
        self.assertEqual({item["reason"] for item in quarantined},
                         {"UNSUPPORTED_EVENT_TYPE", "EXACT_XAUUSD_SYMBOL_REQUIRED"})
        self.assertTrue(all("rawEvent" in item for item in quarantined))


    def test_existing_export_is_never_overwritten(self):
        with tempfile.TemporaryDirectory() as directory:
            source = Path(directory) / "runner.log"
            output = Path(directory) / "runner-events.json"
            source.write_text(json.dumps({"event": "TRAIL_UPDATE", "symbol": "XAUUSD.ecn"}), encoding="utf-8")
            output.write_text("KEEP-ME", encoding="utf-8")
            code = MODULE.main([
                "--input", str(source), "--output", str(output),
                "--server-namespace", "OtetGroup-MT5",
                "--account-fingerprint", FINGERPRINT,
            ])
            self.assertEqual(code, 2)
            self.assertEqual(output.read_text(encoding="utf-8"), "KEEP-ME")


if __name__ == "__main__":
    unittest.main()
