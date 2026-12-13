#!/usr/bin/env python3
"""Generate INSERT SQL for runner_lifecycle_event_evidence from a JSONL file."""
import json, hashlib, sys, sqlite3
from pathlib import Path
from datetime import datetime, timezone

SERVER_NAMESPACE = "OtetGroup-MT5"
ACCOUNT_FINGERPRINT = "sha256:21ced0d97e32f5e8f29b28bc60252c13ee31e25d2b8206960f0c8a442b727d86"
ALLOWED_EVENT_TYPES = {"CANDIDATE", "ORDER_RESULT"}

def sql_str(value):
    if value is None: return "NULL"
    return "'" + str(value).replace("'", "''") + "'"

def sql_int(value):
    if value is None: return "NULL"
    try: return str(int(value))
    except (ValueError, TypeError): return "NULL"

def generate_inserts(jsonl_path):
    data = Path(jsonl_path).read_bytes()
    lines = data.splitlines(keepends=True)
    now = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%fZ")
    statements = []
    stats = {"total": 0, "included": 0, "skipped_event_type": 0, "skipped_parse": 0, "skipped_no_signal": 0}
    for line in lines:
        if not line.endswith(b"\n"): continue
        raw = line[:-1]
        if raw.endswith(b"\r"): raw = raw[:-1]
        stats["total"] += 1
        try: event = json.loads(raw.decode("utf-8"))
        except (json.JSONDecodeError, UnicodeDecodeError):
            stats["skipped_parse"] += 1; continue
        if not isinstance(event, dict): stats["skipped_parse"] += 1; continue
        event_type = event.get("event", "")
        if event_type not in ALLOWED_EVENT_TYPES: stats["skipped_event_type"] += 1; continue
        signal_id = event.get("signal_id")
        if not signal_id: stats["skipped_no_signal"] += 1; continue
        symbol = event.get("symbol", "")
        ts_utc = event.get("ts_utc")
        tracked_order = event.get("tracked_order")
        event_sha256 = hashlib.sha256(raw).hexdigest()
        raw_json = raw.decode("utf-8")
        sql = ("INSERT OR IGNORE INTO runner_lifecycle_event_evidence\n"
               "(server_namespace, account_fingerprint, symbol_name, event_type, source_ts_utc,\n"
               " signal_id, order_ticket, event_sha256, raw_event_json, first_seen_at)\n"
               "VALUES (\n"
               "  " + sql_str(SERVER_NAMESPACE) + ",\n"
               "  " + sql_str(ACCOUNT_FINGERPRINT) + ",\n"
               "  " + sql_str(symbol) + ",\n"
               "  " + sql_str(event_type) + ",\n"
               "  " + sql_str(ts_utc) + ",\n"
               "  " + sql_str(signal_id) + ",\n"
               "  " + sql_int(tracked_order) + ",\n"
               "  " + sql_str(event_sha256) + ",\n"
               "  " + sql_str(raw_json) + ",\n"
               "  " + sql_str(now) + "\n"
               ");")
        statements.append(sql)
        stats["included"] += 1
    return statements, stats

def validate_locally(statements, schema_path):
    db = sqlite3.connect(":memory:")
    try: db.executescript(Path(schema_path).read_text(encoding="utf-8"))
    except sqlite3.Error as exc: return False, "schema error: " + str(exc)
    errors = []
    for i, stmt in enumerate(statements):
        try: db.execute(stmt)
        except sqlite3.Error as exc: errors.append("stmt " + str(i+1) + ": " + str(exc))
    if errors: return False, "\n".join(errors[:5])
    count = db.execute("SELECT COUNT(*) FROM runner_lifecycle_event_evidence").fetchone()[0]
    db.close()
    return True, "validated locally, " + str(count) + " rows"

def main(argv):
    if len(argv) < 2:
        print("Usage: inject_runner_events_to_d1.py <jsonl_file> [--output <sql_file>] [--validate-only] [--schema <path>]")
        return 2
    jsonl_path = argv[1]; output_sql = None; validate_only = False
    schema_path = "db/migrations/0008_runner_lifecycle_event_evidence.sql"
    i = 2
    while i < len(argv):
        if argv[i] == "--output" and i + 1 < len(argv): output_sql = argv[i + 1]; i += 2
        elif argv[i] == "--validate-only": validate_only = True; i += 1
        elif argv[i] == "--schema" and i + 1 < len(argv): schema_path = argv[i + 1]; i += 2
        else: print("unknown arg: " + argv[i]); return 2
    if not Path(jsonl_path).exists(): print("file not found: " + jsonl_path); return 1
    statements, stats = generate_inserts(jsonl_path)
    print("Parsed: " + str(stats["total"]) + " lines")
    print("  included              : " + str(stats["included"]))
    print("  skipped (non-CAND/OR) : " + str(stats["skipped_event_type"]))
    print("  skipped (parse err)   : " + str(stats["skipped_parse"]))
    print("  skipped (no signal_id): " + str(stats["skipped_no_signal"]))
    if not statements: print("no INSERT statements generated"); return 1
    ok, msg = validate_locally(statements, schema_path)
    print("Local sqlite validation: " + ("OK" if ok else "FAILED"))
    print("  " + msg)
    if not ok: return 1
    if validate_only: print("validate-only mode, SQL file not written"); return 0
    if output_sql is None:
        ts = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
        output_sql = "F:\\NEXORA\\_work\\inject-" + ts + ".sql"
    Path(output_sql).parent.mkdir(parents=True, exist_ok=True)
    Path(output_sql).write_text("\n".join(statements) + "\n", encoding="utf-8")
    print("SQL written: " + output_sql)
    return 0

if __name__ == "__main__":
    sys.exit(main(sys.argv))