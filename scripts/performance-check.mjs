import Catalog from "../src/modes.js";
import { chromium } from "playwright-core";
import { spawn } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const chrome = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const port = Number(process.env.TEMPUS_PERFORMANCE_PORT || 4194);
const scale = Number(process.env.TEMPUS_PERFORMANCE_BUDGET_SCALE || 1);
const output = path.resolve(process.env.TEMPUS_PERFORMANCE_OUTPUT || path.join(repo, "artifacts/performance.json"));
const start = Date.parse("2026-01-01T12:34:00-05:00");
const requestedModes = (process.env.TEMPUS_PERFORMANCE_MODES || "")
  .split(",").map(value => value.trim()).filter(value => Catalog.MODES.includes(value));
const performanceModes = requestedModes.length ? requestedModes : Catalog.MODES;
const rustBackendModes = new Set([
  "turing", "turingfield",
  "softvoidcompression", "softstructural", "softvoidfracture", "softfracture",
  "aerodynamics", "internalflow", "magneticfield",
  "thermal", "thermalfield", "wave", "wavescattering", "drivenwave",
  "reaction", "reactionfield", "electrostatics", "plasticpress", "granular", "granularflow",
  "foam", "foamfield", "solidification", "solidificationfield",
  "structural", "voidcompression", "fracture", "voidfracture"
]);
const plans = Object.freeze({
  granular: { progress: 0.03, reverse: 0.01, seekBudgetMs: 5000 },
  granularflow: { progress: 0.03, reverse: 0.01, seekBudgetMs: 5000 },
  foam: { progress: 0.4, reverse: 0.2, seekBudgetMs: 5000 },
  foamfield: { progress: 0.4, reverse: 0.2, seekBudgetMs: 5000 },
  turing: { progress: 0.6, reverse: 0.25, seekBudgetMs: 1500 },
  turingfield: { progress: 0.6, reverse: 0.25, seekBudgetMs: 1500 }
});
const defaultPlan = Object.freeze({ progress: 0.6, reverse: 0.25, seekBudgetMs: 3000 });
const startupBudgetMs = 5000 * scale;
const steadyBudgetMs = 1000 * scale;
const server = spawn("python3", ["-m", "http.server", String(port), "--bind", "127.0.0.1", "--directory", repo], {
  stdio: "ignore"
});

async function waitForServer(url) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try {
      if ((await fetch(url)).ok) return;
    } catch (_) {}
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error("Performance-check server did not start");
}

