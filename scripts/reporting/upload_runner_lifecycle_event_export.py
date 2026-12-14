#!/usr/bin/env python3
"""Upload a previously extracted Runner lifecycle event export to NEXORA Admin.

This tool does not read MT5, modify the source log, retry requests, or publish
Telegram messages. It sends only a separately-created JSON export.
"""

from __future__ import annotations

import argparse
from http.client import HTTPResponse
import json
import os
from pathlib import Path
import re
from typing import Any
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit, urlunsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

ENDPOINT_PATH = "/admin/api/reporting/runner-events/ingest"
FINGERPRINT_RE = re.compile(r"^sha256:[a-f0-9]{64}$")
GOLD_SYMBOL_RE = re.compile(r"^XAUUSD(?:$|[._-][A-Za-z0-9][A-Za-z0-9._-]*)$", re.IGNORECASE)
SUPPORTED_EVENTS = {
    "PENDING_ORDER_LIFECYCLE", "PENDING_ORDER_EXPIRED",
    "MT5_DEAL_HISTORY_QUERY_FAILED", "POSITION_LIFECYCLE",
    "TELEGRAM_DEAL_LIFECYCLE", "TRAIL_UPDATE", "TRAIL_DEFERRED",
}
MAX_EXPORT_BYTES = 64 * 1024 * 1024
MAX_EVENTS_PER_REQUEST = 500
MAX_BATCH_BODY_BYTES = 1_500_000
MAX_RESPONSE_BYTES = 64 * 1024


class NoRedirectHandler(HTTPRedirectHandler):
    def redirect_request(self, req: Request, fp: HTTPResponse, code: int, msg: str, headers: Any, newurl: str):
        return None


def _required_env(name: str) -> str:
    value = os.environ.get(name, "")
    if not value or value.strip() != value:
        raise ValueError("required_environment_variable_missing:" + name)
    return value


def _endpoint(worker_url: str) -> tuple[str, str]:
    parsed = urlsplit(worker_url)
    if parsed.scheme != "https" or not parsed.hostname or parsed.username or parsed.password:
        raise ValueError("worker_url_must_be_https_without_credentials")
    if parsed.query or parsed.fragment or parsed.path not in ("", "/"):
        raise ValueError("worker_url_must_be_origin_only")
    origin = urlunsplit(("https", parsed.netloc, "", "", ""))
    return origin, origin + ENDPOINT_PATH


def _load_export(path: Path) -> dict[str, Any]:
    size = path.stat().st_size
    if size <= 0 or size > MAX_EXPORT_BYTES:
        raise ValueError("export_file_size_invalid")
    with path.open("r", encoding="utf-8-sig") as stream:
        envelope = json.load(stream)
    if not isinstance(envelope, dict) or envelope.get("schemaVersion") != 1:
        raise ValueError("unsupported_runner_event_export")
    account = envelope.get("account")
    if not isinstance(account, dict):
        raise ValueError("export_account_metadata_missing")
    server = account.get("serverNamespace")
    fingerprint = account.get("accountFingerprint")
    if not isinstance(server, str) or not server or server.strip() != server or len(server) > 160:
        raise ValueError("invalid_server_namespace")
    if not isinstance(fingerprint, str) or not FINGERPRINT_RE.fullmatch(fingerprint):
        raise ValueError("invalid_account_fingerprint")
    events = envelope.get("events")
    if not isinstance(events, list) or not events or not all(isinstance(item, dict) for item in events):
        raise ValueError("runner_event_array_required")
    source = envelope.get("source")
    if not isinstance(source, dict) or not isinstance(source.get("sha256"), str) or not re.fullmatch(r"[a-f0-9]{64}", source["sha256"]):
        raise ValueError("source_file_hash_missing")
    if envelope.get("eventCount") != len(events):
        raise ValueError("source_event_count_mismatch")
    quarantine = envelope.get("sourceQuarantined", [])
    if not isinstance(quarantine, list) or len(quarantine) > 101 or not all(isinstance(item, dict) for item in quarantine):
        raise ValueError("invalid_source_quarantine_evidence")
    if not isinstance(envelope.get("sourceQuarantineCount", 0), int) or envelope.get("sourceQuarantineCount", 0) < len(quarantine):
        raise ValueError("source_quarantine_count_mismatch")
    if envelope.get("status") != "OK" or envelope.get("complete") is not True:
        raise ValueError("partial_source_export_requires_manual_review")
    if envelope.get("sourceQuarantineCount", 0) != 0 or quarantine:
        raise ValueError("source_export_contains_quarantined_records_require_manual_review")
    for event in events:
        if event.get("event") not in SUPPORTED_EVENTS:
            raise ValueError("unsupported_runner_event_requires_manual_review")
        if not isinstance(event.get("symbol"), str) or not GOLD_SYMBOL_RE.fullmatch(event["symbol"]):
            raise ValueError("non_gold_runner_event_requires_manual_review")
    return envelope


