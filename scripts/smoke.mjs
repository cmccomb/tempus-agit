import { chromium } from "playwright-core";
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const chrome = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const port = Number(process.env.CHRONO_SMOKE_PORT || 4175);
const modes = ["thermal", "wave", "reaction", "orbital", "aerodynamics", "structural", "fracture", "granular", "electrostatics"];
const solverSignatures = {
  thermal: "HEAT EQUATION",
  wave: "2D WAVE EQUATION",
  reaction: "FITZHUGH–NAGUMO",
  orbital: "COLLISIONLESS VELOCITY–VERLET",
  aerodynamics: "D2Q9 LATTICE–BOLTZMANN",
  structural: "GEOMETRICALLY NONLINEAR NUMERAL TRUSS",
  fracture: "EQUILIBRATED COHESIVE NUMERAL LATTICES",
  granular: "2D HARD-DISK DEM",
  electrostatics: "DISTRIBUTED NUMERAL ELECTRODES"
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

  for (const mode of modes) {
    await page.goto(`http://127.0.0.1:${port}/?mode=${mode}&p=0.55&view=technical&ui=0`, { waitUntil: "networkidle" });
    await page.waitForFunction(() => document.body.dataset.playbackReady === "true");
    const state = await page.evaluate(() => ({
      clock: document.querySelector("#clock")?.textContent,
      mode: document.querySelector("#mode-name")?.textContent,
      canvasWidth: document.querySelector("#simulation")?.width,
      foregroundWidth: document.querySelector("#foreground")?.width,
      progress: document.querySelector("#progress-bar")?.style.width,
      readout: document.querySelector("#technical-readout")?.textContent,
      playbackReady: document.body.dataset.playbackReady
    }));
    if (!/^\d{2}:\d{2}$/.test(state.clock || "")) throw new Error(`Clock failed in ${mode}: ${state.clock}`);
    if (!state.mode || state.mode.length < 4) throw new Error(`Mode label failed in ${mode}`);
    if (!state.canvasWidth || !state.foregroundWidth) throw new Error(`Canvas failed in ${mode}`);
    if (Math.abs(parseFloat(state.progress || "0") - 55) > 0.001) throw new Error(`Progress failed in ${mode}: ${state.progress}`);
    if (!state.readout?.includes(solverSignatures[mode])) throw new Error(`Active solver signature failed in ${mode}: ${state.readout}`);
    if (state.playbackReady !== "true") throw new Error(`Playback receipt trigger failed in ${mode}`);
  }

  await page.goto(`http://127.0.0.1:${port}/?mode=granular&format=seconds&p=0.55&ui=0`, { waitUntil: "networkidle" });
  await page.waitForFunction(() => /^\d{2}:\d{2}:\d{2}$/.test(document.querySelector("#clock")?.textContent || ""));
  const secondsClock = await page.locator("#clock").textContent();
  if (!/^\d{2}:\d{2}:\d{2}$/.test(secondsClock || "")) throw new Error(`Seconds clock failed: ${secondsClock}`);
  const physicalClock = await page.evaluate(() => document.body.dataset.physicalClock);
  if (!/^\d{2}:\d{2}$/.test(physicalClock || "")) throw new Error(`Physical clock changed at second cadence: ${physicalClock}`);
  const cadenceOptions = await page.locator("#selection-cadence option").evaluateAll((options) => options.map((option) => option.value));
  if (cadenceOptions.includes("second")) throw new Error("Legacy second cadence remains in settings");
  if (errors.length) throw new Error(`Browser errors:\n${errors.join("\n")}`);
  await browser.close();
  console.log(`Browser smoke passed: ${modes.length} full-minute modes and optional seconds display`);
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
