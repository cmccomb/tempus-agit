import { chromium } from "playwright-core";
import { spawn, spawnSync } from "node:child_process";
import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const output = path.resolve(process.env.CHRONO_OUTPUT || path.join(repo, "artifacts"));
const work = path.join(repo, ".review-work");
const chrome = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const port = Number(process.env.CHRONO_REVIEW_PORT || 4174);
const modes = ["structural", "fracture", "granular"];
const progress = [0.02, 0.24, 0.5, 0.76, 0.98];
const secondWork = path.join(work, "second");
const allModesWork = path.join(work, "all-modes");
const allModes = ["thermal", "wave", "reaction", "orbital", "aerodynamics", "structural", "fracture", "granular", "electrostatics"];

await mkdir(output, { recursive: true });
await rm(work, { recursive: true, force: true });
await mkdir(work, { recursive: true });
await mkdir(secondWork, { recursive: true });
await mkdir(allModesWork, { recursive: true });
const server = spawn("python3", ["-m", "http.server", String(port), "--directory", repo], { stdio: "ignore" });

try {
  await waitForServer(`http://127.0.0.1:${port}/`);
  const browser = await chromium.launch({ executablePath: chrome, headless: true, args: ["--hide-scrollbars"] });
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 }, deviceScaleFactor: 1 });
  let index = 0;
  for (const mode of modes) {
    for (const p of progress) {
      const url = `http://127.0.0.1:${port}/?mode=${mode}&duration=minute&format=hhmm&view=technical&ui=0&p=${p}&start=2026-01-01T12%3A34%3A00`;
      await page.goto(url, { waitUntil: "networkidle" });
      await page.waitForTimeout(220);
      await page.screenshot({ path: path.join(work, `${String(index).padStart(2, "0")}-${mode}-${Math.round(p * 100)}.png`) });
      index += 1;
    }
  }

  const rapidProgress = [0.05, 0.3, 0.74, 0.94];
  let rapidIndex = 0;
  for (const second of [0, 1]) {
    for (const p of rapidProgress) {
      const milliseconds = String(Math.round(p * 1000)).padStart(3, "0");
      const start = encodeURIComponent(`2026-01-01T12:34:${String(second).padStart(2, "0")}.${milliseconds}`);
      const url = `http://127.0.0.1:${port}/?cadence=second&duration=second&format=seconds&view=technical&ui=0&rate=0.01&start=${start}`;
      await page.goto(url, { waitUntil: "networkidle" });
      await page.waitForTimeout(160);
      await page.screenshot({ path: path.join(secondWork, `${String(rapidIndex).padStart(2, "0")}-s${second}-${Math.round(p * 100)}.png`) });
      rapidIndex += 1;
    }
  }

  let modeIndex = 0;
  for (const mode of allModes) {
    const url = `http://127.0.0.1:${port}/?mode=${mode}&duration=minute&format=hhmm&view=technical&ui=0&p=0.56&start=2026-01-01T12%3A34%3A00`;
    await page.goto(url, { waitUntil: "networkidle" });
    await page.waitForTimeout(180);
    await page.screenshot({ path: path.join(allModesWork, `${String(modeIndex).padStart(2, "0")}-${mode}.png`) });
    modeIndex += 1;
  }
  await browser.close();

  const contact = path.join(output, "chronophysics-mechanics-review-v052.png");
  const result = spawnSync("ffmpeg", [
    "-y", "-loglevel", "error", "-framerate", "1", "-pattern_type", "glob",
    "-i", path.join(work, "*.png"),
    "-vf", "scale=480:270:force_original_aspect_ratio=decrease,pad=480:270:(ow-iw)/2:(oh-ih)/2:color=#080b0e,tile=5x3",
    "-frames:v", "1", contact
  ], { stdio: "inherit" });
  if (result.status !== 0) throw new Error("ffmpeg contact sheet failed");
  console.log(contact);

  const secondContact = path.join(output, "chronophysics-second-mode-review-v052.png");
  const secondResult = spawnSync("ffmpeg", [
    "-y", "-loglevel", "error", "-framerate", "1", "-pattern_type", "glob",
    "-i", path.join(secondWork, "*.png"),
    "-vf", "scale=480:270:force_original_aspect_ratio=decrease,pad=480:270:(ow-iw)/2:(oh-ih)/2:color=#080b0e,tile=4x2",
    "-frames:v", "1", secondContact
  ], { stdio: "inherit" });
  if (secondResult.status !== 0) throw new Error("ffmpeg second-mode contact sheet failed");
  console.log(secondContact);

  const allModesContact = path.join(output, "chronophysics-all-modes-review-v052.png");
  const allModesResult = spawnSync("ffmpeg", [
    "-y", "-loglevel", "error", "-framerate", "1", "-pattern_type", "glob",
    "-i", path.join(allModesWork, "*.png"),
    "-vf", "scale=480:270:force_original_aspect_ratio=decrease,pad=480:270:(ow-iw)/2:(oh-ih)/2:color=#080b0e,tile=3x3",
    "-frames:v", "1", allModesContact
  ], { stdio: "inherit" });
  if (allModesResult.status !== 0) throw new Error("ffmpeg all-modes contact sheet failed");
  console.log(allModesContact);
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
  throw new Error("Local review server did not start");
}
