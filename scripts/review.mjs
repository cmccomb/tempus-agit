import Core from "../src/core.js";
import { chromium } from "playwright-core";
import { spawn, spawnSync } from "node:child_process";
import { mkdir, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const output = path.resolve(process.env.TEMPUS_OUTPUT || process.env.CHRONO_OUTPUT || path.join(repo, "artifacts"));
const work = path.join(repo, ".review-work", String(process.pid));
const chrome = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const port = Number(process.env.TEMPUS_REVIEW_PORT || process.env.CHRONO_REVIEW_PORT || 4174);
const modeCatalog = Core.MODES;
const requestedModes = (process.env.TEMPUS_REVIEW_MODES || "")
  .split(",")
  .map((mode) => mode.trim())
  .filter((mode) => modeCatalog.includes(mode));
const modes = requestedModes.length ? requestedModes : modeCatalog;
const progress = [0, 0.25, 0.5, 0.75, 0.95];
const allModesWork = path.join(work, "all-modes");
const allModes = modes;
const modeNames = {
  thermal: "Thermal diffusion",
  thermalfield: "External thermal field",
  wave: "Wave propagation",
  wavescattering: "Wave scattering",
  reaction: "Reaction–diffusion",
  reactionfield: "External reaction field",
  orbital: "Orbital mechanics",
  aerodynamics: "Aerodynamics",
  internalflow: "Internal pipe flow",
  optics: "Glass-numeral optics",
  waveguide: "Numeral waveguide",
  pendulums: "Coupled numeral pendulums",
  magnetism: "Magnetic hysteresis",
  foam: "Soap-foam coarsening",
  solidification: "Directional solidification",
  solidificationfield: "External solidification",
  springchain: "Actuated spring–damper chain",
  seismic: "Shake-table dynamics",
  voidcompression: "Negative-space compression",
  voidfracture: "Negative-space fracture",
  structural: "Structural mechanics",
  fracture: "Fracture mechanics",
  granular: "Granular mechanics",
  granularflow: "External granular flow",
  electrostatics: "Electrostatics"
};

await mkdir(output, { recursive: true });
await rm(work, { recursive: true, force: true });
await mkdir(work, { recursive: true });
await mkdir(allModesWork, { recursive: true });
const server = spawn("python3", ["-m", "http.server", String(port), "--directory", repo], { stdio: "ignore" });

try {
  await waitForServer(`http://127.0.0.1:${port}/`);
  const browser = await chromium.launch({ executablePath: chrome, headless: true, args: ["--hide-scrollbars"] });
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 }, deviceScaleFactor: 1 });
  let index = 0;
  for (const mode of modes) {
    for (const p of progress) {
      const url = `http://127.0.0.1:${port}/?mode=${mode}&format=hhmm&view=technical&ui=0&p=${p}&start=2026-01-01T12%3A34%3A00`;
      await page.goto(url, { waitUntil: "networkidle" });
      await page.waitForTimeout(220);
      await page.screenshot({ path: path.join(work, `${String(index).padStart(2, "0")}-${mode}-${Math.round(p * 100)}.png`) });
      index += 1;
    }
  }

  let modeIndex = 0;
  for (const mode of allModes) {
    const url = `http://127.0.0.1:${port}/?mode=${mode}&format=hhmm&view=technical&ui=0&p=0.56&start=2026-01-01T12%3A34%3A00`;
    await page.goto(url, { waitUntil: "networkidle" });
    await page.waitForTimeout(180);
    await page.screenshot({ path: path.join(allModesWork, `${String(modeIndex).padStart(2, "0")}-${mode}.png`) });
    modeIndex += 1;
  }

  const focused = modes.length !== modeCatalog.length;
  const prefix = focused ? `tempus-agit-${modes.join("-")}` : "tempus-agit";
  const allModesContact = path.join(
    output,
    focused ? `${prefix}-modes-review-v070.png` : "tempus-agit-all-modes-review-v070.png"
  );
  const cards = [];
  for (let cardIndex = 0; cardIndex < allModes.length; cardIndex += 1) {
    const mode = allModes[cardIndex];
    const source = await readFile(path.join(allModesWork, `${String(cardIndex).padStart(2, "0")}-${mode}.png`));
    cards.push(`<figure><img src="data:image/png;base64,${source.toString("base64")}"><figcaption>${modeNames[mode]}</figcaption></figure>`);
  }
  await page.setViewportSize({ width: 2400, height: 1080 });
  await page.setContent(`<!doctype html><style>
    * { box-sizing: border-box; }
    html, body { margin: 0; width: 2400px; height: 1080px; overflow: hidden; background: #080b0e; }
    body { display: grid; grid-template-columns: repeat(5, 480px); grid-template-rows: repeat(4, 270px); }
    figure { position: relative; width: 480px; height: 270px; margin: 0; overflow: hidden; background: #080b0e; }
    img { display: block; width: 480px; height: 270px; object-fit: cover; }
    figcaption { position: absolute; left: 0; right: 0; bottom: 0; padding: 24px 16px 12px; color: #d8dde1;
      background: linear-gradient(transparent, rgba(8, 11, 14, 0.94)); font: 600 16px/1.1 ui-monospace, SFMono-Regular, Menlo, monospace;
      letter-spacing: 0.08em; text-transform: uppercase; }
  </style>${cards.join("")}`);
  await page.screenshot({ path: allModesContact });
  await browser.close();

  const contact = path.join(output, `${prefix}-full-interval-review-v070.png`);
  const result = spawnSync("ffmpeg", [
    "-y", "-loglevel", "error", "-framerate", "1", "-pattern_type", "glob",
    "-i", path.join(work, "*.png"),
    "-vf", `scale=480:270:force_original_aspect_ratio=decrease,pad=480:270:(ow-iw)/2:(oh-ih)/2:color=#080b0e,tile=5x${modes.length}`,
    "-frames:v", "1", contact
  ], { stdio: "inherit" });
  if (result.status !== 0) throw new Error("ffmpeg contact sheet failed");
  console.log(contact);

  console.log(allModesContact);
} finally {
  server.kill("SIGTERM");
  await rm(work, { recursive: true, force: true });
}

async function waitForServer(url) {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    try {
      const response = await fetch(url);
      if (response.ok) return;
    } catch (_) {}
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("Local review server did not start");
}
