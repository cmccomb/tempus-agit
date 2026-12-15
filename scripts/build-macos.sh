#!/bin/zsh
set -euo pipefail

script_dir="$(cd "$(dirname "$0")" && pwd)"
repo_dir="$(cd "$script_dir/.." && pwd)"
build_dir="$repo_dir/build"
app_dir="$build_dir/Tempus Agit.app"
mkdir -p "$build_dir"
native_work="$(mktemp -d "$build_dir/.tempus-native.XXXXXX")"
trap 'rm -rf "$native_work"' EXIT

mkdir -p "$app_dir/Contents/MacOS" "$app_dir/Contents/Resources/web/src" "$app_dir/Contents/Resources/web/fonts/tempus-round"

for architecture in arm64 x86_64; do
  swiftc \
    "$repo_dir/macos/LatestFrameBuffer.swift" \
    "$repo_dir/macos/TempusAgitApp.swift" \
    -o "$native_work/TempusAgit-$architecture" \
    -target "$architecture-apple-macosx13.0" \
    -framework Cocoa \
    -framework WebKit \
    -O
done
lipo -create \
  "$native_work/TempusAgit-arm64" \
  "$native_work/TempusAgit-x86_64" \
  -output "$app_dir/Contents/MacOS/TempusAgit"

cp "$repo_dir/macos/Info.plist" "$app_dir/Contents/Info.plist"
cp "$repo_dir/macos/AppIcon.icns" "$app_dir/Contents/Resources/AppIcon.icns"
cp "$repo_dir/index.html" "$repo_dir/styles.css" "$app_dir/Contents/Resources/web/"
cp "$repo_dir/fonts/tempus-round/TempusRound-Regular.ttf" "$app_dir/Contents/Resources/web/fonts/tempus-round/"
cp "$repo_dir"/src/*.js "$app_dir/Contents/Resources/web/src/"
node "$repo_dir/scripts/check-web-assets.mjs" "$app_dir/Contents/Resources/web"

codesign --force --deep --sign - "$app_dir" >/dev/null
echo "$app_dir"
