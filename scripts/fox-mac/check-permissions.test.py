import json
import plistlib
import struct
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

CHECK = Path(__file__).with_name("check-permissions.py")
MAIN = "apps/desktop/dist-electron/main.cjs"
RENDERER = "apps/server/dist/client"
HELPER = "Contents/Resources/computer-control/t3-computer-control"
USAGE = ("NSScreenCaptureUsageDescription", "NSMicrophoneUsageDescription")
AUDIO = "com.apple.security.device.audio-input"


def write_asar(path, files):
    contents = b""
    header = {"files": {}}
    for name, data in files.items():
        directories = name.split("/")
        node = header
        for part in directories[:-1]:
            node = node["files"].setdefault(part, {"files": {}})
        node["files"][directories[-1]] = {"size": len(data), "offset": str(len(contents))}
        contents += data
    encoded = json.dumps(header).encode()
    padded = encoded + b"\0" * (-len(encoded) % 4)
    size = struct.pack("<4I", 4, 8 + len(padded), 4 + len(padded), len(encoded))
    path.write_bytes(size + padded + contents)


class PermissionBundleTest(unittest.TestCase):
    def check(self, missing=None, *, blank=False):
        with tempfile.TemporaryDirectory() as tmp:
            app = Path(tmp) / "Fox.app"
            resources = app / "Contents/Resources"
            resources.mkdir(parents=True)
            usage = {key: "Fox needs this permission." for key in USAGE}
            if missing in usage:
                if blank:
                    usage[missing] = " "
                else:
                    del usage[missing]
            (app / "Contents/Info.plist").write_bytes(plistlib.dumps(usage))
            entitlements = Path(tmp) / "entitlements.plist"
            signing = {AUDIO: True}
            if missing == AUDIO:
                if blank:
                    signing[AUDIO] = False
                else:
                    del signing[AUDIO]
            entitlements.write_bytes(plistlib.dumps(signing))
            if missing != "app.asar":
                main = b'["--permission-card","permission-card-open"'
                if missing != MAIN + ":notNow":
                    main += b',"notNow"'
                files = {} if missing == MAIN else {MAIN: main + b"]"}
                files[f"{RENDERER}/index.html"] = b'<script type="module" src="/assets/index-test.js"></script>'
                files[f"{RENDERER}/assets/index-test.js"] = b'import "./app-test.js";'
                chunk = "orphan-test.js" if missing == "startup offer" else "app-test.js"
                files[f"{RENDERER}/assets/{chunk}"] = b'const x = "data-mac-permission-offer";'
                write_asar(resources / "app.asar", files)
            if missing != HELPER:
                helper = app / HELPER
                helper.parent.mkdir()
                markers = [b"helper"]
                if missing != "draggingSession":
                    markers.append(b"draggingSession:endedAtPoint:operation:")
                if missing != HELPER + ":notNow":
                    markers.append(b"notNow")
                helper.write_bytes(b"\0".join(markers))
                helper.chmod(0o755)
            return subprocess.run(
                [sys.executable, str(CHECK), str(app), str(entitlements)],
                capture_output=True,
                text=True,
            )

    def test_accepts_a_complete_bundle(self):
        result = self.check()
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_rejects_each_missing_part(self):
        for part in ("app.asar", MAIN, HELPER, "draggingSession", *USAGE, AUDIO):
            with self.subTest(part=part):
                result = self.check(part)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn(part, result.stderr)

    def test_rejects_blank_usage_and_disabled_entitlement(self):
        for part in (*USAGE, AUDIO):
            with self.subTest(part=part):
                result = self.check(part, blank=True)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn(part, result.stderr)

    def test_rejects_stale_renderer(self):
        result = self.check("startup offer")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("startup offer", result.stderr)

    def test_rejects_stale_card_code(self):
        for part in (MAIN, HELPER):
            with self.subTest(part=part):
                result = self.check(part + ":notNow")
                self.assertNotEqual(result.returncode, 0)
                self.assertIn("notNow", result.stderr)


if __name__ == "__main__":
    unittest.main()
