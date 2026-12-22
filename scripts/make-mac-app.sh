#!/bin/bash
set -euo pipefail

[[ "$(uname -s)" == Darwin && "$(uname -m)" == arm64 ]] || { echo "This build requires Apple Silicon." >&2; exit 1; }
cd -- "$(dirname -- "$0")/.."
project="$PWD"
target="${1:---dmg}"
case "$target" in
  --dmg|--app-store) ;;
  --stable) : "${SAMEREPLY_SIGN_IDENTITY:?Set a Developer ID Application identity}" ;;
  --dev)
    dev="${2:-}"
    [[ "$dev" =~ ^[1-9][0-9]*$ ]] || { echo "Pass a positive dev number." >&2; exit 1; }
    ;;
  *) echo "Usage: $0 [--dmg|--stable|--app-store|--dev NUMBER]" >&2; exit 1 ;;
esac
revision="$(git rev-parse --verify HEAD)"
[[ -z "$(git status --porcelain)" ]] || { echo "Commit your changes before building SameReply." >&2; exit 1; }
version="$(git show "$revision:package.json" | node -p 'JSON.parse(require("fs").readFileSync(0)).version')"
if [[ "$target" == --stable || "$target" == --app-store ]]; then
  : "${SAMEREPLY_VOICE_KIT:?Provide the arm64 whisper.cpp kit for the Mac build}"
