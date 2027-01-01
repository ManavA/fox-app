"""Gives a test app its own data folders in Info.plist. Variables of the command that opened it are
lost when macOS opens it again, for example with Quit & Reopen after a permission.

    test-home.py <Fox.app> <folder>
"""
import plistlib
import sys
from pathlib import Path

app, folder = map(Path, sys.argv[1:])
info = app / "Contents/Info.plist"
plist = plistlib.loads(info.read_bytes())
if "FoxReleaseVersion" in plist:
    sys.exit("A release must use the data of the person.")
if not folder.is_absolute() or folder.resolve() in (Path.home().resolve(), *Path.home().resolve().parents):
    sys.exit("Give the test app its own folder, as a full path.")
environment = {
    "T3CODE_HOME": folder / "home", "T3CODE_DESKTOP_USER_DATA_DIR": folder / "profile",
    "CODEX_HOME": folder / "codex", "FOXDB_HOME": folder / "foxdb",
}
for path in environment.values():
    path.mkdir(parents=True, exist_ok=True)
plist["LSEnvironment"] = {name: str(path) for name, path in environment.items()} | {
    "T3CODE_TELEMETRY_ENABLED": "false", "FOX_UPDATE_FEED": "http://127.0.0.1:9/",
}
info.write_bytes(plistlib.dumps(plist, sort_keys=False))
