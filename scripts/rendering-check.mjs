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
  for (const mode of ["thermal", "thermalfield", "internalflow", "softseismic", "optics", "structural"]) {
    await page.goto(`http://127.0.0.1:${port}/?mode=${mode}&start=2026-12-14T17:33:59.500Z&rate=0.000001&ui=0`);
    await page.waitForFunction(() => document.body.dataset.playbackReady === "true");
    await page.evaluate(() => {
      const plan = ChronoTransitions.plan;
      ChronoTransitions.plan = (state, ...args) => {
        window.transitionState = state;
        return plan(state, ...args);
      };
      const paintSteadyEdge = ChronoTransitions.paintSteadyEdge;
      ChronoTransitions.paintSteadyEdge = (scene, ...args) => {
        if (scene.mode === "structural") {
          window.structuralGeometry = { mesh: !!scene.geometry.mesh, rim: !!scene.geometry.rim };
        }
        return paintSteadyEdge(scene, ...args);
      };
      const poseAt = ChronoNumeralSnake.poseAt;
      ChronoNumeralSnake.poseAt = (digit, progress) => {
        const pose = poseAt(digit, progress);
        window.movingDigit = { slot: digit.sourceSlot.index, head: pose.head };
        return pose;
      };
    });
    if (mode === "structural") {
      const outgoingStrokes = await page.evaluate(async time => {
        const ctx = document.getElementById("transition").getContext("2d");
        const stroke = ctx.stroke;
        let calls = 0;
        ctx.stroke = function (...args) {
          calls++;
          return stroke.apply(this, args);
        };
        try {
          await __chronoCaptureFrame(time);
          return calls;
        } finally {
          ctx.stroke = stroke;
        }
      }, rollover + 150);
      assert.equal(outgoingStrokes, 0, "The outgoing lattice must not be overlaid with digit outlines");
    }
    let previousHead;
    const freezeMs = await page.evaluate(() => ChronoTransitions.freezeMs);
    for (const at of [900, 2000, 3200, 4900].map(time => time + freezeMs)) {
      await page.evaluate(time => __chronoCaptureFrame(time), rollover + at);
      const motion = await page.evaluate(() => ({
        representation: document.body.dataset.digitTransition,
        fixedSlots: [...transitionState.fixedSlots].sort(),
        changedDigits: transitionState.snake.filter(digit => digit.prototype)
          .map(digit => [digit.sourceSlot.index, digit.fromChar, digit.toChar, digit.targetSlot.left - digit.sourceSlot.left]),
        movingDigit
      }));
      assert.equal(motion.representation, "snake", `${mode}: 3 → 4 must use the snake transition`);
      assert.deepEqual(motion.fixedSlots, [0, 1, 2], `${mode}: unchanged slots must keep their outlines`);
      assert.deepEqual(motion.changedDigits, [[3, "3", "4", 0]], `${mode}: 3 → 4 shifted its digit slot`);
      assert.equal(motion.movingDigit.slot, 3);
      const { head } = motion.movingDigit;
      assert(Number.isFinite(head.x) && Number.isFinite(head.y));
      if (previousHead) {
        assert(Math.hypot(previousHead.x - head.x, previousHead.y - head.y) > 1, `${mode}: snake stopped moving`);
      }
      previousHead = head;
    }
    if (mode === "structural") {
      await page.evaluate(time => __chronoCaptureFrame(time), rollover + freezeMs + 5900);
      const reveal = await page.evaluate(() => ({
        ...window.structuralGeometry, overlay: document.getElementById("transition").style.opacity
      }));
      assert.deepEqual(reveal, { mesh: true, rim: false, overlay: "0" });
    }
    console.log(`registered snake transition 3 → 4: ${mode}`);
  }

  await page.goto(`http://127.0.0.1:${port}/?mode=pendulums&p=0.027&ui=0`);
  await page.waitForFunction(() => document.body.dataset.playbackReady === "true");
  const impulse = await page.evaluate(async time => {
    const arrow = ChronoForces.arrow;
    const draw = ChronoSimulations.draw;
    let tip, left;
    ChronoForces.arrow = (ctx, startX, startY, tipX, tipY, size) => {
      tip = tipX + ctx.lineWidth / 2;
      return arrow(ctx, startX, startY, tipX, tipY, size);
    };
    ChronoSimulations.draw = (mode, scene) => {
      const readout = draw(mode, scene);
      left = Math.min(...ChronoTransitions.capture(scene).loops.flatMap(loop =>
        loop.points.map(point => point.x + point.dx)));
      return readout;
    };
    try {
      await __chronoCaptureFrame(time);
      return { tip, left };
    } finally {
      ChronoForces.arrow = arrow;
      ChronoSimulations.draw = draw;
    }
  }, rollover + 1620);
  assert(impulse.tip < impulse.left, `Pendulum impulse overlaps the swinging numeral: ${JSON.stringify(impulse)}`);

  for (const viewport of [{ width: 1440, height: 900 }, { width: 430, height: 850 }]) {
    await page.setViewportSize(viewport);
    await page.goto(`http://127.0.0.1:${port}/?mode=optics&p=0.32&ui=0&start=2026-12-14T17:34:00Z&rate=0.000001`);
    await page.waitForFunction(() => document.body.dataset.playbackReady === "true");
    const rays = await page.evaluate(async time => {
      const api = ChronoSimulations;
      const draw = api.draw;
      let starts;
      api.draw = (mode, env) => {
        const { ctx } = env;
        const moveTo = ctx.moveTo;
        starts = [];
        ctx.moveTo = function (x, y) {
          starts.push({ x, y });
          return moveTo.call(this, x, y);
        };
        try {
          return draw(mode, env);
        } finally {
          ctx.moveTo = moveTo;
        }
      };
      try {
        await __chronoCaptureFrame(time);
        return starts;
      } finally {
        api.draw = draw;
      }
    }, rollover + 1200);
    assert.equal(rays.length, 45);
    assert(rays.every(({ x, y }) => y === 0 && x >= 0 && x <= viewport.width),
      `Light failed to enter along the top edge at ${viewport.width}×${viewport.height}`);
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
