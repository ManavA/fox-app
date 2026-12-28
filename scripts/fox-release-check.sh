#!/usr/bin/env bash
set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
die() { printf 'Fox release check failed: %s\n' "$*" >&2; exit 1; }

app='' dmg=''
while [[ $# -gt 0 ]]; do
  case $1 in
    --app) app=${2:?Missing app path}; shift 2 ;;
    --dmg) dmg=${2:?Missing DMG path}; shift 2 ;;
    *) die "Usage: $0 [--app Fox.app] [--dmg Fox.dmg]" ;;
  esac
done

[[ -n $app || -n $dmg ]] || die "Supply --app Fox.app or --dmg Fox.dmg."
[[ -z $app || -z $dmg ]] || die "Supply either --app or --dmg."
if [[ -n $dmg ]]; then
  [[ $(uname -s) == Darwin ]] || die "DMG verification requires macOS."
  [[ -f $dmg ]] || die "DMG not found: $dmg"
  codesign --verify --strict "$dmg" || die "DMG failed codesign."
  spctl --assess --type open --context context:primary-signature "$dmg" || die "DMG failed spctl."
  xcrun stapler validate "$dmg" || die "DMG failed stapler validation."

  mount_dir=$(mktemp -d)
  cleanup() {
    hdiutil detach "$mount_dir" -quiet || true
    rmdir "$mount_dir"
  }
  trap cleanup EXIT
  hdiutil attach -readonly -nobrowse -mountpoint "$mount_dir" "$dmg" -quiet ||
    die "Could not mount the DMG."
  app=$mount_dir/Fox.app
  codesign --verify --deep --strict "$app" || die "Fox.app in the DMG failed codesign."
  spctl --assess --type execute "$app" || die "Fox.app in the DMG failed spctl."
  xcrun stapler validate "$app" || die "Fox.app in the DMG failed stapler validation."
fi

python3 "$root/scripts/fox-mac/release-check.py" "$root" "$app"
