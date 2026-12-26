#!/usr/bin/env bash
# Runs a command in a KWin session of its own: no screen, own D-Bus, own home. It cannot reach
# the desktop it is started from.
set -euo pipefail
root=$(mktemp -d)
trap 'rm -rf "$root"' EXIT
mkdir -m 700 "$root/run" "$root/home"
env -i PATH="$PATH" LANG=C.UTF-8 HOME="$root/home" XDG_RUNTIME_DIR="$root/run" \
  XDG_CURRENT_DESKTOP=KDE XDG_SESSION_TYPE=wayland QT_QPA_PLATFORM=wayland GDK_BACKEND=wayland \
  ATSPI_DBUS_IMPLEMENTATION=dbus-daemon \
  dbus-run-session -- bash -c '
    kwin_wayland --virtual --width 1280 --height 800 --no-lockscreen --no-global-shortcuts \
      --socket fox-test >"$HOME/kwin.log" 2>&1 &
    kwin=$!
    export WAYLAND_DISPLAY=fox-test
    # Services that D-Bus starts need a display too, or they crash.
    dbus-update-activation-environment WAYLAND_DISPLAY
    for _ in $(seq 100); do busctl --user status org.kde.KWin >/dev/null 2>&1 && break; sleep 0.1; done
    status=0
    "$@" || status=$?
    kill "$kwin"
    wait "$kwin" 2>/dev/null || true
    [ "$status" = 0 ] || tail -20 "$HOME/kwin.log" >&2
    exit "$status"
  ' session "$@"
