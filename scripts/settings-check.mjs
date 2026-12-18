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
  const enabledChoices = () => page.locator('input[name="enabled-mode"]:checked')
    .evaluateAll(inputs => inputs.map(input => input.value).sort().join(","));
  const defaultRotation = Catalog.DEFAULT_ROTATION.join(",");
  const defaultChoiceSet = [...Catalog.DEFAULT_ROTATION].sort().join(",");
  const fullChoiceSet = [...Catalog.MODES].sort().join(",");
  if (options.sort().join(",") !== fullChoiceSet || await enabledChoices() !== defaultChoiceSet) {
    throw new Error("A clean launch must list the full catalog and check only the default rotation");
  }
  const latticeVoidFracture = page.locator('input[name="enabled-mode"][value="voidfracture"]');
  const softVoidFracture = page.locator('input[name="enabled-mode"][value="softvoidfracture"]');
  if (await latticeVoidFracture.isChecked() || !await softVoidFracture.isChecked()) {
    throw new Error("Only the soft negative-space fracture should start enabled");
  }
  await latticeVoidFracture.check();
  if (await enabledChoices() !== fullChoiceSet) {
    throw new Error("The lattice negative-space fracture must remain selectable");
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

  // A backward wall-clock correction should immediately show the corrected time.
  await page.evaluate(value => window.__chronoCaptureFrame(value), times[0] - 9_900);
  const corrected = await page.evaluate(() => ({
    mode: document.body.dataset.selectedMode,
    transition: document.body.dataset.transitionFrom
  }));
  if (corrected.mode !== selected[0] || corrected.transition) {
    throw new Error(`Backward clock correction rendered a future scene: ${JSON.stringify(corrected)}`);
  }

  await page.evaluate(() => window.__tempusOpenSettings());
  const electrostatics = page.locator('input[name="enabled-mode"][value="electrostatics"]');
  await electrostatics.click();
  const thermal = page.locator('input[name="enabled-mode"][value="thermal"]');
  if (!await thermal.isEnabled() || !await thermal.isChecked()) {
    throw new Error("The final enabled simulation could not be unchecked");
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
    return ["#stage", ".progress-track", "#simulation-legend", "#settings-toggle"]
      .every(withinViewport);
  });
  if (!compact) throw new Error("The compact landscape viewport clips the clock or its controls");
  await page.getByRole("button", { name: "Open settings" }).click();
  if (!await page.getByRole("button", { name: "Close settings" }).isVisible()) {
    throw new Error("Settings cannot be reached in the compact landscape viewport");
  }

  await page.reload({ waitUntil: "networkidle" });
  await page.waitForFunction(() => document.body.dataset.playbackReady === "true");
  const relaunched = await page.evaluate(() => ({
    scheme: document.documentElement.dataset.colorScheme,
    rotation: document.body.dataset.rotationMinutes,
    enabled: document.body.dataset.enabledModes,
    stored: JSON.parse(localStorage.getItem("tempus-agit:v0.8:settings") || "null")
  }));
  if (relaunched.scheme !== "oxide" || relaunched.rotation !== "2"
      || relaunched.enabled !== defaultRotation || await enabledChoices() !== defaultChoiceSet
      || relaunched.stored?.rotationMinutes !== 2 || relaunched.stored?.colorScheme !== "oxide"
      || Object.hasOwn(relaunched.stored, "enabledModes")) {
    throw new Error(`Relaunch did not restore the default rotation while preserving palette and interval: ${JSON.stringify(relaunched)}`);
  }

  const stalePreferences = [
    { key: "chronophysics:v0.6:settings", urlMode: "orbital", scheme: "oxide", rotation: "1",
      saved: { selectionCadence: "fixed", fixedMode: "orbital", colorScheme: "oxide" } },
    { key: "tempus-agit:v0.7:settings", urlMode: "waveguide", scheme: "nocturne", rotation: "4",
      saved: { enabledModes: ["thermal"], rotationMinutes: 4, colorScheme: "nocturne" } },
    { key: "tempus-agit:v0.8:settings", urlMode: "magnetism", scheme: "oxide", rotation: "3",
      saved: { enabledModes: ["orbital", "magnetism", "optics"], rotationMinutes: 3, colorScheme: "oxide" } },
    { key: "tempus-agit:v0.8:settings", urlMode: "waterfill", scheme: "oxide", rotation: "1",
      saved: { enabledModes: ["waterfill", "watertank"], rotationMinutes: 1, colorScheme: "oxide",
        paletteOverrides: { oxide: { waterLiquid: "#123456", pocketGas: "#345678", particle: "#abcdef" } } } },
    { key: "chronophysics:v0.6:settings", urlMode: "watertank", scheme: "nocturne", rotation: "1",
      saved: { selectionCadence: "fixed", fixedMode: "watertank", colorScheme: "nocturne" } }
  ];
  for (const { key, urlMode, saved, scheme, rotation } of stalePreferences) {
    await page.evaluate(({ storageKey, settings }) => {
      localStorage.clear();
      localStorage.setItem(storageKey, JSON.stringify(settings));
    }, { storageKey: key, settings: saved });
    await page.goto(`${origin}/?ui=1&p=0&mode=${urlMode}&start=2026-01-01T12%3A00%3A10.000Z`, { waitUntil: "networkidle" });
    await page.waitForFunction(() => document.body.dataset.playbackReady === "true");
    const state = await page.evaluate(() => ({
      enabled: document.body.dataset.enabledModes,
      selected: document.body.dataset.selectedMode,
      rotation: document.body.dataset.rotationMinutes,
      scheme: document.body.dataset.colorScheme,
      particle: window.ChronoCore.sanitizePaletteOverrides(
        JSON.parse(localStorage.getItem("tempus-agit:v0.8:settings") || "{}").paletteOverrides
      ).oxide,
      appliedParticle: document.querySelector("#palette-particle").value,
      retiredColorInputs: document.querySelectorAll("#palette-waterLiquid, #palette-pocketGas").length
    }));
    if (urlMode === "waterfill" && (state.retiredColorInputs || state.appliedParticle !== "#abcdef"
        || JSON.stringify(state.particle) !== '{"particle":"#abcdef"}')) {
      throw new Error(`Retired water color overrides were retained or an active particle override was lost: ${JSON.stringify(state)}`);
    }
    if (state.enabled !== defaultRotation || await enabledChoices() !== defaultChoiceSet
        || !Catalog.DEFAULT_ROTATION.includes(state.selected) || state.rotation !== rotation || state.scheme !== scheme) {
      throw new Error(`Stale preferences did not restore the default rotation while preserving appearance and timing: ${JSON.stringify({ saved, state })}`);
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
      || await page.getAttribute("body", "data-enabled-modes") !== defaultRotation) {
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
  await page.evaluate(() => window.__tempusOpenSettings());
  for (const scheme of ["blueprint", "verdigris", "plum"]) {
    await page.selectOption("#color-scheme", scheme);
    const palette = await page.evaluate(() => ({
      controls: getComputedStyle(document.documentElement).getPropertyValue("--ink").trim(),
      solver: window.ChronoSimulations.COLORS.ink,
      meta: document.querySelector('meta[name="theme-color"]').content,
      scheme: document.documentElement.dataset.colorScheme
    }));
    if (palette.scheme !== scheme || palette.controls !== palette.solver || palette.meta !== palette.solver) {
      throw new Error(`Palette mismatch between interface, metadata and renderer: ${JSON.stringify(palette)}`);
    }
  }
  await page.reload({ waitUntil: "networkidle" });
  await page.waitForFunction(() => document.body.dataset.playbackReady === "true");
  if (await page.locator("html").getAttribute("data-color-scheme") !== "plum") {
    throw new Error("The new palette did not persist on relaunch");
  }

  const selectNone = page.getByRole("button", { name: "Select none" });
  const selectAll = page.getByRole("button", { name: "Select all" });
  const selectedCount = page.locator("#mode-selection-count");
  await page.evaluate(() => window.__tempusOpenSettings());
  await selectNone.click();
  if (await enabledChoices() || await selectedCount.textContent() !== `0 of ${Catalog.MODES.length} selected`) {
    throw new Error("Select none did not clear the group");
  }
  await page.getByRole("button", { name: "Close settings" }).click();
  const beforeRollover = new Date(2026, 0, 1, 12, 59, 59, 800).getTime();
  for (const [instant, text] of [[beforeRollover, "12 59"], [beforeRollover + 500, "13 00"]]) {
    await page.evaluate(time => window.__chronoCaptureFrame(time), instant);
    const plain = await page.evaluate(() => {
      const clock = document.querySelector("#clock");
      const rect = clock.getBoundingClientRect();
      return {
        text: clock.textContent,
        withinScreen: rect.left >= 0 && rect.right <= innerWidth && rect.top >= 0 && rect.bottom <= innerHeight,
        mode: document.body.dataset.selectedMode,
        bucket: document.body.dataset.selectionBucket,
        transition: document.body.dataset.transitionFrom,
        canvas: getComputedStyle(document.querySelector("#simulation")).display,
        hasLegend: !document.querySelector("#simulation-legend").hidden,
        hasProgress: getComputedStyle(document.querySelector(".progress-track")).display !== "none"
      };
    });
    if (plain.text !== text || !plain.withinScreen || plain.mode || plain.bucket || plain.transition
      || plain.canvas !== "none" || plain.hasLegend || plain.hasProgress) {
      throw new Error(`The standalone clock did not keep the correct visible time: ${JSON.stringify(plain)}`);
    }
  }
  await page.getByRole("button", { name: "Open settings" }).click();
  await thermal.click();
  await page.waitForFunction(() => document.body.dataset.selectedMode === "thermal"
    && !document.querySelector("#simulation-legend").hidden);
  await thermal.click();
  await page.waitForFunction(() => document.body.classList.contains("is-clock-only"));
  await selectAll.click();
  if (await enabledChoices() !== fullChoiceSet
      || await selectedCount.textContent() !== `${Catalog.MODES.length} of ${Catalog.MODES.length} selected`) {
    throw new Error("Select all did not restore the full group");
  }
  await page.waitForFunction(() => Boolean(document.body.dataset.selectedMode));
  await selectNone.click();
  await page.reload({ waitUntil: "networkidle" });
  await page.waitForFunction(() => document.body.dataset.playbackReady === "true");
  if (await enabledChoices() !== defaultChoiceSet || await page.getAttribute("body", "data-color-scheme") !== "plum") {
    throw new Error("Relaunch from clock-only mode did not restore the default rotation and saved palette");
  }

  const custom = await browser.newPage({ viewport: { width: 640, height: 380 } });
  custom.on("pageerror", error => errors.push(error.message));
  await custom.goto(`${origin}/?ui=1&p=0.35&mode=structural&start=2026-01-01T12:48:10&rate=0.000001`);
  await custom.waitForFunction(() => document.body.dataset.playbackReady === "true");
  await custom.evaluate(() => {
    const simulations = window.ChronoSimulations;
    const draw = simulations.draw;
    window.auditScene = {};
    simulations.draw = (mode, scene) => {
      const result = draw(mode, scene);
      window.auditScene = { mask: scene.mask, seed: scene.seed, progress: scene.progress, telemetry: simulations.getTelemetry(mode) };
      return result;
    };
    window.__tempusOpenSettings();
  });
  await custom.locator("#palette-editor summary").click();
  await custom.waitForFunction(() => window.auditScene.mask);
  await custom.evaluate(() => { window.auditBefore = window.auditScene; });
  const setHex = async (label, value) => {
    const input = custom.getByRole("textbox", { name: `${label} hex`, exact: true });
    await input.fill(value);
    await input.press("Tab");
  };
  await setHex("Numeral outline", "#aaff20");
  await setHex("Midpoint", "#6a4aaa");
  await setHex("Background", "#23161a");
  await custom.waitForFunction(() => {
    const colors = window.ChronoSimulations.COLORS;
    return colors.ink === "#23161a" && colors.outline === "#aaff20" && colors.rampNeutral === "#6a4aaa";
  });
  const stable = await custom.evaluate(() => {
    const { mask, seed, progress, telemetry } = window.auditScene;
    const before = window.auditBefore;
    const style = getComputedStyle(document.documentElement);
    return mask === before.mask && seed === before.seed && progress === before.progress
      && JSON.stringify(telemetry) === JSON.stringify(before.telemetry)
      && style.getPropertyValue("--outline").trim() === "#aaff20";
  });
  if (!stable) throw new Error("Palette edits reset structural state or failed to update the screen");
  await custom.selectOption("#color-scheme", "plum");
  await setHex("Films", "#e134ca");
  await custom.selectOption("#color-scheme", "mineral");
  if (await custom.locator("#palette-outline").inputValue() !== "#aaff20") {
    throw new Error("Switching presets lost the selected preset's overrides");
  }
  await custom.getByRole("button", { name: "Reset this preset" }).click();
  if (await custom.locator("#palette-outline").inputValue() === "#aaff20") {
    throw new Error("Reset did not restore the active preset defaults");
  }
  await custom.selectOption("#color-scheme", "plum");
  await custom.reload();
  await custom.waitForFunction(() => document.body.dataset.playbackReady === "true");
  if (await custom.locator("#palette-foamFilm").inputValue() !== "#e134ca"
      || await custom.locator("#color-scheme").inputValue() !== "plum"
      || await custom.locator('input[name="enabled-mode"]:checked').count() !== Catalog.DEFAULT_ROTATION.length) {
    throw new Error("Per-preset overrides or normal launch choices were lost after reload");
  }
  await custom.close();

  const blockedStorage = await browser.newPage({ viewport: { width: 640, height: 360 } });
  blockedStorage.on("pageerror", error => errors.push(error.message));
  await blockedStorage.addInitScript(() => {
    Object.defineProperty(window, "localStorage", {
      get() { throw new DOMException("Storage disabled by policy", "SecurityError"); }
    });
  });
  await blockedStorage.goto(`${origin}/?ui=1&p=0&mode=thermal`, { waitUntil: "networkidle" });
  await blockedStorage.waitForFunction(() => document.body.dataset.playbackReady === "true");
  await blockedStorage.evaluate(() => window.__tempusOpenSettings());
  await blockedStorage.selectOption("#color-scheme", "oxide");
  const sessionScheme = await blockedStorage.locator("html").getAttribute("data-color-scheme");
  if (sessionScheme !== "oxide") throw new Error("Blocked storage prevented a session palette change");
  await blockedStorage.close();
  if (errors.length) throw new Error(`Browser errors:\n${errors.join("\n")}`);
  await browser.close();
  console.log("Tempus Agit settings passed: default rotation on launch, persistent palettes and intervals, session filtering, legacy recovery, and multi-minute rotation");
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
