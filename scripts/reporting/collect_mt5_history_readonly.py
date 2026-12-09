#!/usr/bin/env python3
"""Read-only MT5 history export for NEXORA gold performance research.

This script never places, modifies, cancels, or closes orders. It does not
classify TP/SL/risk-free/trailing outcomes or calculate performance metrics.
It emits one JSON envelope compatible with the NEXORA raw history adapter.
"""

from __future__ import annotations

import argparse
from datetime import datetime, timezone
import hashlib
import hmac
import json
import os
import re
import sys
from typing import Any


FINGERPRINT_RE = re.compile(r"^sha256:[a-f0-9]{64}$")
GOLD_SYMBOL_RE = re.compile(r"^XAUUSD(?:$|[._-][A-Za-z0-9][A-Za-z0-9._-]*)$", re.IGNORECASE)


def _value(obj: Any, name: str, default: Any = None) -> Any:
    if isinstance(obj, dict):
        return obj.get(name, default)
    return getattr(obj, name, default)


def _plain(value: Any) -> Any:
    if value is None or isinstance(value, (str, int, float, bool)):
        return value
    if isinstance(value, dict):
        return {str(k): _plain(v) for k, v in value.items()}
    if isinstance(value, (tuple, list)):
        return [_plain(v) for v in value]
    raise TypeError("unsupported_mt5_value:" + type(value).__name__)


def _error(reason: str, last_error: Any = None, detail: str | None = None) -> dict[str, Any]:
    result: dict[str, Any] = {
        "status": "SOURCE_ERROR",
        "reason": reason,
        "lastError": _plain(last_error) if last_error is not None else None,
        "rows": [],
    }
    if detail:
        result["detail"] = detail
    return result


def validate_args(args: argparse.Namespace) -> None:
    if not args.expected_server or args.expected_server.strip() != args.expected_server:
        raise ValueError("invalid_expected_server")
    if args.account_fingerprint and not FINGERPRINT_RE.fullmatch(args.account_fingerprint):
        raise ValueError("invalid_account_fingerprint")
    if not args.symbol or args.symbol.strip() != args.symbol or not GOLD_SYMBOL_RE.fullmatch(args.symbol):
        raise ValueError("exact_xauusd_symbol_required")
    position_id = getattr(args, "position_id", None)
    if position_id is not None:
        if not isinstance(position_id, int) or isinstance(position_id, bool) or position_id <= 0:
            raise ValueError("invalid_position_id")
        if getattr(args, "from_epoch_utc", None) is not None or getattr(args, "to_epoch_utc", None) is not None:
            raise ValueError("position_id_conflicts_with_time_interval")
        return
    if not isinstance(args.from_epoch_utc, int) or not isinstance(args.to_epoch_utc, int):
        raise ValueError("invalid_epoch_bounds")
    if args.from_epoch_utc < 0 or args.to_epoch_utc <= args.from_epoch_utc:
        raise ValueError("invalid_epoch_bounds")
    if args.to_epoch_utc - args.from_epoch_utc > 8 * 24 * 60 * 60:
        raise ValueError("query_interval_exceeds_eight_days")


