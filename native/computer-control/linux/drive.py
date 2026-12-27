"""Drives the helper against windows this script starts. Run it through session.sh."""
import base64
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time

here = os.path.dirname(os.path.abspath(__file__))
helper, capture = sys.argv[1:3]
state = tempfile.mkdtemp()


class Helper:
    def __init__(self, *args):
        self.process = subprocess.Popen(
            [helper, *args], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True
        )
        self.id = 0
        self.events = [json.loads(self.process.stdout.readline())]

    def call(self, method, **params):
        self.id += 1
        start = time.monotonic()
        self.process.stdin.write(json.dumps({"id": self.id, "method": method, "params": params}) + "\n")
        self.process.stdin.flush()
        while True:
            answer = json.loads(self.process.stdout.readline())
            if answer.get("id") == self.id:
                took = (time.monotonic() - start) * 1000
                print(f"-- {method} {json.dumps(params)[:150]} ({took:.0f} ms)")
                print(json.dumps({k: v for k, v in (answer.get("ok") or answer["error"]).items() if k not in ("screen_text", "changes", "screenshot")})[:700])
                for key in ("screen_text", "changes"):
                    if key in answer.get("ok", {}):
                        print(answer["ok"][key])
                return answer
            self.events.append(answer)

    def close(self):
        self.process.stdin.close()
        return self.process.wait(10)


failures = []


def check(name, passed):
    print(("PASS " if passed else "FAIL ") + name)
    if not passed:
        failures.append(name)


log = os.path.join(state, "log")
fox = Helper()
status = fox.call("status")["ok"]["permissions"]
check("app reading starts off", not status[0]["granted"])
early = subprocess.Popen(["kwrite"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
time.sleep(3)
blocked = fox.call("look")
early.terminate()
check("says which permission is missing", blocked.get("error", {}).get("missing") == ["accessibility"])
fox.call("request_permission", permission="accessibility")
check("app reading turns on", fox.call("status")["ok"]["permissions"][0]["granted"])

app = subprocess.Popen([sys.executable, os.path.join(here, "test_app.py"), log])
editor = subprocess.Popen(["kwrite"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
time.sleep(5)
listed = fox.call("apps")["ok"]
check("lists both apps", len(listed["apps"]) == 2)
check("reads the front window with the list", len(listed.get("front", {}).get("screen_text", "")) > 50)
named = fox.call("apps", app="FoxTest")["ok"]
check("reads the named app's window", "Save" in named["front"]["screen_text"])

look = fox.call("look", app="FoxTest")
text = look.get("ok", {}).get("screen_text", "")
check("reads the window", "Save" in text and "Bold" in text)
check("hides the password", "hunter2" not in json.dumps(look))
act = fox.call(
    "act",
    app="FoxTest",
    steps=[
        {"do": "set", "on": "Name", "text": "Ada"},
        {"do": "click", "on": "Bold"},
        {"do": "click", "on": "button Save"},
        {"do": "wait", "text": "Saved Ada"},
    ],
)
check("fills in the form in one call", act.get("ok", {}).get("done") == 4)
check("did it without pointer or keyboard", not {"used_real_pointer", "used_real_keyboard"} & set(act.get("ok", {})))
check("the app saw it", os.path.exists(log) and open(log).read() == "Saved Ada True\n")
typed = fox.call("act", app="FoxTest", steps=[{"do": "focus", "on": "Name"}, {"do": "type", "text": " L"}, {"do": "type", "text": "."}])
check("types without the keyboard", "Ada L." in typed.get("ok", {}).get("changes", ""))
blocked = fox.call("act", app="FoxTest", steps=[{"do": "key", "keys": "enter"}])
check("keys need the user's permission", "input" in json.dumps(blocked))

without = fox.call("look", app="FoxTest", picture="layout", max_edge=1280)
check("pictures need the capture helper", "screen_recording" in json.dumps(without))
# Installs the capture helper in this session's own home, as Fox's Settings does.
data = os.path.join(os.environ["HOME"], ".local/share")
installed = os.path.join(data, "t3code/kde-capture/t3-kde-snap-shot")
os.makedirs(os.path.dirname(installed))
os.makedirs(os.path.join(data, "applications"))
shutil.copy(capture, installed)
with open(os.path.join(data, "applications/com.t3tools.T3Code.KdeCapture.desktop"), "w") as entry:
    entry.write(
        "[Desktop Entry]\nType=Application\nName=Capture\nNoDisplay=true\n"
        f"Exec={installed} check\nX-KDE-DBUS-Restricted-Interfaces=org.kde.KWin.ScreenShot2\n"
    )
subprocess.run(["kbuildsycoca6", "--noincremental"], capture_output=True)
time.sleep(1)
check("taking pictures is allowed", fox.call("status")["ok"]["permissions"][1]["granted"])


def picture(name, **params):
    shot = fox.call("look", **params).get("ok", {}).get("screenshot", {})
    data = base64.b64decode(shot.pop("data", ""))
    if len(sys.argv) > 3:
        open(os.path.join(sys.argv[3], name + ".png"), "wb").write(data)
    return shot if data.startswith(b"\x89PNG") else {}


shot = picture("window", app="FoxTest", picture="layout", max_edge=1280)
check("takes a picture of a window", shot.get("width", 0) > 100)
half = {"x": 0, "y": 0, "width": shot.get("width", 2) / 2, "height": shot.get("height", 2) / 2}
check("zooms", bool(picture("zoom", app="FoxTest", region=half)))
check("takes a picture of a screen", picture("screen", window="screen1").get("width") == 1280)

fox.call("look", app="kwrite")
typed = fox.call("act", app="kwrite", steps=[{"do": "menu", "path": ["File", "New"]}])
fox.call("look", app="kwrite")
check("uses a menu", typed.get("ok", {}).get("done") == 1)

typed = fox.call("act", app="kwrite", steps=[{"do": "focus", "on": "Untitled"}, {"do": "type", "text": "Hello from Fox"}])
check("types into an editor without the keyboard", "Hello from Fox" in typed.get("ok", {}).get("changes", ""))

if shutil.which("konsole"):
    terminal = subprocess.Popen(["konsole", "-e", "sleep", "60"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    time.sleep(4)
    check("reads a terminal", bool(fox.call("look", app="konsole").get("ok")))
    typed = fox.call("act", app="konsole", steps=[{"do": "type", "text": "y"}])
    check("does not type in a terminal", typed["ok"].get("failed", {}).get("code") == "refused")
    terminal.terminate()

own = Helper("--own-pid", str(app.pid))
check("refuses Fox's own window", "refused" in json.dumps(own.call("act", app="FoxTest", steps=[{"do": "click", "on": "Save"}])))
check("ends when the server closes it", own.close() == 0 and fox.close() == 0)
app.terminate()
editor.terminate()
print("\n".join(["", f"{len(failures)} failed", *failures]))
sys.exit(bool(failures))
