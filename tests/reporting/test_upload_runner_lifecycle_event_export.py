import importlib.util
import json
import os
from pathlib import Path
import tempfile
import unittest
from argparse import Namespace
from unittest.mock import patch

MODULE_PATH = Path(__file__).resolve().parents[2] / "scripts" / "reporting" / "upload_runner_lifecycle_event_export.py"
SPEC = importlib.util.spec_from_file_location("nexora_runner_event_uploader", MODULE_PATH)
MODULE = importlib.util.module_from_spec(SPEC)
assert SPEC.loader is not None
SPEC.loader.exec_module(MODULE)

ACCOUNT = {"serverNamespace": "OtetGroup-MT5", "accountFingerprint": "sha256:" + "a" * 64}
EVENT = {"event": "TRAIL_UPDATE", "symbol": "XAUUSD.ecn", "position": 123, "canonical": False}


def export(events=None, quarantine=None):
    events = [EVENT] if events is None else events
    return {
        "schemaVersion": 1,
        "status": "OK" if not quarantine else "PARTIAL",
        "complete": not bool(quarantine),
        "account": ACCOUNT,
        "source": {"sha256": "b" * 64, "fileName": "runner.log"},
        "eventCount": len(events),
        "sourceQuarantineCount": len(quarantine or []),
        "sourceQuarantined": quarantine or [],
        "events": events,
    }


