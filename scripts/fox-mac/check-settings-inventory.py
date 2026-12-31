#!/usr/bin/env python3
import re
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
WEB = ROOT / "apps/web/src/components/settings"
ROUTES = ROOT / "apps/web/src/routes"
NATIVE = ROOT / "apps/mac/Sources/FoxMac/SettingsCatalog.swift"
INVENTORY = Path(__file__).with_name("settings-inventory.tsv")


def web_inventory():
    source = (WEB / "settingsSearch.ts").read_text()
    nav = source.split("const ALL_SETTINGS_NAV_GROUPS:", 1)[1].split(
        "const NAV_GROUPS_WITHOUT_SECRETS", 1
    )[0]
    groups = [
        tuple(re.findall(r'"/settings/([^"]+)"', paths))
        for paths in re.findall(r"paths:\s*\[(.*?)\]", nav, re.S)
    ]
    rows = source.split("const SETTINGS_ROWS = [", 1)[1].split(
        "] as const satisfies ReadonlyArray<SettingsSearchItem>", 1
    )[0]
    registered = {}
    for entry in re.findall(r"^  \{\n(.*?)^  \},", rows, re.M | re.S):
        row_id = re.search(r'\bid:\s*"([^"]+)"', entry)
        route = re.search(r'\bto:\s*"/settings/([^"]+)"', entry)
        if not row_id or not route:
            raise ValueError(f"Unrecognized settings registration: {entry}")
        registered[(route[1], row_id[1])] = None
    for spread in re.findall(r"^  \.\.\.(.*),$", rows, re.M):
        registered[("dynamic", spread)] = None
    for route in ROUTES.glob("_chat.settings.*.tsx"):
        name = route.name.removeprefix("_chat.settings.").removesuffix(".tsx")
        registered[("page", name)] = None
    row_elements = Counter()
    for panel in WEB.glob("*.tsx"):
        if ".test." not in panel.name:
            row_elements[panel.name] += len(
                re.findall(r"<(?:SettingsRow|SettingsItemRow|SettingsSearchTarget)\b", panel.read_text())
            )
    for name, count in row_elements.items():
        if count:
            registered[("jsx", f"{name} ({count})")] = None
    return groups, registered


def native_groups():
    source = NATIVE.read_text()
    route_cases = source.split("var route:", 1)[1].split("var sidebarPage:", 1)[0]
    routes = {
        page: route
        for cases, route in re.findall(r'case ([.\w, ]+): "([^"]+)"', route_cases)
        for page in re.findall(r"\.(\w+)", cases)
    }
    groups = source.split("static let navGroups = [", 1)[1].split("\n  ]", 1)[0]
    groups = groups.replace("] + snapshotPages + [", ", .snapshots, ")
    return [
        tuple(
            routes[page]
            for page in re.findall(r"\.(\w+)", pages)
            if (ROUTES / f"_chat.settings.{routes[page]}.tsx").exists()
        )
        for pages in re.findall(r"pages: \[(.*?)\]", groups, re.S)
    ]


def recorded_inventory():
    recorded = {}
    for line in INVENTORY.read_text().splitlines():
        if not line or line.startswith("#"):
            continue
        route, row, state, proof = line.split("\t")
        if not proof or state not in {"native", "partial", "web", "excluded", "structure"}:
            raise ValueError(f"Missing or invalid disposition for {route}/{row}")
        if (route, row) in recorded:
            raise ValueError(f"Duplicate entry for {route}/{row}")
        recorded[(route, row)] = state
    return recorded


def main():
    expected_groups, expected = web_inventory()
    actual_groups = native_groups()
    recorded = recorded_inventory()
    problems = []
    if expected_groups != actual_groups:
        problems.append(f"Sidebar order changed.\nWeb: {expected_groups}\nMac: {actual_groups}")
    for missing in sorted(expected.keys() - recorded.keys()):
        problems.append("Needs a native implementation or an exclusion reason: " + "/".join(missing))
    for removed in sorted(recorded.keys() - expected.keys()):
        problems.append("Remove obsolete disposition: " + "/".join(removed))
    if problems:
        raise SystemExit("\n".join(problems))
    print(f"Matched {len(expected_groups)} navigation groups and {len(expected)} inventory entries.")


if __name__ == "__main__":
    main()
