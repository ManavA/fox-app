"""One Claude run and one Codex run on the same task, in the test window only.

Takes the place of drive.py for one start of "Fox Computer Test.app", which holds the permissions.
It changes no configuration: every option applies to this one run.
"""

import json
import os
import subprocess
import time

HERE = os.getcwd()
BIN = os.path.expanduser("~/.local/bin")
WINDOW = "./Fox Test Window.app/Contents/MacOS/window"


def state():
    with open("state.json") as file:
        return json.load(file)


def task(name):
    return (
        f"Use only the computer_ tools of the t3-code server. In the app Fox Test Window: set Name to {name}, "
        f"turn on Send updates, choose the size Large, press Save, and make sure the window says Saved {name}. "
        "Then answer with the single word DONE."
    )


def claude(prompt, log):
    server = {"command": "/usr/bin/python3", "args": [f"{HERE}/bridge.py", log]}
    config = json.dumps({"mcpServers": {"t3-code": server}})
    return [
        *[f"{BIN}/claude", "-p", prompt, "--mcp-config", config, "--strict-mcp-config"],
        *["--tools", "", "--allowedTools", "mcp__t3-code", "--setting-sources", ""],
        *["--no-session-persistence", "--output-format", "json"],
    ]


def codex(prompt, log):
    options = {
        "mcp_servers.t3-code.command": '"/usr/bin/python3"',
        "mcp_servers.t3-code.args": json.dumps([f"{HERE}/bridge.py", log]),
        "mcp_servers.t3-code.cwd": json.dumps(HERE),
        "mcp_servers.t3-code.default_tools_approval_mode": '"approve"',
        "plugins.computer-use@openai-bundled.enabled": "false",
        "plugins.unified-computer-use@openai-bundled.enabled": "false",
    }
    flags = [part for key, value in options.items() for part in ("-c", f"{key}={value}")]
    return [
        *[f"{BIN}/codex", "exec", "--json", "--ephemeral", "--skip-git-repo-check"],
        *["--ignore-user-config", "-s", "read-only", *flags, prompt],
    ]


def front():
    run = lambda *args: subprocess.run(["/usr/bin/lsappinfo", *args], capture_output=True, text=True).stdout
    return run("info", "-only", "bundleid", run("front").strip())


results = {}
environment = {**os.environ, "PATH": f"{BIN}:/usr/bin:/bin:/usr/sbin:/sbin"}
for agent, command in (("claude", claude), ("codex", codex)):
    log = f"{HERE}/{agent}-calls.jsonl"
    if os.path.exists(log):
        os.remove(log)
    window = subprocess.Popen([WINDOW])
    try:
        time.sleep(2)
        name = f"Ada{agent.title()}"
        start = time.monotonic()
        try:
            done = subprocess.run(
                command(task(name), log),
                stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=180, env=environment,
            )
            code, out, err = done.returncode, done.stdout, done.stderr
        except subprocess.TimeoutExpired:
            code, out, err = "timeout", "", ""
        seconds = round(time.monotonic() - start, 1)
        time.sleep(0.3)
        after = state()
        calls = []
        if os.path.exists(log):
            with open(log) as file:
                calls = [json.loads(line) for line in file]
        results[agent] = {
            "passed": after["status"] == f"Saved {name}" and after["notify"] and after["size"] == "Large",
            "seconds": seconds,
            "calls": [call["tool"] for call in calls],
            "seconds_in_tools": round(sum(call["seconds"] for call in calls), 2),
            "exit": code,
            "state": after,
            "test_window_in_front": "testwindow" in front(),
            "output": out[-1500:],
            "errors": err[-800:],
        }
    finally:
        window.terminate()
    with open("agents.json", "w") as file:
        json.dump(results, file, indent=1, ensure_ascii=False)
