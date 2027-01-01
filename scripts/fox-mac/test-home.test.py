import plistlib
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent


class TestHome(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.info = self.root / "Fox.app/Contents/Info.plist"
        self.info.parent.mkdir(parents=True)
        self.write({"CFBundleExecutable": "FoxMac"})

    def write(self, info):
        self.info.write_bytes(plistlib.dumps(info))

    def run_it(self, folder):
        return subprocess.run([sys.executable, HERE / "test-home.py", self.root / "Fox.app", str(folder)],
                              capture_output=True, text=True)

    def test_the_app_itself_knows_its_folders(self):
        folder = self.root / "data"
        self.assertEqual(self.run_it(folder).returncode, 0)
        environment = plistlib.loads(self.info.read_bytes())["LSEnvironment"]
        for name in ("T3CODE_HOME", "T3CODE_DESKTOP_USER_DATA_DIR", "CODEX_HOME", "FOXDB_HOME"):
            self.assertTrue(environment[name].startswith(f"{folder}/"), name)
            self.assertTrue(Path(environment[name]).is_dir(), name)
        self.assertEqual(environment["T3CODE_TELEMETRY_ENABLED"], "false")

    def test_refuses_a_release_and_real_data(self):
        for folder in ("data", Path.home()):
            self.assertIn("own folder", self.run_it(folder).stderr)
        self.write({"FoxReleaseVersion": "2.0.0"})
        self.assertIn("release", self.run_it(self.root / "data").stderr)
        self.assertNotIn("LSEnvironment", plistlib.loads(self.info.read_bytes()))

    def test_the_build_script_refuses_it_for_a_release(self):
        result = subprocess.run(["bash", HERE / "build-app.sh"], capture_output=True, text=True, env={
            "PATH": "/usr/bin:/bin", "FOX_MAC_RELEASE_VERSION": "2.0.0", "FOX_MAC_TEST_HOME": str(self.root / "data")})
        self.assertEqual(result.returncode, 2, result.stderr)
        self.assertIn("FOX_MAC_TEST_HOME", result.stderr)


if __name__ == "__main__":
    unittest.main()
