const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const source = fs.readFileSync(path.join(__dirname, "..", "macos", "TempusAgitApp.swift"), "utf8");
const info = fs.readFileSync(path.join(__dirname, "..", "macos", "Info.plist"), "utf8");

test("native playback receipts use the bundle version", () => {
  assert.match(source, /object\(forInfoDictionaryKey: "CFBundleShortVersionString"\)/);
  assert.doesNotMatch(source, /\["version"\]\s*=\s*"\d|"version"\s*:\s*"\d/);
});

test("native window activation follows display mode", () => {
  assert.match(info, /<key>LSUIElement<\/key>\s*<false\/>/);
  assert.match(source, /if fullscreen \{\s+NSApp\.setActivationPolicy\(\.accessory\)/);
  assert.match(source, /\} else \{\s+NSApp\.setActivationPolicy\(\.regular\)/);
});

test("native window exits on Escape or Command-Q", () => {
  assert.match(source, /event\.keyCode\s*==\s*53/);
  assert.match(source, /event\.modifierFlags\.contains\(\.command\).*charactersIgnoringModifiers\s*==\s*"q"/);
});