DEAL_ENUM_CONSTANT_NAMES = (
    "DEAL_TYPE_BUY", "DEAL_TYPE_SELL", "DEAL_TYPE_BALANCE", "DEAL_TYPE_CREDIT",
    "DEAL_TYPE_CHARGE", "DEAL_TYPE_CORRECTION", "DEAL_TYPE_BONUS", "DEAL_TYPE_COMMISSION",
    "DEAL_TYPE_COMMISSION_DAILY", "DEAL_TYPE_COMMISSION_MONTHLY",
    "DEAL_TYPE_COMMISSION_AGENT_DAILY", "DEAL_TYPE_COMMISSION_AGENT_MONTHLY",
    "DEAL_TYPE_INTEREST", "DEAL_TYPE_BUY_CANCELED", "DEAL_TYPE_SELL_CANCELED",
    "DEAL_TYPE_DIVIDEND", "DEAL_TYPE_DIVIDEND_FRANKED", "DEAL_TYPE_TAX",
    "DEAL_ENTRY_IN", "DEAL_ENTRY_OUT", "DEAL_ENTRY_INOUT", "DEAL_ENTRY_OUT_BY",
    "DEAL_REASON_CLIENT", "DEAL_REASON_MOBILE", "DEAL_REASON_WEB", "DEAL_REASON_EXPERT",
    "DEAL_REASON_SL", "DEAL_REASON_TP", "DEAL_REASON_SO", "DEAL_REASON_ROLLOVER",
    "DEAL_REASON_VMARGIN", "DEAL_REASON_SPLIT", "DEAL_REASON_CORPORATE_ACTION",
)


def _capture_enum_metadata(mt5: Any) -> dict[str, Any]:
    constants: dict[str, Any] = {}
    missing: list[str] = []
    for name in DEAL_ENUM_CONSTANT_NAMES:
        value = getattr(mt5, name, None)
        if isinstance(value, bool) or not isinstance(value, int):
            missing.append(name)
        else:
            constants[name] = value
    return {
        "packageVersion": _plain(getattr(mt5, "__version__", None)),
        "status": "COMPLETE" if not missing else "PARTIAL",
        "constants": constants,
        "missingConstants": missing,
    }


def _resolve_account_fingerprint(account: Any, args: argparse.Namespace) -> str:
    explicit = getattr(args, "account_fingerprint", None)
    if explicit:
        if not FINGERPRINT_RE.fullmatch(explicit):
            raise ValueError("invalid_account_fingerprint")
        return explicit
    env_name = getattr(args, "fingerprint_key_env", "NEXORA_ACCOUNT_FINGERPRINT_KEY")
    key = os.environ.get(env_name, "")
    login = _value(account, "login")
    if len(key.encode("utf-8")) < 32 or login is None:
        raise ValueError("account_fingerprint_key_unavailable")
    message = (str(_value(account, "server")) + "\\0" + str(login)).encode("utf-8")
    digest = hmac.new(key.encode("utf-8"), message, hashlib.sha256).hexdigest()
    return "sha256:" + digest


