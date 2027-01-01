#!/usr/bin/env python3
"""
Unit & Integration Tests for Zoar Setup Installation Engine (M6-01).

Covers:
  - Fresh rootless installation & desktop-file-validate verification
  - Streaming SHA-256 package integrity failure & rollback
  - Mid-extraction cancellation & full rollback preserving prior install
  - In-place upgrade/reinstall preserving user profiles, workspaces, and alarms
  - Existing user-local and system .deb installation detection
  - Unsafe installation directory rejection & archive traversal defense
  - Clean uninstall (API & generated uninstall-zoar.sh) preserving user profiles
"""

from __future__ import annotations

import hashlib
import json
import os
import pathlib
import shutil
import subprocess
import sys
import tarfile
import tempfile
import threading
import unittest

REPO_ROOT = pathlib.Path(__file__).resolve().parent.parent
SETUP_DIR = REPO_ROOT / "packaging" / "linux" / "setup"
if str(SETUP_DIR) not in sys.path:
    sys.path.insert(0, str(SETUP_DIR))

import installer_core as core  # noqa: E402


def _build_mock_payload(
    out_tar_xz: pathlib.Path,
    version: str = "153.9.0",
    commit: str = "testcommit1",
    extra_files: int = 30,
) -> str:
    """Create a realistic portable zoar-browser .tar.xz payload and return its SHA-256."""
    with tempfile.TemporaryDirectory(prefix="zoar-mock-src-") as tmp:
        root = pathlib.Path(tmp) / "zoar-browser"
        (root / "lib").mkdir(parents=True)
        (root / "share" / "applications").mkdir(parents=True)
        (root / "share" / "icons" / "hicolor" / "scalable" / "apps").mkdir(parents=True)
        (root / "share" / "icons" / "hicolor" / "48x48" / "apps").mkdir(parents=True)

        launcher = root / "zoar-browser"
        launcher.write_text("#!/usr/bin/env bash\necho zoar\n", encoding="utf-8")
        os.chmod(launcher, 0o755)

        meta = {
            "product": "Zoar Browser",
            "version": version,
            "productCommit": commit,
            "buildId": f"20261230000{extra_files:03d}",
        }
        (root / "lib" / "zoar-package-metadata.json").write_text(
            json.dumps(meta, indent=2) + "\n", encoding="utf-8"
        )
        for i in range(extra_files):
            (root / "lib" / f"chunk-{i:03d}.dat").write_bytes(b"zoar-payload-" * 64)

        desktop_in = (REPO_ROOT / "packaging" / "linux" / "zoar-browser.desktop.in").read_text(
            encoding="utf-8"
        )
        (root / "share" / "applications" / "zoar-browser.desktop.in").write_text(
            desktop_in, encoding="utf-8"
        )
        (root / "share" / "applications" / "zoar-browser.desktop").write_text(
            desktop_in.replace("@ZOAR_EXEC@", "zoar-browser"), encoding="utf-8"
        )

        svg_src = REPO_ROOT / "branding" / "unofficial" / "content" / "zoar-hidden-path-color.svg"
        shutil.copy2(
            svg_src,
            root / "share" / "icons" / "hicolor" / "scalable" / "apps" / "zoar-browser.svg",
        )
        png_src = REPO_ROOT / "branding" / "unofficial" / "default48.png"
        shutil.copy2(
            png_src,
            root / "share" / "icons" / "hicolor" / "48x48" / "apps" / "zoar-browser.png",
        )

        with tarfile.open(out_tar_xz, mode="w:xz") as tf:
            tf.add(root, arcname="zoar-browser")

    h = hashlib.sha256()
    h.update(out_tar_xz.read_bytes())
    return h.hexdigest()


