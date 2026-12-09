import importlib.util
from pathlib import Path
from datetime import timezone
import unittest
from unittest.mock import patch
from types import SimpleNamespace

SCRIPT = Path(__file__).resolve().parents[2] / "scripts" / "reporting" / "collect_mt5_history_readonly.py"
SPEC = importlib.util.spec_from_file_location("nexora_mt5_readonly_collector", SCRIPT)
MODULE = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(MODULE)

FINGERPRINT = "sha256:" + ("a" * 64)
AUTO_TOTAL = object()


class FakeDeal:
    def __init__(self, **values):
        self.values = values

    def _asdict(self):
        return dict(self.values)


class FakeMT5:
    __version__ = "5.0.0-synthetic"
    DEAL_TYPE_BUY = 0
    DEAL_TYPE_SELL = 1
    DEAL_TYPE_BALANCE = 2
    DEAL_TYPE_CREDIT = 3
    DEAL_TYPE_CHARGE = 4
    DEAL_TYPE_CORRECTION = 5
    DEAL_TYPE_BONUS = 6
    DEAL_TYPE_COMMISSION = 7
    DEAL_TYPE_COMMISSION_DAILY = 8
    DEAL_TYPE_COMMISSION_MONTHLY = 9
    DEAL_TYPE_COMMISSION_AGENT_DAILY = 10
    DEAL_TYPE_COMMISSION_AGENT_MONTHLY = 11
    DEAL_TYPE_INTEREST = 12
    DEAL_TYPE_BUY_CANCELED = 13
    DEAL_TYPE_SELL_CANCELED = 14
    DEAL_TYPE_DIVIDEND = 15
    DEAL_TYPE_DIVIDEND_FRANKED = 16
    DEAL_TYPE_TAX = 17
    DEAL_ENTRY_IN = 0
    DEAL_ENTRY_OUT = 1
    DEAL_ENTRY_INOUT = 2
    DEAL_ENTRY_OUT_BY = 3
    DEAL_REASON_CLIENT = 0
    DEAL_REASON_MOBILE = 1
    DEAL_REASON_WEB = 2
    DEAL_REASON_EXPERT = 3
    DEAL_REASON_SL = 4
    DEAL_REASON_TP = 5
    DEAL_REASON_SO = 6
    DEAL_REASON_ROLLOVER = 7
    DEAL_REASON_VMARGIN = 8
    DEAL_REASON_SPLIT = 9
    DEAL_REASON_CORPORATE_ACTION = 10

    def __init__(self, deals=(), history_result=None, history_total_result=AUTO_TOTAL,
                 server="OtetGroup-MT5", connected=True):
        self.deals = deals
        self.history_result = history_result
        self.history_total_result = history_total_result
        self.server = server
        self.connected = connected
        self.history_called = False
        self.history_total_called = False
        self.shutdown_called = False
        self.initialized = True

    def initialize(self, **kwargs):
        self.init_kwargs = kwargs
        return self.initialized

    def terminal_info(self):
        return SimpleNamespace(connected=self.connected, build=5500)

    def account_info(self):
        return SimpleNamespace(server=self.server, currency="USD", login=123456789)

    def symbol_info(self, name):
        return SimpleNamespace(name=name, digits=2, point=0.01, trade_tick_size=0.01)

    def history_deals_get(self, date_from=None, date_to=None, position=None):
        self.history_called = True
        self.date_from = date_from
        self.date_to = date_to
        self.position_filter = position
        return self.history_result

    def history_deals_total(self, date_from=None, date_to=None):
        self.history_total_called = True
        self.total_date_from = date_from
        self.total_date_to = date_to
        if self.history_total_result is AUTO_TOTAL:
            return None if self.history_result is None else len(self.history_result)
        if isinstance(self.history_total_result, Exception):
            raise self.history_total_result
        return self.history_total_result

    def last_error(self):
        return (-2, "synthetic error")

    def shutdown(self):
        self.shutdown_called = True


def args(**overrides):
    values = dict(
        terminal_path=None,
        expected_server="OtetGroup-MT5",
        account_fingerprint=FINGERPRINT,
        symbol="XAUUSD.ecn",
        from_epoch_utc=1796070000,
        to_epoch_utc=1796156400,
        timeout_ms=10000,
        position_id=None,
    )
    values.update(overrides)
    return SimpleNamespace(**values)