def _batches(envelope: dict[str, Any]):
    events = envelope["events"]
    account = envelope["account"]
    quarantine = envelope.get("sourceQuarantined", [])

    def make_batch(chunk: list[dict[str, Any]], first: bool) -> dict[str, Any]:
        return {
            "account": account,
            "events": chunk,
            "sourceQuarantined": quarantine if first else [],
        }

    chunk: list[dict[str, Any]] = []
    first = True
    for event in events:
        candidate = chunk + [event]
        candidate_body = json.dumps(make_batch(candidate, first), ensure_ascii=False,
                                    separators=(",", ":"), allow_nan=False).encode("utf-8")
        if len(candidate) > MAX_EVENTS_PER_REQUEST or len(candidate_body) > MAX_BATCH_BODY_BYTES:
            if not chunk:
                raise ValueError("single_runner_event_exceeds_request_limit")
            yield make_batch(chunk, first)
            first = False
            chunk = [event]
            single_body = json.dumps(make_batch(chunk, first), ensure_ascii=False,
                                     separators=(",", ":"), allow_nan=False).encode("utf-8")
            if len(single_body) > MAX_BATCH_BODY_BYTES:
                raise ValueError("single_runner_event_exceeds_request_limit")
        else:
            chunk = candidate
    if chunk:
        yield make_batch(chunk, first)


def _decode_response(raw: bytes) -> dict[str, Any]:
    if len(raw) > MAX_RESPONSE_BYTES:
        raise ValueError("server_response_exceeds_limit")
    try:
        value = json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError):
        raise ValueError("server_returned_non_json_response") from None
    if not isinstance(value, dict):
        raise ValueError("server_response_root_invalid")
    return value


def _post(opener: Any, url: str, origin: str, payload: dict[str, Any],
          access_client_id: str, access_client_secret: str, session_cookie: str,
          csrf_token: str, timeout: float) -> tuple[int, dict[str, Any]]:
    body = json.dumps(payload, ensure_ascii=False, separators=(",", ":"), allow_nan=False).encode("utf-8")
    request = Request(url, data=body, method="POST", headers={
        "Accept": "application/json",
        "Content-Type": "application/json; charset=utf-8",
        "Origin": origin,
        "Cookie": "__Host-nexora-session=" + session_cookie,
        "X-CSRF-Token": csrf_token,
        "CF-Access-Client-Id": access_client_id,
        "CF-Access-Client-Secret": access_client_secret,
        "User-Agent": "NEXORA-Runner-Event-Uploader/1.0",
    })
    try:
        with opener.open(request, timeout=timeout) as response:
            status = response.status
            raw = response.read(MAX_RESPONSE_BYTES + 1)
    except HTTPError as error:
        status = error.code
        raw = error.read(MAX_RESPONSE_BYTES + 1)
    except (URLError, TimeoutError, OSError):
        raise RuntimeError("transport_failed_no_automatic_retry") from None
    try:
        return status, _decode_response(raw)
    except ValueError:
        return status, {"error": "non_json_server_response"}