const results = [];
const failures = [];
let digitTransitionCadence = null;
try {
  const base = `http://127.0.0.1:${port}/`;
  await waitForServer(base);
  const browser = await chromium.launch({
    executablePath: chrome,
    headless: true,
    args: ["--hide-scrollbars"]
  });
  const page = await browser.newPage({
    viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1, timezoneId: "America/New_York"
  });
  try {
    for (const mode of performanceModes) {
      const plan = plans[mode] || defaultPlan;
      const url = new URL(base);
      url.search = new URLSearchParams({
        mode, format: "hhmm", view: "museum", ui: "0",
        start: new Date(start).toISOString(), rate: "0.000001"
      });
      const startupAt = performance.now();
      await page.goto(url.href, { waitUntil: "networkidle", timeout: 180_000 });
      await page.waitForFunction(() => document.body.dataset.playbackReady === "true", null, { timeout: 180_000 });
      const startupMs = performance.now() - startupAt;
      const capture = progress => page.evaluate(async target => {
        const before = performance.now();
        await window.__chronoCaptureFrame(target);
        return performance.now() - before;
      }, start + progress * 60_000);
      const seekMs = await capture(plan.progress);
      const steadyMs = await capture(Math.min(0.995, plan.progress + 1 / 240));
      const reverseMs = await capture(plan.reverse);
      const telemetry = await page.evaluate(selected => window.ChronoSimulations.getTelemetry(selected), mode);
      const row = {
        mode,
        startupMs,
        seekMs,
        steadyMs,
        reverseMs,
        seekBudgetMs: plan.seekBudgetMs * scale,
        solverBackend: telemetry?.solverBackend || null
      };
      results.push(row);
      if (startupMs > startupBudgetMs) failures.push(`${mode} startup ${startupMs.toFixed(1)} ms > ${startupBudgetMs} ms`);
      if (seekMs > row.seekBudgetMs) failures.push(`${mode} seek ${seekMs.toFixed(1)} ms > ${row.seekBudgetMs} ms`);
      if (reverseMs > row.seekBudgetMs) failures.push(`${mode} reverse seek ${reverseMs.toFixed(1)} ms > ${row.seekBudgetMs} ms`);
      if (steadyMs > steadyBudgetMs) failures.push(`${mode} steady frame ${steadyMs.toFixed(1)} ms > ${steadyBudgetMs} ms`);
      if (rustBackendModes.has(mode) && row.solverBackend !== "rust-wasm") {
        failures.push(`${mode} did not use the Rust/WASM backend`);
      }
      console.log(`${mode.padEnd(22)} seek ${seekMs.toFixed(1).padStart(7)} ms · reverse ${reverseMs.toFixed(1).padStart(7)} ms · steady ${steadyMs.toFixed(1).padStart(6)} ms`);
    }

    const cadenceUrl = new URL(base);
    cadenceUrl.search = new URLSearchParams({
      mode: "structural", format: "hhmm", view: "museum", ui: "0",
      start: "2026-01-01T12:34:58-05:00", rate: "1"
    });
    await page.goto(cadenceUrl.href, { waitUntil: "networkidle", timeout: 180_000 });
    await page.waitForFunction(() => document.body.dataset.playbackReady === "true", null, { timeout: 180_000 });
    digitTransitionCadence = await page.evaluate(() => new Promise(resolve => {
      const all = [], snake = [], lightweight = [];
      let previous = null;
      const started = performance.now();
      function tick(now) {
        if (previous !== null) {
          const delta = now - previous;
          all.push(delta);
          if (document.body.dataset.digitTransition === "snake") snake.push(delta);
          if (document.body.dataset.renderProfile === "digit-transition") lightweight.push(delta);
        }
        previous = now;
        if (now - started >= 6500) {
          const summary = values => {
            const sorted = [...values].sort((a, b) => a - b);
            const at = p => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] ?? null;
            return {
              frames: values.length,
              medianMs: at(0.5),
              p95Ms: at(0.95),
              maxMs: sorted.at(-1) ?? null,
              longFrameRatio: values.filter(value => value > 25).length / Math.max(1, values.length)
            };
          };
          resolve({ all: summary(all), snake: summary(snake), lightweight: summary(lightweight) });
          return;
        }
        requestAnimationFrame(tick);
      }
      requestAnimationFrame(tick);
    }));
    const cadence = digitTransitionCadence.snake;
    if (cadence.frames < 150) failures.push(`digit transition sampled only ${cadence.frames} frames`);
    if (digitTransitionCadence.lightweight.frames < 120) {
      failures.push(`lightweight digit-transition path sampled only ${digitTransitionCadence.lightweight.frames} frames`);
    }
    if (cadence.medianMs > 20) failures.push(`digit transition median ${cadence.medianMs.toFixed(1)} ms > 20 ms`);
    if (cadence.p95Ms > 25) failures.push(`digit transition p95 ${cadence.p95Ms.toFixed(1)} ms > 25 ms`);
    if (cadence.longFrameRatio > 0.05) {
      failures.push(`digit transition long-frame ratio ${(100 * cadence.longFrameRatio).toFixed(1)}% > 5%`);
    }
    console.log(`digit transition       ${(1000 / cadence.medianMs).toFixed(1)} fps median · ${cadence.p95Ms.toFixed(1)} ms p95 · ${(100 * cadence.longFrameRatio).toFixed(1)}% long`);
  } finally {
    await browser.close();
  }
} finally {
  server.kill("SIGTERM");
}

results.sort((left, right) => Math.max(right.seekMs, right.reverseMs) - Math.max(left.seekMs, left.reverseMs));
await mkdir(path.dirname(output), { recursive: true });
await writeFile(output, `${JSON.stringify({
  generatedAt: new Date().toISOString(),
  viewport: { width: 1280, height: 720 },
  budgetScale: scale,
  startupBudgetMs,
  steadyBudgetMs,
  digitTransitionCadence,
  results,
  failures
}, null, 2)}\n`);

if (failures.length) throw new Error(`Performance budgets failed:\n${failures.join("\n")}`);
console.log(`Tempus Agit performance passed for ${results.length} modes; report: ${output}`);
