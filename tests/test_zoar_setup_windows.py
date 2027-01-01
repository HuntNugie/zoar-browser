from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch


sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "scripts"))
import package_native


class WindowsPackageChannelTests(unittest.TestCase):
    def test_candidate_locks_mcp_gate_even_for_existing_qa_profiles(self):
        with tempfile.TemporaryDirectory() as stage, patch.object(
            package_native, "build_windows_mcp_companion"
        ) as companion:
            runtime = Path(stage) / "runtime"
            runtime.mkdir()
            config = runtime / "zoar.cfg"
            config.write_text('// AutoConfig\ndefaultPref("app.update.enabled", false);\n')

            package_native.configure_windows_mcp(Path(stage), runtime, Path(stage), False)

            companion.assert_not_called()
            prefs = config.read_text()
            self.assertIn('lockPref("zoar.mcp.windows.enabled", false);', prefs)
            self.assertNotIn('defaultPref("zoar.mcp.windows.enabled", true);', prefs)
            self.assertIn('defaultPref("app.update.enabled", false);', prefs)

    def test_internal_qa_still_bundles_companion_without_locking_the_gate(self):
        with tempfile.TemporaryDirectory() as stage, patch.object(
            package_native, "build_windows_mcp_companion"
        ) as companion:
            root = Path(stage)
            package_native.configure_windows_mcp(root, root, root, True)

            companion.assert_called_once_with(root, root, root)
            prefs = (root / "zoar.cfg").read_text()
            self.assertIn('defaultPref("zoar.mcp.windows.enabled", true);', prefs)
            self.assertNotIn('lockPref("zoar.mcp.windows.enabled", false);', prefs)

    def test_go_notices_match_the_distributed_components(self):
        with tempfile.TemporaryDirectory() as stage:
            root = Path(stage)
            goroot = root / "go"
            module = root / "x-sys"
            for directory, notice in ((goroot, "Go notice"), (module, "Module notice")):
                directory.mkdir()
                (directory / "LICENSE").write_text(notice)

            for qa_enabled in (False, True):
                with self.subTest(qa_enabled=qa_enabled), patch.object(
                    package_native, "run", side_effect=[str(goroot), str(module)]
                ) as run:
                    notices = root / f"notices-{qa_enabled}"
                    notices.mkdir()
                    package_native.copy_windows_go_notices(notices, root, qa_enabled)

                    self.assertEqual((notices / "LICENSE-Go").read_text(), "Go notice")
                    self.assertEqual((notices / "LICENSE-Go-x-sys").exists(), qa_enabled)
                    self.assertEqual(run.call_count, 2 if qa_enabled else 1)
