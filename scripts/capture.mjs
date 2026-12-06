import { chromium } from "playwright-core";
import { spawn, spawnSync } from "node:child_process";
import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const output = path.resolve(process.env.TEMPUS_OUTPUT || process.env.CHRONO_OUTPUT || path.join(repo, "artifacts"));
const work = path.join(repo, ".capture-work", String(process.pid));
const chrome = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const port = Number(process.env.TEMPUS_PORT || process.env.CHRONO_PORT || 4173);
const fps = 8;
const viewport = { width: 1280, height: 720 };

const allModes = [
  "thermal", "thermalfield", "wave", "wavescattering", "reaction", "reactionfield",
  "orbital", "aerodynamics", "internalflow", "seismic", "voidcompression", "voidfracture",
  "structural", "fracture", "granular", "granularflow", "electrostatics"
];
const requestedModes = (process.env.TEMPUS_MODES || "")
  .split(",")
  .map((mode) => mode.trim())
  .filter(Boolean);
const modes = requestedModes.length
  ? requestedModes.filter((mode) => allModes.includes(mode))
  : allModes;
if (!modes.length) throw new Error("TEMPUS_MODES did not contain a supported simulation mode");
const specs = modes.map((mode) => ({
  name: `tempus-agit-${mode}-full-minute-v070`,
  query: `mode=${mode}&format=hhmm&view=technical`,
  seconds: 60,
  virtualMs: 60_000
}));

await mkdir(output, { recursive: true });
await rm(work, { recursive: true, force: true });
await mkdir(work, { recursive: true });

const server = spawn("python3", ["-m", "http.server", String(port), "--directory", repo], { stdio: "ignore" });
try {
  await waitForServer(`http://127.0.0.1:${port}/`);
  const browser = await chromium.launch({ executablePath: chrome, headless: true, args: ["--hide-scrollbars", "--disable-gpu-vsync"] });
  const page = await browser.newPage({ viewport, deviceScaleFactor: 1 });

  for (const spec of specs) {
    const frames = path.join(work, spec.name);
    await mkdir(frames, { recursive: true });
    const startMs = new Date(2026, 0, 1, 12, 34, 0, 0).getTime();
    const start = encodeURIComponent(new Date(startMs).toISOString());
    await page.goto(`http://127.0.0.1:${port}/?${spec.query}&ui=0&start=${start}`, { waitUntil: "networkidle" });
    const frameCount = spec.seconds * fps;
    for (let index = 0; index < frameCount; index += 1) {
      const frameNowMs = startMs + index / frameCount * spec.virtualMs;
      await page.evaluate((value) => window.__chronoCaptureFrame(value), frameNowMs);
      await page.screenshot({
        path: path.join(frames, `frame-${String(index).padStart(4, "0")}.jpg`),
        type: "jpeg",
        quality: 90
      });
    }
    const target = path.join(output, `${spec.name}.mp4`);
    const result = spawnSync("ffmpeg", [
      "-y", "-loglevel", "error", "-framerate", String(fps),
      "-i", path.join(frames, "frame-%04d.jpg"),
      "-c:v", "libx264", "-preset", "medium", "-crf", "20",
      "-pix_fmt", "yuv420p", "-movflags", "+faststart", target
    ], { stdio: "inherit" });
    if (result.status !== 0) throw new Error(`ffmpeg failed for ${spec.name}`);
    await rm(frames, { recursive: true, force: true });
    console.log(target);
  }
  await browser.close();
} finally {
  server.kill("SIGTERM");
  await rm(work, { recursive: true, force: true });
}

async function waitForServer(url) {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    try {
      const response = await fetch(url);
      if (response.ok) return;
    } catch (_) {
      // Retry while the bounded local server starts.
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("Local preview server did not start");
}
