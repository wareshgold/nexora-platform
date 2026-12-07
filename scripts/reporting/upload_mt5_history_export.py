#!/usr/bin/env python3
"""Upload a previously captured NEXORA MT5 history JSON export.

This script never connects to MetaTrader5. It sends only the supplied export
to the explicitly configured HTTPS NEXORA Admin endpoint. It performs no
automatic retries: interrupted uploads can be safely re-run because the D1
evidence repository is designed for immutable duplicate detection.
"""

from __future__ import annotations

import argparse
from http.client import HTTPResponse
import json
import os
from pathlib import Path
import re
import sys
from typing import Any
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit, urlunsplit
from urllib.request import (
    HTTPRedirectHandler,
    Request,
    build_opener,
)

ENDPOINT_PATH = "/admin/api/reporting/mt5-history/ingest"
GOLD_SYMBOL_RE = re.compile(r"^XAUUSD(?:$|[._-][A-Za-z0-9][A-Za-z0-9._-]*)$", re.IGNORECASE)
MAX_DEALS_PER_REQUEST = 250
MAX_BATCH_BODY_BYTES = 1_500_000
MAX_EXPORT_BYTES = 64 * 1024 * 1024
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
    if not isinstance(envelope, dict):
        raise ValueError("export_root_must_be_object")
    if envelope.get("status") not in ("OK_EMPTY", "OK_WITH_ROWS"):
        raise ValueError("only_successful_collector_exports_can_be_uploaded")
    rows = envelope.get("rows")
    if not isinstance(rows, list):
        raise ValueError("export_rows_must_be_array")
    if envelope.get("quarantinedRows") not in (None, []):
        raise ValueError("collector_quarantined_rows_require_manual_review")
    if not isinstance(envelope.get("account"), dict) or not isinstance(envelope.get("symbol"), dict):
        raise ValueError("export_identity_metadata_missing")
    symbol_name = envelope["symbol"].get("name")
    if not isinstance(symbol_name, str) or not GOLD_SYMBOL_RE.fullmatch(symbol_name):
        raise ValueError("export_must_contain_exact_xauusd_symbol")
    if not isinstance(envelope.get("query"), dict):
        raise ValueError("export_query_metadata_missing")
    if not isinstance(envelope.get("capturedAt"), str):
        raise ValueError("export_capture_timestamp_missing")
    if not isinstance(envelope.get("complete"), bool):
        raise ValueError("export_completeness_flag_missing")
    if envelope.get("status") == "OK_EMPTY" and rows:
        raise ValueError("empty_export_contains_rows")
    if envelope.get("status") == "OK_WITH_ROWS" and not rows:
        raise ValueError("nonempty_export_has_no_rows")
    return envelope


def _batches(envelope: dict[str, Any]):
    rows = envelope["rows"]

    def make_batch(chunk: list[Any]) -> dict[str, Any]:
        return {
            **envelope,
            "sourceRowCount": len(chunk),
            "rows": chunk,
            "quarantinedRows": [],
        }

    if not rows:
        batch = make_batch([])
        size = len(json.dumps(batch, ensure_ascii=False, separators=(",", ":"), allow_nan=False).encode("utf-8"))
        if size > MAX_BATCH_BODY_BYTES:
            raise ValueError("single_empty_batch_exceeds_request_limit")
        yield batch
        return

    chunk: list[Any] = []
    for row in rows:
        candidate = chunk + [row]
        candidate_batch = make_batch(candidate)
        candidate_size = len(json.dumps(candidate_batch, ensure_ascii=False, separators=(",", ":"), allow_nan=False).encode("utf-8"))
        if len(candidate) > MAX_DEALS_PER_REQUEST or candidate_size > MAX_BATCH_BODY_BYTES:
            if not chunk:
                raise ValueError("single_deal_exceeds_request_body_limit")
            yield make_batch(chunk)
            chunk = [row]
            single_size = len(json.dumps(make_batch(chunk), ensure_ascii=False, separators=(",", ":"), allow_nan=False).encode("utf-8"))
            if single_size > MAX_BATCH_BODY_BYTES:
                raise ValueError("single_deal_exceeds_request_body_limit")
        else:
            chunk = candidate
    if chunk:
        yield make_batch(chunk)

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
          access_client_id: str, access_client_secret: str, session_cookie: str, csrf_token: str,
          timeout: float) -> tuple[int, dict[str, Any]]:
    body = json.dumps(payload, ensure_ascii=False, separators=(",", ":"), allow_nan=False).encode("utf-8")
    request = Request(
        url,
        data=body,
        method="POST",
        headers={
            "Accept": "application/json",
            "Content-Type": "application/json; charset=utf-8",
            "Origin": origin,
            "Cookie": "__Host-nexora-session=" + session_cookie,
            "X-CSRF-Token": csrf_token,
            "CF-Access-Client-Id": access_client_id,
            "CF-Access-Client-Secret": access_client_secret,
            "User-Agent": "NEXORA-MT5-History-Uploader/1.0",
        },
    )
    try:
        with opener.open(request, timeout=timeout) as response:
            status = response.status
            raw = response.read(MAX_RESPONSE_BYTES + 1)
    except HTTPError as error:
        status = error.code
        raw = error.read(MAX_RESPONSE_BYTES + 1)
    except (URLError, TimeoutError, OSError):
        # Do not print exception strings: they can contain request details.
        raise RuntimeError("transport_failed_no_automatic_retry") from None
    try:
        decoded = _decode_response(raw)
    except ValueError:
        decoded = {"error": "non_json_server_response"}
    return status, decoded


