#!/usr/bin/env python3
"""Tests for runner_batch_sender.py — dry-run and validate modes only."""
from __future__ import annotations
import json, sys, tempfile, unittest
from pathlib import Path

_REPO = Path(__file__).resolve().parent.parent.parent
sys.path.insert(0, str(_REPO / "scripts" / "operations"))
sys.path.insert(0, str(_REPO / "scripts" / "reporting"))
from runner_batch_sender import build_first_batch, write_batch_file

class TestRunnerBatchSender(unittest.TestCase):
    def setUp(self):
        self.fixture = _REPO / "tests" / "fixtures" / "signals" / "multi-order-cases" / "baseline-single-order.jsonl"
        self.tmp = Path(tempfile.mkdtemp(prefix="nexora-sender-test-"))

    def test_dry_run_builds_batch(self):
        r = build_first_batch(str(self.fixture))
        self.assertEqual(r["status"], "READY")
        self.assertEqual(r["recordCount"], 2)
        self.assertEqual(len(r["batchId"]), 64)
        self.assertEqual(len(r["payloadSha256"]), 64)
        self.assertIn("relay", r["envelope"])
        self.assertIn("sourceRecords", r["envelope"])

    def test_dry_run_writes_file(self):
        r = build_first_batch(str(self.fixture))
        path = write_batch_file(r, str(self.tmp))
        self.assertTrue(Path(path).exists())
        parsed = json.loads(Path(path).read_bytes())
        self.assertEqual(parsed["relay"]["batchId"], r["batchId"])

    def test_empty_source(self):
        empty = self.tmp / "empty.jsonl"
        empty.write_bytes(b"")
        self.assertEqual(build_first_batch(str(empty))["status"], "NO_COMPLETE_RECORDS")

if __name__ == "__main__":
    unittest.main()
