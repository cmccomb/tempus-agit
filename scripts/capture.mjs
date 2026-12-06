import { chromium } from "playwright-core";
import { spawn, spawnSync } from "node:child_process";
import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const output = path.resolve(process.env.CHRONO_OUTPUT || path.join(repo, "artifacts"));
const work = path.join(repo, ".capture-work");
const chrome = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const port = Number(process.env.CHRONO_PORT || 4173);
const fps = 12;

const specs = [
  { name: "chronophysics-thermal-full-minute-v061", query: "mode=thermal&format=hhmm&view=technical", seconds: 60, virtualMs: 60_000 },
  { name: "chronophysics-wave-full-minute-v061", query: "mode=wave&format=hhmm&view=technical", seconds: 60, virtualMs: 60_000 },
  { name: "chronophysics-reaction-full-minute-v061", query: "mode=reaction&format=hhmm&view=technical", seconds: 60, virtualMs: 60_000 },
  { name: "chronophysics-orbital-full-minute-v061", query: "mode=orbital&format=hhmm&view=technical", seconds: 60, virtualMs: 60_000 },
  { name: "chronophysics-aerodynamics-full-minute-v061", query: "mode=aerodynamics&format=hhmm&view=technical", seconds: 60, virtualMs: 60_000 },
  { name: "chronophysics-structural-full-minute-v061", query: "mode=structural&format=hhmm&view=technical", seconds: 60, virtualMs: 60_000 },
  { name: "chronophysics-fracture-full-minute-v061", query: "mode=fracture&format=hhmm&view=technical", seconds: 60, virtualMs: 60_000 },
  { name: "chronophysics-granular-full-minute-v061", query: "mode=granular&format=hhmm&view=technical", seconds: 60, virtualMs: 60_000 },
  { name: "chronophysics-electrostatics-full-minute-v061", query: "mode=electrostatics&format=hhmm&view=technical", seconds: 60, virtualMs: 60_000 }
];

await mkdir(output, { recursive: true });
await rm(work, { recursive: true, force: true });
await mkdir(work, { recursive: true });

const server = spawn("python3", ["-m", "http.server", String(port), "--directory", repo], { stdio: "ignore" });
try {
  await waitForServer(`http://127.0.0.1:${port}/`);
  const browser = await chromium.launch({ executablePath: chrome, headless: true, args: ["--hide-scrollbars", "--disable-gpu-vsync"] });
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });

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
