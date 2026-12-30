#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/../.."
xcodebuild -project apps/ios/FoxApp.xcodeproj -scheme FoxApp -configuration Release \
 -destination "generic/platform=iOS Simulator" -derivedDataPath "${IOS_DERIVED_DATA:-$TMPDIR/FoxPhoneBuild}" OTHER_SWIFT_FLAGS="-package-name Fox -disable-sandbox" \
 CODE_SIGNING_ALLOWED=NO DEVELOPMENT_TEAM="${DEVELOPMENT_TEAM:-}" build
