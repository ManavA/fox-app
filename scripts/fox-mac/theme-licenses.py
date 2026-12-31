"""Writes the notices of the color themes for the edition without a server: theme-licenses.py OUTPUT."""
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SPDX = ROOT / "third-party-licenses/spdx"
PLACEHOLDER = re.compile(r"^Copyright[^\n]*(?:<year>|<copyright holders>|<owner>)[^\n]*$", re.M)


def notice(part):
    path, = SPDX.glob(f"*/{part['licenseId']}.json")
    text = json.loads(path.read_text())["licenseText"].strip()
    holders = "\n".join(part.get("copyrights", []))
    if holders:
        found = PLACEHOLDER.search(text)
        text = text[:found.start()] + holders + text[found.end():] if found else f"{holders}\n\n{text}"
    return "\n\n".join([*part.get("preamble", []), text])


def entries():
    config = json.loads((ROOT / "third-party-licenses.config.json").read_text())
    return [{"name": item["name"], "version": None, "license": item["license"], "sourceUrl": item.get("sourceUrl"),
             "noticeText": "\n\n---\n\n".join(map(notice, item["generatedNotices"]))}
            for item in config["customNotices"] if item["name"].endswith(" color theme")]


if __name__ == "__main__":
    Path(sys.argv[1]).write_text(json.dumps({"schemaVersion": 1, "entries": entries()}))
