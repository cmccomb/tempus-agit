import Catalog from "../src/modes.js";
import Core from "../src/core.js";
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
  turing: "GRAY–SCOTT TURING PATTERN",
  turingfield: "EXTERIOR GRAY–SCOTT TURING FIELD",
  reactionfield: "EXCITABLE FIELD",
  aerodynamics: "D2Q9 LATTICE–BOLTZMANN",
  internalflow: "SINGLE SUPPLY",
  optics: "GEOMETRIC OPTICS",
  opticsfield: "NUMERAL-SHAPED AIR GAPS IN GLASS",
  pendulums: "COUPLED PHYSICAL PENDULUMS",
  magneticfield: "MAGNETOSTATIC POISSON FIELD",
  foam: "2D LATTICE FOAM",
  foamfield: "CONNECTED EXTERIOR",
  solidification: "DIRECTIONAL SOLIDIFICATION",
  solidificationfield: "EXTERNAL SOLIDIFICATION",
  springchain: "ACTUATED MASS–SPRING CHAIN",
  seismic: "NUMERAL PLANE-STRESS MODES",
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
  electrostatics: "DIRICHLET LAPLACE FIELD",
  plasticpress: "OPPOSED-PLATEN HORIZONTAL HYDRAULIC PRESS"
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
    const state = await page.evaluate(currentMode => {
      const legend = document.querySelector("#simulation-legend");
      const panel = document.querySelector(".playback-key").getBoundingClientRect();
      const wall = ChronoSimulations.getTelemetry(currentMode)?.legendObstacle;
      return {
      clock: document.querySelector("#clock")?.textContent,
      canvasWidth: document.querySelector("#simulation")?.width,
      foregroundWidth: document.querySelector("#foreground")?.width,
      progress: document.querySelector("#progress-bar")?.style.width,
      readout: document.querySelector("#technical-readout")?.textContent,
      playbackReady: document.body.dataset.playbackReady,
      legendCount: document.querySelectorAll(".simulation-legend:not([hidden])").length,
      legendMode: document.querySelector("#simulation-legend").dataset.mode,
      legendTitle: document.querySelector(".legend-title")?.textContent,
      legendIsPhysical: Boolean(wall) && legend.dataset.obstacle === "true",
      legendFits: legend.getBoundingClientRect().bottom < panel.bottom,
      legendMatchesBoundary: !wall || ["left", "top", "right", "bottom"].every(side =>
        Math.abs(wall[side] - panel[side]) < 0.75)
      };
    }, mode);
    if (!/^\d{2} \d{2}$/.test(state.clock || "")) throw new Error(`Clock failed in ${mode}: ${state.clock}`);
    if (!state.canvasWidth || !state.foregroundWidth) throw new Error(`Canvas failed in ${mode}`);
    if (Math.abs(parseFloat(state.progress || "0") - progress * 100) > 0.001) throw new Error(`Progress failed in ${mode}: ${state.progress}`);
    if (!state.readout?.includes(solverSignatures[mode])) throw new Error(`Active solver signature failed in ${mode}: ${state.readout}`);
    if (state.playbackReady !== "true") throw new Error(`Playback receipt trigger failed in ${mode}`);
    if (state.legendCount !== 1 || state.legendMode !== mode || state.legendTitle !== Catalog.META[mode].name
      || !state.legendFits || !state.legendMatchesBoundary
      || state.legendIsPhysical !== (Catalog.META[mode].geometry === Catalog.GEOMETRY.EXTERNAL_FIELD)) {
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
          cutCellReady: !env.geometry.grid,
          singleDomain: !env.geometry.domainMesh || Boolean(
            (env.geometry.domainMesh.contours === env.mask.contours
                || env.geometry.numeralContours === env.mask.contours
                  && env.geometry.domainMesh.contours === env.obstacleMask.contours)
              && !env.geometry.grid && !env.geometry.contourLoops
          ),
          conformingMesh: !env.geometry.domainMesh || Boolean(
            env.geometry.domainMesh.renderedAsElements
              && ["full-control-volumes-plus-boundary-elements", "single-pass-conforming-volume-union"]
                .includes(env.geometry.domainMesh.renderingModel)
              && env.geometry.domainMesh.boundary.some(Boolean)
              && env.geometry.domainMesh.elements.some(Boolean)
          ),
          mesh: Boolean(lattice),
          contourFit: env.geometry.mesh?.state.contourFit,
          maxDisplacement: lattice ? loops.reduce((largest, loop) =>
            loop.points.reduce((max, p) => Math.max(max, Math.hypot(p.dx, p.dy)), largest), 0) : 0
        });
        return readout;
      };
    }));
    if (mode.startsWith("soft") && shape.closedFixtures) throw new Error(`Unexpected closed fixture path in ${mode}`);
    if (!shape.platesAligned || shape.slots !== 4 || shape.counters !== 0 || shape.separatorSlot !== null
      || !shape.font.includes("Tempus Round") || !shape.fontLoaded || shape.gapWidth >= shape.digitWidth
      || shape.separatorMaterial || !shape.finite || !shape.cutCellReady || !shape.singleDomain
      || !shape.conformingMesh || (shape.mesh && (!shape.maxDisplacement
        || !shape.contourFit?.fitted || shape.contourFit.minimumAreaRatio < 0.34
        || shape.contourFit.gapAfter >= shape.contourFit.gapBefore))) {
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

  await page.goto(`http://127.0.0.1:${port}/?mode=thermal&view=technical&ui=0`, { waitUntil: "networkidle" });
  await page.waitForFunction(() => document.body.dataset.startupPhase === "hold"
    || document.body.dataset.startupPhase === "reveal");
  const startup = await page.evaluate(() => ({
    phase: document.body.dataset.startupPhase,
    opacity: Number(getComputedStyle(document.querySelector("#stage")).opacity),
    progress: Number.parseFloat(document.querySelector("#progress-bar").style.width)
  }));
  if (!(startup.opacity >= 0 && startup.opacity < 1) || startup.progress !== 0) {
    throw new Error(`Startup did not reveal a stable initial condition: ${JSON.stringify(startup)}`);
  }
  await page.waitForFunction(() => !document.body.dataset.startupPhase, null, { timeout: 10_000 });
  await page.waitForFunction(() => Number.parseFloat(document.querySelector("#progress-bar").style.width) > 0);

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
      const track = rect(".progress-track");
      const technical = rect("#technical-readout");
      const legend = rect("#simulation-legend");
      const clock = rect("#clock");
      const controls = rect("#settings-toggle");
      return {
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
        stage,
        track,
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
      || Math.abs(layout.track.width - layout.viewportWidth) > 0.5
      || Math.abs(layout.track.bottom - layout.viewportHeight) > 0.5
      || layout.track.height <= 0 || layout.clock.width !== 0
      || !insideViewport(layout.legend)
      || layout.legend.width <= 0
      || overlaps(layout.legend, layout.controls)
      || (layout.technicalVisible && (!insideViewport(layout.technical) || overlaps(layout.legend, layout.technical)))) {
      throw new Error(`Responsive chrome escaped ${viewport.width}x${viewport.height}: ${JSON.stringify(layout)}`);
    }
  }
  await page.setViewportSize({ width: 1440, height: 900 });

  await page.goto(
    `http://127.0.0.1:${port}/?mode=structural&start=2026-01-01T12:08:00&rate=0.000001&ui=0`,
    { waitUntil: "networkidle" }
  );
  await page.waitForFunction(() => document.body.dataset.playbackReady === "true");
  const minuteProgress = await page.evaluate(async () => {
    const bottom = document.querySelector(".progress-track");
    const start = Date.parse("2026-01-01T12:08:00");
    const samples = [];
    for (const elapsed of [0, 30_000, 59_900, 60_000]) {
      await __chronoCaptureFrame(start + elapsed);
      samples.push([parseFloat(bottom.firstElementChild.style.width), Number(bottom.ariaValueNow)]);
    }
    return [Number(bottom.ariaValueMax), samples];
  });
  const [minuteMaximum, [empty, half, nearlyFull, reset]] = minuteProgress;
  if (minuteMaximum !== 60 || empty[0] !== 0 || half[0] !== 50 || half[1] !== 30
    || nearlyFull[0] < 99.8 || nearlyFull[1] !== 59 || reset[0] !== 0) {
    throw new Error(`Incorrect 60-second progress bar: ${JSON.stringify(minuteProgress)}`);
  }

  for (const mode of ["granular", "granularflow"]) {
    await page.goto(`http://127.0.0.1:${port}/?mode=${mode}&p=0.09&start=${shapeClock}&ui=0`);
    await page.waitForFunction(() => document.body.dataset.playbackReady === "true");
    const pile = page.getByRole("button", { name: "In pile" });
    await pile.click();
    if (await pile.getAttribute("aria-pressed") !== "true") throw new Error(`Granular legend click failed in ${mode}`);
    await pile.press("Space");
    if (await pile.getAttribute("aria-pressed") !== "false") throw new Error(`Granular legend keyboard reset failed in ${mode}`);
  }

  const selectForSession = (enabled, minutes) => page.evaluate(({ enabled, minutes }) => {
    for (const checkbox of document.querySelectorAll('input[name="enabled-mode"]')) {
      checkbox.checked = enabled.includes(checkbox.value);
    }
    const interval = document.getElementById("rotation-minutes");
    interval.value = String(minutes);
    interval.dispatchEvent(new Event("change", { bubbles: true }));
  }, { enabled, minutes });

  // Use a mode with an intentional rim for the rim continuity measurement.
  const rimModes = ["optics", "electrostatics"];
  let boundary = new Date(2026, 0, 1, 12, 1).getTime();
  while (Core.pickEnabledMode(boundary - 1, 1, rimModes) !== "optics") {
    boundary += 60_000;
  }
  const transitionStart = encodeURIComponent(new Date(boundary - 10_000).toISOString());
  await page.goto(`http://127.0.0.1:${port}/?cadence=minute&view=technical&ui=0&start=${transitionStart}`, { waitUntil: "networkidle" });
  await selectForSession(rimModes, 1);
  await page.waitForFunction(() => document.body.dataset.selectedMode === "optics");
  const originalSelection = await page.evaluate(() => document.body.dataset.selectedMode);
  const transitionTiming = await page.evaluate(() => ({
    freeze: ChronoTransitions.freezeMs,
    lead: ChronoTransitions.revealMs
  }));
  const sequenceStart = boundary - transitionTiming.lead;
  await page.evaluate(() => {
    const draw = ChronoSimulations.draw;
    const paint = ChronoTransitions.paint;
    const poseAt = ChronoNumeralSnake.poseAt;
    let scene, transition;
    window.modeExperimentSamples = [];
    ChronoNumeralSnake.poseAt = (plan, progress) => {
      const pose = poseAt(plan, progress);
      if (pose.head) window.snakeHeads.push({ slot: plan.sourceSlot.index, ...pose.head });
      return pose;
    };
    ChronoSimulations.draw = (mode, nextScene) => {
      if (nextScene.ctx.canvas.id === "simulation") {
        scene = nextScene;
        window.modeExperimentSamples.push({ mode, nowMs: nextScene.nowMs, progress: nextScene.progress });
      }
      return draw(mode, nextScene);
    };
    ChronoTransitions.paint = (ctx, state, ...args) => {
      const methods = ["drawImage", "fill", "fillRect", "stroke"];
      const originals = methods.map(name => [name, ctx[name]]);
      const counts = Object.fromEntries(methods.map(name => [name, 0]));
      for (const [name, method] of originals) {
        ctx[name] = function (...drawArgs) {
          counts[name]++;
          return method.apply(this, drawArgs);
        };
      }
      try {
        transition = state;
        window.snakeHeads = [];
        return paint(ctx, state, ...args);
      } finally {
        for (const [name, method] of originals) ctx[name] = method;
        window.transitionPrimitives = counts;
      }
    };
    window.measureRimStrength = inTransition => {
      const shape = inTransition ? transition.source : ChronoTransitions.capture(scene);
      const combined = document.createElement("canvas");
      combined.width = scene.ctx.canvas.width;
      combined.height = scene.ctx.canvas.height;
      const ctx = combined.getContext("2d", { willReadFrequently: true });
      // Measure the rim on the same ink background as the outline-only phase.
      ctx.fillStyle = ChronoSimulations.COLORS.ink;
      ctx.fillRect(0, 0, combined.width, combined.height);
      ctx.drawImage(scene.fg.canvas, 0, 0);
      const layer = document.getElementById("transition");
      ctx.globalAlpha = Number(getComputedStyle(layer).opacity);
      ctx.drawImage(layer, 0, 0);
      const pixels = ctx.getImageData(0, 0, combined.width, combined.height).data;
      const luma = (x, y) => {
        const i = 4 * (Math.floor(y) * combined.width + Math.floor(x));
        return 0.2126 * pixels[i] + 0.7152 * pixels[i + 1] + 0.0722 * pixels[i + 2];
      };
      const profiles = [];
      const pose = point => [point.x + (inTransition ? 0 : point.dx), point.y + (inTransition ? 0 : point.dy)];
      // The first numeral is unchanged at this scheduled handoff.
      for (const loop of shape.loops.filter(item => item.slot === 0)) {
        for (let j = 0; j < loop.points.length; j++) {
          const [x, y] = pose(loop.points[j]);
          const [qx, qy] = pose(loop.points[(j + 1) % loop.points.length]);
          const length = Math.hypot(qx - x, qy - y);
          if (length < 1) continue;
          const normalX = (qy - y) / length, normalY = (x - qx) / length;
          const sample = distance => luma((x + qx) / 2 + distance * normalX, (y + qy) / 2 + distance * normalY);
          const shoulders = Math.max(Math.min(sample(-2), sample(-3)), Math.min(sample(2), sample(3)));
          // Integrate across the ridge so a one-pixel registration change
          // cannot turn the same subpixel stroke into a false brightness dip.
          const strength = [-1.5, -0.5, 0.5, 1.5].reduce((sum, distance) =>
            sum + Math.max(0, sample(distance) - shoulders), 0);
          profiles.push(strength);
        }
      }
      profiles.sort((a, b) => a - b);
      return profiles[Math.floor(profiles.length / 2)];
    };
  });
  await page.evaluate(value => window.__chronoCaptureFrame(value), sequenceStart - 100);
  const outgoingContrast = await page.evaluate(() => window.measureRimStrength(false));
  if (!(outgoingContrast > 1)) throw new Error(`Missing outgoing numeral boundary: ${outgoingContrast}`);
  let previousHeads;
  let heldIncoming;
  let runningIncoming;
  for (const [elapsed, expected] of [
    [150, "hold"],
    [transitionTiming.freeze + 150, "withdraw"],
    [transitionTiming.freeze + 1750, "recover"],
    [transitionTiming.freeze + 3200, "morph"],
    [transitionTiming.freeze + 3900, "morph"],
    [transitionTiming.freeze + 6000, "reveal"],
    [transitionTiming.freeze + 7000, undefined]
  ]) {
    await page.evaluate(value => window.__chronoCaptureFrame(value), sequenceStart + elapsed);
    const state = await page.evaluate(() => ({
      ...document.body.dataset,
      legendHidden: document.querySelector("#simulation-legend").hidden,
      legendMode: document.querySelector("#simulation-legend").dataset.mode,
      legendOpacity: Number(getComputedStyle(document.querySelector(".playback-footer")).opacity),
      outlineOpacity: Number(getComputedStyle(document.querySelector("#transition")).opacity),
      outlinesOnly: document.body.classList.contains("transition-outlines-only")
    }));
    if (expected === "morph") {
      const heads = await page.evaluate(() => window.snakeHeads);
      if (state.transitionIdentity !== "snake" || !heads.length || heads.some(head => head.slot === 0)
        || (previousHeads && heads.every((head, index) => {
          const previous = previousHeads[index];
          return previous && Math.hypot(head.x - previous.x, head.y - previous.y) < 2;
        }))) {
        throw new Error(`Changed digit strokes did not travel while the first numeral stayed fixed: ${JSON.stringify(heads)}`);
      }
      previousHeads = heads;
      const contrast = await page.evaluate(() => window.measureRimStrength(true));
      const relative = contrast / outgoingContrast;
      if (!(relative >= 0.8 && relative <= 1.2)) {
        throw new Error(`Morph boundary strength ${contrast.toFixed(1)} vs outgoing ${outgoingContrast.toFixed(1)}`);
      }
    }
    if (expected === "reveal") {
      const opacity = await page.locator("#transition").evaluate(layer => Number(getComputedStyle(layer).opacity));
      if (!(opacity > 0 && opacity < 1)) throw new Error(`Expected one fading outline layer, got opacity ${opacity}`);
      heldIncoming = await page.evaluate(() => window.modeExperimentSamples.at(-1));
    } else if (!expected) {
      runningIncoming = await page.evaluate(() => window.modeExperimentSamples.at(-1));
    }
    if (sequenceStart + elapsed < boundary && state.selectedMode !== originalSelection) {
      throw new Error(`Upcoming mode reported before its selection boundary: ${JSON.stringify(state)}`);
    }
    if (expected === "hold") {
      const { drawImage } = await page.evaluate(() => window.transitionPrimitives);
      if (state.outlinesOnly || state.legendOpacity !== 1 || state.outlineOpacity !== 1
          || state.legendHidden || drawImage !== 1) {
        throw new Error(`Frozen simulation did not hold before withdrawal: ${JSON.stringify(state)}`);
      }
    } else if (expected === "recover" || expected === "morph") {
      const { fillRect, fill, drawImage, stroke } = await page.evaluate(() => window.transitionPrimitives);
      if (!state.outlinesOnly || state.legendOpacity !== 0 || state.outlineOpacity !== 1 || !state.legendHidden
          || fillRect !== 1 || fill || drawImage || !stroke) {
        throw new Error(`Simulation overlays remained visible during the outline phase: ${JSON.stringify(state)}`);
      }
    } else if ((expected === "reveal" || !expected)
        && (state.legendHidden || state.legendMode !== state.selectedMode)) {
      throw new Error(`The incoming legend did not return with its simulation: ${JSON.stringify(state)}`);
    }
    if (state.transitionPhase !== expected || (expected && (!state.transitionFrom
      || !state.transitionTo || state.transitionFrom === state.transitionTo))) {
      throw new Error(`At +${elapsed} ms expected ${expected}, got ${JSON.stringify(state)}`);
    }
  }
  if (heldIncoming?.mode !== "electrostatics" || heldIncoming.nowMs !== boundary || heldIncoming.progress !== 0
      || runningIncoming?.mode !== "electrostatics" || runningIncoming.nowMs <= boundary
      || runningIncoming.progress <= 0) {
    throw new Error(`Mode transition did not hold its initial condition through the fade: ${JSON.stringify({
      heldIncoming, runningIncoming
    })}`);
  }

  // Resize after the new mode takes ownership, while the outgoing outline
  // still overlays it. The new canvas must not inherit the old snapshot.
  await page.evaluate(value => window.__chronoCaptureFrame(value), sequenceStart - 100);
  await page.evaluate(value => window.__chronoCaptureFrame(value), sequenceStart + transitionTiming.freeze + 3900);
  await page.evaluate(value => window.__chronoCaptureFrame(value), sequenceStart + transitionTiming.freeze + 6000);
  const beforeResize = await page.evaluate(() => ({ ...document.body.dataset }));
  if (beforeResize.transitionPhase !== "reveal" || beforeResize.selectedMode !== "electrostatics") {
    throw new Error(`Expected an active reveal before resizing: ${JSON.stringify(beforeResize)}`);
  }
  await page.setViewportSize({ width: 800, height: 450 });
  await page.evaluate(value => window.__chronoCaptureFrame(value), sequenceStart + transitionTiming.freeze + 6000);
  const afterResize = await page.evaluate(() => {
    const layer = document.querySelector("#transition");
    const legend = document.querySelector("#simulation-legend");
    const pixels = layer.getContext("2d").getImageData(0, 0, layer.width, layer.height).data;
    return {
      ...document.body.dataset,
      width: layer.width,
      blank: !pixels.some(value => value !== 0),
      opacity: layer.style.opacity,
      transitioning: document.body.classList.contains("is-transitioning"),
      outlinesOnly: document.body.classList.contains("transition-outlines-only"),
      legendMode: legend.dataset.mode,
      legendHidden: legend.hidden
    };
  });
  if (afterResize.width !== 800 || !afterResize.blank || afterResize.opacity
      || afterResize.transitionPhase || afterResize.transitionFrom || afterResize.transitionTo
      || afterResize.transitioning || afterResize.outlinesOnly || afterResize.legendHidden
      || afterResize.legendMode !== beforeResize.selectedMode
      || afterResize.selectedMode !== beforeResize.selectedMode
      || afterResize.selectionBucket !== beforeResize.selectionBucket) {
    throw new Error(`Resize retained an old transition or changed the active selection: ${JSON.stringify(afterResize)}`);
  }
  await page.setViewportSize({ width: 1440, height: 900 });

  const start = encodeURIComponent(new Date(boundary - 10000).toISOString());
  await page.goto(`http://127.0.0.1:${port}/?start=${start}&ui=0`);
  await page.waitForFunction(() => document.body.dataset.playbackReady === "true");
  await selectForSession(["wave"], 3);
  await page.evaluate(() => {
    const draw = ChronoSimulations.draw;
    window.digitExperimentSamples = [];
    ChronoSimulations.draw = (mode, scene) => {
      if (scene.ctx.canvas.id === "simulation") {
        window.digitExperimentSamples.push({
          mode, nowMs: scene.nowMs, progress: scene.progress, displayText: scene.displayText
        });
      }
      return draw(mode, scene);
    };
  });
  await page.evaluate(value => window.__chronoCaptureFrame(value), boundary - 250);
  const beforeTick = await page.evaluate(() => document.body.dataset.selectionBucket);
  const digitWithdrawal = await page.evaluate(() => ChronoTransitions.withdrawalEnd({ digits: true }));
  await page.evaluate(value => window.__chronoCaptureFrame(value), boundary + digitWithdrawal + 50);
  const sameMode = await page.evaluate(() => ({
    ...document.body.dataset,
    outlinesOnly: document.body.classList.contains("transition-outlines-only"),
    legendHidden: document.querySelector("#simulation-legend").hidden
  }));
  if (sameMode.transitionFrom || sameMode.physicalClock !== "12:01"
    || sameMode.selectedMode !== "wave" || sameMode.rotationMinutes !== "3"
    || sameMode.selectionBucket !== beforeTick || sameMode.digitTransition !== "snake"
    || !sameMode.outlinesOnly || !sameMode.legendHidden) {
    throw new Error(`Expected a snake digit transition during the three-minute dwell: ${JSON.stringify(sameMode)}`);
  }
  const digitDuration = await page.evaluate(() => ChronoTransitions.digitDurationMs);
  await page.evaluate(value => window.__chronoCaptureFrame(value), boundary + digitDuration - 100);
  const beforeFadeCompletes = await page.evaluate(() => ({
    sample: window.digitExperimentSamples.at(-1),
    digitTransition: document.body.dataset.digitTransition,
    legendHidden: document.querySelector("#simulation-legend").hidden
  }));
  await page.evaluate(value => window.__chronoCaptureFrame(value), boundary + digitDuration);
  const fadeComplete = await page.evaluate(() => ({
    sample: window.digitExperimentSamples.at(-1),
    digitTransition: document.body.dataset.digitTransition,
    outlinesOnly: document.body.classList.contains("transition-outlines-only"),
    legendHidden: document.querySelector("#simulation-legend").hidden
  }));
  await page.evaluate(value => window.__chronoCaptureFrame(value), boundary + digitDuration + 600);
  const running = await page.evaluate(() => window.digitExperimentSamples.at(-1));
  if (beforeFadeCompletes.sample?.nowMs !== boundary || beforeFadeCompletes.sample.progress !== 0
    || beforeFadeCompletes.digitTransition !== "snake" || beforeFadeCompletes.legendHidden
    || fadeComplete.sample?.nowMs !== boundary || fadeComplete.sample.progress !== 0
    || fadeComplete.digitTransition || fadeComplete.outlinesOnly || fadeComplete.legendHidden
    || running?.nowMs !== boundary + 600
    || Math.abs(running.progress - 600 / (60_000 - digitDuration)) > 1e-8) {
    throw new Error(`Digit transition advanced its simulation before every fade completed: ${JSON.stringify({
      digitDuration, beforeFadeCompletes, fadeComplete, running
    })}`);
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
