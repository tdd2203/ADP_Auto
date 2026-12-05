#!/bin/bash
# Biên dịch và đóng gói AdsPower Auto.app (chỉ cần Command Line Tools).
set -euo pipefail
cd "$(dirname "$0")"
ROOT="$(cd ../../.. && pwd)"
NAME="AdsPower Auto"
OUT="$ROOT/out/macos"
APP="$OUT/$NAME.app"
DEST="$HOME/Applications/$NAME.app"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"

swiftc -O -swift-version 5 -target "$(uname -m)-apple-macos13.0" \
  main.swift -o "$APP/Contents/MacOS/AdsPowerAuto"

cp Info.plist "$APP/Contents/Info.plist"
plutil -lint "$APP/Contents/Info.plist"

swiftc -O -swift-version 5 make-icon.swift -o "$TMP/make-icon"
"$TMP/make-icon" "$TMP/AppIcon.iconset"
iconutil -c icns "$TMP/AppIcon.iconset" -o "$APP/Contents/Resources/AppIcon.icns"

codesign --force --deep -s - "$APP"
codesign -v "$APP"

mkdir -p "$HOME/Applications"
rm -rf "$DEST"
ditto "$APP" "$DEST"
codesign --force --deep -s - "$DEST"
codesign -v "$DEST"
echo "OK: $APP"
echo "OK: $DEST"