class RunnerEventUploaderTests(unittest.TestCase):
    def test_endpoint_is_https_origin_only_and_uses_runner_route(self):
        origin, endpoint = MODULE._endpoint("https://reports.example.workers.dev/")
        self.assertEqual(origin, "https://reports.example.workers.dev")
        self.assertEqual(endpoint, origin + MODULE.ENDPOINT_PATH)
        self.assertTrue(endpoint.endswith("/admin/api/reporting/runner-events/ingest"))
        for invalid in (
            "http://reports.example.workers.dev",
            "https://user:pass@reports.example.workers.dev",
            "https://reports.example.workers.dev/path",
            "https://reports.example.workers.dev/?token=x",
        ):
            with self.subTest(invalid=invalid):
                with self.assertRaises(ValueError):
                    MODULE._endpoint(invalid)

    def test_batches_are_bounded_and_keep_source_quarantine_only_once(self):
        quarantine = [{"reason": "MALFORMED_OR_TRUNCATED_EVENT_JSON"}]
        source = export([{"event": "TRAIL_UPDATE", "symbol": "XAUUSD.ecn", "position": i} for i in range(1001)], quarantine)
        batches = list(MODULE._batches(source))
        self.assertEqual([len(batch["events"]) for batch in batches], [500, 500, 1])
        self.assertEqual(batches[0]["sourceQuarantined"], quarantine)
        self.assertEqual(batches[1]["sourceQuarantined"], [])
        self.assertEqual(sum(len(batch["events"]) for batch in batches), 1001)

    def test_batch_byte_limit_is_enforced(self):
        source = export([{"event": "TRAIL_UPDATE", "symbol": "XAUUSD.ecn", "position": 1, "payload": "x" * 1_600_000}])
        with self.assertRaisesRegex(ValueError, "single_runner_event_exceeds_request_limit"):
            list(MODULE._batches(source))

    def test_export_validation_rejects_missing_identity_or_count_mismatch(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "export.json"
            bad = export()
            bad["account"] = {"serverNamespace": "OtetGroup-MT5"}
            path.write_text(json.dumps(bad), encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "invalid_account_fingerprint"):
                MODULE._load_export(path)
            bad = export()
            bad["eventCount"] = 2
            path.write_text(json.dumps(bad), encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "source_event_count_mismatch"):
                MODULE._load_export(path)

    def test_upload_sends_admin_headers_and_reports_partial_without_retry(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "export.json"
            path.write_text(json.dumps(export([{"event": "TRAIL_UPDATE", "symbol": "XAUUSD.ecn", "position": i} for i in range(501)])), encoding="utf-8")
            calls = []

            def fake_post(opener, endpoint, origin, payload, client_id, client_secret, session, csrf, timeout):
                calls.append((len(payload["events"]), endpoint, client_id, client_secret, session, csrf, timeout))
                partial = len(payload["events"]) == 500
                return (207 if partial else 200), {
                    "ok": not partial, "sourceStatus": "OK",
                    "sourceReceived": len(payload["events"]),
                    "sourceAccepted": len(payload["events"]),
                    "sourceQuarantined": 0,
                    "inserted": len(payload["events"]),
                    "duplicates": 0, "conflicts": 1 if partial else 0,
                }

            env = {
                "NEXORA_REPORTING_ACCESS_CLIENT_ID": "client-id",
                "NEXORA_REPORTING_ACCESS_CLIENT_SECRET": "client-secret",
                "NEXORA_REPORTING_SESSION_COOKIE": "session-value",
                "NEXORA_REPORTING_CSRF_TOKEN": "csrf-value",
            }
            with patch.dict(os.environ, env, clear=True), patch.object(MODULE, "_post", side_effect=fake_post):
                result = MODULE.upload_export(Namespace(
                    input=str(path), worker_url="https://reports.example.workers.dev", timeout=17.0,
                ))
            self.assertEqual([item[0] for item in calls], [500, 1])
            self.assertEqual(calls[0][1], "https://reports.example.workers.dev" + MODULE.ENDPOINT_PATH)
            self.assertEqual(calls[0][2:6], ("client-id", "client-secret", "session-value", "csrf-value"))
            self.assertEqual(calls[0][6], 17.0)
            self.assertEqual(result["status"], "PARTIAL")
            self.assertEqual(result["batches"], 2)
            self.assertEqual(result["conflicts"], 1)

    def test_transport_failure_stops_without_retry(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "export.json"
            path.write_text(json.dumps(export()), encoding="utf-8")
            env = {
                "NEXORA_REPORTING_ACCESS_CLIENT_ID": "client-id",
                "NEXORA_REPORTING_ACCESS_CLIENT_SECRET": "client-secret",
                "NEXORA_REPORTING_SESSION_COOKIE": "session-value",
                "NEXORA_REPORTING_CSRF_TOKEN": "csrf-value",
            }
            with patch.dict(os.environ, env, clear=True), patch.object(
                MODULE, "_post", side_effect=RuntimeError("transport_failed_no_automatic_retry"),
            ) as post:
                result = MODULE.upload_export(Namespace(
                    input=str(path), worker_url="https://reports.example.workers.dev", timeout=10.0,
                ))
            self.assertEqual(post.call_count, 1)
            self.assertEqual(result["status"], "FAILED")
            self.assertEqual(result["serverError"], "transport_failed_no_automatic_retry")

    def test_missing_authentication_fails_closed(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "export.json"
            path.write_text(json.dumps(export()), encoding="utf-8")
            with patch.dict(os.environ, {}, clear=True):
                with self.assertRaisesRegex(ValueError, "NEXORA_REPORTING_ACCESS_CLIENT_ID"):
                    MODULE.upload_export(Namespace(
                        input=str(path), worker_url="https://reports.example.workers.dev", timeout=10.0,
                    ))


    def test_partial_local_extraction_is_blocked_before_network_upload(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "export.json"
            path.write_text(json.dumps(export(quarantine=[{"reason": "MALFORMED_OR_TRUNCATED_EVENT_JSON"}])), encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "partial_source_export|source_export_contains_quarantined_records"):
                MODULE._load_export(path)

    def test_unsupported_or_non_gold_events_are_blocked_before_upload(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "export.json"
            source = export([{"event": "UNKNOWN_EVENT", "symbol": "XAUUSD.ecn"}])
            path.write_text(json.dumps(source), encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "unsupported_runner_event"):
                MODULE._load_export(path)
            source = export([{"event": "TRAIL_UPDATE", "symbol": "EURUSD"}])
            path.write_text(json.dumps(source), encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "non_gold_runner_event"):
                MODULE._load_export(path)


    def test_partial_status_is_rejected_even_without_quarantine_items(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "export.json"
            source = export()
            source["status"] = "PARTIAL"
            source["complete"] = False
            path.write_text(json.dumps(source), encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "partial_source_export"):
                MODULE._load_export(path)


if __name__ == "__main__":
    unittest.main()
