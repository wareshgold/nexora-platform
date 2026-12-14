#!/usr/bin/env python3
"""Read-only batch builder + optional HTTP sender for V3.1 Runner JSONL.

Modes:
  dry-run   (default) parse + build first batch, write to file, no network
  validate  parse + build + sanity-check envelope, no network
  send      POST to Worker ingest route, requires credentials in env

Never sends by default. Never writes to the source file. Fails closed.
"""
from __future__ import annotations
import argparse, json, os, sys, tempfile
from pathlib import Path
from urllib import error as urlerror
from urllib import request as urlrequest

_REPO = Path(__file__).resolve().parent.parent.parent
sys.path.insert(0, str(_REPO / "scripts" / "reporting"))
from v31_runner_jsonl_relay_core import (  # noqa: E402
    FRAMING_MODE, MAX_EVENTS_PER_BATCH, RelaySafetyError,
    build_atomic_batch_payload, parse_jsonl_chunk,
)

TEST_NAMESPACE = "dry-run-namespace"
TEST_FINGERPRINT = "sha256:" + "a" * 64
TEST_IDENTITY = "sha256:" + "b" * 64

REQUIRED_ENV = [
    "NEXORA_ADMIN_BASE_URL", "CF_ACCESS_CLIENT_ID", "CF_ACCESS_CLIENT_SECRET",
    "NEXORA_ADMIN_SESSION_COOKIE", "NEXORA_ADMIN_CSRF_TOKEN",
    "NEXORA_ACCOUNT_FINGERPRINT", "NEXORA_SERVER_NAMESPACE", "NEXORA_SOURCE_IDENTITY",
]

def _require_env():
    missing = [n for n in REQUIRED_ENV if not os.environ.get(n, "").strip()]
    if missing:
        raise RelaySafetyError("missing_env:" + ",".join(missing))
    return {n: os.environ[n].strip() for n in REQUIRED_ENV}

def build_first_batch(source_path, *, start_offset=0, account=None, source_identity=None):
    """Read source read-only, parse, build one atomic batch. No network, no write."""
    data = Path(source_path).read_bytes()
    if len(data) < start_offset:
        raise RelaySafetyError("source_shorter_than_start_offset")
    parsed = parse_jsonl_chunk(data[start_offset:], start_offset=start_offset)
    if not parsed.records:
        return {"status": "NO_COMPLETE_RECORDS", "startOffset": start_offset,
                "consumedBytes": parsed.consumed_bytes}
    records = parsed.records[:MAX_EVENTS_PER_BATCH]
    if account is None:
        account = {"serverNamespace": TEST_NAMESPACE, "accountFingerprint": TEST_FINGERPRINT}
    if source_identity is None:
        source_identity = TEST_IDENTITY
    batch = build_atomic_batch_payload(account=account, source_identity=source_identity,
                                       framing_mode=FRAMING_MODE, records=records)
    return {"status": "READY", "sourcePath": str(Path(source_path).resolve()),
            "startOffset": records[0].start_offset, "endOffset": records[-1].end_offset,
            "recordCount": len(records), "batchId": batch["envelope"]["relay"]["batchId"],
            "payloadSha256": batch["payloadSha256"], "bodyBytes": batch["bodyBytes"],
            "envelope": batch["envelope"], "deferredTailBytes": len(parsed.deferred_tail)}

def write_batch_file(result, output_dir):
    if result.get("status") != "READY":
        return ""
    out_dir = Path(output_dir); out_dir.mkdir(parents=True, exist_ok=True)
    tag = result["batchId"][:16]
    target = out_dir / ("nexora-sender-batch-" + tag + ".json")
    target.write_bytes(result["bodyBytes"])
    meta = out_dir / ("nexora-sender-batch-" + tag + ".meta.json")
    meta.write_text(json.dumps({k: v for k, v in result.items() if k not in ("bodyBytes", "envelope")}, indent=2), encoding="utf-8")
    return str(target)

def send_batch(result, creds):
    if result.get("status") != "READY":
        raise RelaySafetyError("cannot_send_non_ready_batch")
    base = creds["NEXORA_ADMIN_BASE_URL"].rstrip("/")
    endpoint = base + "/admin/api/reporting/runner-source/atomic-ingest"
    req = urlrequest.Request(endpoint, data=result["bodyBytes"], method="POST")
    req.add_header("Content-Type", "application/json")
    req.add_header("X-NEXORA-Payload-SHA256", result["payloadSha256"])
    req.add_header("CF-Access-Client-Id", creds["CF_ACCESS_CLIENT_ID"])
    req.add_header("CF-Access-Client-Secret", creds["CF_ACCESS_CLIENT_SECRET"])
    req.add_header("Cookie", creds["NEXORA_ADMIN_SESSION_COOKIE"])
    req.add_header("X-CSRF-Token", creds["NEXORA_ADMIN_CSRF_TOKEN"])
    req.add_header("Origin", base)
    try:
        with urlrequest.urlopen(req, timeout=30) as resp:
            body = resp.read(); status = resp.status
    except urlerror.HTTPError as e:
        raise RelaySafetyError("http_error:" + str(e.code))
    except Exception as e:
        raise RelaySafetyError("transport_error:" + type(e).__name__)
    try:
        return {"httpStatus": status, "response": json.loads(body)}
    except json.JSONDecodeError:
        raise RelaySafetyError("response_not_json")

def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("source", help="Runner JSONL file (read-only)")
    p.add_argument("--mode", choices=("dry-run", "validate", "send"), default="dry-run")
    p.add_argument("--start-offset", type=int, default=0)
    p.add_argument("--output-dir", default=tempfile.gettempdir())
    args = p.parse_args(argv)
    try:
        result = build_first_batch(args.source, start_offset=args.start_offset)
    except RelaySafetyError as e:
        print("FAIL:", e, file=sys.stderr); return 2
    print(json.dumps({k: v for k, v in result.items() if k not in ("bodyBytes", "envelope")}, indent=2))
    if result["status"] != "READY":
        return 0
    if args.mode == "dry-run":
        print("WROTE:", write_batch_file(result, args.output_dir)); return 0
    if args.mode == "validate":
        if result["envelope"]["relay"]["batchId"] != result["batchId"]:
            print("FAIL: batchId mismatch", file=sys.stderr); return 3
        print("VALIDATED batchId, bodyBytes length =", len(result["bodyBytes"]))
        print("WROTE:", write_batch_file(result, args.output_dir)); return 0
    if args.mode == "send":
        try:
            creds = _require_env()
        except RelaySafetyError as e:
            print("SEND FAIL:", e, file=sys.stderr); return 4
        print("SENDING to", creds["NEXORA_ADMIN_BASE_URL"])
        try:
            ack = send_batch(result, creds)
        except RelaySafetyError as e:
            print("SEND FAIL:", e, file=sys.stderr); return 5
        print("HTTP", ack["httpStatus"])
        print("Response keys:", sorted(ack["response"].keys()) if isinstance(ack["response"], dict) else "non-dict")
        return 0
    return 0

if __name__ == "__main__":
    sys.exit(main())
