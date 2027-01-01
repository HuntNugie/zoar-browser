"""Regression tests for ownership of the graphical installer's extraction."""

import hashlib
import io
import os
from pathlib import Path
import signal
import subprocess
import tarfile
import tempfile
import time
import unittest


STUB = Path(__file__).resolve().parents[1] / "packaging/linux/setup/setup-stub.sh"
PAYLOAD = b"synthetic installer payload"
WIZARD = b"""
import os
from pathlib import Path
import signal
import sys

root = Path(__file__).resolve().parent
assert root.stat().st_mode & 0o777 == 0o700
payload = root / 'payload.tar.xz'
assert payload.is_file()
if '--wait-for-signal' not in sys.argv:
    sys.exit(int(sys.argv[-1]))

def on_signal(_number, _frame):
    assert payload.is_file()
    Path(os.environ['QA_FINISHED']).write_text('finished')
    sys.exit(0)

signal.signal(signal.SIGTERM, on_signal)
Path(os.environ['QA_READY']).write_text(str(root))
while True:
    signal.pause()
"""


@unittest.skipUnless(os.getuid() != 0, "Zoar Setup requires a regular user")
class SetupStubTests(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.root = Path(scratch.name)
        self.env = {
            **os.environ,
            "TMPDIR": str(self.root),
            "QA_READY": str(self.root / "ready"),
            "QA_FINISHED": str(self.root / "finished"),
        }
        self.sibling = self.root / "zoar-setup-existing"
        self.sibling.mkdir()
        (self.sibling / "profile-marker").write_text("keep")
        self.stub = self.root / "zoar-test-setup.run"

    def make_bundle(self, checksum=None):
        if checksum is None:
            checksum = hashlib.sha256(PAYLOAD).hexdigest()
        stub = STUB.read_text().replace("@ZOAR_VERSION@", "153.9.0")
        stub = stub.replace("@PAYLOAD_SHA256@", checksum).replace("@PAYLOAD_FILENAME@", "payload.tar.xz")
        with self.stub.open("wb") as file:
            file.write(stub.encode())
            with tarfile.open(fileobj=file, mode="w|") as archive:
                for name, body in (("payload.tar.xz", PAYLOAD), ("zoar_setup.py", WIZARD)):
                    entry = tarfile.TarInfo(name)
                    entry.size = len(body)
                    archive.addfile(entry, io.BytesIO(body))
        self.stub.chmod(0o700)

    def assert_only_sibling_remains(self):
        self.assertEqual(list(self.root.glob("zoar-setup-*")), [self.sibling])
        self.assertEqual((self.sibling / "profile-marker").read_text(), "keep")

    def test_normal_and_error_exit_remove_only_own_extraction(self):
        self.make_bundle()
        for status in (0, 19):
            with self.subTest(status=status):
                result = subprocess.run([str(self.stub), str(status)], env=self.env, timeout=10)
                self.assertEqual(result.returncode, status)
                self.assert_only_sibling_remains()

    def test_verify_only_removes_extraction_on_success_and_mismatch(self):
        for checksum, status in ((None, 0), ("0" * 64, 1)):
            with self.subTest(status=status):
                self.make_bundle(checksum)
                result = subprocess.run(
                    [str(self.stub), "--verify-only"], env=self.env, capture_output=True, timeout=10
                )
                self.assertEqual(result.returncode, status, result.stderr)
                self.assert_only_sibling_remains()

    def test_termination_waits_for_wizard_before_removing_payload(self):
        self.make_bundle()
        process = subprocess.Popen(
            [str(self.stub), "--wait-for-signal"], env=self.env, start_new_session=True
        )
        try:
            ready = self.root / "ready"
            deadline = time.monotonic() + 10
            while not ready.exists() and process.poll() is None and time.monotonic() < deadline:
                time.sleep(0.025)
            self.assertTrue(ready.exists(), "fixture wizard did not start")
            process.terminate()
            self.assertEqual(process.wait(timeout=10), 143)
            self.assertEqual((self.root / "finished").read_text(), "finished")
            self.assert_only_sibling_remains()
        finally:
            if process.poll() is None:
                os.killpg(process.pid, signal.SIGKILL)
                process.wait()
