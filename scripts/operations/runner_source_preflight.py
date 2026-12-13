"""Read-only preflight for one real Runner JSONL event file.

It opens the file read-only, runs the canonical `parse_jsonl_chunk` parser from
`v31_runner_jsonl_relay_core`, and prints structure facts only: counts, offsets,
digests, file identity and event type names. It never prints event values,
account login, server name or any record content. It changes no file.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "reporting"))

from v31_runner_jsonl_relay_core import RelaySafetyError, parse_jsonl_chunk  # noqa: E402

CHUNK_BYTES = 1_048_576
ACCOUNT_FIELD_NAMES = ("account_login", "account_server", "account_identity")


def inspect_file(path: str) -> dict:
    stat = os.stat(path)
    digest = hashlib.sha256()
    consumed = 0
    records = 0
    event_types: dict[str, int] = {}
    symbols: dict[str, int] = {}
    signal_ids: set[str] = set()
    account_field_records = 0
    first_event_offset = None
    buffer = b""
    contiguity_ok = True
    expected_start = 0

    with open(path, "rb") as stream:
        while True:
            chunk = stream.read(CHUNK_BYTES)
            if not chunk:
                break
            digest.update(chunk)
            buffer += chunk
            parsed = parse_jsonl_chunk(buffer, start_offset=consumed)
            for record in parsed.records:
                if record.start_offset != expected_start:
                    contiguity_ok = False
                expected_start = record.end_offset
                if first_event_offset is None:
                    first_event_offset = record.start_offset
                records += 1
                event = record.event
                name = event.get("event")
                label = name if isinstance(name, str) else "<missing>"
                event_types[label] = event_types.get(label, 0) + 1
                symbol = event.get("symbol")
                if isinstance(symbol, str):
                    symbols[symbol] = symbols.get(symbol, 0) + 1
                signal_id = event.get("signal_id")
                if isinstance(signal_id, str):
                    signal_ids.add(signal_id)
                if any(name in event for name in ACCOUNT_FIELD_NAMES):
                    account_field_records += 1
            consumed += parsed.consumed_bytes
            buffer = parsed.deferred_tail

    return {
        "status": "OK",
        "path": str(Path(path).resolve()),
        "sizeBytes": stat.st_size,
        "mtimeEpochSeconds": int(stat.st_mtime),
        "fileIdentity": {"volumeId": str(stat.st_dev), "fileIndex": str(stat.st_ino)},
        "wholeFileSha256": digest.hexdigest(),
        "completeRecordCount": records,
        "firstRecordByteOffset": first_event_offset,
        "lastCompleteByteOffset": consumed,
        "deferredTailBytes": len(buffer),
        "endsWithCompleteLine": len(buffer) == 0,
        "byteRangesContiguousFromZero": contiguity_ok,
        "distinctSignalIdCount": len(signal_ids),
        "recordsWithAccountFields": account_field_records,
        "eventTypeCounts": dict(sorted(event_types.items(), key=lambda item: (-item[1], item[0]))),
        "symbolNames": sorted(symbols),
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--event-file", required=True)
    args = parser.parse_args()
    try:
        result = inspect_file(args.event_file)
    except FileNotFoundError:
        result = {"status": "EVENT_FILE_NOT_FOUND"}
    except RelaySafetyError as exc:
        result = {"status": "FRAMING_REJECTED", "detail": str(exc)}
    except OSError as exc:
        result = {"status": "FILE_READ_FAILED", "detail": exc.__class__.__name__}
    print(json.dumps(result, indent=2))
    return 0 if result.get("status") == "OK" else 1


if __name__ == "__main__":
    raise SystemExit(main())
