#!/bin/sh
# Links the helper on a Mac that has Xcode but no Rust. Run next to libt3_computer_control.a and entry.c.
set -eu
xcrun clang -mmacosx-version-min=14.0 -o t3-computer-control entry.c libt3_computer_control.a \
  -framework AppKit -framework ApplicationServices -framework Carbon -framework CoreFoundation \
  -framework CoreGraphics -framework Foundation -framework LocalAuthentication -framework ScreenCaptureKit -framework Security -framework Vision -framework QuartzCore -lobjc
codesign --force --sign - --identifier com.t3tools.computer-control.test t3-computer-control
