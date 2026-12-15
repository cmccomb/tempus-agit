#!/bin/bash
set -euo pipefail

repo="$(cd "$(dirname "$0")/.." && pwd)"
build="$repo/build"
destination="$build/Tempus Agit.saver"
mkdir -p "$build"
stage="$(mktemp -d "$build/.screensaver.XXXXXXXX")"
trap 'rm -rf "$stage"' EXIT
bundle="$stage/Tempus Agit.saver"
resources="$bundle/Contents/Resources/web"
mkdir -p "$bundle/Contents/MacOS" "$resources/fonts/tempus-round" "$resources/src"

for architecture in arm64 x86_64; do
  xcrun swiftc -target "$architecture-apple-macosx13.0" -parse-as-library -emit-library \
    -Xlinker -bundle -framework ScreenSaver -framework WebKit \
    -o "$stage/TempusAgitScreenSaver-$architecture" \
    "$repo/macos/LatestFrameBuffer.swift" "$repo/macos/TempusAgitScreenSaver.swift"
done
lipo -create "$stage"/TempusAgitScreenSaver-* -output "$bundle/Contents/MacOS/TempusAgitScreenSaver"
cp "$repo/macos/ScreenSaver-Info.plist" "$bundle/Contents/Info.plist"
cp "$repo/index.html" "$repo/styles.css" "$resources/"
cp "$repo"/src/*.js "$resources/src/"
cp "$repo/fonts/tempus-round/TempusRound-Regular.ttf" "$resources/fonts/tempus-round/"
node "$repo/scripts/check-web-assets.mjs" "$resources"
codesign --force --sign - "$bundle"
codesign --verify --strict "$bundle"
if [[ -e "$destination" ]]; then mv "$destination" "$stage/previous.saver"; fi
if ! mv "$bundle" "$destination"; then
  if [[ -d "$stage/previous.saver" ]]; then mv "$stage/previous.saver" "$destination"; fi
  exit 1
fi
printf '%s\n' "$destination"
