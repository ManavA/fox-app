"""Run the phone tests against a disposable local Fox server."""
import os
import pathlib
import socket
import subprocess
import sys
import tempfile

root = pathlib.Path(__file__).resolve().parents[2]
with tempfile.TemporaryDirectory(dir=root / "apps/ios") as home:
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    assert port > 15300
    base = f"http://127.0.0.1:{port}"
    project = pathlib.Path(home) / "project"
    project.mkdir()
    env = dict(PATH=os.environ["PATH"], HOME=home, TMPDIR=home, SHELL="/bin/bash", T3CODE_TERMINAL_SHELL="/bin/bash",
               T3CODE_HOME=home + "/server", T3CODE_NO_BROWSER="1", T3CODE_TELEMETRY_ENABLED="false")
    with subprocess.Popen(["node", "apps/server/src/bin.ts", "--host", "127.0.0.1",
                           "--port", str(port), "--dev-url", base,
                           "--auto-bootstrap-project-from-cwd", project],
                          cwd=root, env=env, stdout=subprocess.PIPE, text=True) as server:
        try:
            import signal
            def timeout(*args):
                raise TimeoutError("No pairing URL")
            signal.signal(signal.SIGALRM, timeout)
            signal.alarm(45)
            for line in server.stdout:
                url = line.partition("pairingUrl: ")[2].strip()
                if url.startswith(base + "/pair#token="):
                    signal.alarm(0)
                    result = subprocess.run(["./PhoneTests"], input=url+"\n", text=True, timeout=85)
                    if result.returncode:
                        sys.exit(result.returncode)
                    photo = pathlib.Path("photo.jpg").read_bytes()
                    if not any(p.read_bytes() == photo for p in pathlib.Path(home, "server").rglob("*.jpg")):
                        sys.exit("No matching photo persisted")
                    print("Stored JPEG matched the selected bytes")
                    sys.exit(0)
            sys.exit("Server exited before pairing")
        finally:
            signal.alarm(0)
            server.terminate()
            try:
                server.wait(5)
            except subprocess.TimeoutExpired:
                server.kill()
