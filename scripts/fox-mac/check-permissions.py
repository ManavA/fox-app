#!/usr/bin/env python3
"""Check the permission card in the unsigned app on Linux or macOS."""

import gzip
import json
import os
import plistlib
import re
import struct
import sys
from pathlib import Path

MAIN = "apps/desktop/dist-electron/main.cjs"
RENDERER = "apps/server/dist/client"
# Swift stores texts of up to 15 bytes inside the code, so only a longer one is searchable.
NATIVE_CARD_TEXT = b"The + is below the list and opens a window for it."
HELPER = "Contents/Resources/computer-control/t3-computer-control"


def read_asar_file(archive, name):
    with archive.open("rb") as data:
        # ASAR starts with two Chromium Pickles: the header size, then the JSON file table.
        size_payload, header_size, header_payload, json_size = struct.unpack("<4I", data.read(16))
        if (
            size_payload != 4
            or header_size < 8
            or header_payload != header_size - 4
            or json_size > header_size - 8
            or header_size + 8 > archive.stat().st_size
        ):
            raise ValueError("invalid ASAR header")
        entry = json.loads(data.read(json_size))
        *folders, file = name.split("/")
        for part in folders:
            entry = entry["files"][part]
        # The build stores large web files as gzip copies only.
        packed = file not in entry["files"] and f"{file}.gz" in entry["files"]
        entry = entry["files"][f"{file}.gz" if packed else file]
        data.seek(8 + header_size + int(entry["offset"]))
        contents = data.read(entry["size"])
        return gzip.decompress(contents) if packed else contents


def packed_asar_files(archive):
    """Yields the name and the original bytes of every gzip copy in the archive."""
    with archive.open("rb") as data:
        _, header_size, _, json_size = struct.unpack("<4I", data.read(16))
        pending = [("", json.loads(data.read(json_size)))]
        while pending:
            folder, node = pending.pop()
            for name, entry in node["files"].items():
                if "files" in entry:
                    pending.append((f"{folder}{name}/", entry))
                elif name.endswith(".gz") and "offset" in entry:
                    data.seek(8 + header_size + int(entry["offset"]))
                    yield folder + name, gzip.decompress(data.read(entry["size"]))


def check_renderer(archive):
    asset_reference = re.compile(rb"""["'](?:(?:\./|/)?assets/|\./)([\w.-]+\.js)["']""")
    pending = [f"{RENDERER}/index.html"]
    visited = set()
    while pending:
        name = pending.pop()
        if name in visited:
            continue
        visited.add(name)
        try:
            data = read_asar_file(archive, name)
        except KeyError:
            continue
        if b"data-mac-permission-offer" in data:
            return
        pending.extend(
            f"{RENDERER}/assets/{name.decode()}" for name in asset_reference.findall(data)
        )
    raise ValueError("renderer in app.asar is missing the permission startup offer")


def check(app, entitlements):
    archive = app / "Contents/Resources/app.asar"
    if archive.is_file():
        try:
            main = read_asar_file(archive, MAIN)
        except (OSError, ValueError, KeyError, struct.error) as error:
            raise ValueError(f"cannot read {MAIN} in app.asar: {error}") from error
        for marker in (b"--permission-card", b"permission-card-open", b"notNow"):
            if marker not in main:
                raise ValueError(f"permission card in {MAIN} is missing {marker.decode()}")
        check_renderer(archive)
    else:
        main = app / "Contents/MacOS/FoxMac"
        if not main.is_file() or not os.access(main, os.X_OK):
            raise ValueError("expected app.asar or an executable FoxMac")
        executable = main.read_bytes()
        for marker in (b"--permission-card", b"permission-card-open", NATIVE_CARD_TEXT):
            if marker not in executable:
                raise ValueError(f"permission card in FoxMac is missing {marker.decode()}")

    helper = app / HELPER
    if not helper.is_file() or not os.access(helper, os.X_OK):
        raise ValueError(f"missing executable {HELPER}")
    binary = helper.read_bytes()
    # The compiler inlines the short option name, so only the drag callback and the new button are searchable.
    for marker in (b"draggingSession:endedAtPoint:operation:", b"notNow"):
        if marker not in binary:
            raise ValueError(f"{HELPER} is missing {marker.decode()}")

    info = plistlib.loads((app / "Contents/Info.plist").read_bytes())
    for key in ("NSScreenCaptureUsageDescription", "NSMicrophoneUsageDescription"):
        value = info.get(key)
        if not isinstance(value, str) or not value.strip():
            raise ValueError(f"Info.plist needs a usage description for {key}")

    audio = "com.apple.security.device.audio-input"
    if plistlib.loads(entitlements.read_bytes()).get(audio) is not True:
        raise ValueError(f"{entitlements.name} must enable {audio}")


if __name__ == "__main__":
    if len(sys.argv) != 3:
        sys.exit("Usage: check-permissions.py <app bundle> <signing entitlements>")
    try:
        check(Path(sys.argv[1]), Path(sys.argv[2]))
    except (OSError, ValueError, plistlib.InvalidFileException) as error:
        sys.exit(f"Mac permission check failed: {error}")
    print("Mac permission check passed.")
