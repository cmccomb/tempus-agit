#!/bin/zsh
set -euo pipefail

script_dir="$(cd "$(dirname "$0")" && pwd)"
repo_dir="$(cd "$script_dir/.." && pwd)"
build_dir="$repo_dir/build"
app_dir="$build_dir/Chronophysics.app"

mkdir -p "$app_dir/Contents/MacOS" "$app_dir/Contents/Resources/web/src"

swiftc \
  "$repo_dir/macos/ChronophysicsApp.swift" \
  -o "$app_dir/Contents/MacOS/Chronophysics" \
  -target arm64-apple-macosx13.0 \
  -framework Cocoa \
  -framework WebKit \
  -O

cp "$repo_dir/macos/Info.plist" "$app_dir/Contents/Info.plist"
cp "$repo_dir/index.html" "$repo_dir/styles.css" "$app_dir/Contents/Resources/web/"
cp "$repo_dir/src/core.js" "$repo_dir/src/simulations.js" "$repo_dir/src/app.js" "$app_dir/Contents/Resources/web/src/"

codesign --force --deep --sign - "$app_dir" >/dev/null
echo "$app_dir"
