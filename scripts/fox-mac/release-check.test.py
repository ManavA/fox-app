import gzip
import json
import os
import plistlib
import runpy
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

from decision_runner import LIBRARIES

HERE = Path(__file__).resolve().parent
VERSION = json.loads((Path(__file__).resolve().parents[2] / "apps/desktop/package.json").read_bytes())["version"]
MAIN = "apps/desktop/dist-electron/main.cjs"
RENDERER = "apps/server/dist/client"
write_asar = runpy.run_path(str(HERE / "check-permissions.test.py"))["write_asar"]


class ReleaseCheckTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.scripts = self.root / "scripts"
        dest = self.scripts / "fox-mac"
        dest.mkdir(parents=True)
        shutil.copy(HERE.parent / "fox-release-check.sh", self.scripts)
        for name in ("release-check.py", "decision_runner.py", "check-permissions.py", "entitlements.plist", "app-update.yml"):
            shutil.copy(HERE / name, dest)
        for package in ("apps/server", "apps/web", "apps/desktop", "packages/contracts"):
            folder = self.root / package
            folder.mkdir(parents=True)
            (folder / "package.json").write_text(json.dumps({"version": VERSION}))
        (self.root / "pnpm-lock.yaml").write_text("lockfileVersion: '9.0'\n")
        self.picture = self.root / "docs/images/fox.webp"
        self.picture.parent.mkdir(parents=True)
        self.picture.write_bytes(b"image")
        (self.root / "README.md").write_text("![Fox chat](./docs/images/fox.webp)\n")
        self.app = self.root / "Fox.app"
        self.resources = self.app / "Contents/Resources"
        self.info = self.app / "Contents/Info.plist"
        self.info.parent.mkdir(parents=True)
        self.info.write_bytes(plistlib.dumps({
            "CFBundleShortVersionString": "2.0.0",
            "CFBundleVersion": "2.0.0",
            "FoxReleaseVersion": VERSION,
            "NSScreenCaptureUsageDescription": "Fox captures windows.",
            "NSMicrophoneUsageDescription": "Fox records audio.",
        }))
        executable = self.info.parent / "MacOS/Fox"
        executable.parent.mkdir()
        executable.write_bytes(bytes.fromhex("cffaedfe0c000001"))
        for name in (
            "LICENSE", "NOTICE", "TRADEMARK.md", "LICENSE.electron.txt",
            "foxdb/LICENSE", "foxdb/fox", "foxdb/foxd", "foxdb/skill/SKILL.md",
        ):
            file = self.resources / name
            file.parent.mkdir(parents=True, exist_ok=True)
            file.write_text("Bundled resource.\n")
            file.chmod(0o755)
        (self.resources / "LICENSES.chromium.html.gz").write_bytes(gzip.compress(b"Bundled resource."))
        shutil.copy(HERE / "app-update.yml", self.resources)
        helper = self.resources / "computer-control/t3-computer-control"
        helper.parent.mkdir()
        helper.write_bytes(b"draggingSession:endedAtPoint:operation:\0notNow")
        helper.chmod(0o755)
        self.runner = self.resources / "decision-runner"
        self.runner.mkdir()
        for name in ("llama-server", *LIBRARIES):
            binary = self.runner / name
            file_type = 2 if name == "llama-server" else 6
            binary.write_bytes(bytes.fromhex("cffaedfe0c00000100000000") + file_type.to_bytes(4, "little"))
            binary.chmod(0o755)
        (self.runner / "LICENSE").write_text("Runner license.")
        self.write_app()

    def write_app(self, *, version=VERSION, web_version=VERSION, offer=True, chunk=b""):
        write_asar(self.resources / "app.asar", {
            "package.json": json.dumps({"version": version}).encode(),
            MAIN: b"--permission-card permission-card-open notNow",
            f"{RENDERER}/index.html": (
                f'<meta name="fox-version" content="{web_version}">'
                '<script src="/assets/main.js"></script>'
            ).encode(),
            f"{RENDERER}/assets/main.js.gz": gzip.compress((
                b"data-mac-permission-offer" if offer else b""
            ) + version.encode() + chunk),
        })

    def check(self, error=None):
        result = subprocess.run(
            ["bash", str(self.scripts / "fox-release-check.sh"), "--app", str(self.app)],
            env={**os.environ, "FOX_BUILD_USER": "fixture_builder"},
            capture_output=True, text=True,
        )
        if error is None:
            self.assertEqual(result.returncode, 0, result.stderr)
        else:
            self.assertNotEqual(result.returncode, 0)
            self.assertIn(error, result.stderr)

    def test_accepts_release(self):
        self.check()

    def test_refuses_the_folders_of_a_test_app(self):
        info = plistlib.loads(self.info.read_bytes())
        info["LSEnvironment"] = {"T3CODE_HOME": "/sample/home"}
        self.info.write_bytes(plistlib.dumps(info))
        self.check("LSEnvironment")

    def test_native_release_identity_and_resources(self):
        (self.resources / "app.asar").unlink()
        executable = self.info.parent / "MacOS/FoxMac"
        executable.write_bytes(bytes.fromhex("cffaedfe0c000001") + b"--permission-card permission-card-open "
                               b"Go back to Fox. It can open System Settings anew.")
        executable.chmod(0o755)
        info = plistlib.loads(self.info.read_bytes())
        info.update(CFBundleIdentifier="com.foxapp.desktop", CFBundleName="Fox",
                    CFBundleExecutable="FoxMac", FoxReleaseVersion="2.0.0-beta.6")
        self.info.write_bytes(plistlib.dumps(info))
        for name in ("engine/server/bin.mjs", "engine/bin/node", "engine/import-desktop.mjs",
                     "engine/server/client/third-party-licenses.json", "Fox-LICENSE", "Ghostty-LICENSE"):
            resource = self.resources / name
            resource.parent.mkdir(parents=True, exist_ok=True)
            resource.write_text("Native resource.\n")
        self.check("ShipIt")
        opener = self.info.parent / "Frameworks/Squirrel.framework/Resources/ShipIt"
        opener.parent.mkdir(parents=True)
        opener.write_text("Opener.\n")
        opener.chmod(0o755)
        self.check()
        info["CFBundleIdentifier"] = "com.foxapp.native"
        self.info.write_bytes(plistlib.dumps(info))
        self.check("CFBundleIdentifier")
    def test_rejects_release_without_runner(self):
        shutil.rmtree(self.runner)
        self.check("missing Contents/Resources/decision-runner")

    def test_rejects_manifest_version(self):
        (self.root / "apps/web/package.json").write_text('{"version":"0.1.18"}')
        self.check("apps/web/package.json")

    def test_rejects_packaged_version(self):
        self.write_app(version="0.1.18")
        self.check("app.asar/package.json")

    def test_rejects_mismatched_web_build(self):
        self.write_app(web_version="0.1.18")
        self.check("packaged web version")

    def test_rejects_missing_picture(self):
        self.picture.unlink()
        self.check("docs/images/fox.webp")

    def test_rejects_missing_permission_offer(self):
        self.write_app(offer=False)
        self.check("permission startup offer")

    def test_rejects_missing_notice(self):
        (self.resources / "NOTICE").unlink()
        self.check("Contents/Resources/NOTICE")

    def test_rejects_other_update_feed(self):
        (self.resources / "app-update.yml").write_text("provider: github\nowner: other\nrepo: app\n")
        self.check("app-update.yml")

    def test_rejects_build_for_mock_updates(self):
        (self.resources / "app-update.yml").write_text("provider: generic\nurl: http://localhost:3000\n")
        self.check("app-update.yml")

    def test_rejects_missing_foxdb_executable(self):
        (self.resources / "foxdb/foxd").unlink()
        self.check("missing executable Contents/Resources/foxdb/foxd")

    def test_rejects_non_arm64_app(self):
        executable = self.info.parent / "MacOS/Fox"
        executable.write_bytes(bytes.fromhex("cffaedfe07000001"))
        self.check("Apple silicon")

    def test_rejects_unverified_disk_image(self):
        dmg = self.root / "Fox.dmg"
        dmg.touch()
        result = subprocess.run(
            ["bash", str(self.scripts / "fox-release-check.sh"), "--app", str(self.app), "--dmg", str(dmg)],
            capture_output=True, text=True,
        )
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("either --app or --dmg", result.stderr)

    def test_reports_each_failed_mac_signature_check(self):
        tools = self.root / "tools"
        tools.mkdir()
        for command, body in {
            "uname": "echo Darwin",
            "codesign": '[ "$FOX_FAIL_CHECK" != codesign ]',
            "spctl": '[ "$FOX_FAIL_CHECK" != spctl ]',
            "xcrun": '[ "$FOX_FAIL_CHECK" != stapler ]',
        }.items():
            file = tools / command
            file.write_text("#!/bin/sh\n" + body + "\n")
            file.chmod(0o755)
        dmg = self.root / "Fox.dmg"
        dmg.touch()
        for check in ("codesign", "spctl", "stapler"):
            with self.subTest(check=check):
                result = subprocess.run(
                    ["bash", str(self.scripts / "fox-release-check.sh"), "--dmg", str(dmg)],
                    env={**os.environ, "FOX_FAIL_CHECK": check, "PATH": str(tools) + os.pathsep + os.environ["PATH"]},
                    capture_output=True, text=True,
                )
                self.assertNotEqual(result.returncode, 0)
                self.assertIn(f"DMG failed {check}", result.stderr)

    def test_rejects_an_app_over_the_size_limit(self):
        with (self.resources / "extra.bin").open("wb") as extra:
            extra.truncate(1024 ** 3)
        self.check("over its limit")

    def test_rejects_build_path(self):
        (self.resources / "foxdb/fox").write_bytes(f"panic at {Path.home()}/checkout/src/main.rs\0".encode())
        self.check("foxdb/fox")

    def test_rejects_build_path_in_a_packed_file(self):
        self.write_app(chunk=f"{Path.home()}/checkout/main.ts".encode())
        self.check("app.asar/apps/server/dist/client/assets/main.js.gz")

    def test_rejects_build_user(self):
        (self.resources / "foxdb/foxd").write_bytes(b"compiled by fixture_builder\0")
        self.check("foxdb/foxd")


if __name__ == "__main__":
    unittest.main()
