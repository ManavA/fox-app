"""Runs the helper against the test window and writes results.json. Standard library only.

By default it never uses foreground, so it leaves the pointer, the keyboard focus and other
apps alone. A file named allow-foreground next to this script adds one comparison that raises
the test window and moves the real pointer: only for a Mac nobody is using.
"""

import base64
import json
import os
import subprocess
import sys
import time

APP = "Fox Test Window"
RUNS = 10
LOOKS = 30


class Helper:
    def __init__(self):
        self.process = subprocess.Popen(
            ["./t3-computer-control"], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True
        )
        self.next = 0
        self.calls = 0
        self.seconds = 0.0
        self.sent = 0
        json.loads(self.process.stdout.readline())

    def call(self, method, **params):
        self.next += 1
        start = time.monotonic()
        self.process.stdin.write(json.dumps({"id": self.next, "method": method, "params": params}) + "\n")
        self.process.stdin.flush()
        line = self.process.stdout.readline()
        self.seconds += time.monotonic() - start
        self.calls += 1
        self.sent += len(line)
        answer = json.loads(line)
        if "error" in answer:
            raise RuntimeError(json.dumps(answer["error"]))
        return answer["ok"]

    def reset(self):
        self.calls, self.seconds, self.sent = 0, 0.0, 0

    def cost(self):
        return {"calls": self.calls, "seconds": round(self.seconds, 3), "bytes": self.sent}

    def close(self):
        self.process.stdin.close()
        return self.process.wait(5)


def state():
    with open("state.json") as file:
        return json.load(file)


def until(check, limit=3.0):
    end = time.monotonic() + limit
    while time.monotonic() < end:
        if check(state()):
            return True
        time.sleep(0.02)
    return False


def frontmost():
    """The person at the Mac may switch apps. Only our own window in front is a fault."""
    run = lambda *args: subprocess.run(["/usr/bin/lsappinfo", *args], capture_output=True, text=True)
    return run("info", "-only", "bundleid", run("front").stdout.strip()).stdout



def act(helper, *steps, **more):
    answer = helper.call("act", app=APP, steps=list(steps), **more)
    if "failed" in answer:
        raise RuntimeError(json.dumps(answer["failed"]))
    return answer