fi
if [[ "$target" == --app-store ]]; then
  version="${SAMEREPLY_MAS_VERSION:-$version}"
  [[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "Invalid Mac App Store version." >&2; exit 1; }
fi
image="SameReply-$version-mac-arm64.dmg"
artifact="$image"
if [[ "$target" == --app-store ]]; then artifact="SameReply-$version-mac-arm64-AppStore.app"; fi
release_dir="${SAMEREPLY_RELEASE_DIR:-$project/release}"
if [[ "$target" == --stable ]]; then
  artifact="SameReply.app"
  release_dir="$release_dir/stable/$version"
fi
if [[ "$target" == --dev ]]; then
  artifact="SameReply-$version-dev.$dev-mac-arm64.app"
  release_dir="${SAMEREPLY_RELEASE_DIR:-$project/release/dev}"
fi
[[ "$release_dir" == /* ]] || release_dir="$project/$release_dir"
destination="$release_dir/$artifact"
[[ ! -e "$destination" ]] || { echo "The build already exists: $destination" >&2; exit 1; }

scratch="$(mktemp -d)"
trap 'rm -rf -- "$scratch"' EXIT
source_tree="$scratch/source"
mkdir "$source_tree"
git archive "$revision" | tar -xf - -C "$source_tree"
[[ "$(node -p 'require("electron/package.json").version')" == "$(node -p 'require(process.argv[1]).packages["node_modules/electron"].version' "$source_tree/package-lock.json")" ]] ||
  { echo "Electron does not match the committed lockfile. Run npm ci first." >&2; exit 1; }
dist="$project/node_modules/electron/dist"
if [[ "$target" == --app-store ]]; then
  build_number="${SAMEREPLY_MAS_BUILD:-1}"
  [[ "$build_number" =~ ^[1-9][0-9]{0,3}$ ]] || { echo "Expected a positive Mac App Store build number (1-9999)." >&2; exit 1; }
  archive="$(node -e 'const { downloadArtifact } = require("@electron/get");
    downloadArtifact({ version:require("electron/package.json").version, artifactName:"electron",
      platform:"mas", arch:"arm64", checksums:require("./node_modules/electron/checksums.json") })
      .then(path => console.log(path)).catch(error => { console.error(error.message); process.exitCode = 1; });')"
  dist="$scratch/electron-mas"
  mkdir "$dist"
  ditto -x -k "$archive" "$dist"
fi
electron="$dist/Electron.app"
[[ -d "$electron" ]] || { echo "Run npm ci first." >&2; exit 1; }
[[ "$(lipo -archs "$electron/Contents/MacOS/Electron")" == arm64 ]] || { echo "Expected arm64 Electron." >&2; exit 1; }

mkdir "$scratch/image"
app="$scratch/image/SameReply.app"
resources="$app/Contents/Resources"
runtime="$resources/app"
plist="$app/Contents/Info.plist"
bundle_id="app.samereply.desktop"
if [[ "$target" == --app-store ]]; then bundle_id="app.samereply.store"; fi
buddy=/usr/libexec/PlistBuddy
ditto "$electron" "$app"

# Only the runtime and its locked dependencies belong in the app, not the developer's profile.
mkdir "$runtime"
(
  cd "$source_tree"
  cp package.json package-lock.json LICENSE README.md THIRD_PARTY_NOTICES.md desktop-preload.cjs voice.py "$runtime/"
  for source in ./*.mjs; do
    if [[ "$source" != *.test.mjs ]]; then cp "$source" "$runtime/"; fi
  done
  mkdir "$runtime/remote"
  for source in allowlist.mjs encoding.mjs invite.mjs pairing-session.mjs protocol.mjs proxy.mjs transport.mjs; do
    cp "remote/$source" "$runtime/remote/"
  done
  ditto public "$runtime/public"
  ditto agent "$runtime/agent"
)
(
  cd "$runtime"
  npm ci --omit=dev --no-audit --no-fund
  if [[ "$target" == --app-store ]]; then npm pkg set distribution=mac-app-store "version=$version"; fi
  npm pkg set "sourceRevision=$revision"
  if [[ "$target" == --dev ]]; then npm pkg set "devBuild=dev.$dev"; fi
)
cd "$source_tree"
cp "$dist/LICENSE" "$resources/LICENSE.electron.txt"
cp "$dist/LICENSES.chromium.html" "$resources/"
if [[ "$target" == --app-store ]]; then
  headers="$(node -p 'require("node:path").resolve(process.execPath,"../../include/node")')"
  xcrun clang -target arm64-apple-macosx12.0 -DNAPI_VERSION=8 -I"$headers" -c mac-store/bridge.c -o "$scratch/bridge.o"
  xcrun swiftc -target arm64-apple-macosx12.0 -parse-as-library -O -emit-library \
    mac-store/Store.swift "$scratch/bridge.o" -Xlinker -undefined -Xlinker dynamic_lookup \
    -Xlinker -install_name -Xlinker '@rpath/SameReplyStore.node' -o "$runtime/SameReplyStore.node"
  codesign --force --sign - "$runtime/SameReplyStore.node"
fi

mv "$app/Contents/MacOS/Electron" "$app/Contents/MacOS/SameReply"
"$buddy" -c 'Set :CFBundleName SameReply' -c 'Set :CFBundleDisplayName SameReply' \
  -c 'Set :CFBundleExecutable SameReply' -c "Set :CFBundleIdentifier $bundle_id" \
  -c "Set :CFBundleVersion $version" -c "Set :CFBundleShortVersionString $version" \
  -c 'Set :CFBundleIconFile SameReply.icns' \
  -c 'Set :NSMicrophoneUsageDescription SameReply uses the microphone for voice messages, dictation and microphone tests.' "$plist"
if [[ "$target" == --stable || "$target" == --dmg ]]; then
  "$buddy" -c 'Add :CFBundleURLTypes array' \
    -c 'Add :CFBundleURLTypes:0 dict' \
    -c 'Add :CFBundleURLTypes:0:CFBundleURLName string app.samereply.desktop.activation' \
    -c 'Add :CFBundleURLTypes:0:CFBundleTypeRole string Editor' \
    -c 'Add :CFBundleURLTypes:0:CFBundleURLSchemes array' \
    -c 'Add :CFBundleURLTypes:0:CFBundleURLSchemes:0 string samereply' "$plist"
fi
if [[ "$target" == --app-store ]]; then
  # Only modify our disposable copy, not the Electron cache or the desktop app.
  rm -rf -- "$app/Contents/Library/LoginItems/Electron Login Helper.app"
  rm -f -- "$resources/default_app.asar" "$resources/electron.icns"
  for key in NSCameraUsageDescription NSAudioCaptureUsageDescription NSBluetoothAlwaysUsageDescription NSBluetoothPeripheralUsageDescription ElectronAsarIntegrity NSAppTransportSecurity; do
    if "$buddy" -c "Print :$key" "$plist" >/dev/null 2>&1; then "$buddy" -c "Delete :$key" "$plist"; fi
  done
  "$buddy" -c "Set :CFBundleVersion $build_number" \
    -c 'Set :LSApplicationCategoryType public.app-category.social-networking' \
    -c 'Add :NSAppTransportSecurity dict' \
    -c 'Add :NSAppTransportSecurity:NSAllowsLocalNetworking bool true' "$plist"
fi
sign=(codesign --force --sign -)
if [[ "$target" == --stable || ( "$target" == --dev && -n "${SAMEREPLY_SIGN_IDENTITY:-}" ) ]]; then
  timestamp=--timestamp
  if [[ "$target" == --dev ]]; then timestamp=--timestamp=none; fi
  sign=(codesign --force --sign "$SAMEREPLY_SIGN_IDENTITY" --options runtime "$timestamp")
  while IFS= read -r -d '' binary; do
    "${sign[@]}" "$binary"
  done < <(find "$runtime/node_modules" "$app/Contents/Frameworks" -type f \( -name '*.node' -o -name '*.dylib' -o -name chrome_crashpad_handler -o -name app_shim_loader -o -name ShipIt \) -print0)
fi
if [[ "$target" == --stable || "$target" == --app-store || ( "$target" == --dev && -n "${SAMEREPLY_VOICE_KIT:-}" ) ]]; then
  kit="$SAMEREPLY_VOICE_KIT"
  mkdir -p "$app/Contents/Helpers" "$resources/voice"
  for name in whisper-cli voice-decode; do
    tool="$app/Contents/Helpers/$name"
    install -m 755 "$kit/$name" "$tool"
    [[ "$(lipo -archs "$tool")" == arm64 ]]
    "${sign[@]}" "$tool"
  done
  cp "$kit"/{vad.bin,whisper-LICENSE,silero-LICENSE,ffmpeg-LICENSE} "$resources/voice/"
  (cd "$runtime" && npm pkg set voiceEngine=whisper.cpp)
fi
sign_app=("${sign[@]}")
if [[ "$target" != --app-store ]]; then sign_app+=(--entitlements scripts/desktop-entitlements.plist); fi
for framework in "$app/Contents/Frameworks"/*.framework; do
  "${sign[@]}" "$framework"
done
for helper in "$app/Contents/Frameworks"/Electron\ Helper*.app; do
  info="$helper/Contents/Info.plist"
  executable="${helper##*/}"
  executable="${executable%.app}"
  name="SameReply${executable#Electron}"
  identifier="$bundle_id.helper"
  case "$executable" in
    *'(GPU)') identifier="$identifier.GPU" ;;
    *'(Plugin)') identifier="$identifier.Plugin" ;;
    *'(Renderer)') identifier="$identifier.Renderer" ;;
  esac
  helper_target="${helper%/*}/$name.app"
  mv "$helper/Contents/MacOS/$executable" "$helper/Contents/MacOS/$name"
  "$buddy" -c "Set :CFBundleName $name" -c "Add :CFBundleDisplayName string $name" \
    -c "Add :CFBundleExecutable string $name" -c "Set :CFBundleIdentifier $identifier" "$info"
  if [[ "$target" == --app-store ]]; then
    plutil -replace CFBundleVersion -string "$build_number" "$info"
    plutil -replace CFBundleShortVersionString -string "$version" "$info"
  fi
  mv "$helper" "$helper_target"
  "${sign_app[@]}" "$helper_target"