def upload_export(args: argparse.Namespace) -> dict[str, Any]:
    envelope = _load_export(Path(args.input))
    origin, endpoint = _endpoint(args.worker_url)
    client_id = _required_env("NEXORA_REPORTING_ACCESS_CLIENT_ID")
    client_secret = _required_env("NEXORA_REPORTING_ACCESS_CLIENT_SECRET")
    session = _required_env("NEXORA_REPORTING_SESSION_COOKIE")
    csrf = _required_env("NEXORA_REPORTING_CSRF_TOKEN")
    if len(client_id) > 512 or len(client_secret) > 4096 or len(session) > 256 or len(csrf) > 512:
        raise ValueError("authentication_material_exceeds_limit")
    if any(ch in session for ch in ";\r\n") or any(ch in csrf for ch in "\r\n"):
        raise ValueError("invalid_authentication_material")

    summary = {
        "status": "PARTIAL",
        "sourceSha256": envelope["source"]["sha256"],
        "sourceEvents": len(envelope["events"]),
        "sourceQuarantineCount": envelope.get("sourceQuarantineCount", 0),
        "batches": 0,
        "inserted": 0,
        "duplicates": 0,
        "conflicts": 0,
        "quarantined": 0,
        "httpStatuses": [],
    }
    opener = build_opener(NoRedirectHandler())
    for index, batch in enumerate(_batches(envelope), start=1):
        try:
            status, response = _post(opener, endpoint, origin, batch, client_id,
                                     client_secret, session, csrf, args.timeout)
        except RuntimeError:
            summary.update({"status": "FAILED", "failedBatch": index,
                            "serverError": "transport_failed_no_automatic_retry"})
            return summary

        summary["batches"] += 1
        summary["httpStatuses"].append(status)
        if status not in (200, 207):
            summary.update({"status": "FAILED", "failedBatch": index, "httpStatus": status,
                            "serverError": response.get("error", "unexpected_http_response")})
            return summary
        if response.get("sourceStatus") not in ("OK", "PARTIAL", "QUARANTINED"):
            summary.update({"status": "FAILED", "failedBatch": index, "httpStatus": status,
                            "serverError": "unexpected_source_status"})
            return summary
        expected_received = len(batch["events"])
        received = response.get("sourceReceived")
        accepted = response.get("sourceAccepted")
        quarantined = response.get("sourceQuarantined")
        if received != expected_received or not isinstance(accepted, int) or isinstance(accepted, bool) or accepted < 0 or accepted > received:
            summary.update({"status": "FAILED", "failedBatch": index, "httpStatus": status,
                            "serverError": "invalid_source_event_counts"})
            return summary
        if not isinstance(quarantined, int) or isinstance(quarantined, bool) or quarantined < 0:
            summary.update({"status": "FAILED", "failedBatch": index, "httpStatus": status,
                            "serverError": "invalid_quarantine_count"})
            return summary
        for field in ("inserted", "duplicates", "conflicts"):
            value = response.get(field)
            if not isinstance(value, int) or isinstance(value, bool) or value < 0:
                summary.update({"status": "FAILED", "failedBatch": index, "httpStatus": status,
                                "serverError": "invalid_server_count:" + field})
                return summary
            summary[field] += value
        summary["quarantined"] += quarantined
        if status == 207 or response.get("ok") is not True:
            summary["status"] = "PARTIAL"

    if summary["sourceQuarantineCount"] or summary["quarantined"] or summary["conflicts"]:
        summary["status"] = "PARTIAL"
    elif summary["status"] != "FAILED":
        summary["status"] = "ACCEPTED"
    return summary


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="Upload an existing Runner event JSON export to NEXORA Admin")
    parser.add_argument("--input", required=True, help="JSON export created by extract_runner_lifecycle_events.py")
    parser.add_argument("--worker-url", required=True, help="HTTPS Worker origin only")
    parser.add_argument("--timeout", type=float, default=20.0)
    return parser


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    if args.timeout <= 0 or args.timeout > 120:
        print(json.dumps({"status": "FAILED", "error": "invalid_timeout"}, separators=(",", ":")))
        return 2
    try:
        result = upload_export(args)
    except (OSError, ValueError, RuntimeError) as exc:
        reason = str(exc) if isinstance(exc, (ValueError, RuntimeError)) else "input_file_unavailable"
        print(json.dumps({"status": "FAILED", "error": reason}, separators=(",", ":")))
        return 2
    print(json.dumps(result, ensure_ascii=False, separators=(",", ":")))
    return 0 if result["status"] == "ACCEPTED" else (3 if result["status"] == "PARTIAL" else 2)


if __name__ == "__main__":
    raise SystemExit(main())
