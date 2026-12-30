import hashlib
import io
import os
import tarfile
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from decision_runner import check_payload, check_signatures, stage

EXECUTABLE = bytes.fromhex("cffaedfe0c0000010000000002000000")
LIBRARY = bytes.fromhex("cffaedfe0c0000010000000006000000")
LIBRARIES = (
    "libllama-server-impl.dylib", "libllama-common.1.dylib", "libmtmd.1.dylib",
    "libllama.1.dylib", "libggml.1.dylib", "libggml-cpu.1.dylib",
    "libggml-blas.1.dylib", "libggml-metal.1.dylib", "libggml-rpc.1.dylib",
    "libggml-base.1.dylib",
)


class DecisionRunnerTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.archive = self.root / "runner.tar.gz"

        def add(tar, name, data):
            entry = tarfile.TarInfo(f"llama-fixture/{name}")
            entry.size = len(data)
            tar.addfile(entry, io.BytesIO(data))

        with tarfile.open(self.archive, "w:gz") as tar:
            add(tar, "llama-server", EXECUTABLE)
            add(tar, "llama-cli", EXECUTABLE)
            add(tar, "LICENSE", b"license")
            for name in LIBRARIES:
                target = f"real-{name}"
                add(tar, target, LIBRARY)
                link = tarfile.TarInfo(f"llama-fixture/{name}")
                link.type = tarfile.SYMTYPE
                link.linkname = target
                tar.addfile(link)
        data = self.archive.read_bytes()
        self.pin = {"bytes": len(data), "sha256": hashlib.sha256(data).hexdigest()}
        self.resources = self.root / "Resources"

    def test_stages_only_server_libraries_and_license(self):
        stage(self.resources, "fixture", self.pin, self.archive)
        payload = self.resources / "decision-runner"
        self.assertEqual({file.name for file in payload.iterdir()}, {"llama-server", "LICENSE", *LIBRARIES})
        for library in LIBRARIES:
            file = payload / library
            self.assertEqual(file.read_bytes(), LIBRARY)
            self.assertFalse(file.is_symlink())
        check_payload(self.resources)

    def test_refuses_wrong_hash_before_staging(self):
        self.pin["sha256"] = "0" * 64
        with self.assertRaisesRegex(ValueError, "SHA-256"):
            stage(self.resources, "fixture", self.pin, self.archive)
        self.assertFalse((self.resources / "decision-runner").exists())


    def test_verifies_nested_signatures_against_the_app(self):
        app = self.root / "Fox.app"
        stage(app / "Contents/Resources", "fixture", self.pin, self.archive)
        codesign = self.root / "codesign"
        codesign.write_text("""#!/bin/sh
case "$1" in
    --verify) exit 0 ;;
    -dvv)
        identity=Fox
        if [ "${2##*/}" = libllama.1.dylib ]; then identity="$FOX_FIXTURE_IDENTITY"; fi
        printf 'Authority=%s\nTeamIdentifier=ABC123\nflags=0x10000(runtime)\nTimestamp=Fixture\n' "$identity" >&2
        ;;
esac
""")
        codesign.chmod(0o755)
        with patch.dict(os.environ, {"PATH": f"{self.root}:{os.environ['PATH']}", "FOX_FIXTURE_IDENTITY": "Fox"}):
            check_signatures(app)
            os.environ["FOX_FIXTURE_IDENTITY"] = "Other"
            with self.assertRaisesRegex(ValueError, r"libllama\.1\.dylib needs the app's signing identity"):
                check_signatures(app)


if __name__ == "__main__":
    unittest.main()
