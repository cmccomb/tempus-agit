import Catalog from "../src/modes.js";
import { openPreview, previewModes, previewStart, previewTimezone, renderPreviewFrame } from "./preview-config.mjs";
import { createPreviewSourceReceipt, waitForOwnedPreviewServer } from "./preview-source.mjs";
import { chromium } from "playwright-core";
import { spawn, spawnSync } from "node:child_process";
import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const output = path.resolve(process.env.TEMPUS_OUTPUT || process.env.CHRONO_OUTPUT || path.join(repo, "artifacts"));
const work = path.join(repo, ".capture-all-work", String(process.pid));
const chrome = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const port = Number(process.env.TEMPUS_ALL_PORT || process.env.CHRONO_ALL_PORT || 4176);
const fps = 12;
const secondsPerMode = 4;
const modes = previewModes("TEMPUS_CAPTURE_MODES");
await mkdir(output, { recursive: true });
await rm(work, { recursive: true, force: true });
await mkdir(work, { recursive: true });
const sourceReceipt = await createPreviewSourceReceipt(repo, work, "capture-all");

const server = spawn("python3", ["-m", "http.server", String(port), "--directory", repo], { stdio: "ignore" });
try {
  const baseUrl = `http://127.0.0.1:${port}/`;
  await waitForOwnedPreviewServer(baseUrl, sourceReceipt);
  const browser = await chromium.launch({
    executablePath: chrome,
    headless: true,
    args: ["--hide-scrollbars", "--disable-gpu-vsync"]
  });
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1, timezoneId: previewTimezone });
  const startMs = Date.parse(previewStart);
  const framesPerMode = secondsPerMode * fps;
  let outputFrame = 0;

  for (const mode of modes) {
    await openPreview(page, `${baseUrl}?mode=${mode}&format=hhmm&view=museum&ui=0`, sourceReceipt);
    for (let localFrame = 0; localFrame < framesPerMode; localFrame += 1) {
      const progress = (localFrame + 0.5) / framesPerMode;
      await renderPreviewFrame(page, startMs + progress * 59_900);
      await page.screenshot({ path: path.join(work, `frame-${String(outputFrame).padStart(5, "0")}.png`) });
      outputFrame += 1;
    }
  }
  await browser.close();

  const target = path.join(
    output,
    modes.length === Catalog.MODES.length
      ? "tempus-agit-all-modes.mp4"
      : `tempus-agit-${modes.join("-")}-preview.mp4`
  );
  const result = spawnSync("ffmpeg", [
    "-y", "-loglevel", "error", "-framerate", String(fps),
    "-i", path.join(work, "frame-%05d.png"),
    "-c:v", "libx264", "-preset", "medium", "-crf", "20",
    "-pix_fmt", "yuv420p", "-movflags", "+faststart", target
  ], { stdio: "inherit" });
  if (result.status !== 0) throw new Error("ffmpeg failed for all-mode video");
  console.log(target);
} finally {
  server.kill("SIGTERM");
  await rm(work, { recursive: true, force: true });
}
