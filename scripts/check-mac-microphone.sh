#!/bin/bash
set -euo pipefail
app="$1"
codesign --verify --deep --strict "$app"
[[ -n "$(plutil -extract NSMicrophoneUsageDescription raw -o - "$app/Contents/Info.plist")" ]]
for target in "$app" "$app/Contents/Frameworks"/SameReply\ Helper*.app; do
  if ! codesign -d --entitlements - --xml "$target" 2>/dev/null |
    plutil -convert json -o - -- - |
    node -e 'process.exit(JSON.parse(require("node:fs").readFileSync(0))["com.apple.security.device.audio-input"] === true ? 0 : 1)'; then
    echo "Missing microphone entitlement: $target" >&2
    exit 1
  fi
done
