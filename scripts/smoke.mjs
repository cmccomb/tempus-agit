import Catalog from "../src/modes.js";
import { chromium } from "playwright-core";
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const chrome = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const port = Number(process.env.TEMPUS_SMOKE_PORT || process.env.CHRONO_SMOKE_PORT || 4175);
const modeCatalog = Catalog.MODES;
const requestedModes = (process.env.TEMPUS_SMOKE_MODES || "")
  .split(",")
  .map((mode) => mode.trim())
  .filter((mode) => modeCatalog.includes(mode));
const modes = requestedModes.length ? requestedModes : modeCatalog;
const solverSignatures = {
  thermal: "HEAT EQUATION",
  thermalfield: "DIRICHLET HEATERS",
  wave: "2D WAVE EQUATION",
  wavescattering: "ACOUSTIC WAVE SCATTERING",
  drivenwave: "VIBRATING NUMERAL BOUNDARIES",
  reaction: "FITZHUGH–NAGUMO",
  reactionfield: "EXCITABLE FIELD",
  aerodynamics: "D2Q9 LATTICE–BOLTZMANN",
  internalflow: "SINGLE SUPPLY",
  waterfill: "PRESSURE-DRIVEN FRONTS",
  watertank: "PLANAR FILLING TANK",
  optics: "GEOMETRIC OPTICS",
  pendulums: "COUPLED PHYSICAL PENDULUMS",
  magneticfield: "MAGNETOSTATIC POISSON FIELD",
  foam: "2D LATTICE FOAM",
  solidification: "DIRECTIONAL SOLIDIFICATION",
  solidificationfield: "EXTERNAL SOLIDIFICATION",
  springchain: "ACTUATED MASS–SPRING CHAIN",
  seismic: "FIRST-MODE SHEAR CONTINUUM",
  voidcompression: "NUMERAL VOIDS",
  voidfracture: "NUMERAL-VOID STRESS CONCENTRATIONS",
  structural: "GEOMETRICALLY NONLINEAR NUMERAL TRUSS",
  softvoidcompression: "ELASTIC PLANE-STRESS CONTINUUM",
  softstructural: "ELASTIC PLANE-STRESS CONTINUUM",
  softvoidfracture: "COHESIVE PLANE-STRESS CONTINUUM",
  softfracture: "COHESIVE PLANE-STRESS CONTINUUM",
  softseismic: "DEFORMED MATERIAL SURFACE",
  fracture: "EQUILIBRATED COHESIVE NUMERAL LATTICES",
  granular: "2D HARD-DISK DEM",
  granularflow: "EXTERNAL 2D HARD-DISK DEM",
  electrostatics: "DIRICHLET LAPLACE FIELD"
};
const errors = [];
const server = spawn("python3", ["-m", "http.server", String(port), "--directory", repo], { stdio: "ignore" });

