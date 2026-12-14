import importlib.util
import json
import os
from pathlib import Path
import tempfile
import unittest
from argparse import Namespace
from unittest.mock import patch

MODULE_PATH = Path(__file__).resolve().parents[2] / "scripts" / "reporting" / "upload_mt5_history_export.py"
SPEC = importlib.util.spec_from_file_location("nexora_mt5_history_uploader", MODULE_PATH)
MODULE = importlib.util.module_from_spec(SPEC)
assert SPEC.loader is not None
SPEC.loader.exec_module(MODULE)


def export(rows=None, complete=False):
    rows = [] if rows is None else rows
    return {
        "status": "OK_WITH_ROWS" if rows else "OK_EMPTY",
        "complete": complete,
        "completeness": "UNVERIFIED_SOURCE_QUERY_LIMITS" if not complete else "VERIFIED",
        "query": {"from_epoch_utc": 100, "to_epoch_utc": 200},
        "capturedAt": "2026-12-07T12:00:00.000Z",
        "account": {
            "serverNamespace": "OtetGroup-MT5",
            "accountFingerprint": "sha256:" + "a" * 64,
            "currency": "USD",
        },
        "symbol": {"name": "XAUUSD.ecn"},
        "rows": rows,
        "quarantinedRows": [],
    }


class UploaderTests(unittest.TestCase):
    def test_endpoint_requires_https_origin_and_fixes_route_path(self):
        origin, endpoint = MODULE._endpoint("https://reports.example.workers.dev/")
        self.assertEqual(origin, "https://reports.example.workers.dev")
        self.assertEqual(endpoint, origin + MODULE.ENDPOINT_PATH)
        for invalid in (
            "http://reports.example.workers.dev",
            "https://user:pass@reports.example.workers.dev",
            "https://reports.example.workers.dev/custom",
            "https://reports.example.workers.dev/?token=x",
        ):
            with self.subTest(invalid=invalid):
                with self.assertRaises(ValueError):
                    MODULE._endpoint(invalid)

    def test_batches_are_bounded_and_keep_exact_rows(self):
        source = export([{"ticket": i} for i in range(501)])
        batches = list(MODULE._batches(source))
        self.assertEqual([len(item["rows"]) for item in batches], [250, 250, 1])
        self.assertEqual([row["ticket"] for batch in batches for row in batch["rows"]], list(range(501)))
        self.assertTrue(all(batch["complete"] is False for batch in batches))

    def test_empty_history_produces_one_empty_batch(self):
        batches = list(MODULE._batches(export()))
        self.assertEqual(len(batches), 1)
        self.assertEqual(batches[0]["rows"], [])
        self.assertEqual(batches[0]["sourceRowCount"], 0)

    def test_batches_split_by_body_bytes_and_reject_single_oversized_deal(self):
        source = export([{"ticket": 1, "payload": "a" * 800_000}, {"ticket": 2, "payload": "b" * 800_000}])
        batches = list(MODULE._batches(source))
        self.assertEqual([len(batch["rows"]) for batch in batches], [1, 1])
        with self.assertRaisesRegex(ValueError, "single_deal_exceeds_request_body_limit"):
            list(MODULE._batches(export([{"ticket": 3, "payload": "x" * 1_600_000}])))

    def test_collector_source_errors_and_quarantined_rows_are_not_uploaded(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "export.json"
            failed = export()
            failed["status"] = "SOURCE_ERROR"
            path.write_text(json.dumps(failed), encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "only_successful_collector_exports"):
                MODULE._load_export(path)
            quarantined = export([{"ticket": 1}])
            quarantined["quarantinedRows"] = [{"reason": "bad"}]
            path.write_text(json.dumps(quarantined), encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "quarantined_rows_require_manual_review"):
                MODULE._load_export(path)

    def test_non_gold_export_is_rejected(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "export.json"
            source = export([{"ticket": 1}])
            source["symbol"]["name"] = "EURUSD"
            path.write_text(json.dumps(source), encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "exact_xauusd_symbol"):
                MODULE._load_export(path)

    def test_upload_sends_cloudflare_service_token_and_csrf_then_reports_partial(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "export.json"
            path.write_text(json.dumps(export([{"ticket": i} for i in range(251)])), encoding="utf-8")
            calls = []

            def fake_post(opener, endpoint, origin, payload, client_id, client_secret, session, csrf, timeout):
                calls.append((len(payload["rows"]), endpoint, client_id, client_secret, session, csrf, timeout))
                return 207, {
                    "ok": False,
                    "sourceStatus": "OK_WITH_ROWS",
                    "inserted": len(payload["rows"]),
                    "duplicates": 0,
                    "conflicts": 0,
                    "quarantined": 0,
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

            self.assertEqual([item[0] for item in calls], [250, 1])
            self.assertEqual(calls[0][1], "https://reports.example.workers.dev" + MODULE.ENDPOINT_PATH)
            self.assertEqual(calls[0][2:6], ("client-id", "client-secret", "session-value", "csrf-value"))
            self.assertEqual(calls[0][6], 17.0)
            self.assertEqual(result["status"], "PARTIAL")
            self.assertEqual(result["batches"], 2)
            self.assertEqual(result["inserted"], 251)
            self.assertEqual(result["complete"], False)

    def test_upload_stops_on_first_http_failure_without_retry(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "export.json"
            path.write_text(json.dumps(export([{"ticket": 1}])), encoding="utf-8")
            env = {
                "NEXORA_REPORTING_ACCESS_CLIENT_ID": "client-id",
                "NEXORA_REPORTING_ACCESS_CLIENT_SECRET": "client-secret",
                "NEXORA_REPORTING_SESSION_COOKIE": "session-value",
                "NEXORA_REPORTING_CSRF_TOKEN": "csrf-value",
            }
            with patch.dict(os.environ, env, clear=True), patch.object(
                MODULE, "_post", return_value=(503, {"error": "temporarily_unavailable"}),
            ) as post:
                result = MODULE.upload_export(Namespace(
                    input=str(path), worker_url="https://reports.example.workers.dev", timeout=10.0,
                ))
            self.assertEqual(post.call_count, 1)
            self.assertEqual(result["status"], "FAILED")
            self.assertEqual(result["failedBatch"], 1)
            self.assertEqual(result["httpStatus"], 503)

    def test_missing_authentication_material_fails_closed(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "export.json"
            path.write_text(json.dumps(export()), encoding="utf-8")
            with patch.dict(os.environ, {}, clear=True):
                with self.assertRaisesRegex(ValueError, "NEXORA_REPORTING_ACCESS_CLIENT_ID"):
                    MODULE.upload_export(Namespace(
                        input=str(path), worker_url="https://reports.example.workers.dev", timeout=10.0,
                    ))


if __name__ == "__main__":
    unittest.main()
