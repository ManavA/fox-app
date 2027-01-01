import argparse
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile
import urllib.request
from pathlib import Path, PurePosixPath

DIRECTORY = "decision-runner"
SERVER = "llama-server"
LIBRARIES = (
    "libllama-server-impl.dylib",
    "libllama-common.1.dylib",
    "libmtmd.1.dylib",
    "libllama.1.dylib",
    "libggml.1.dylib",
    "libggml-cpu.1.dylib",
    "libggml-blas.1.dylib",
    "libggml-metal.1.dylib",
    "libggml-rpc.1.dylib",
    "libggml-base.1.dylib",
)
BINARIES = (SERVER, *LIBRARIES)
PAYLOAD = (*BINARIES, "LICENSE")
CATALOG = Path(__file__).resolve().parents[2] / "apps/server/src/decisionEngine/runnerCatalog.json"


def check_payload(resources):
    payload = resources / DIRECTORY
    if payload.is_symlink() or not payload.is_dir():
        raise ValueError(f"missing Contents/Resources/{DIRECTORY}")
    for name in PAYLOAD:
        file = payload / name
        if file.is_symlink() or not file.is_file() or not file.stat().st_size:
            raise ValueError(f"missing regular file Contents/Resources/{DIRECTORY}/{name}")
        if name in BINARIES:
            file_type = 2 if name == SERVER else 6
            with file.open("rb") as binary:
                header = binary.read(16)
            if (header[:8] != bytes.fromhex("cffaedfe0c000001")
                    or header[12:] != file_type.to_bytes(4, "little")):
                raise ValueError(f"{DIRECTORY}/{name} must be an arm64 Mach-O")
    if not os.access(payload / SERVER, os.X_OK):
        raise ValueError(f"{DIRECTORY}/{SERVER} is not executable")
    if extra := {file.name for file in payload.iterdir()} - set(PAYLOAD):
        raise ValueError(f"unexpected {DIRECTORY} files: {', '.join(sorted(extra))}")


def regular_member(tar, folder, name):
    seen = set()
    while name not in seen:
        seen.add(name)
        member = tar.getmember(f"{folder}/{name}")
        if member.isfile():
            return member
        if not member.issym() or PurePosixPath(member.linkname).name != member.linkname:
            break
        name = member.linkname
    raise ValueError(f"invalid archive member: {member.name}")


def stage(resources, tag, pin, archive=None):
    resources.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=resources) as scratch:
        temp = Path(scratch)
        if archive is None:
            archive = temp / pin["name"]
            with urllib.request.urlopen(pin["url"], timeout=60) as response, archive.open("wb") as output:
                shutil.copyfileobj(response, output)
        with archive.open("rb") as source:
            digest = hashlib.sha256()
            if archive.stat().st_size == pin["bytes"]:
                while chunk := source.read(1024 * 1024):
                    digest.update(chunk)
            if digest.hexdigest() != pin["sha256"]:
                raise ValueError("pinned runner archive does not match its size and SHA-256")
            source.seek(0)
            with tarfile.open(fileobj=source, mode="r:gz") as tar:
                payload = temp / DIRECTORY
                payload.mkdir()
                for name in PAYLOAD:
                    member = regular_member(tar, f"llama-{tag}", name)
                    file = payload / name
                    with tar.extractfile(member) as item, file.open("wb") as output:
                        shutil.copyfileobj(item, output)
                    file.chmod(0o755 if name == SERVER else 0o644)
        check_payload(temp)
        payload.rename(resources / DIRECTORY)


def check_signatures(app):
    resources = app / "Contents/Resources"
    check_payload(resources)

    def signature(file):
        result = subprocess.run(["codesign", "-dvv", str(file)], capture_output=True, text=True, check=True)
        return result.stderr

    def identity(signature):
        return re.findall(r"^(?:Authority|TeamIdentifier)=.+$", signature, re.MULTILINE)

    signing_identity = identity(signature(app))
    for name in BINARIES:
        binary = resources / DIRECTORY / name
        subprocess.run(["codesign", "--verify", "--strict", str(binary)], check=True)
        details = signature(binary)
        if ("(runtime)" not in details or "\nTimestamp=" not in details
                or not signing_identity or identity(details) != signing_identity):
            raise ValueError(f"{DIRECTORY}/{name} needs the app's signing identity, hardened runtime and timestamp")
        entitlements = subprocess.check_output(["codesign", "-d", "--entitlements", "-", str(binary)])
        if b"com.apple.security.cs.disable-library-validation" in entitlements:
            raise ValueError(f"{DIRECTORY}/{name} disables library validation")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("command", choices=("stage", "check", "verify-signatures"))
    parser.add_argument("path", type=Path)
    args = parser.parse_args()
    try:
        if args.command == "stage":
            pin = json.loads(CATALOG.read_bytes())["darwin-arm64"]
            archive = os.environ.get("FOX_DECISION_RUNNER_ARCHIVE")
            stage(args.path, pin["tag"], pin["archives"][0], Path(archive) if archive else None)
        elif args.command == "check":
            check_payload(args.path)
        else:
            check_signatures(args.path)
    except (OSError, KeyError, ValueError, tarfile.TarError, subprocess.CalledProcessError) as error:
        sys.exit(f"Decision runner {args.command} failed: {error}")


if __name__ == "__main__":
    main()
