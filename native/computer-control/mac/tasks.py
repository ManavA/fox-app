"""Times an agent on three tasks in the test window. A person starts the agent. Standard library only.

    python3 tasks.py fox
    python3 tasks.py claude-code

It prints one prompt after the other to give to a new chat. The clock runs from Enter until the test
window holds the right result, so it counts the agent's thinking too. With `fox` it also reads from
Fox's trace how many calls there were and how long each took, never what was in them.
"""

import json
import os
import subprocess
import sys
import time

LIMIT = 300
TRACE = os.path.expanduser("~/.fox/userdata/logs/server.trace.ndjson")
APP = "Fox Test Window"
TASKS = {
    "form": (
        f'In the app "{APP}": put Ada Byron into Name, turn on Send updates, choose the size Large and save.',
        lambda s: s["status"] == "Saved Ada Byron" and s["notify"] and s["size"] == "Large",
    ),
    "menu and question": (
        f'In the app "{APP}": press Delete… and answer with Keep. Then choose File > Mark as done.',
        lambda s: s["status"] == "Done",
    ),
    "long list": (
        f'In the app "{APP}": scroll the list Rows to its end and put the text of its last row into Name.',
        lambda s: s["name"].strip() == "Row 500",
    ),
}


def state():
    try:
        with open("state.json") as file:
            return json.load(file)
    except (OSError, ValueError):
        return None


def helper_calls(start, end):
    found = []
    for path in (TRACE + ".1", TRACE):
        if not os.path.exists(path):
            continue
        with open(path, errors="replace") as file:
            for line in file:
                if "ComputerHelper.call" not in line:
                    continue
                try:
                    span = json.loads(line)
                except ValueError:
                    continue
                began = int(span.get("startTimeUnixNano") or 0) / 1e9
                method = span.get("attributes", {}).get("computer.method")
                if span.get("name") != "ComputerHelper.call" or not start <= began <= end:
                    continue
                if method in ("apps", "look", "act", None):
                    found.append(round(span.get("durationMs") or 0))
    return found


def run(name, prompt, reached):
    if os.path.exists("state.json"):
        os.remove("state.json")
    window = subprocess.Popen([f"./{APP}.app/Contents/MacOS/window"])
    try:
        while state() is None:
            time.sleep(0.1)
        print(f"\n--- {name} ---\n{prompt}\n")
        input("Paste this into a new chat, send it, and press Enter here at once. ")
        start = time.time()
        while time.time() < start + LIMIT:
            now = state()
            if now and reached(now):
                return {"done": True, "seconds": round(time.time() - start, 1)}, start
            time.sleep(0.1)
        return {"done": False, "seconds": LIMIT}, start
    finally:
        input("Press Enter when the agent has finished its answer. ")
        window.terminate()
        window.wait()


def main():
    who = sys.argv[1] if len(sys.argv) == 2 else None
    if who not in ("fox", "claude-code"):
        sys.exit(__doc__)
    os.chdir(os.path.dirname(os.path.abspath(__file__)))
    results = {}
    for name, (prompt, reached) in TASKS.items():
        result, start = run(name, prompt, reached)
        if who == "fox":
            calls = helper_calls(start - 5, time.time())
            result.update(calls=len(calls), slowest_ms=max(calls, default=0), helper_ms=sum(calls))
        results[name] = result
        print(result)
    with open(f"tasks-{who}.json", "w") as file:
        json.dump(results, file, indent=1)
    print(f"\nWritten to tasks-{who}.json")


main()
