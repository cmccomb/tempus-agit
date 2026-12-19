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

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(() => { window.__tempusNativeScreenSaver = true; });
  for (const mode of ["fracture", "softfracture", "softvoidfracture"]) {
    const minute = mode === "fracture" ? "2026-01-01T19:48:00Z" : "2026-01-01T17:08:00Z";
    await page.goto(`http://127.0.0.1:${port}/?mode=${mode}&ui=0&start=${minute}`);
    await page.waitForFunction(() => typeof window.__tempusAdvanceScreenSaver === "function");
    const sequence = await page.evaluate(start => {
      const draw = ChronoSimulations.draw;
      const { captureFracture, paintFracture } = ChronoTransitions;
      let values, captures = 0, detached = 0, drawn, material;
      ChronoSimulations.draw = (activeMode, scene) => {
        const readout = draw(activeMode, scene);
        values = { progress: scene.progress, ...ChronoSimulations.getTelemetry(activeMode) };
        return readout;
      };
      ChronoTransitions.captureFracture = scene => {
        captures++;
        detached = scene.geometry.mesh?.state.fragmentOfNode.filter(index => index >= 0).length ?? 0;
        const recovery = captureFracture(scene);
        const paint = recovery.paintMaterial;
        recovery.paintMaterial = (ctx, remaining, colors) => {
          const stroke = ctx.stroke, fill = ctx.fill;
          let strokes = 0, fills = 0;
          ctx.stroke = function (...args) { strokes++; return stroke.apply(this, args); };
          ctx.fill = function (...args) { fills++; return fill.apply(this, args); };
          try {
            paint(ctx, remaining, colors);
            material = { remaining, strokes, fills };
          } finally {
            ctx.stroke = stroke;
            ctx.fill = fill;
          }
        };
        return recovery;
      };
      ChronoTransitions.paintFracture = (ctx, recovery, progress, ...args) => {
        const drawImage = ctx.drawImage, stroke = ctx.stroke;
        let outlineImages = 0, strokes = 0;
        ctx.drawImage = function (...args) { outlineImages++; return drawImage.apply(this, args); };
        ctx.stroke = function (...args) { strokes++; return stroke.apply(this, args); };
        material = null;
        try {
          const opacity = paintFracture(ctx, recovery, progress, ...args);
          drawn = { opacity, material, outlineImages, outlineStrokes: strokes - (material?.strokes ?? 0) };
          return opacity;
        } finally {
          ctx.drawImage = drawImage;
          ctx.stroke = stroke;
        }
      };
      const canvas = document.getElementById("transition");
      const ctx = canvas.getContext("2d");
      const resetFrame = offset => {
        drawn = null;
        void __chronoCaptureFrame(start + offset);
        __tempusAdvanceScreenSaver(performance.now());
      };
      try {
        let intactPixels;
        const frames = [15_000, 56_650, 57_200, 58_000, 58_850, 59_300, 59_900, 60_150, 62_150].map(offset => {
          resetFrame(offset);
          if (offset === 59_900) intactPixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
          const sameOutline = offset === 60_150
            ? ctx.getImageData(0, 0, canvas.width, canvas.height).data.every((value, i) => value === intactPixels[i])
            : null;
          return { ...drawn, progress: values.progress, gripResultants: values.gripResultants,
            sameOutline, timer: parseFloat(document.querySelector("#progress-bar").style.width),
            transition: document.body.dataset.digitTransition ?? null };
        });
        return { frames, captures, detached };
      } finally {
        ChronoSimulations.draw = draw;
        ChronoTransitions.captureFracture = captureFracture;
        ChronoTransitions.paintFracture = paintFracture;
      }
    }, Date.parse(minute));
    const [loaded, fadeIn, moving, returning, joined, outlining, intact, handoff, snake] = sequence.frames;
    assert.equal(sequence.captures, 1, `${mode}: capture the fractured state once`);
    assert(fadeIn.opacity > 0 && fadeIn.opacity < 1 && fadeIn.material.remaining === 1);
    assert(moving.material.remaining < 1 && returning.material.remaining > 0
      && returning.material.remaining < moving.material.remaining && joined.material.remaining === 0,
      `${mode}: return the material to rest before outlining: ${JSON.stringify(sequence)}`);
    for (const stage of [fadeIn, moving, returning, joined]) {
      assert.equal(stage.outlineImages + stage.outlineStrokes, 0, `${mode}: no digit outline during reassembly`);
      if (mode.startsWith("soft")) assert.deepEqual([stage.material.fills, stage.material.strokes], [1, 0]);
    }
    if (mode === "fracture") assert(sequence.detached > 0 && moving.material.strokes < joined.material.strokes,
      "Dropped material must stay out of the returning lattice");
    assert.equal(outlining.material.remaining, 0);
    assert(outlining.outlineImages > 0, `${mode}: fade in the canonical outline after joining`);
    assert.deepEqual([intact.opacity, intact.progress, intact.transition], [1, 1, null]);
    assert(intact.outlineStrokes > 0 && intact.material === null);
    assert(Math.abs(intact.timer - 100 * 59.9 / 60) < 0.001);
    assert.equal(handoff.sameOutline, true, `${mode}: the outgoing connected outline must match the next frame`);
    assert.deepEqual([handoff.progress, handoff.transition], [0, "snake"]);
    assert.deepEqual([snake.progress, snake.transition], [0, "snake"]);
    if (mode.startsWith("soft")) {
      assert(loaded.gripResultants.every(({ top, bottom }) => top < 0 && bottom > 0
        && Math.abs(top + bottom) < 0.03 * Math.max(-top, bottom)), JSON.stringify(loaded.gripResultants));
    }
    console.log(`fracture reassembly and timer: ${mode}, material joined before outline handoff`);
  }

  const retina = await browser.newPage({
    viewport: { width: 1366, height: 768 }, deviceScaleFactor: 2, timezoneId: "America/New_York"
  });
  try {
    const start = Date.parse("2026-01-01T19:48:00Z");
    await retina.goto(`http://127.0.0.1:${port}/?mode=fracture&start=${new Date(start).toISOString()}&rate=0.000001&ui=0`);
    await retina.waitForFunction(() => document.body.dataset.playbackReady === "true");
    const unchanged = await retina.evaluate(async start => {
      const layer = document.getElementById("transition");
      const ctx = layer.getContext("2d");
      const pixels = () => ctx.getImageData(0, 0, layer.width, layer.height).data;
      await __chronoCaptureFrame(start + 59_900);
      const connected = pixels();
      await __chronoCaptureFrame(start + 60_150);
      return document.body.dataset.digitTransition === "snake"
        && pixels().every((value, i) => value === connected[i]);
    }, start);
    assert(unchanged, "The completed outline must survive the fractional device-scale handoff pixel for pixel");
  } finally {
    await retina.close();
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
  const pipePage = await browser.newPage({
    viewport: { width: 2240, height: 1260 }, timezoneId: "America/New_York"
  });
  pipePage.on("pageerror", error => errors.push(error.message));
  await pipePage.goto(`http://127.0.0.1:${port}/?mode=internalflow&p=0.72&start=2026-12-15T07:32:03-05:00&rate=0.000001&ui=0`);
  await pipePage.waitForFunction(() => document.body.dataset.playbackReady === "true");
  const pipeTrace = await pipePage.evaluate(async () => {
    const ctx = document.getElementById("simulation").getContext("2d");
    const originals = Object.fromEntries(["clip", "beginPath", "moveTo", "lineTo", "stroke"]
      .map(name => [name, ctx[name]]));
    let path, points = [];
    let inspected = 0, outside = 0, bentCurves = 0;
    ctx.clip = function (shape, ...args) {
      if (shape instanceof Path2D) path = shape;
      return originals.clip.call(this, shape, ...args);
    };
    ctx.beginPath = function () {
      points = [];
      return originals.beginPath.call(this);
    };
    for (const name of ["moveTo", "lineTo"]) {
      ctx[name] = function (x, y) {
        points.push([x, y]);
        return originals[name].call(this, x, y);
      };
    }
    ctx.stroke = function (...args) {
      if (path && Math.abs(this.lineWidth - 1.15) < 0.001) {
        const matrix = this.getTransform();
        const corner = points.filter(([x, y]) => x > innerWidth * 0.72
          && y > innerHeight * 0.33 && y < innerHeight * 0.64);
        if (corner.length > 30 && Math.max(...corner.map(point => point[1]))
          - Math.min(...corner.map(point => point[1])) > innerHeight * 0.15) bentCurves++;
        for (let i = 0; i < corner.length; i += 9) {
          const [x, y] = corner[i];
          const device = matrix.transformPoint({ x, y });
          inspected++;
          if (!this.isPointInPath(path, device.x, device.y)) outside++;
        }
      }
      return originals.stroke.apply(this, args);
    };
    try {
      await __chronoCaptureFrame(Date.parse("2026-12-15T07:32:43-05:00"));
      return { inspected, outside, bentCurves };
    } finally {
      Object.assign(ctx, originals);
    }
  });
  assert(pipeTrace.inspected > 25 && pipeTrace.bentCurves >= 2, JSON.stringify(pipeTrace));
  assert.equal(pipeTrace.outside, 0, JSON.stringify(pipeTrace));
  console.log("07:32 pipe streamlines stay inside the bend of the 2");
  assert.deepEqual(errors, []);
  console.log(`uniform coverage: ${coverage.checked} pixels, no seams or double-painted ports`);
} finally {
  await browser?.close();
  server.kill("SIGTERM");
}
