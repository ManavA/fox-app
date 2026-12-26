#!/bin/sh
# Builds the test window and, once, the app that holds the permissions. Needs only Xcode.
set -eu
cd "$(dirname "$0")"

bundle() { # name, executable, identifier
  mkdir -p "$1.app/Contents/MacOS"
  cat >"$1.app/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>$2</string>
<key>CFBundleIdentifier</key><string>$3</string>
<key>CFBundleName</key><string>$1</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>LSMinimumSystemVersion</key><string>14.0</string>
<key>LSUIElement</key><$4/>
<key>NSHighResolutionCapable</key><true/>
</dict></plist>
PLIST
}

bundle "Fox Test Window" window com.t3tools.computer-control.testwindow false
xcrun swiftc -O -o "Fox Test Window.app/Contents/MacOS/window" TestApp.swift
codesign --force --sign - "Fox Test Window.app"

# Rebuilding this one would lose the permissions the owner gave it.
if [ ! -d "Fox Computer Test.app" ]; then
  bundle "Fox Computer Test" launcher com.t3tools.computer-control.testlauncher true
  xcrun clang -O2 -o "Fox Computer Test.app/Contents/MacOS/launcher" launcher.c
  codesign --force --sign - "Fox Computer Test.app"
fi
