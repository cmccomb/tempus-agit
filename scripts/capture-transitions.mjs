import { chromium } from "playwright-core";
import { spawn, spawnSync } from "node:child_process";
import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const output = path.resolve(process.env.TEMPUS_OUTPUT || process.env.CHRONO_OUTPUT || path.join(repo, "artifacts"));
const work = path.join(repo, ".transition-capture-work", String(process.pid));
const chrome = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const port = Number(process.env.TEMPUS_TRANSITION_PORT || 4177);
const fps = 12;
const segmentSeconds = 4;
const boundaries = [
  new Date(2026, 0, 1, 12, 1, 0, 0).getTime(),
  new Date(2026, 0, 1, 12, 2, 0, 0).getTime(),
  new Date(2026, 0, 1, 12, 4, 0, 0).getTime()
];

await mkdir(output, { recursive: true });
await rm(work, { recursive: true, force: true });
await mkdir(work, { recursive: true });
const server = spawn("python3", ["-m", "http.server", String(port), "--directory", repo], { stdio: "ignore" });

try {
  await waitForServer(`http://127.0.0.1:${port}/`);
  const browser = await chromium.launch({
    executablePath: chrome,
    headless: true,
    args: ["--hide-scrollbars", "--disable-gpu-vsync"]
  });
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
  let outputFrame = 0;
  for (const boundaryMs of boundaries) {
    const segmentStart = boundaryMs - 1500;
    const encodedStart = encodeURIComponent(new Date(segmentStart).toISOString());
    await page.goto(
      `http://127.0.0.1:${port}/?cadence=minute&format=hhmm&view=technical&ui=0&start=${encodedStart}`,
      { waitUntil: "networkidle" }
    );
    for (let frame = 0; frame < segmentSeconds * fps; frame += 1) {
      const nowMs = segmentStart + frame / fps * 1000;
      await page.evaluate((value) => window.__chronoCaptureFrame(value), nowMs);
      await page.screenshot({
        path: path.join(work, `frame-${String(outputFrame).padStart(4, "0")}.jpg`),
        type: "jpeg",
        quality: 91
      });
      outputFrame += 1;
    }
  }
  await browser.close();

  const target = path.join(output, "tempus-agit-minute-transitions-v070.mp4");
  const result = spawnSync("ffmpeg", [
    "-y", "-loglevel", "error", "-framerate", String(fps),
    "-i", path.join(work, "frame-%04d.jpg"),
    "-c:v", "libx264", "-preset", "medium", "-crf", "20",
    "-pix_fmt", "yuv420p", "-movflags", "+faststart", target
  ], { stdio: "inherit" });
  if (result.status !== 0) throw new Error("ffmpeg failed for transition video");
  console.log(target);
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
  throw new Error("Local transition-review server did not start");
}
