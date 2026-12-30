#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/../.."
export IOS_DERIVED_DATA="${IOS_DERIVED_DATA:-$TMPDIR/FoxPhoneBuild}"
out="${1:-$IOS_DERIVED_DATA/screenshots}"
mkdir -p "$out"
scripts/fox-ios/build.sh
app="$IOS_DERIVED_DATA/Build/Products/Release-iphonesimulator/FoxApp.app"
bundle=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$app/Info.plist")
runtime=$(bash scripts/fox-ios/runtime.sh)
[[ -n "$runtime" ]] || { echo "No available iOS runtime" >&2; exit 1; }
device=""
cleanup(){
  if [[ -n "$device" ]]; then
    xcrun simctl shutdown "$device" || true
    xcrun simctl delete "$device"
    device=""
  fi
}
trap cleanup EXIT
capture(){
  local type="$1" target="$2" width="$3" height="$4" name file
  device=$(xcrun simctl create "FoxApp capture $target" "$type" "$runtime")
  xcrun simctl boot "$device"
  xcrun simctl bootstatus "$device" -b
  xcrun simctl install "$device" "$app"
  if [[ -n "${IOS_CONTENT_SIZE:-}" ]]; then
    xcrun simctl ui "$device" content_size "$IOS_CONTENT_SIZE"
  fi
  xcrun simctl status_bar "$device" override --time "9:41" --batteryLevel 100 --batteryState charged --wifiBars 3 --cellularBars 4 --cellularMode active
  for name in chats conversation approval terminal themes connect; do
    args=(-sample)
    appearance=light
    case "$name" in
      conversation) args+=(-chat); appearance=dark ;;
      approval) args+=(-chat -approval); if [[ "$target" == ipad ]]; then appearance=dark; fi ;;
      terminal) args+=(-chat -terminal); appearance=dark ;;
      themes) args+=(-themes) ;;
      connect) args=(-theme Fox) ;;
    esac
    xcrun simctl ui "$device" appearance "$appearance"
    xcrun simctl launch --terminate-running-process "$device" "$bundle" "${args[@]}"
    sleep 4
    file="$out/$target-$name.png"
    xcrun simctl io "$device" screenshot "$file"
    [[ $(sips -g pixelWidth "$file" | awk '/pixelWidth/{print $2}') == "$width" &&
       $(sips -g pixelHeight "$file" | awk '/pixelHeight/{print $2}') == "$height" ]] ||
      { echo "Unexpected screenshot dimensions for $file" >&2; exit 1; }
  done
  cleanup
}
capture "${PHONE_TYPE:-iPhone 16 Pro Max}" iphone 1320 2868
capture "${PAD_TYPE:-iPad Pro 13-inch (M4)}" ipad 2064 2752
echo "$out"
