import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const port = Number(process.env.TEMPUS_RENDERING_PORT || 4187);
const server = spawn("python3", ["-m", "http.server", String(port), "--directory", repo], { stdio: "ignore" });
let browser;
try {
  for (let attempt = 0; attempt < 60; attempt++) {
    try { if ((await fetch(`http://127.0.0.1:${port}/`)).ok) break; } catch (_) {}
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  browser = await chromium.launch({
    executablePath: process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    headless: true
  });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, timezoneId: "America/New_York" });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  const rollover = Date.parse("2026-12-14T17:34:00Z");
  for (const mode of ["thermal", "thermalfield", "internalflow", "softseismic", "optics"]) {
    await page.goto(`http://127.0.0.1:${port}/?mode=${mode}&start=2026-12-14T17:33:59.500Z&rate=0.000001&ui=0`);
    await page.waitForFunction(() => document.body.dataset.playbackReady === "true");
    await page.evaluate(() => {
      const plan = ChronoTransitions.plan;
      ChronoTransitions.plan = (state, ...args) => {
        window.transitionState = state;
        return plan(state, ...args);
      };
    });
    for (const at of [400, 600, 700, 790, 819]) {
      await page.evaluate(time => __chronoCaptureFrame(time), rollover + at);
      const registration = await page.evaluate(() => {
        const field = transitionState.byDigit.get(3).field;
        const points = field.paths.flat();
        return { left: Math.min(...points.map(p => p.x)), right: Math.max(...points.map(p => p.x)),
          from: field.homeBounds, to: field.arrivalBounds, morph: field.morph };
      });
      for (const edge of ["left", "right"]) {
        const expected = registration.from[edge] * (1 - registration.morph)
          + registration.to[edge] * registration.morph;
        assert(Math.abs(registration[edge] - expected) < 0.01, `${mode}: late 3 → 4 ${edge} drift`);
      }
    }
    console.log(`registered 3 → 4: ${mode}`);
  }

  // Check actual composited pixels, including shared triangle/cell edges and
  // overlapping manifold ports. Metadata alone cannot detect coverage seams.
  const coverage = await page.evaluate(() => {
    const geometry = NumeralGeometry;
    let checked = 0, seams = 0, overlaps = 0;
    const failures = [];
    const width = 350, height = 320, columns = 60, rows = 60;
    const source = document.createElement("canvas");
    source.width = columns; source.height = rows;
    const sourceContext = source.getContext("2d");
    sourceContext.fillStyle = "rgba(240, 100, 50, 0.5)";
    sourceContext.fillRect(0, 0, columns, rows);
    const canvas = document.createElement("canvas");
    canvas.width = width; canvas.height = height;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    for (const char of "0123456789") {
      const contours = geometry.contours([{ char, left: 40, index: 0 }], 270, 290);
      for (const exterior of [false, true]) {
        const base = geometry.conformingGrid(contours, width, height, columns, rows, exterior);
        for (const manifold of [false, true]) {
          const region = new Uint8Array(columns * rows);
          if (manifold) for (let y = 18; y < 28; y++) for (let x = 0; x < 30; x++) region[y * columns + x] = 1;
          const mesh = manifold ? geometry.withGridRegion(base, region) : base;
          ctx.clearRect(0, 0, width, height);
          geometry.paintConformingRaster(ctx, source, mesh);
          const pixels = ctx.getImageData(0, 0, width, height).data;
          for (let y = 2; y < height - 2; y++) for (let x = 2; x < width - 2; x++) {
            const px = x + 0.5, py = y + 0.5;
            const inPort = manifold && px < 30 * width / columns - 1
              && py > 18 * height / rows + 1 && py < 28 * height / rows - 1;
            const inDomain = geometry.contains(px, py, contours) !== exterior;
            if (!inPort && (!inDomain || geometry.proximity(px, py, contours, 1.5))) continue;
            const alpha = pixels[(y * width + x) * 4 + 3];
            checked++;
            if (alpha < 127) { seams++; if (failures.length < 30) failures.push({char, exterior, manifold, x, y, alpha}); }
            if (alpha > 129) overlaps++;
          }
        }
      }
    }
    return { checked, seams, overlaps, failures };
  });
  assert(coverage.checked > 100_000);
  assert.equal(coverage.seams, 0, JSON.stringify(coverage));
  assert.equal(coverage.overlaps, 0, JSON.stringify(coverage));
  assert.deepEqual(errors, []);
  console.log(`uniform coverage: ${coverage.checked} pixels, no seams or double-painted ports`);
} finally {
  await browser?.close();
  server.kill("SIGTERM");
}
