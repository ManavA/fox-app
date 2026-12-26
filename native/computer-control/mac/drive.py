"""Runs the helper against the test window and writes results.json. Standard library only.

It never uses foreground, so it leaves the pointer, the keyboard focus and other apps alone.
"""

import base64
import json
import os
import subprocess
import sys
import time

APP = "Fox Test Window"
RUNS = 10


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
    out = subprocess.run(["/usr/bin/lsappinfo", "front"], capture_output=True, text=True)
    return out.stdout.strip()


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

    def tree():
        text = helper.call("look", app=APP)["screen_text"]
        needed = ['"Name"', "password field", '"Send updates"', '"Save"', '"Press me"']
        lost = [part for part in needed if part not in text]
        return text if not lost else (_ for _ in ()).throw(AssertionError(f"missing {lost}\n{text}"))

    def shot():
        picture = helper.call("look", app=APP, screenshot=True)["screenshot"]
        with open("shot.png", "wb") as file:
            file.write(base64.b64decode(picture["data"]))
        return {"width": picture["width"], "height": picture["height"]}

    def zoom():
        picture = helper.call("look", app=APP, region={"x": 0, "y": 0, "width": 300, "height": 200})
        return {key: picture["screenshot"][key] for key in ("width", "height")}

    check("tree", tree)
    check("screenshot", shot)
    check("zoom", zoom)
    check("set", lambda: (act(helper, {"do": "set", "on": "Name", "text": "Ada"}), state()["name"] == "Ada")[1])
    check(
        "type_in_background",
        lambda: (act(helper, {"do": "type", "on": "Name", "text": " L"}), until(lambda s: "L" in s["name"]))[1],
    )

    def password():
        answer = act(helper, {"do": "set", "on": "Passcode", "text": "fixture-secret"})
        look = helper.call("look", app=APP)
        leaked = "fixture-secret" in json.dumps([answer, look])
        return not leaked and until(lambda s: s["secret_length"] == 14)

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
    check("scroll", lambda: (act(helper, {"do": "scroll", "on": "Rows", "count": 20}), act(helper, {"do": "click", "on": "Send updates"}), state()["scroll"] > 0)[2])
    check(
        "page_button",
        lambda: "Pressed" in act(helper, {"do": "click", "on": "Press me"}).get("changes", ""),
    )
    check(
        "page_field",
        lambda: (act(helper, {"do": "type", "on": "Page field", "text": "hello"}), until(lambda s: s.get("page") == "hello"))[1],
    )

    def coordinates():
        picture = helper.call("look", app=APP, screenshot=True)["screenshot"]
        before = state()["clicks"]
        act(helper, {"do": "click", "x": picture["width"] // 2, "y": int(picture["height"] * 0.85)})
        return until(lambda s: s["clicks"] == before + 1)

    check("click_without_accessibility", coordinates)


def by_elements(helper, name):
    helper.call("look", app=APP)
    act(
        helper,
        {"do": "set", "on": "Name", "text": name},
        {"do": "click", "on": "Send updates"},
        {"do": "click", "on": "Save"},
        {"do": "wait", "text": f"Saved {name}"},
    )


def by_pictures(helper, name, places):
    """What a screenshot loop costs when the model reads every picture correctly."""

    def look():
        return helper.call("look", app=APP, screenshot=True)["screenshot"]

    def click(place):
        picture = look()
        x, y = places[place]
        act(helper, {"do": "click", "x": x * picture["width"], "y": y * picture["height"]})

    click("Name")
    look()
    act(helper, {"do": "key", "keys": "cmd+a"})
    act(helper, {"do": "type", "text": name})
    click("Send updates")
    click("Save")
    while state()["status"] != f"Saved {name}":
        look()


# Centers as parts of the window, measured from its top left, with its 28 point title bar.
def places():
    def at(x, y, width, height):
        return ((x + width / 2) / 720, (28 + 560 - y - height / 2) / 588)

    return {"Name": at(20, 510, 300, 26), "Send updates": at(20, 470, 110, 24), "Save": at(420, 468, 100, 30)}


def compare(helper):
    out = {"elements": [], "pictures": []}
    for run in range(RUNS):
        for kind, task in (("elements", by_elements), ("pictures", by_pictures)):
            name = f"{kind}{run}"
            helper.reset()
            try:
                if kind == "elements":
                    task(helper, name)
                else:
                    task(helper, name, places())
                done = until(lambda s: s["status"] == f"Saved {name}")
                out[kind].append({**helper.cost(), "done": done})
            except Exception as error:
                out[kind].append({**helper.cost(), "done": False, "error": str(error)[:300]})
    return out


def main():
    results = {"started": time.strftime("%Y-%m-%dT%H:%M:%S")}
    window = None
    helper = Helper()
    try:
        results["permissions"] = helper.call("status")["permissions"]
        if not all(item["granted"] for item in results["permissions"]):
            return
        before = frontmost()
        window = subprocess.Popen(["./Fox Test Window.app/Contents/MacOS/window"])
        time.sleep(2)
        results["checks"] = {}
        checks(helper, results["checks"])
        results["comparison"] = compare(helper)
        results["front_app_unchanged"] = before == frontmost()
    finally:
        results["helper_exit"] = helper.close()
        if window:
            window.terminate()
        with open("results.json", "w") as file:
            json.dump(results, file, indent=1, ensure_ascii=False)


sys.exit(main())
