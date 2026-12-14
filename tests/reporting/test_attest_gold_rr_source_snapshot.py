import hashlib
import tempfile
import unittest
from pathlib import Path

from scripts.reporting.attest_gold_rr_source_snapshot import attest_source_tree, git_blob_sha1


class GoldSourceAttestationTests(unittest.TestCase):
    def test_exact_source_blob_matches_and_expected_config_values(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            files = {
                "scripts/run_sp2l_v3_1_xauusd_forward_test.py": b"# wrapper fixture\n",
                "scripts/sp2l_v3_1_rr4_act40_config.py": (
                    b"TP_R = 4.0\nXAU_PIP_SIZE_PRICE = 0.1\n"
                ),
                "scripts/run_sp2l_author_replica_multi_symbol_forward_test.py": b"# runner fixture\n",
            }
            expected = {}
            for relative, payload in files.items():
                path = root / relative
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_bytes(payload)
                expected[relative] = git_blob_sha1(payload)
            result = attest_source_tree(root, expected)
            self.assertEqual(result["source_status"], "ATTESTED_AUDITED_SNAPSHOT")
            self.assertFalse(result["runner_code_executed"])
            self.assertFalse(result["mt5_connected"])
            self.assertFalse(result["files_modified"])
            self.assertEqual(result["config"]["TP_R"]["actual"], "4.0")
            self.assertEqual(result["config"]["XAU_PIP_SIZE_PRICE"]["actual"], "0.1")

    def test_changed_file_is_not_attested(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            relative = "scripts/sp2l_v3_1_rr4_act40_config.py"
            path = root / relative
            path.parent.mkdir(parents=True)
            path.write_text("TP_R = 4.0\nXAU_PIP_SIZE_PRICE = 0.1\n", encoding="utf-8")
            expected = {relative: "0" * 40}
            result = attest_source_tree(root, expected)
            self.assertEqual(result["source_status"], "NOT_ATTESTED")
            self.assertEqual(result["files"][0]["status"], "MISMATCH")

    def test_missing_source_file_is_not_treated_as_match(self):
        with tempfile.TemporaryDirectory() as directory:
            result = attest_source_tree(Path(directory), {
                "scripts/missing.py": "0" * 40,
                "scripts/sp2l_v3_1_rr4_act40_config.py": "1" * 40,
            })
            self.assertEqual(result["source_status"], "NOT_ATTESTED")
            self.assertEqual(result["files"][0]["status"], "MISSING")

    def test_config_mismatch_blocks_attestation_even_if_blob_matches(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            relative = "scripts/sp2l_v3_1_rr4_act40_config.py"
            payload = b"TP_R = 1.0\nXAU_PIP_SIZE_PRICE = 0.1\n"
            path = root / relative
            path.parent.mkdir(parents=True)
            path.write_bytes(payload)
            result = attest_source_tree(root, {relative: git_blob_sha1(payload)})
            self.assertEqual(result["source_status"], "NOT_ATTESTED")
            self.assertEqual(result["config"]["TP_R"]["status"], "MISMATCH")


if __name__ == "__main__":
    unittest.main()