try {
  await waitForServer(`http://127.0.0.1:${port}/`);
  const browser = await chromium.launch({ executablePath: chrome, headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });

  const shapeClock = encodeURIComponent(new Date(2026, 0, 1, 12, 8, 3).toISOString());
  for (const mode of modes) {
    console.log(`smoke: ${mode}`);
    const progress = ["granular", "granularflow"].includes(mode) ? 0.03 : 0.55;
    await page.goto(`http://127.0.0.1:${port}/?mode=${mode}&p=${progress}&view=technical&ui=0&start=${shapeClock}`, { waitUntil: "networkidle" });
    try {
      await page.waitForFunction(() => document.body.dataset.playbackReady === "true", null, { timeout: 60_000 });
    } catch (error) {
      throw new Error(`Playback timeout in ${mode}: ${errors.join(" | ") || error.message}`);
    }
    const state = await page.evaluate(() => ({
      clock: document.querySelector("#clock")?.textContent,
      mode: document.querySelector("#mode-name")?.textContent,
      canvasWidth: document.querySelector("#simulation")?.width,
      foregroundWidth: document.querySelector("#foreground")?.width,
      progress: document.querySelector("#progress-bar")?.style.width,
      readout: document.querySelector("#technical-readout")?.textContent,
      playbackReady: document.body.dataset.playbackReady,
      legendCount: document.querySelectorAll(".simulation-legend:not([hidden])").length,
      legendMode: document.querySelector("#simulation-legend").dataset.mode,
      legendTitle: document.querySelector(".legend-title")?.textContent
    }));
    if (!/^\d{2} \d{2}$/.test(state.clock || "")) throw new Error(`Clock failed in ${mode}: ${state.clock}`);
    if (state.mode !== Catalog.META[mode].name) throw new Error(`Mode label failed in ${mode}: ${state.mode}`);
    if (!state.canvasWidth || !state.foregroundWidth) throw new Error(`Canvas failed in ${mode}`);
    if (Math.abs(parseFloat(state.progress || "0") - progress * 100) > 0.001) throw new Error(`Progress failed in ${mode}: ${state.progress}`);
    if (!state.readout?.includes(solverSignatures[mode])) throw new Error(`Active solver signature failed in ${mode}: ${state.readout}`);
    if (state.playbackReady !== "true") throw new Error(`Playback receipt trigger failed in ${mode}`);
    if (state.legendCount !== 1 || state.legendMode !== mode || !state.legendTitle) {
      throw new Error(`Missing or stale legend on first rendered mode ${mode}: ${JSON.stringify(state)}`);
    }

    for (const scheme of ["oxide", "nocturne", "mineral"]) {
      const key = await page.evaluate(name => {
        document.documentElement.dataset.colorScheme = window.ChronoSimulations.setColorScheme(name);
        const at = Number(document.body.dataset.frameNow);
        return window.__chronoCaptureFrame(at).then(() => {
          const legend = document.querySelector("#simulation-legend");
          const bar = legend.querySelector(".legend-bar");
          const marks = [...legend.querySelectorAll(".legend-mark")];
          return { mode: legend.dataset.mode, hidden: legend.hidden,
            colored: bar ? Boolean(bar.style.background) : marks.length > 0
              && marks.every(mark => Boolean(mark.style.getPropertyValue("--mark"))) };
        });
      }, scheme);
      if (key.mode !== mode || key.hidden || !key.colored) throw new Error(`Legend failed in ${mode} / ${scheme}`);
    }

    // Check the very same draw call whose scene the scheduler captures.
    const shape = await page.evaluate(() => new Promise(resolve => {
      const draw = window.ChronoSimulations.draw;
      window.ChronoSimulations.draw = (activeMode, env) => {
        const poses = new Map();
        const strokeText = env.ctx.strokeText;
        const rigidPlates = activeMode === "pendulums" || activeMode === "springchain";
        const foreground = env.fg;
        const closePath = foreground.closePath;
        let closedFixtures = 0;
        if (activeMode.startsWith("soft")) {
          foreground.closePath = function () {
            closedFixtures += 1;
            return closePath.call(this);
          };
        }
        if (rigidPlates) {
          env.ctx.strokeText = function (text, x, y, ...rest) {
            if (/^[0-9]$/.test(text)) poses.set(env.mask.slotAt(x), this.getTransform());
            return strokeText.call(this, text, x, y, ...rest);
          };
        }
        const readout = draw(activeMode, env);
        env.ctx.strokeText = strokeText;
        foreground.closePath = closePath;
        window.ChronoSimulations.draw = draw;
        const { loops, lattice } = window.ChronoTransitions.capture(env);
        resolve({
          platesAligned: !rigidPlates || (poses.size === 4 && loops.every(loop => {
            const p = loop.points[0];
            const pose = poses.get(loop.slot);
            if (!pose) return false;
            const drawn = pose.transformPoint(new DOMPoint(p.x, p.y));
            return Math.hypot(drawn.x / env.dpr - p.x - p.dx, drawn.y / env.dpr - p.y - p.dy) < 0.001;
          })),
          closedFixtures,
          slots: new Set(loops.map(loop => loop.slot)).size,
          counters: loops.filter(loop => loop.slot === 3 && loop.hole).length,
          font: env.mask.font,
          fontLoaded: Array.from(document.fonts).some(
            face => face.family.replaceAll('"', '') === "Tempus Round" && face.status === "loaded"
          ),
          gapWidth: env.mask.slots[2].right - env.mask.slots[2].left,
          digitWidth: env.mask.pitch,
          separatorSlot: env.mask.slotAt(env.w * 0.5),
          separatorMaterial: env.mask.contains(env.w * 0.5, env.h * 0.49),
          finite: loops.every(loop => loop.points.every(p => [p.x, p.y, p.dx, p.dy].every(Number.isFinite))),
          mesh: Boolean(lattice),
          maxDisplacement: lattice ? Math.max(...lattice.nodes.map(p => Math.hypot(p.dx, p.dy))) : 0
        });
        return readout;
      };
    }));
    if (mode.startsWith("soft") && shape.closedFixtures) throw new Error(`Unexpected closed fixture path in ${mode}`);
    if (!shape.platesAligned || shape.slots !== 4 || shape.counters !== 0 || shape.separatorSlot !== null
      || !shape.font.includes("Tempus Round") || !shape.fontLoaded || shape.gapWidth >= shape.digitWidth
      || shape.separatorMaterial || !shape.finite || (shape.mesh && !shape.maxDisplacement)) {
      throw new Error(`Transition geometry failed for ${mode} at 12:08: ${JSON.stringify(shape)}`);
    }
  }

  for (const mode of ["aerodynamics", "internalflow"]) {
    await page.goto(`http://127.0.0.1:${port}/?mode=${mode}&p=0&view=technical&ui=0`, { waitUntil: "networkidle" });
    const initialReadout = await page.locator("#technical-readout").textContent();
    if (!initialReadout?.includes("UIN 0.00 m/s")) {
      throw new Error(`${mode} did not start from rest: ${initialReadout}`);
    }
  }

  await page.goto(`http://127.0.0.1:${port}/?mode=thermal&format=seconds&p=0.55&ui=0&start=${shapeClock}`, { waitUntil: "networkidle" });
  await page.waitForFunction(() => document.body.dataset.playbackReady === "true");
  const clock = await page.locator("#clock").textContent();
  const physicalClock = await page.evaluate(() => document.body.dataset.physicalClock);
  if (!/^\d{2} \d{2}$/.test(clock || "") || !/^\d{2}:\d{2}$/.test(physicalClock || "")) {
    throw new Error(`Retired seconds query changed the minute clock: ${clock} / ${physicalClock}`);
  }
  if (await page.locator("#selection-cadence").count()) {
    throw new Error("Legacy cadence selector remains in settings");
  }
  const rotationControl = await page.locator("#rotation-minutes").getAttribute("min");
  if (rotationControl !== "1") throw new Error("Rotation minutes must remain positive");

  for (const viewport of [{ width: 960, height: 360 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(viewport);
    await page.goto(
      `http://127.0.0.1:${port}/?mode=structural&p=0.55&view=technical&ui=0&start=${shapeClock}`,
      { waitUntil: "networkidle" }
    );
    await page.waitForFunction(() => document.body.dataset.playbackReady === "true");
    const layout = await page.evaluate(() => {
      const rect = (selector) => document.querySelector(selector).getBoundingClientRect();
      const stage = rect("#stage");
      const identity = rect(".identity");
      const telemetry = rect("#telemetry");
      const technical = rect("#technical-readout");
      const legend = rect("#simulation-legend");
      const clock = rect("#clock");
      const controls = rect("#settings-toggle");
      return {
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
        stage,
        identity,
        telemetry,
        technical, legend, clock, controls,
        technicalVisible: getComputedStyle(document.querySelector("#technical-readout")).display !== "none"
      };
    });
    const insideViewport = rect => rect.top >= -0.5 && rect.left >= -0.5
      && rect.right <= layout.viewportWidth + 0.5 && rect.bottom <= layout.viewportHeight + 0.5;
    const overlaps = (a, b) => a.left < b.right - 0.5 && a.right > b.left + 0.5
      && a.top < b.bottom - 0.5 && a.bottom > b.top + 0.5;
    if (Math.abs(layout.stage.height - layout.viewportHeight) > 0.5
      || Math.abs(layout.stage.width - layout.viewportWidth) > 0.5
      || !insideViewport(layout.telemetry)
      || !insideViewport(layout.identity)
      || !insideViewport(layout.legend)
      || layout.legend.width <= 0
      || [layout.telemetry, layout.clock, layout.controls].some(rect => overlaps(layout.legend, rect))
      || (layout.technicalVisible && (!insideViewport(layout.technical) || overlaps(layout.legend, layout.technical)))) {
      throw new Error(`Responsive chrome escaped ${viewport.width}x${viewport.height}: ${JSON.stringify(layout)}`);
    }
  }
  await page.setViewportSize({ width: 1440, height: 900 });

  // Pin a two-mode rotation so catalog additions cannot change this handoff fixture.
  await page.evaluate(() => {
    localStorage.setItem("tempus-agit:v0.8:settings", JSON.stringify({
      enabledModes: ["structural", "electrostatics"]
    }));
  });
  await page.goto(`http://127.0.0.1:${port}/?cadence=minute&view=technical&ui=0&start=2026-01-01T12%3A00%3A50.000`, { waitUntil: "networkidle" });
  const boundary = new Date(2026, 0, 1, 12, 1).getTime();
  const outgoing = await page.locator("#mode-name").textContent();
  const originalSelection = await page.evaluate(() => document.body.dataset.selectedMode);
  const fracture = /FRACTURE/.test(outgoing);
  const sequenceStart = fracture ? boundary : boundary - 4700;
  await page.evaluate(value => window.__chronoCaptureFrame(value), sequenceStart - 100);
  for (const [elapsed, expected] of [[150, "withdraw"], [1750, "recover"], [3900, "morph"], [6000, "reveal"], [7000, undefined]]) {
    await page.evaluate(value => window.__chronoCaptureFrame(value), sequenceStart + elapsed);
    const state = await page.evaluate(() => ({
      ...document.body.dataset,
      legendHidden: document.querySelector("#simulation-legend").hidden,
      legendMode: document.querySelector("#simulation-legend").dataset.mode
    }));
    if (expected === "morph") {
      const contrast = await page.evaluate(() => {
        const layer = document.getElementById("transition");
        const pixels = layer.getContext("2d").getImageData(0, 0, layer.width, layer.height).data;
        const luma = i => 0.2126 * pixels[i] + 0.7152 * pixels[i + 1] + 0.0722 * pixels[i + 2];
        const background = luma(0);
        let peak = background;
        for (let i = 4; i < pixels.length; i += 4) peak = Math.max(peak, luma(i));
        return peak - background;
      });
      if (contrast < 1 || contrast > 85) throw new Error(`Morph boundary contrast: ${contrast}`);
    }
    if (expected === "reveal") {
      const opacity = await page.locator("#transition").evaluate(layer => Number(getComputedStyle(layer).opacity));
      if (!(opacity > 0 && opacity < 1)) throw new Error(`Expected one fading outline layer, got opacity ${opacity}`);
    }
    if (sequenceStart + elapsed < boundary && state.selectedMode !== originalSelection) {
      throw new Error(`Upcoming mode reported before its selection boundary: ${JSON.stringify(state)}`);
    }
    if (state.legendHidden !== Boolean(expected)
        || (!expected && state.legendMode !== state.selectedMode)) {
      throw new Error(`Stale legend at mode handoff: ${JSON.stringify(state)}`);
    }
    if (state.transitionPhase !== expected || (expected && (!state.transitionFrom
      || !state.transitionTo || state.transitionFrom === state.transitionTo))) {
      throw new Error(`At +${elapsed} ms expected ${expected}, got ${JSON.stringify(state)}`);
    }
  }

  await page.evaluate(() => {
    localStorage.setItem("tempus-agit:v0.8:settings", JSON.stringify({
      enabledModes: ["thermal"],
      rotationMinutes: 3
    }));
  });
  const start = encodeURIComponent(new Date(boundary - 10000).toISOString());
  await page.goto(`http://127.0.0.1:${port}/?start=${start}&ui=0`);
  await page.waitForFunction(() => document.body.dataset.playbackReady === "true");
  await page.evaluate(value => window.__chronoCaptureFrame(value), boundary - 250);
  const beforeTick = await page.evaluate(() => document.body.dataset.selectionBucket);
  await page.evaluate(value => window.__chronoCaptureFrame(value), boundary + 250);
  const sameMode = await page.evaluate(() => ({ ...document.body.dataset }));
  if (sameMode.transitionFrom || sameMode.physicalClock !== "12:01"
    || sameMode.selectedMode !== "thermal" || sameMode.rotationMinutes !== "3"
    || sameMode.selectionBucket !== beforeTick || sameMode.digitTransition !== "cells") {
    throw new Error(`Expected a native cell morph during the three-minute dwell: ${JSON.stringify(sameMode)}`);
  }
  if (errors.length) throw new Error(`Browser errors:\n${errors.join("\n")}`);
  await browser.close();
  console.log(`Tempus Agit browser smoke passed: ${modes.length} full-minute modes with legends and minute display`);
} finally {
  server.kill("SIGTERM");
}

async function waitForServer(url) {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    try {
      const response = await fetch(url);
      if (response.ok) return;
    } catch (_) {}
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("Local smoke-test server did not start");
}
