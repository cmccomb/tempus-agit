const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const source = fs.readFileSync(path.join(__dirname, "..", "macos", "TempusAgitApp.swift"), "utf8");
const saverSource = fs.readFileSync(path.join(__dirname, "..", "macos", "TempusAgitScreenSaver.swift"), "utf8");
const info = fs.readFileSync(path.join(__dirname, "..", "macos", "Info.plist"), "utf8");
const build = fs.readFileSync(path.join(__dirname, "..", "scripts", "build-macos.sh"), "utf8");

test("native playback receipts use the bundle version", () => {
  assert.match(source, /object\(forInfoDictionaryKey: "CFBundleShortVersionString"\)/);
  assert.doesNotMatch(source, /\["version"\]\s*=\s*"\d|"version"\s*:\s*"\d/);
});

test("native window activation follows display mode", () => {
  assert.match(info, /<key>LSUIElement<\/key>\s*<false\/>/);
  assert.match(source, /if fullscreen \{\s+NSApp\.setActivationPolicy\(\.accessory\)/);
  assert.match(source, /\} else \{\s+NSApp\.setActivationPolicy\(\.regular\)/);
});

test("native app declares and stages its icon", () => {
  assert.match(info, /<key>CFBundleIconFile<\/key>\s*<string>AppIcon<\/string>/);
  assert.match(build, /macos\/AppIcon\.icns/);
  assert.ok(fs.statSync(path.join(__dirname, "..", "macos", "AppIcon.icns")).size > 0);
  assert.ok(fs.statSync(path.join(__dirname, "..", "assets", "app-icon.png")).size > 0);
});

test("native window exits on Escape or Command-Q", () => {
  assert.match(source, /event\.keyCode\s*==\s*53/);
  assert.match(source, /event\.modifierFlags\.contains\(\.command\).*charactersIgnoringModifiers\s*==\s*"q"/);
});

test("presenter mode parks a capture-visible window without activating it", () => {
  assert.match(source, /object\(forInfoDictionaryKey: "TempusPresenterMode"\)/);
  assert.match(source, /object\(forInfoDictionaryKey: "TempusPresenterBackground"\)/);
  assert.match(source, /WKWebsiteDataTypeDiskCache/);
  assert.match(source, /websiteDataStore\.removeData\(/);
  assert.match(source, /screen\.frame\.maxX - 1/);
  assert.match(source, /appWindow\.allowsOffscreenPlacement = backgroundPresenterMode/);
  assert.match(source, /if !backgroundPresenterMode \{\s+NSApp\.activate/);
});

test("presenter mode keeps its capture host awake", () => {
  assert.match(source, /ProcessInfo\.processInfo\.beginActivity\(/);
  assert.match(source, /\.idleDisplaySleepDisabled/);
  assert.match(source, /\.idleSystemSleepDisabled/);
  assert.match(source, /ProcessInfo\.processInfo\.endActivity\(presenterPowerActivity\)/);
});

test("screen saver rendering remains scheduled in the bridged host", () => {
  assert.match(saverSource, /inactiveSchedulingPolicy\s*=\s*\.none/);
  assert.match(saverSource, /setValue\(false, forKey: "drawsBackground"\)/);
  assert.match(saverSource, /animationTimeInterval\s*=\s*1\.0\s*\/\s*60\.0/);
  assert.match(saverSource, /screen\.maximumFramesPerSecond/);
  assert.match(saverSource, /digitTransition \? maximumRate : steadyRate/);
  assert.match(saverSource, /__tempusAdvanceScreenSaver\?\.\(\\\(timestamp\)\)/);
});
