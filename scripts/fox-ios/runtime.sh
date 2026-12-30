#!/bin/bash
set -euo pipefail
xcrun simctl list runtimes -j | python3 -c '
import json,re,sys
available = [r for r in json.load(sys.stdin)["runtimes"] if re.search(r"\.iOS-[0-9-]+$",r["identifier"]) and r["isAvailable"]]
if available: print(max(available,key=lambda r:tuple(map(int,r["version"].split("."))))["identifier"])'
