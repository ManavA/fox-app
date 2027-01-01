#!/usr/bin/env python3
"""Check Fox source and a staged application without running its code."""

import getpass
import json
import os
import plistlib
import re
import runpy
import struct
import sys
from pathlib import Path

VERSION = json.loads((Path(__file__).resolve().parents[2] / "apps/desktop/package.json").read_bytes())["version"]
PACKAGE_FILES = (
    "apps/server/package.json",
    "apps/desktop/package.json",
    "apps/web/package.json",
    "packages/contracts/package.json",
)
FEED = Path(__file__).with_name("app-update.yml")
PERMISSIONS = Path(__file__).with_name("check-permissions.py")


def expect(label, actual, expected):
    if actual != expected:
        raise ValueError(f"{label} must be {expected}, got {actual!r}")


def check_source(root):
    for name in PACKAGE_FILES:
        expect(f"{name} version", json.loads((root / name).read_bytes()).get("version"), VERSION)
    if not (root / "pnpm-lock.yaml").is_file():
        raise ValueError("missing pnpm-lock.yaml")
    pictures = re.findall(r"!\[[^\]]+\]\((?:\./)?(docs/images/[^ )]+)\)", (root / "README.md").read_text())
    if not pictures:
        raise ValueError("README.md has no release pictures with alt text")
    for name in pictures:
        if not (root / name).is_file():
            raise ValueError(f"README.md picture missing: {name}")


def check_artifact_paths(root, app):
    build_user = os.environ.get("FOX_BUILD_USER") or getpass.getuser()
    build_root = os.environ.get("FOX_BUILD_ROOT")
    paths = (
        re.escape(os.fsencode(root)),
        re.escape(os.fsencode(Path.home())) + rb"/",
    )
    if build_root:
        paths += (re.escape(os.fsencode(build_root)),)
    if build_user and build_user != "root":
        paths += (rb"(?<![A-Za-z0-9_-])" + re.escape(os.fsencode(build_user)) + rb"(?![A-Za-z0-9_-])",)
    leaked = re.compile(b"|".join(paths))
    for folder, _, files in os.walk(app):
        for name in files:
            file = Path(folder) / name
            if file.is_symlink() or not file.is_file():
                continue
            with file.open("rb") as stream:
                tail = b""
                while chunk := stream.read(1024 * 1024):
                    data = tail + chunk
                    if leaked.search(data):
                        raise ValueError(f"{file.relative_to(app)} contains a build path or username")
                    tail = data[-4096:]


def check_app(root, app):
    # The permission check also reads the archived renderer and its reachable chunks.
    permission_check = runpy.run_path(str(PERMISSIONS))
    resources = app / "Contents/Resources"
    plist = plistlib.loads((app / "Contents/Info.plist").read_bytes())
    if "LSEnvironment" in plist:
        raise ValueError("Info.plist has LSEnvironment, the data folders of a test app")
    native = plist.get("CFBundleExecutable") == "FoxMac"
    release_version = plist.get("FoxReleaseVersion")
    if native:
        expect("CFBundleIdentifier", plist.get("CFBundleIdentifier"), "com.foxapp.desktop")
        expect("CFBundleName", plist.get("CFBundleName"), "Fox")
        if not isinstance(release_version, str) or not re.fullmatch(
            r"(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(?:-beta\.(0|[1-9][0-9]*))?",
            release_version,
        ):
            raise ValueError("FoxReleaseVersion must be a stable version or beta")
    else:
        expect("FoxReleaseVersion", release_version, VERSION)
    numeric = release_version.split("-")[0]
    for field in ("CFBundleShortVersionString", "CFBundleVersion"):
        expect(field, plist.get(field), numeric)
    executable = app / ("Contents/MacOS/FoxMac" if native else "Contents/MacOS/Fox")
    with executable.open("rb") as binary:
        if binary.read(8) != bytes.fromhex("cffaedfe0c000001"):
            raise ValueError("Fox.app must be built for Apple silicon")
    if native:
        for name in ("engine/server/bin.mjs", "engine/bin/node", "engine/import-desktop.mjs",
                      "engine/server/client/third-party-licenses.json", "Fox-LICENSE", "Ghostty-LICENSE"):
            if not (resources / name).is_file():
                raise ValueError(f"missing Contents/Resources/{name}")
        opener = app / "Contents/Frameworks/Squirrel.framework/Resources/ShipIt"
        if not opener.is_file() or not os.access(opener, os.X_OK):
            raise ValueError("missing Squirrel.framework/Resources/ShipIt, which opens Fox after an update from beta 5")
    else:
        archive = resources / "app.asar"
        package = json.loads(permission_check["read_asar_file"](archive, "package.json"))
        expect("app.asar/package.json version", package.get("version"), VERSION)
        index = permission_check["read_asar_file"](archive, f'{permission_check["RENDERER"]}/index.html')
        stamp = re.search(rb'<meta name="fox-version" content="([^"]+)">', index)
        expect("packaged web version", stamp[1].decode() if stamp else None, VERSION)
        for name in (
            "LICENSE", "NOTICE", "TRADEMARK.md", "LICENSE.electron.txt", "LICENSES.chromium.html",
            "foxdb/LICENSE", "foxdb/skill/SKILL.md",
        ):
            file = resources / name
            if not file.is_file() or file.stat().st_size == 0:
                raise ValueError(f"missing Contents/Resources/{name}")
        feed = resources / "app-update.yml"
        if not feed.is_file() or feed.read_bytes() != FEED.read_bytes():
            raise ValueError("Contents/Resources/app-update.yml must name Fox's own releases")
    for name in ("fox", "foxd"):
        file = resources / "foxdb" / name
        if not file.is_file() or file.stat().st_size == 0 or not os.access(file, os.X_OK):
            raise ValueError(f"missing executable Contents/Resources/foxdb/{name}")
    permission_check["check"](app, PERMISSIONS.with_name("entitlements.plist"))
    check_artifact_paths(root, app)


if __name__ == "__main__":
    root, app = map(Path, sys.argv[1:])
    try:
        check_source(root)
        check_app(root, app)
    except (OSError, KeyError, ValueError, struct.error, plistlib.InvalidFileException) as error:
        sys.exit(f"Fox release check failed: {error}")
    print("Fox release check passed.")