class ZoarSetupInstallerTests(unittest.TestCase):
    def setUp(self):
        self.tmp = pathlib.Path(tempfile.mkdtemp(prefix="zoar-setup-test-"))
        self.xdg_data = self.tmp / "xdg-data"
        self.bin_dir = self.tmp / "bin"
        self.desktop_dir = self.tmp / "Desktop"
        self.install_dir = self.tmp / "opt" / "zoar-browser"
        self.payload_v1 = self.tmp / "zoar-v1.tar.xz"
        self.sha_v1 = _build_mock_payload(self.payload_v1, version="153.9.0", commit="commit-v1")

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def _seed_user_profile(self) -> pathlib.Path:
        profile = self.xdg_data / "zoar-browser" / "profiles" / "default"
        profile.mkdir(parents=True, exist_ok=True)
        (profile / "zoar-workspaces.json").write_text('{"workspaces":["Research"]}\n', encoding="utf-8")
        (profile / "zoar-focus-clock.json").write_text('{"alarms":[{"label":"Standup"}]}\n', encoding="utf-8")
        (profile / "prefs.js").write_text('user_pref("zoar.onboarding.completed", true);\n', encoding="utf-8")
        return profile

    def test_fresh_install_desktop_integration_and_uninstall_preserves_profile(self):
        profile = self._seed_user_profile()
        events = []
        result = core.install_zoar(
            core.InstallOptions(
                payload_tar_xz=self.payload_v1,
                expected_sha256=self.sha_v1,
                install_dir=self.install_dir,
                create_desktop_shortcut=True,
                system_integration=True,
                xdg_data_home=self.xdg_data,
                user_bin_dir=self.bin_dir,
                desktop_dir=self.desktop_dir,
            ),
            progress=lambda f, t, d: events.append((f, t, d)),
        )

        self.assertFalse(result.was_upgrade)
        self.assertEqual(result.sha256_verified, self.sha_v1)
        self.assertTrue((self.install_dir / "zoar-browser").is_file())
        self.assertTrue((self.install_dir / "uninstall-zoar.sh").is_file())
        self.assertTrue(result.desktop_entry_path.is_file())
        self.assertTrue(result.desktop_shortcut_path.is_file())
        self.assertTrue(result.symlink_path.is_symlink())
        self.assertEqual(result.symlink_path.resolve(), (self.install_dir / "zoar-browser").resolve())

        desktop_text = result.desktop_entry_path.read_text(encoding="utf-8")
        self.assertIn(f"Exec={self.install_dir / 'zoar-browser'} %u", desktop_text)
        self.assertNotIn("@ZOAR_EXEC@", desktop_text)

        if shutil.which("desktop-file-validate"):
            proc = subprocess.run(
                ["desktop-file-validate", str(result.desktop_entry_path)],
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertEqual(proc.returncode, 0, f"desktop-file-validate failed: {proc.stderr}")

        self.assertTrue(
            (self.xdg_data / "icons" / "hicolor" / "scalable" / "apps" / "zoar-browser.svg").is_file()
        )
        self.assertTrue(events and events[-1][0] == 1.0)

        # Uninstall via generated uninstall-zoar.sh must remove app & desktop files, NOT profile
        env = os.environ.copy()
        env["XDG_DATA_HOME"] = str(self.xdg_data)
        env["ZOAR_USER_BIN_DIR"] = str(self.bin_dir)
        subprocess.run([str(self.install_dir / "uninstall-zoar.sh")], env=env, check=True)

        self.assertFalse(self.install_dir.exists())
        self.assertFalse((self.xdg_data / "applications" / "zoar-browser.desktop").exists())
        self.assertFalse((self.bin_dir / "zoar-browser").exists())
        self.assertFalse((self.desktop_dir / "zoar-browser.desktop").exists())
        self.assertTrue((profile / "zoar-workspaces.json").is_file())
        self.assertTrue((profile / "zoar-focus-clock.json").is_file())

    def test_sha256_mismatch_fails_safely_without_touching_existing_install(self):
        # First install v1 cleanly
        core.install_zoar(
            core.InstallOptions(
                payload_tar_xz=self.payload_v1,
                expected_sha256=self.sha_v1,
                install_dir=self.install_dir,
                xdg_data_home=self.xdg_data,
                user_bin_dir=self.bin_dir,
                desktop_dir=self.desktop_dir,
            )
        )
        profile = self._seed_user_profile()

        with self.assertRaises(core.InstallError):
            core.install_zoar(
                core.InstallOptions(
                    payload_tar_xz=self.payload_v1,
                    expected_sha256="0" * 64,
                    install_dir=self.install_dir,
                    xdg_data_home=self.xdg_data,
                    user_bin_dir=self.bin_dir,
                    desktop_dir=self.desktop_dir,
                )
            )

        meta = json.loads((self.install_dir / "lib" / "zoar-package-metadata.json").read_text())
        self.assertEqual(meta["productCommit"], "commit-v1")
        self.assertTrue((profile / "zoar-workspaces.json").is_file())

    def test_cancel_during_upgrade_rolls_back_and_restores_previous_version(self):
        core.install_zoar(
            core.InstallOptions(
                payload_tar_xz=self.payload_v1,
                expected_sha256=self.sha_v1,
                install_dir=self.install_dir,
                xdg_data_home=self.xdg_data,
                user_bin_dir=self.bin_dir,
                desktop_dir=self.desktop_dir,
            )
        )
        payload_v2 = self.tmp / "zoar-v2.tar.xz"
        sha_v2 = _build_mock_payload(payload_v2, version="153.9.0", commit="commit-v2", extra_files=60)

        cancel_event = threading.Event()

        def on_progress(frac: float, _title: str, _detail: str):
            if frac >= 0.35:
                cancel_event.set()

        with self.assertRaises(core.InstallCancelled):
            core.install_zoar(
                core.InstallOptions(
                    payload_tar_xz=payload_v2,
                    expected_sha256=sha_v2,
                    install_dir=self.install_dir,
                    xdg_data_home=self.xdg_data,
                    user_bin_dir=self.bin_dir,
                    desktop_dir=self.desktop_dir,
                ),
                progress=on_progress,
                cancel_event=cancel_event,
            )

        # Previous v1 install must remain intact and zero leftover staging/backup dirs
        meta = json.loads((self.install_dir / "lib" / "zoar-package-metadata.json").read_text())
        self.assertEqual(meta["productCommit"], "commit-v1")
        leftovers = [p for p in self.install_dir.parent.iterdir() if ".zoar-" in p.name]
        self.assertEqual(leftovers, [])

    def test_upgrade_replaces_app_and_preserves_profile(self):
        profile = self._seed_user_profile()
        core.install_zoar(
            core.InstallOptions(
                payload_tar_xz=self.payload_v1,
                expected_sha256=self.sha_v1,
                install_dir=self.install_dir,
                xdg_data_home=self.xdg_data,
                user_bin_dir=self.bin_dir,
                desktop_dir=self.desktop_dir,
            )
        )

        # Verify detection of existing user-local install & optional system .deb
        mock_sys_deb = self.tmp / "mock-opt-zoar"
        (mock_sys_deb / "lib").mkdir(parents=True)
        (mock_sys_deb / "zoar-browser").write_text("#!/bin/sh\n", encoding="utf-8")
        (mock_sys_deb / "lib" / "zoar-package-metadata.json").write_text(
            json.dumps({"version": "153.9.0"}), encoding="utf-8"
        )
        detected = core.detect_existing_installations(
            candidate_user_dir=self.install_dir,
            xdg_data_home=self.xdg_data,
            system_deb_dir=mock_sys_deb,
        )
        self.assertEqual(detected.user_local_dir, self.install_dir)
        self.assertEqual(detected.user_local_commit, "commit-v1")
        self.assertTrue(detected.system_deb_present)
        self.assertTrue(detected.user_profile_exists)

        payload_v2 = self.tmp / "zoar-v2.tar.xz"
        sha_v2 = _build_mock_payload(payload_v2, version="153.9.0", commit="commit-v2")
        res = core.install_zoar(
            core.InstallOptions(
                payload_tar_xz=payload_v2,
                expected_sha256=sha_v2,
                install_dir=self.install_dir,
                xdg_data_home=self.xdg_data,
                user_bin_dir=self.bin_dir,
                desktop_dir=self.desktop_dir,
            )
        )
        self.assertTrue(res.was_upgrade)
        self.assertEqual(res.metadata["productCommit"], "commit-v2")
        self.assertEqual(
            (profile / "zoar-workspaces.json").read_text(encoding="utf-8"),
            '{"workspaces":["Research"]}\n',
        )

        # Also test Python uninstall_zoar API preserves profile
        removed = core.uninstall_zoar(
            self.install_dir,
            xdg_data_home=self.xdg_data,
            user_bin_dir=self.bin_dir,
            desktop_dir=self.desktop_dir,
        )
        self.assertTrue(removed["installDirRemoved"])
        self.assertTrue(removed["userProfilePreserved"])
        self.assertTrue((profile / "zoar-workspaces.json").is_file())

    def test_validate_install_dir_rejects_unsafe_and_non_empty_foreign_paths(self):
        for bad in (
            pathlib.Path("/"),
            pathlib.Path.home(),
            pathlib.Path.home() / ".mozilla" / "firefox",
            self.xdg_data / "zoar-browser",
            self.xdg_data / "zoar-browser" / "profiles" / "default",
        ):
            ok, msg = core.validate_install_dir(bad, self.xdg_data)
            self.assertFalse(ok, f"Should reject unsafe path: {bad}")
            self.assertTrue(msg)

        foreign = self.tmp / "user-docs"
        foreign.mkdir()
        (foreign / "notes.txt").write_text("important\n", encoding="utf-8")
        ok, _msg = core.validate_install_dir(foreign, self.xdg_data)
        self.assertFalse(ok, "Should reject non-empty directory that is not a Zoar install")

    def test_safe_tar_members_blocks_path_traversal(self):
        evil_tar = self.tmp / "evil.tar.xz"
        with tarfile.open(evil_tar, mode="w:xz") as tf:
            ti = tarfile.TarInfo("../escape.txt")
            ti.size = 4
            import io
            tf.addfile(ti, io.BytesIO(b"nope"))

        h = hashlib.sha256(evil_tar.read_bytes()).hexdigest()
        with self.assertRaises(core.InstallError):
            core.install_zoar(
                core.InstallOptions(
                    payload_tar_xz=evil_tar,
                    expected_sha256=h,
                    install_dir=self.install_dir,
                    xdg_data_home=self.xdg_data,
                    user_bin_dir=self.bin_dir,
                    desktop_dir=self.desktop_dir,
                )
            )
        self.assertFalse(self.install_dir.exists())


if __name__ == "__main__":
    unittest.main()