class ReadOnlyCollectorTests(unittest.TestCase):
    def test_preserves_exact_symbol_deal_fields_and_utc_query_bounds(self):
        deal = FakeDeal(ticket=101, position_id=7, time=1796070600, time_msc=1796070600123,
                        entry=0, reason=0, symbol="XAUUSD.ecn", profit=0.0, commission=0.0)
        other = FakeDeal(ticket=102, symbol="EURUSD", profit=5.0)
        mt5 = FakeMT5(deals=[deal, other], history_result=[deal, other])
        result = MODULE.collect_history(mt5, args())
        self.assertEqual(result["status"], "OK_WITH_ROWS")
        self.assertFalse(result["complete"])
        self.assertEqual(result["completeness"], "UNVERIFIED_SOURCE_QUERY_LIMITS")
        self.assertEqual(result["apiReturnedRowCount"], 2)
        self.assertEqual(result["sourceRowCount"], 1)
        self.assertEqual(result["rows"][0]["ticket"], 101)
        self.assertEqual(result["rows"][0]["time_msc"], 1796070600123)
        self.assertEqual(result["rows"][0]["commission"], 0.0)
        self.assertEqual(result["query"]["request_timezone"], "UTC")
        self.assertEqual(result["query"]["returned_timestamp_basis"], "UNVERIFIED_PRESERVE_RAW")
        self.assertEqual(result["historyDealsTotalDiagnostic"]["status"], "MATCH")
        self.assertEqual(result["historyDealsTotalDiagnostic"]["apiTotal"], 2)
        self.assertEqual(result["historyDealsTotalDiagnostic"]["historyDealsGetReturnedCount"], 2)
        self.assertEqual(result["historyDealsTotalDiagnostic"]["difference"], 0)
        self.assertEqual(mt5.total_date_from, mt5.date_from)
        self.assertEqual(mt5.total_date_to, mt5.date_to)
        self.assertEqual(mt5.total_date_from.tzinfo, timezone.utc)
        self.assertEqual(result["terminal"]["enumMetadata"]["status"], "COMPLETE")
        self.assertEqual(result["terminal"]["enumMetadata"]["packageVersion"], "5.0.0-synthetic")
        self.assertEqual(result["terminal"]["enumMetadata"]["constants"]["DEAL_ENTRY_IN"], 0)
        self.assertEqual(result["terminal"]["enumMetadata"]["constants"]["DEAL_ENTRY_OUT_BY"], 3)
        self.assertEqual(result["terminal"]["enumMetadata"]["missingConstants"], [])
        self.assertNotIn("login", result["account"])
        self.assertTrue(mt5.shutdown_called)

    def test_missing_installed_enum_constant_is_recorded_as_partial_metadata(self):
        class MissingOutBy(FakeMT5):
            DEAL_ENTRY_OUT_BY = None

        mt5 = MissingOutBy(history_result=[])
        result = MODULE.collect_history(mt5, args())
        metadata = result["terminal"]["enumMetadata"]
        self.assertEqual(metadata["status"], "PARTIAL")
        self.assertIn("DEAL_ENTRY_OUT_BY", metadata["missingConstants"])
        self.assertNotIn("DEAL_ENTRY_OUT_BY", metadata["constants"])


    def test_history_deals_total_mismatch_is_diagnostic_and_never_attests_completeness(self):
        deal = FakeDeal(ticket=301, position_id=9, symbol="XAUUSD.ecn", time=1796070600)
        mt5 = FakeMT5(history_result=[deal], history_total_result=2)
        result = MODULE.collect_history(mt5, args())
        self.assertEqual(result["status"], "OK_WITH_ROWS")
        self.assertFalse(result["complete"])
        self.assertEqual(result["completeness"], "UNVERIFIED_SOURCE_QUERY_LIMITS")
        self.assertEqual(result["historyDealsTotalDiagnostic"]["status"], "MISMATCH")
        self.assertEqual(result["historyDealsTotalDiagnostic"]["apiTotal"], 2)
        self.assertEqual(result["historyDealsTotalDiagnostic"]["historyDealsGetReturnedCount"], 1)
        self.assertEqual(result["historyDealsTotalDiagnostic"]["difference"], 1)

    def test_history_deals_total_none_preserves_immediate_last_error_without_collapsing_rows(self):
        mt5 = FakeMT5(history_result=[], history_total_result=None)
        result = MODULE.collect_history(mt5, args())
        self.assertEqual(result["status"], "OK_EMPTY")
        self.assertEqual(result["historyDealsTotalDiagnostic"]["status"], "SOURCE_ERROR")
        self.assertEqual(result["historyDealsTotalDiagnostic"]["lastError"], [-2, "synthetic error"])
        self.assertFalse(result["complete"])

    def test_history_deals_total_invalid_values_are_not_coerced(self):
        for invalid in (True, -1, 1.5, "2"):
            with self.subTest(invalid=invalid):
                mt5 = FakeMT5(history_result=[], history_total_result=invalid)
                result = MODULE.collect_history(mt5, args())
                self.assertEqual(result["historyDealsTotalDiagnostic"]["status"], "INVALID_RESULT")
                self.assertIsNone(result["historyDealsTotalDiagnostic"]["difference"])

    def test_history_deals_total_exception_is_diagnostic_not_a_completeness_attestation(self):
        mt5 = FakeMT5(history_result=[], history_total_result=RuntimeError("synthetic"))
        result = MODULE.collect_history(mt5, args())
        self.assertEqual(result["historyDealsTotalDiagnostic"]["status"], "CALL_EXCEPTION")
        self.assertEqual(result["historyDealsTotalDiagnostic"]["errorType"], "RuntimeError")
        self.assertFalse(result["complete"])

    def test_missing_history_deals_total_method_is_explicitly_unavailable(self):
        mt5 = FakeMT5(history_result=[])
        mt5.history_deals_total = None
        result = MODULE.collect_history(mt5, args())
        self.assertEqual(result["historyDealsTotalDiagnostic"]["status"], "API_METHOD_UNAVAILABLE")
        self.assertFalse(result["complete"])

    def test_position_query_does_not_call_time_interval_count_api(self):
        mt5 = FakeMT5(history_result=[])
        result = MODULE.collect_history(mt5, args(position_id=77, from_epoch_utc=None, to_epoch_utc=None))
        self.assertEqual(result["historyDealsTotalDiagnostic"]["status"], "NOT_APPLICABLE_POSITION_QUERY")
        self.assertFalse(mt5.history_total_called)
