#!/bin/sh
# Inventory worktree changes and ignored files without opening their contents.
set -eu
exec python3 -I - <<'PY'
import json
import os
from pathlib import Path
import subprocess
import sys


def git(directory, *args):
    return subprocess.check_output(
        ["git", "--no-optional-locks", "-c", "core.fsmonitor=false", "-C", directory, *args]
    )


def show(status, path):
    print(status, json.dumps(os.fsdecode(path)))


def inventory(root, directory):
    entries = git(directory, "status", "--porcelain=v1", "-z",
                  "--untracked-files=no", "--no-renames", "--ignore-submodules=none")
    for entry in entries.split(b"\0"):
        if entry:
            path = directory / os.fsdecode(entry[3:])
            show(entry[:2].decode("ascii"), path.relative_to(root))

    tracked = set()
    links = set()
    for entry in git(directory, "ls-files", "-v", "--stage", "-z").split(b"\0"):
        if not entry:
            continue
        metadata, name = entry.split(b"\t", 1)
        flag, mode, _, _ = metadata.split()
        path = directory / os.fsdecode(name)
        tracked.add(path)
        if mode == b"160000":
            links.add(path)
        if (flag.islower() or flag == b"S") and os.path.lexists(path):
            show("index hides changes", path.relative_to(root))

    # Git status skips some paths, including nested Git markers. Walk names only.
    pending = [directory]
    while pending:
        parent = pending.pop()
        with os.scandir(parent) as children:
            for child in children:
                path = Path(child.path)
                if child.name == ".git":
                    if parent != directory:
                        show("repository contents not listed", parent.relative_to(root))
                elif path in links and child.is_dir(follow_symlinks=False):
                    marker = path / ".git"
                    if not marker.is_symlink() and marker.exists():
                        if Path(os.fsdecode(git(path, "rev-parse", "--show-toplevel")[:-1])).resolve() != path:
                            show("submodule contents not listed", path.relative_to(root))
                        else:
                            inventory(root, path)
                    elif any(path.iterdir()):
                        show("submodule contents not listed", path.relative_to(root))
                elif child.is_dir(follow_symlinks=False):
                    marker = path / ".git"
                    if os.path.lexists(marker):
                        show("repository contents not listed", path.relative_to(root))
                    else:
                        pending.append(path)
                elif path not in tracked:
                    show("untracked", path.relative_to(root))


try:
    root = Path(os.fsdecode(git(".", "rev-parse", "--show-toplevel")[:-1])).resolve()
    inventory(root, root)
except (OSError, subprocess.CalledProcessError) as error:
    print(f"Could not list worktree files: {error}", file=sys.stderr)
    sys.exit(1)
PY