def collect_history(mt5: Any, args: argparse.Namespace) -> dict[str, Any]:
    """Collect a bounded exact-symbol slice from an already-installed MT5 API."""
    validate_args(args)
    init_kwargs: dict[str, Any] = {"timeout": args.timeout_ms}
    if args.terminal_path:
        init_kwargs["path"] = args.terminal_path

    initialized = False
    try:
        if not mt5.initialize(**init_kwargs):
            return _error("MT5_INITIALIZE_FAILED", mt5.last_error())
        initialized = True

        terminal = mt5.terminal_info()
        account = mt5.account_info()
        if terminal is None:
            return _error("TERMINAL_INFO_UNAVAILABLE", mt5.last_error())
        if account is None:
            return _error("ACCOUNT_INFO_UNAVAILABLE", mt5.last_error())
        if _value(terminal, "connected") is not True:
            return _error("TERMINAL_NOT_CONNECTED")
        if _value(account, "server") != args.expected_server:
            return _error("EXPECTED_SERVER_MISMATCH")
        try:
            account_fingerprint = _resolve_account_fingerprint(account, args)
        except ValueError as exc:
            return _error(str(exc).upper())

        symbol = mt5.symbol_info(args.symbol)
        if symbol is None:
            return _error("EXACT_SYMBOL_INFO_UNAVAILABLE", mt5.last_error())
        if _value(symbol, "name") != args.symbol:
            return _error("EXACT_SYMBOL_NAME_MISMATCH")

        position_id = getattr(args, "position_id", None)
        if position_id is not None:
            deals = mt5.history_deals_get(position=position_id)
        else:
            date_from = datetime.fromtimestamp(args.from_epoch_utc, tz=timezone.utc)
            date_to = datetime.fromtimestamp(args.to_epoch_utc, tz=timezone.utc)
            deals = mt5.history_deals_get(date_from, date_to)
        if deals is None:
            # Capture last_error immediately; do not collapse None into [].
            return _error("HISTORY_API_RETURNED_NONE", mt5.last_error())
        history_deals_get_captured_at_utc = (
            datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")
        )

        # Diagnostic only: compare the raw API result population before symbol
        # filtering. This does not prove source completeness and never upgrades
        # the snapshot's completeness state.
        history_deals_total_diagnostic: dict[str, Any]
        if position_id is not None:
            history_deals_total_diagnostic = {
                "status": "NOT_APPLICABLE_POSITION_QUERY",
                "apiTotal": None,
                "historyDealsGetReturnedCount": len(deals),
                "difference": None,
            }
        else:
            total_fn = getattr(mt5, "history_deals_total", None)
            if not callable(total_fn):
                history_deals_total_diagnostic = {
                    "status": "API_METHOD_UNAVAILABLE",
                    "apiTotal": None,
                    "historyDealsGetReturnedCount": len(deals),
                    "difference": None,
                }
            else:
                try:
                    api_total = total_fn(date_from, date_to)
                    if api_total is None:
                        # Capture last_error immediately after the API returns None.
                        total_error = _plain(mt5.last_error())
                        history_deals_total_diagnostic = {
                            "status": "SOURCE_ERROR",
                            "capturedAtUtc": datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z"),
                            "apiTotal": None,
                            "historyDealsGetReturnedCount": len(deals),
                            "difference": None,
                            "lastError": total_error,
                        }
                    elif (isinstance(api_total, bool) or not isinstance(api_total, int)
                          or api_total < 0):
                        history_deals_total_diagnostic = {
                            "status": "INVALID_RESULT",
                            "capturedAtUtc": datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z"),
                            "apiTotal": _plain(api_total),
                            "historyDealsGetReturnedCount": len(deals),
                            "difference": None,
                        }
                    else:
                        difference = api_total - len(deals)
                        history_deals_total_diagnostic = {
                            "status": "MATCH" if difference == 0 else "MISMATCH",
                            "capturedAtUtc": datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z"),
                            "apiTotal": api_total,
                            "historyDealsGetReturnedCount": len(deals),
                            "difference": difference,
                        }
                except Exception as exc:
                    history_deals_total_diagnostic = {
                        "status": "CALL_EXCEPTION",
                        "capturedAtUtc": datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z"),
                        "apiTotal": None,
                        "historyDealsGetReturnedCount": len(deals),
                        "difference": None,
                        "errorType": type(exc).__name__,
                    }

        rows = []
        quarantined_rows = []
        for index, deal in enumerate(deals):
            raw = deal._asdict() if hasattr(deal, "_asdict") else dict(deal)
            raw = _plain(raw)
            if position_id is not None:
                if raw.get("position_id") != position_id:
                    quarantined_rows.append({"index": index, "reason": "POSITION_ID_MISMATCH", "rawDeal": raw})
                    continue
                if raw.get("symbol") != args.symbol:
                    quarantined_rows.append({"index": index, "reason": "POSITION_SYMBOL_MISMATCH", "rawDeal": raw})
                    continue
                rows.append(raw)
            elif raw.get("symbol") == args.symbol:
                rows.append(raw)

        symbol_fields = (
            "name", "digits", "point", "trade_tick_size", "trade_tick_value",
            "trade_contract_size", "volume_min", "volume_max", "volume_step",
            "trade_calc_mode",
        )
        symbol_metadata = {
            key: _plain(_value(symbol, key))
            for key in symbol_fields
            if _value(symbol, key) is not None
        }
        captured_at = datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")

        position_query_complete = position_id is not None and len(quarantined_rows) == 0
        query = ({
            "kind": "POSITION_ID",
            "position_id": position_id,
            "filter": "DEAL_POSITION_ID",
            "returned_timestamp_basis": "UNVERIFIED_PRESERVE_RAW",
            "completeness_scope": "ALL_DEALS_MATCHING_POSITION_ID_PER_OFFICIAL_API",
        } if position_id is not None else {
            "kind": "TIME_INTERVAL",
            "from_epoch_utc": args.from_epoch_utc,
            "to_epoch_utc": args.to_epoch_utc,
            "request_timezone": "UTC",
            "returned_timestamp_basis": "UNVERIFIED_PRESERVE_RAW",
        })
        return {
            "status": "OK_EMPTY" if len(rows) == 0 else "OK_WITH_ROWS",
            "complete": position_query_complete,
            "completeness": ("POSITION_ID_FILTERED_API_RESULT" if position_query_complete
                else ("POSITION_ID_FILTERED_WITH_QUARANTINE" if position_id is not None
                    else "UNVERIFIED_SOURCE_QUERY_LIMITS")),
            "reason": None if position_query_complete or position_id is None else "POSITION_QUERY_ROWS_QUARANTINED",
            "query": query,
            "capturedAt": captured_at,
            "terminal": {
                "build": _plain(_value(terminal, "build")),
                "connected": True,
                "enumMetadata": _capture_enum_metadata(mt5),
            },
            "account": {
                "serverNamespace": args.expected_server,
                "accountFingerprint": account_fingerprint,
                "currency": _plain(_value(account, "currency")),
            },
            "symbol": symbol_metadata,
            "apiReturnedRowCount": len(deals),
            "historyDealsGetCapturedAtUtc": history_deals_get_captured_at_utc,
            "historyDealsTotalDiagnostic": history_deals_total_diagnostic,
            "sourceRowCount": len(deals) if position_id is not None else len(rows),
            "rows": rows,
            "quarantinedRows": quarantined_rows,
        }
    except Exception as exc:
        return _error("COLLECTOR_EXCEPTION", detail=type(exc).__name__ + ":" + str(exc))
    finally:
        if initialized:
            try:
                mt5.shutdown()
            except Exception:
                pass


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="Read-only MT5 gold deal history export")
    parser.add_argument("--terminal-path", default=None)
    parser.add_argument("--expected-server", required=True)
    parser.add_argument("--account-fingerprint", default=None, help="Optional precomputed sha256:<64 lowercase hex> fingerprint")
    parser.add_argument("--fingerprint-key-env", default="NEXORA_ACCOUNT_FINGERPRINT_KEY", help="Environment variable holding the local HMAC key when no fingerprint is supplied")
    parser.add_argument("--symbol", required=True, help="Exact broker symbol, including suffix")
    parser.add_argument("--from-epoch-utc", type=int)
    parser.add_argument("--to-epoch-utc", type=int)
    parser.add_argument("--position-id", type=int, default=None,
                        help="Collect all deals for one exact MT5 position identifier instead of a time interval")
    parser.add_argument("--timeout-ms", type=int, default=10_000)
    return parser


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    try:
        validate_args(args)
    except ValueError as exc:
        print(json.dumps(_error(str(exc)), separators=(",", ":")))
        return 2

    try:
        import MetaTrader5 as mt5  # Imported only when the collector is explicitly run.
    except ImportError:
        print(json.dumps(_error("METATRADER5_PACKAGE_UNAVAILABLE"), separators=(",", ":")))
        return 2

    result = collect_history(mt5, args)
    print(json.dumps(result, ensure_ascii=False, separators=(",", ":"), allow_nan=False))
    return 0 if result.get("status") in ("OK_EMPTY", "OK_WITH_ROWS") else 2


if __name__ == "__main__":
    raise SystemExit(main())
