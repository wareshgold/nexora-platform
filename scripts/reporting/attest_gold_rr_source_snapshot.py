#!/usr/bin/env python3
"""Read-only attestation of the local V3.1 RR4 source snapshot.

This script reads only the three named source files. It does not import them,
execute runner code, connect to MT5, inspect runtime state, or change files.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import re
from pathlib import Path
from typing import Mapping

EXPECTED_SOURCE = {
    "scripts/run_sp2l_v3_1_xauusd_forward_test.py": "5fe748639aa1ec45acb253dde887c677062a0217",
    "scripts/sp2l_v3_1_rr4_act40_config.py": "f547df5e83c36a17373e331d1cd55002806a3ce6",
    "scripts/run_sp2l_author_replica_multi_symbol_forward_test.py": "08438ea866be6d8a42caf6dbfef4e4efafb261be",
}
EXPECTED_CONFIG = {"TP_R": "4.0", "XAU_PIP_SIZE_PRICE": "0.1"}


def git_blob_sha1(payload: bytes) -> str:
    header = b"blob " + str(len(payload)).encode("ascii") + b"\0"
    return hashlib.sha1(header + payload).hexdigest()


def attest_source_tree(root: Path, expected_source: Mapping[str, str] = EXPECTED_SOURCE) -> dict:
    root = Path(root)
    files = []
    all_match = True
    config_text = None
    for relative, expected_sha in expected_source.items():
        path = root / relative
        if not path.is_file():
            files.append({
                "path": relative, "status": "MISSING",
                "expected_git_blob_sha1": expected_sha,
            })
            all_match = False
            continue
        payload = path.read_bytes()
        actual_sha = git_blob_sha1(payload)
        matched = actual_sha == expected_sha
        files.append({
            "path": relative,
            "status": "MATCH" if matched else "MISMATCH",
            "expected_git_blob_sha1": expected_sha,
            "actual_git_blob_sha1": actual_sha,
            "sha256": hashlib.sha256(payload).hexdigest(),
        })
        all_match = all_match and matched
        if relative.endswith("sp2l_v3_1_rr4_act40_config.py"):
            config_text = payload.decode("utf-8-sig")

    config_values = {}
    if config_text is None:
        all_match = False
    else:
        for key, expected in EXPECTED_CONFIG.items():
            match = re.search(
                rf"^\s*{re.escape(key)}\s*=\s*([0-9]+(?:\.[0-9]+)?)\s*(?:#.*)?$",
                config_text, re.MULTILINE,
            )
            actual = match.group(1) if match else None
            config_values[key] = {
                "expected": expected,
                "actual": actual,
                "status": "MATCH" if actual == expected else "MISMATCH",
            }
            all_match = all_match and actual == expected

    return {
        "schema": "nexora.gold_rr_source_attestation.v1",
        "mode": "READ_ONLY",
        "runner_code_executed": False,
        "mt5_connected": False,
        "files_modified": False,
        "source_status": "ATTESTED_AUDITED_SNAPSHOT" if all_match else "NOT_ATTESTED",
        "files": files,
        "config": config_values,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--runner-root", required=True, help="Root of the local runner repository")
    args = parser.parse_args()
    root = Path(args.runner_root).expanduser()
    if not root.is_dir():
        print(json.dumps({
            "schema": "nexora.gold_rr_source_attestation.v1",
            "mode": "READ_ONLY", "source_status": "ROOT_NOT_FOUND",
            "runner_code_executed": False, "mt5_connected": False,
            "files_modified": False,
        }, ensure_ascii=False, separators=(",", ":")))
        return 2
    result = attest_source_tree(root)
    print(json.dumps(result, ensure_ascii=False, separators=(",", ":")))
    return 0 if result["source_status"] == "ATTESTED_AUDITED_SNAPSHOT" else 2


if __name__ == "__main__":
    raise SystemExit(main())