\n    def test_position_filter_collects_full_position_history_as_documented(self):
        deals = [
            FakeDeal(ticket=201, position_id=77, symbol="XAUUSD.ecn", type=0, entry=0,
                     reason=3, volume=0.01, time=1796070000, time_msc=1796070000123),
            FakeDeal(ticket=202, position_id=77, symbol="XAUUSD.ecn", type=1, entry=1,
                     reason=4, volume=0.01, time=1796073600, time_msc=1796073600123),
        ]
        mt5 = FakeMT5(history_result=deals)
        result = MODULE.collect_history(mt5, args(position_id=77, from_epoch_utc=None, to_epoch_utc=None))
        self.assertEqual(mt5.position_filter, 77)
        self.assertEqual(result["status"], "OK_WITH_ROWS")
        self.assertTrue(result["complete"])
        self.assertEqual(result["completeness"], "POSITION_ID_FILTERED_API_RESULT")
        self.assertEqual(result["query"]["kind"], "POSITION_ID")
        self.assertEqual(result["query"]["filter"], "DEAL_POSITION_ID")
        self.assertEqual(result["apiReturnedRowCount"], 2)
        self.assertEqual(result["sourceRowCount"], 2)
        self.assertEqual(len(result["rows"]), 2)
        self.assertEqual(result["rows"][0]["position_id"], 77)
        self.assertEqual(result["quarantinedRows"], [])

    def test_position_filter_quarantines_wrong_position_or_symbol_and_blocks_completeness(self):
        deals = [
            FakeDeal(ticket=211, position_id=77, symbol="XAUUSD.ecn", type=0, entry=0,
                     reason=3, volume=0.01),
            FakeDeal(ticket=212, position_id=78, symbol="XAUUSD.ecn", type=0, entry=0,
                     reason=3, volume=0.01),
            FakeDeal(ticket=213, position_id=77, symbol="EURUSD", type=0, entry=0,
                     reason=3, volume=0.01),
        ]
        mt5 = FakeMT5(history_result=deals)
        result = MODULE.collect_history(mt5, args(position_id=77, from_epoch_utc=None, to_epoch_utc=None))
        self.assertFalse(result["complete"])
        self.assertEqual(result["sourceRowCount"], 3)
        self.assertEqual(len(result["rows"]), 1)
        self.assertEqual(len(result["quarantinedRows"]), 2)
        self.assertEqual(result["completeness"], "POSITION_ID_FILTERED_WITH_QUARANTINE")

    def test_position_filter_none_is_source_error(self):
        mt5 = FakeMT5(history_result=None)
        result = MODULE.collect_history(mt5, args(position_id=77, from_epoch_utc=None, to_epoch_utc=None))
        self.assertEqual(result["status"], "SOURCE_ERROR")
        self.assertEqual(result["reason"], "HISTORY_API_RETURNED_NONE")

    def test_position_id_and_time_interval_cannot_be_mixed(self):
        with self.assertRaisesRegex(ValueError, "position_id_conflicts_with_time_interval"):
            MODULE.validate_args(args(position_id=77))

    def test_valid_empty_history_is_not_an_api_error(self):
        mt5 = FakeMT5(history_result=[])
        result = MODULE.collect_history(mt5, args())
        self.assertEqual(result["status"], "OK_EMPTY")
        self.assertEqual(result["sourceRowCount"], 0)
        self.assertTrue(mt5.history_called)

    def test_none_history_result_preserves_last_error(self):
        mt5 = FakeMT5(history_result=None)
        result = MODULE.collect_history(mt5, args())
        self.assertEqual(result["status"], "SOURCE_ERROR")
        self.assertEqual(result["reason"], "HISTORY_API_RETURNED_NONE")
        self.assertEqual(result["lastError"], [-2, "synthetic error"])

    def test_server_mismatch_stops_before_history_query(self):
        mt5 = FakeMT5(server="Other-Server", history_result=[])
        result = MODULE.collect_history(mt5, args())
        self.assertEqual(result["reason"], "EXPECTED_SERVER_MISMATCH")
        self.assertFalse(mt5.history_called)
        self.assertTrue(mt5.shutdown_called)

    def test_non_gold_symbol_is_rejected_before_terminal_initialization(self):
        mt5 = FakeMT5(history_result=[])
        with self.assertRaisesRegex(ValueError, "exact_xauusd_symbol_required"):
            MODULE.collect_history(mt5, args(symbol="EURUSD"))
        self.assertFalse(mt5.history_called)
        self.assertFalse(mt5.shutdown_called)

    def test_disconnected_terminal_stops_before_history_query(self):
        mt5 = FakeMT5(connected=False, history_result=[])
        result = MODULE.collect_history(mt5, args())
        self.assertEqual(result["reason"], "TERMINAL_NOT_CONNECTED")
        self.assertFalse(mt5.history_called)

    def test_initialization_failure_does_not_shutdown_uninitialized_session(self):
        mt5 = FakeMT5(history_result=[])
        mt5.initialized = False
        result = MODULE.collect_history(mt5, args())
        self.assertEqual(result["reason"], "MT5_INITIALIZE_FAILED")
        self.assertFalse(mt5.shutdown_called)

    def test_fingerprint_and_interval_validation_fail_closed(self):
        with self.assertRaisesRegex(ValueError, "invalid_account_fingerprint"):
            MODULE.validate_args(args(account_fingerprint="123456789"))
        with self.assertRaisesRegex(ValueError, "invalid_epoch_bounds"):
            MODULE.validate_args(args(to_epoch_utc=1796070000))
        with self.assertRaisesRegex(ValueError, "query_interval_exceeds_eight_days"):
            MODULE.validate_args(args(to_epoch_utc=1796070000 + 9 * 86400))

    def test_hmac_fingerprint_is_stable_and_login_is_not_emitted(self):
        mt5 = FakeMT5(history_result=[])
        key = "local-test-key-that-is-at-least-32-bytes"
        with patch.dict("os.environ", {"NEXORA_ACCOUNT_FINGERPRINT_KEY": key}):
            result = MODULE.collect_history(mt5, args(account_fingerprint=None))
            expected = MODULE._resolve_account_fingerprint(
                SimpleNamespace(server="OtetGroup-MT5", login=123456789),
                args(account_fingerprint=None),
            )
        self.assertRegex(result["account"]["accountFingerprint"], r"^sha256:[a-f0-9]{64}$")
        self.assertEqual(result["account"]["accountFingerprint"], expected)
        self.assertNotIn("login", result["account"])

    def test_missing_hmac_key_fails_before_history_query(self):
        mt5 = FakeMT5(history_result=[])
        with patch.dict("os.environ", {}, clear=True):
            result = MODULE.collect_history(mt5, args(account_fingerprint=None))
        self.assertEqual(result["reason"], "ACCOUNT_FINGERPRINT_KEY_UNAVAILABLE")
        self.assertFalse(mt5.history_called)
    def test_collector_does_not_expose_trading_or_lifecycle_actions(self):
        source = SCRIPT.read_text(encoding="utf-8")
        for forbidden in ("order_send", "order_check", "order_modify", "positions_get", "TRADE_ACTION"):
            self.assertNotIn(forbidden, source)
        for forbidden in ("tp1_reached", "risk_free_activated", "trailing_exit", "sl_hit", "gross_profit"):
            self.assertNotIn(forbidden, source)


if __name__ == "__main__":
    unittest.main()
