"""Cross-language synthetic relay -> authenticated Worker -> local D1 -> ACK/checkpoint test."""
from __future__ import annotations

import json
import sys
import urllib.error
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from scripts.reporting.v31_runner_jsonl_relay_core import (
    RelaySafetyError,
    build_atomic_batch_payload,
    checkpoint_after_atomic_complete_ack,
    parse_jsonl_chunk,
)

ACCOUNT = {
    "serverNamespace": "CI-LOCAL-WORKERS-D1",
    "accountFingerprint": "sha256:" + "a" * 64,
}
SOURCE_IDENTITY = "synthetic-worker-e2e-source"
SOURCE_BYTES = (
    b'{"event":"TRAIL_UPDATE","symbol":"XAUUSD.ecn","ts_utc":"2026-12-12T00:00:00.000Z"}\n'
    b'{"event":"CANDIDATE","symbol":"XAUUSD.ecn","ts_utc":"2026-12-12T00:00:01.000Z"}\n'
)


def main() -> None:
    parsed = parse_jsonl_chunk(SOURCE_BYTES, start_offset=0)
    if parsed.deferred_tail or parsed.consumed_bytes != len(SOURCE_BYTES):
        raise AssertionError("synthetic source fixture was not fully framed")
    batch = build_atomic_batch_payload(
        account=ACCOUNT,
        source_identity=SOURCE_IDENTITY,
        framing_mode="JSONL",
        records=parsed.records,
    )
    request = urllib.request.Request(
        "http://127.0.0.1:8789/ci/atomic-runner-worker-e2e",
        data=batch["bodyBytes"],
        headers={
            "Content-Type": "application/json",
            "X-NEXORA-Payload-SHA256": batch["payloadDigestHeader"],
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(request, timeout=20) as response:
            status = response.status
            body = json.loads(response.read().decode("utf-8"))
    except urllib.error.HTTPError as error:
        status = error.code
        body = json.loads(error.read().decode("utf-8"))

    if status != 200 or body.get("state") != "PASS":
        raise AssertionError(f"local Worker/D1 E2E rejected relay payload: HTTP {status} {body}")
    receipt_response = body.get("ack")
    if not isinstance(receipt_response, dict):
        # The Worker fixture reports its own independently queried D1 assertions.
        # The actual ACK is returned in the nested receipt fields by the test route.
        receipt_response = body.get("response")
    if not isinstance(receipt_response, dict):
        raise AssertionError("Worker E2E fixture did not return the complete ACK")

    checkpoint = checkpoint_after_atomic_complete_ack(
        current_checkpoint=None,
        batch=batch,
        payload_sha256=batch["payloadSha256"],
        http_status=200,
        response=receipt_response,
        consumed_prefix=SOURCE_BYTES,
        source_path="synthetic/runner-events.jsonl",
        source_identity=SOURCE_IDENTITY,
    )
    if checkpoint["consumedOffset"] != len(SOURCE_BYTES):
        raise AssertionError("checkpoint did not advance to the exact source end")
    if checkpoint["lastAcknowledgedBatchId"] != batch["envelope"]["relay"]["batchId"]:
        raise AssertionError("checkpoint batch identity mismatch")

    bad_response = {
        **receipt_response,
        "receipt": {**receipt_response["receipt"], "conflicts": 1},
    }
    try:
        checkpoint_after_atomic_complete_ack(
            current_checkpoint=None,
            batch=batch,
            payload_sha256=batch["payloadSha256"],
            http_status=200,
            response=bad_response,
            consumed_prefix=SOURCE_BYTES,
            source_path="synthetic/runner-events.jsonl",
            source_identity=SOURCE_IDENTITY,
        )
    except RelaySafetyError as error:
        if "atomic_batch_acknowledgement_incomplete" not in str(error):
            raise
    else:
        raise AssertionError("conflicting receipt incorrectly advanced relay checkpoint")

    print("RELAY_TO_WORKER_LOCAL_D1=PASS")
    print("DURABLE_RECEIPT_ACK_VALIDATION=PASS")
    print("CHECKPOINT_ADVANCES_ONLY_ON_COMPLETE_ACK=PASS")
    print(f"SOURCE_BYTES={len(SOURCE_BYTES)}")
    print(f"CHECKPOINT_OFFSET={checkpoint['consumedOffset']}")


if __name__ == "__main__":
    main()
