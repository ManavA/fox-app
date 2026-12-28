#!/usr/bin/env python3
"""Check the permission card in the unsigned app on Linux or macOS."""

import json
import os
import plistlib
import struct
import sys
from pathlib import Path

MAIN = "apps/desktop/dist-electron/main.cjs"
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
        for part in name.split("/"):
            entry = entry["files"][part]
        data.seek(8 + header_size + int(entry["offset"]))
        return data.read(entry["size"])


def check(app, entitlements):
    archive = app / "Contents/Resources/app.asar"
    try:
        main = read_asar_file(archive, MAIN)
    except (OSError, ValueError, KeyError, struct.error) as error:
        raise ValueError(f"cannot read {MAIN} in app.asar: {error}") from error
    for marker in (b"--permission-card", b"permission-card-open", b"notNow"):
        if marker not in main:
            raise ValueError(f"permission card in {MAIN} is missing {marker.decode()}")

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
