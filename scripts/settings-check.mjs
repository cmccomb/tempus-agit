import Catalog from "../src/modes.js";
import { chromium } from "playwright-core";
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const chrome = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const port = Number(process.env.TEMPUS_SETTINGS_PORT || 4177);
const origin = `http://127.0.0.1:${port}`;
const server = spawn("python3", ["-m", "http.server", String(port), "--directory", repo], { stdio: "ignore" });

try {
  await waitForServer(origin);
  const browser = await chromium.launch({ executablePath: chrome, headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", message => {
    if (message.type() === "error") errors.push(message.text());
  });

  // Keep solver progress fixed while the fixture exercises controls and mode rotation.
  await page.goto(`${origin}/?ui=1&p=0&start=2026-01-01T12%3A00%3A10.000Z`, { waitUntil: "networkidle" });
  await page.evaluate(() => localStorage.clear());
  await page.reload({ waitUntil: "networkidle" });
  await page.waitForFunction(() => document.body.dataset.playbackReady === "true");

  const opened = await page.evaluate(() => window.__tempusOpenSettings?.());
  if (!opened || await page.locator("#settings").getAttribute("hidden") !== null) {
    throw new Error("Settings did not open through the native bridge entry point");
  }

  const options = await page.locator('input[name="enabled-mode"]').evaluateAll(inputs => inputs.map(input => input.value));
  if (options.length !== Catalog.MODES.length || options.join(",") !== Catalog.MODES.join(",")) {
    throw new Error(`Expected ${Catalog.MODES.length} selectable modes in catalog order: ${options.join(",")}`);
  }
  await page.selectOption("#color-scheme", "oxide");
  await page.locator("#rotation-minutes").fill("2");
  await page.locator("#rotation-minutes").blur();
  for (const checkbox of await page.locator('input[name="enabled-mode"]').all()) {
    const mode = await checkbox.getAttribute("value");
    const shouldEnable = mode === "thermal" || mode === "electrostatics";
    if (await checkbox.isChecked() !== shouldEnable) await checkbox.click();
  }
  await page.waitForFunction(() => document.body.dataset.enabledModes === "thermal,electrostatics");

  const applied = await page.evaluate(() => ({
    scheme: document.documentElement.dataset.colorScheme,
    bodyScheme: document.body.dataset.colorScheme,
    ink: window.ChronoSimulations.COLORS.ink,
    paper: window.ChronoSimulations.COLORS.paper,
    rotation: document.body.dataset.rotationMinutes
  }));
  if (applied.scheme !== "oxide" || applied.bodyScheme !== "oxide"
      || applied.ink !== "#0c0908" || applied.paper !== "#eee7de" || applied.rotation !== "2") {
    throw new Error(`Scheme or dwell did not reach the renderer: ${JSON.stringify(applied)}`);
  }

  await page.reload({ waitUntil: "networkidle" });
  await page.waitForFunction(() => document.body.dataset.playbackReady === "true");
  const persisted = await page.evaluate(() => ({
    scheme: document.documentElement.dataset.colorScheme,
    rotation: document.body.dataset.rotationMinutes,
    enabled: document.body.dataset.enabledModes,
    stored: JSON.parse(localStorage.getItem("tempus-agit:v0.8:settings") || "null")
  }));
  if (persisted.scheme !== "oxide" || persisted.rotation !== "2"
      || persisted.enabled !== "thermal,electrostatics"
      || persisted.stored?.rotationMinutes !== 2) {
    throw new Error(`Settings did not persist across launch: ${JSON.stringify(persisted)}`);
  }

  const times = [
    Date.parse("2026-01-01T12:00:10Z"),
    Date.parse("2026-01-01T12:01:10Z"),
    Date.parse("2026-01-01T12:02:10Z")
  ];
  const selected = [];
  for (const time of times) {
    await page.evaluate(value => window.__chronoCaptureFrame(value), time);
    selected.push(await page.evaluate(() => document.body.dataset.selectedMode));
  }
  if (selected[0] !== selected[1] || selected[1] === selected[2]
      || selected.some(mode => !["thermal", "electrostatics"].includes(mode))) {
    throw new Error(`Two-minute rotation contract failed: ${selected.join(" → ")}`);
  }

  await page.evaluate(() => window.__tempusOpenSettings());
  const electrostatics = page.locator('input[name="enabled-mode"][value="electrostatics"]');
  await electrostatics.click();
  const thermal = page.locator('input[name="enabled-mode"][value="thermal"]');
  if (!await thermal.isDisabled() || !await thermal.isChecked()) {
    throw new Error("The final enabled simulation can still be removed");
  }
  const fixedSelections = [];
  for (let minute = 0; minute < 8; minute += 1) {
    await page.evaluate(value => window.__chronoCaptureFrame(value), times[0] + minute * 60_000);
    fixedSelections.push(await page.evaluate(() => document.body.dataset.selectedMode));
  }
  if (fixedSelections.some(mode => mode !== "thermal")) {
    throw new Error(`Single-mode selection was not fixed: ${fixedSelections.join(",")}`);
  }

  await page.setViewportSize({ width: 640, height: 360 });
  await page.locator("#settings-close").click();
  const compact = await page.evaluate(() => {
    const withinViewport = selector => {
      const box = document.querySelector(selector).getBoundingClientRect();
      return box.width > 0 && box.height > 0 && box.left >= 0 && box.top >= 0
        && box.right <= innerWidth && box.bottom <= innerHeight;
    };
    return ["#stage", ".progress-track", "#elapsed-label", "#clock", "#settings-toggle"]
      .every(withinViewport);
  });
  if (!compact) throw new Error("The compact landscape viewport clips the clock or its controls");
  await page.getByRole("button", { name: "Open settings" }).click();
  if (!await page.getByRole("button", { name: "Close settings" }).isVisible()) {
    throw new Error("Settings cannot be reached in the compact landscape viewport");
  }

  const removedModes = ["orbital", "magnetism", "waveguide"];
  const removedModeSettings = [
    ...removedModes.map(mode => ({
      key: "chronophysics:v0.6:settings",
      urlMode: mode,
      saved: { selectionCadence: "fixed", fixedMode: mode },
      enabled: ["structural"],
      rotation: "1"
    })),
    ...[...removedModes.map(mode => [mode]), ["orbital", "magnetism"], removedModes].map(modes => ({
      key: "tempus-agit:v0.8:settings",
      urlMode: modes.at(-1),
      saved: { enabledModes: modes, rotationMinutes: 3 },
      enabled: Catalog.MODES,
      rotation: "3"
    })),
    {
      key: "tempus-agit:v0.8:settings",
      urlMode: "waveguide",
      saved: { enabledModes: ["waveguide", "orbital", "optics", "magneticfield", "magnetism", "thermal"], rotationMinutes: 3 },
      enabled: ["thermal", "optics", "magneticfield"],
      rotation: "3"
    },
    {
      key: "tempus-agit:v0.8:settings",
      urlMode: "magnetism",
      saved: { enabledModes: ["softvoidcompression", "magnetism", "optics", "waveguide", "orbital"], rotationMinutes: 4 },
      enabled: ["optics", "softvoidcompression"],
      rotation: "4"
    }
  ];
  for (const { key, urlMode, saved, enabled, rotation } of removedModeSettings) {
    await page.evaluate(({ storageKey, settings }) => {
      localStorage.clear();
      localStorage.setItem(storageKey, JSON.stringify(settings));
    }, { storageKey: key, settings: saved });
    await page.goto(`${origin}/?ui=1&p=0&mode=${urlMode}&start=2026-01-01T12%3A00%3A10.000Z`, { waitUntil: "networkidle" });
    await page.waitForFunction(() => document.body.dataset.playbackReady === "true");
    const state = await page.evaluate(() => ({
      options: [...document.querySelectorAll('input[name="enabled-mode"]')].map(input => input.value),
      enabled: document.body.dataset.enabledModes,
      selected: document.body.dataset.selectedMode,
      rotation: document.body.dataset.rotationMinutes
    }));
    if (state.options.join(",") !== Catalog.MODES.join(",") || removedModes.some(mode => state.options.includes(mode))
        || state.enabled !== enabled.join(",") || !enabled.includes(state.selected) || state.rotation !== rotation) {
      throw new Error(`Saved selection with a removed mode did not recover: ${JSON.stringify({ saved, state })}`);
    }
  }

  await page.evaluate(() => {
    localStorage.clear();
    localStorage.setItem("tempus-agit:v0.8:settings", JSON.stringify({
      clockFormat: "hhmmss", view: "technical", colorScheme: "oxide",
      rotationMinutes: 3, enabledModes: ["seismic", "softseismic"]
    }));
  });
  await page.goto(`${origin}/?ui=1&p=0&format=hhmmss&start=2026-01-01T12%3A00%3A10.000Z`, { waitUntil: "networkidle" });
  await page.waitForFunction(() => document.body.dataset.playbackReady === "true");
  if (!/^\d{2} \d{2}$/.test(await page.locator("#clock").textContent())
      || await page.locator("#technical-readout").isVisible()
      || await page.locator("#clock-format, #view-mode").count()
      || !await page.locator("#simulation-legend").isVisible()
      || await page.getAttribute("body", "data-color-scheme") !== "oxide"
      || await page.getAttribute("body", "data-rotation-minutes") !== "3"
      || await page.getAttribute("body", "data-enabled-modes") !== "seismic,softseismic") {
    throw new Error("Legacy View and seconds values changed the current display or discarded valid saved choices");
  }
  if (await page.locator("#fullscreen-hint").isVisible()) throw new Error("Escape hint appeared in a window");
  await page.keyboard.press("f");
  await page.waitForFunction(() => Boolean(document.fullscreenElement) && !document.querySelector("#fullscreen-hint").hidden);
  if (await page.locator("#fullscreen-hint").textContent() !== "ESC to exit full screen") {
    throw new Error("Incorrect full-screen Escape hint");
  }
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => !document.fullscreenElement && document.querySelector("#fullscreen-hint").hidden);
  if (!await page.locator("#simulation-legend").isVisible()) throw new Error("Escape interrupted playback");
  if (errors.length) throw new Error(`Browser errors:\n${errors.join("\n")}`);
  await browser.close();
  console.log("Tempus Agit settings passed: persistence, palettes, enabled-mode filtering, removed-mode recovery, and multi-minute rotation");
} finally {
  server.kill("SIGTERM");
}

async function waitForServer(url) {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    try {
      const response = await fetch(url);
      if (response.ok) return;
    } catch (_) {}
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error("Local settings-test server did not start");
}