done
for helper in "$app/Contents/Library/LoginItems/"*.app; do
  if [[ -d "$helper" ]]; then "${sign[@]}" "$helper"; fi
done

iconset="$scratch/SameReply.iconset"
mkdir "$iconset"
for size in 16 32 128 256 512; do
  sips -s format png -z "$size" "$size" public/samereply.svg --out "$iconset/icon_${size}x${size}.png" >/dev/null
  sips -s format png -z "$((size * 2))" "$((size * 2))" public/samereply.svg --out "$iconset/icon_${size}x${size}@2x.png" >/dev/null
done
iconutil -c icns "$iconset" -o "$resources/SameReply.icns"
"${sign_app[@]}" "$app"
if [[ "$target" == --app-store ]]; then
  codesign --verify --deep --strict "$app"
else
  bash scripts/check-mac-microphone.sh "$app"
fi
if [[ "$target" == --stable ]]; then
  signature="$(codesign -dv --verbose=4 "$app" 2>&1)"
  [[ "$signature" == *"Authority=Developer ID Application:"* && "$signature" == *"(runtime)"* && "$signature" == *"Timestamp="* ]] ||
    { echo "Expected a timestamped Developer ID Application signature with hardened runtime." >&2; exit 1; }
fi

mkdir -p "$release_dir"
if [[ "$target" == --dmg ]]; then
  ln -s /Applications "$scratch/image/Applications"
  hdiutil create -quiet -volname SameReply -srcfolder "$scratch/image" -format UDZO "$scratch/$image"
  hdiutil verify -quiet "$scratch/$image"
  mv -n "$scratch/$image" "$destination"
else
  # Move a completed bundle under its distinct release name, never into /Applications.
  mv "$app" "$scratch/$artifact"
  mv -n "$scratch/$artifact" "$destination"
fi
printf '%s\n' "$destination"