def upload_export(args: argparse.Namespace) -> dict[str, Any]:
    envelope = _load_export(Path(args.input))
    origin, endpoint = _endpoint(args.worker_url)
    access_client_id = _required_env("NEXORA_REPORTING_ACCESS_CLIENT_ID")
    access_client_secret = _required_env("NEXORA_REPORTING_ACCESS_CLIENT_SECRET")
    session = _required_env("NEXORA_REPORTING_SESSION_COOKIE")
    csrf = _required_env("NEXORA_REPORTING_CSRF_TOKEN")
    if len(access_client_id) > 512 or len(access_client_secret) > 4096 or len(session) > 256 or len(csrf) > 512:
        raise ValueError("authentication_material_exceeds_limit")
    if any(ch in session for ch in ";\r\n") or any(ch in csrf for ch in "\r\n"):
        raise ValueError("invalid_authentication_material")

    opener = build_opener(NoRedirectHandler())
    summary = {
        "status": "PARTIAL",
        "endpoint": endpoint,
        "sourceStatus": envelope["status"],
        "sourceRows": len(envelope["rows"]),
        "complete": envelope["complete"],
        "batches": 0,
        "inserted": 0,
        "duplicates": 0,
        "conflicts": 0,
        "quarantined": 0,
        "httpStatuses": [],
    }

    for index, batch in enumerate(_batches(envelope), start=1):
        try:
            status, response = _post(
                opener, endpoint, origin, batch, access_client_id, access_client_secret, session, csrf, args.timeout,
            )
        except RuntimeError:
            summary["status"] = "FAILED"
            summary["failedBatch"] = index
            summary["serverError"] = "transport_failed_no_automatic_retry"
            return summary
        summary["batches"] += 1
        summary["httpStatuses"].append(status)

        if status not in (200, 207):
            summary["status"] = "FAILED"
            summary["failedBatch"] = index
            summary["httpStatus"] = status
            summary["serverError"] = response.get("error", "unexpected_http_response")
            return summary

        if response.get("sourceStatus") not in ("OK_EMPTY", "OK_WITH_ROWS"):
            summary["status"] = "FAILED"
            summary["failedBatch"] = index
            summary["httpStatus"] = status
            summary["serverError"] = "unexpected_source_status"
            return summary

        for field in ("inserted", "duplicates", "conflicts", "quarantined"):
            value = response.get(field)
            if not isinstance(value, int) or isinstance(value, bool) or value < 0:
                summary["status"] = "FAILED"
                summary["failedBatch"] = index
                summary["httpStatus"] = status
                summary["serverError"] = "invalid_server_count:" + field
                return summary
            summary[field] += value

        if status == 207 or response.get("ok") is not True:
            summary["status"] = "PARTIAL"

    # The collector deliberately marks source completeness unverified. Even if
    # every bounded request is accepted, this is not a complete report dataset.
    if summary["conflicts"] or summary["quarantined"] or not envelope["complete"]:
        summary["status"] = "PARTIAL"
    elif summary["status"] != "FAILED":
        summary["status"] = "ACCEPTED"

    return summary


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="Upload an existing read-only MT5 history export to NEXORA Admin")
    parser.add_argument("--input", required=True, help="Path to the JSON export created by the local collector")
    parser.add_argument("--worker-url", required=True, help="HTTPS Worker origin only, e.g. https://admin-api.example.workers.dev")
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