def checks(helper, results):
    def check(name, run):
        try:
            detail = run()
            results[name] = {"passed": detail is not False, "detail": detail}
        except Exception as error:  # A failed check is a result, not the end of the run.
            results[name] = {"passed": False, "detail": f"{type(error).__name__}: {error}"}
        if "testwindow" in frontmost():
            results[name] = {"passed": False, "detail": "the test window came to the front"}

    def tree():
        text = helper.call("look", app=APP)["screen_text"]
        needed = ['"Name"', "password field", '"Send updates"', '"Save"', '"Press me"']
        lost = [part for part in needed if part not in text]
        return text if not lost else (_ for _ in ()).throw(AssertionError(f"missing {lost}\n{text}"))

    def shot():
        picture = helper.call("look", app=APP, picture="layout", max_edge=1280)["screenshot"]
        with open("shot.png", "wb") as file:
            file.write(base64.b64decode(picture["data"]))
        return {"width": picture["width"], "height": picture["height"]}

    def zoom():
        picture = helper.call("look", app=APP, region={"x": 0, "y": 0, "width": 300, "height": 200})
        return {key: picture["screenshot"][key] for key in ("width", "height")}

    def apps():
        answer = helper.call("apps", app=APP)
        return "password field" in answer["front"]["screen_text"]

    check("apps_reads_the_window", apps)
    check("tree", tree)
    check("screenshot", shot)
    check("zoom", zoom)
    check("set", lambda: (act(helper, {"do": "set", "on": "Name", "text": "Ada"}), until(lambda s: s["name"] == "Ada"))[1])
    check(
        "type_in_background",
        lambda: (act(helper, {"do": "type", "on": "Name", "text": " L"}), until(lambda s: "L" in s["name"]))[1],
    )

    def password():
        secret = "fixture-secret"
        field = helper.call("look", app=APP, find="Passcode")["screen_text"].split()[0]
        ways = {
            "set": lambda: act(helper, {"do": "set", "on": "Passcode", "text": secret}),
            "look": lambda: helper.call("look", app=APP),
            "inside": lambda: helper.call("look", app=APP, inside=field),
            "type": lambda: act(helper, {"do": "type", "on": "Passcode", "text": secret}),
            "set again": lambda: act(helper, {"do": "set", "on": field, "text": secret}),
            "key": lambda: act(helper, {"do": "key", "keys": "left"}),
            "apps": lambda: helper.call("apps", app=APP),
        }
        leaked = [way for way, run in ways.items() if secret in json.dumps(run())]
        # The query itself is repeated in the answer, so only a match counts.
        if "matches" not in helper.call("look", app=APP, find=secret)["screen_text"]:
            leaked.append("find")
        arrived = until(lambda s: s["secret_length"] == len(secret))
        if leaked or not arrived:
            raise AssertionError(f"leaked by {leaked}, length {state()['secret_length']}")
        return True

    check("password_hidden", password)
    check("checkbox", lambda: (act(helper, {"do": "click", "on": "Send updates"}), until(lambda s: s["notify"]))[1])
    check(
        "menu",
        lambda: (act(helper, {"do": "menu", "path": ["File", "Mark as done"]}), until(lambda s: s["status"] == "Done"))[1],
    )
    check(
        "shortcut_in_background",
        lambda: (
            act(helper, {"do": "click", "on": "Save"}, {"do": "wait", "text": "Saved"}),
            act(helper, {"do": "key", "keys": "cmd+d"}),
            until(lambda s: s["status"] == "Done"),
        )[2],
    )
    check(
        "sheet",
        lambda: (
            act(helper, {"do": "click", "on": "Delete…"}, {"do": "click", "on": "Keep"}),
            until(lambda s: s["status"] == "Kept"),
        )[1],
    )
    check(
        "choice",
        lambda: (
            act(helper, {"do": "click", "on": "Size"}, {"do": "click", "on": "Large"}),
            until(lambda s: s["size"] == "Large"),
        )[1],
    )
    check(
        "set_choice",
        lambda: (
            act(helper, {"do": "set", "on": "Size", "text": "Medium"}),
            until(lambda s: s["size"] == "Medium"),
        )[1],
    )
    check("scroll", lambda: (act(helper, {"do": "scroll", "on": "Rows", "count": 20}), until(lambda s: s["scroll"] > 0))[1])
    check(
        "page_button",
        lambda: "Pressed" in act(helper, {"do": "click", "on": "Press me"}).get("changes", ""),
    )
    check(
        "page_field",
        lambda: (act(helper, {"do": "type", "on": "Page field", "text": "hello"}), until(lambda s: s.get("page") == "hello"))[1],
    )

    def coordinates():
        picture = helper.call("look", app=APP, picture="layout", max_edge=1280)["screenshot"]
        before = state()["clicks"]
        act(helper, {"do": "click", "x": picture["width"] // 2, "y": int(picture["height"] * 0.85)})
        return until(lambda s: s["clicks"] == before + 1)

    check("click_without_accessibility", coordinates)

    def focus_follows():
        picture = helper.call("look", app=APP, picture="layout", max_edge=1280)["screenshot"]
        spots = places()
        act(helper, {"do": "focus", "on": "Page field"})
        x, y = spots["Name"]
        click = {"do": "click", "x": x * picture["width"], "y": y * picture["height"]}
        act(helper, click, {"do": "key", "keys": "cmd+a"}, {"do": "type", "text": "Grace"})
        return until(lambda s: s["name"] == "Grace")

    check("focus_follows_a_coordinate_click", focus_follows)


def by_elements(helper, name):
    helper.call("look", app=APP)
    act(
        helper,
        {"do": "set", "on": "Name", "text": name},
        {"do": "click", "on": "Send updates"},
        {"do": "click", "on": "Save"},
        {"do": "wait", "text": f"Saved {name}"},
    )


def by_pictures(helper, name, places, foreground=False):
    """What a screenshot loop costs when the model reads every picture correctly."""
    how = {"foreground": True} if foreground else {}

    def look():
        return helper.call("look", app=APP, picture="layout", max_edge=1280)["screenshot"]

    def click(place):
        picture = look()
        x, y = places[place]
        act(helper, {"do": "click", "x": x * picture["width"], "y": y * picture["height"], **how})

    click("Name")
    look()
    act(helper, {"do": "key", "keys": "cmd+a"})
    act(helper, {"do": "type", "text": name})
    click("Send updates")
    click("Save")
    for _ in range(LOOKS):
        look()
        if state()["status"] == f"Saved {name}":
            return
    raise RuntimeError(f"not saved after {LOOKS} looks: {json.dumps(state())}")


# Centers as parts of the window, measured from its top left, with its 28 point title bar.
def places():
    def at(x, y, width, height):
        return ((x + width / 2) / 720, (28 + 560 - y - height / 2) / 588)

    return {"Name": at(20, 510, 300, 26), "Send updates": at(20, 470, 110, 24), "Save": at(420, 468, 100, 30)}


def compare(helper, out, save):
    kinds = {
        "elements": lambda name: by_elements(helper, name),
        "pictures": lambda name: by_pictures(helper, name, places()),
    }
    if os.path.exists("allow-foreground"):
        kinds["pictures_foreground"] = lambda name: by_pictures(helper, name, places(), True)
    for run in range(RUNS):
        for kind, task in kinds.items():
            name = f"{kind}{run}"
            before = state()
            helper.reset()
            row = {}
            try:
                task(name)
            except Exception as error:
                row["error"] = str(error)[:300]
            row.update(helper.cost())
            if "testwindow" in frontmost():
                row["came_to_front"] = True
            after = state()
            row["done"] = (
                "error" not in row
                and after["status"] == f"Saved {name}"
                and after["notify"] != before["notify"]
                and after["saves"] == before["saves"] + 1
                and "came_to_front" not in row
            )
            out.setdefault(kind, []).append(row)
            save()


def main():
    results = {"started": time.strftime("%Y-%m-%dT%H:%M:%S"), "checks": {}, "comparison": {}}

    def save():
        with open("results.json", "w") as file:
            json.dump(results, file, indent=1, ensure_ascii=False)

    window = None
    helper = Helper()
    try:
        results["permissions"] = helper.call("status")["permissions"]
        save()
        if not all(item["granted"] for item in results["permissions"]):
            return
        window = subprocess.Popen(["./Fox Test Window.app/Contents/MacOS/window"])
        time.sleep(2)
        if "testwindow" in frontmost():
            results["error"] = "macOS put the test window in front at the start. Click another app and run again."
            return
        checks(helper, results["checks"])
        save()
        compare(helper, results["comparison"], save)
    finally:
        results["helper_exit"] = helper.close()
        if window:
            window.terminate()
        save()


sys.exit(main())
