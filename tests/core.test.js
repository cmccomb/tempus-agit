const test = require("node:test");
const assert = require("node:assert/strict");
const Core = require("../src/core.js");

test("ships the complete seventeen-mode simulation library", () => {
  assert.equal(Core.MODES.length, 17);
  assert.deepEqual(Core.MODES.slice(-3), ["granular", "granularflow", "electrostatics"]);
  assert.ok(Core.MODES.includes("internalflow"));
  assert.ok(Core.MODES.includes("seismic"));
  assert.ok(Core.MODES.includes("voidfracture"));
});

test("formats HH:MM without seconds", () => {
  const date = new Date(2026, 0, 2, 3, 4, 5);
  assert.equal(Core.formatClock(date, "hhmm"), "03:04");
});

test("formats HH:MM:SS with tabular padding", () => {
  const date = new Date(2026, 0, 2, 3, 4, 5);
  assert.equal(Core.formatClock(date, "hhmmss"), "03:04:05");
});

test("defines exact physical experiment intervals", () => {
  assert.equal(Core.intervalMs("minute"), 60_000);
  assert.equal(Core.intervalMs("hour"), 3_600_000);
  assert.equal(Core.intervalMs("day"), 86_400_000);
  assert.throws(() => Core.intervalMs("second"), /Unknown cadence/);
});

test("minute progress covers the complete minute", () => {
  const start = new Date(2026, 4, 4, 12, 9, 0, 0).getTime();
  assert.equal(Core.progressFor(start, "minute"), 0);
  assert.ok(Math.abs(Core.progressFor(start + 30_000, "minute") - 0.5) < 1e-12);
  assert.ok(Core.progressFor(start + 59_999, "minute") > 0.999);
});

test("day progress respects the local calendar boundary", () => {
  const noon = new Date(2026, 6, 4, 12, 0, 0, 0).getTime();
  assert.ok(Math.abs(Core.progressFor(noon, "day") - 0.5) < 1e-12);
});

test("hour progress follows the local clock rather than UTC offset", () => {
  const start = new Date(2026, 6, 4, 12, 0, 0, 0).getTime();
  const halfPast = new Date(2026, 6, 4, 12, 30, 0, 0).getTime();
  assert.equal(Core.progressFor(start, "hour"), 0);
  assert.ok(Math.abs(Core.progressFor(halfPast, "hour") - 0.5) < 1e-12);
});

test("calendar buckets include the local UTC offset at repeated hours", () => {
  const key = Core.bucketFor(new Date(2026, 6, 4, 12, 30, 0, 0).getTime(), "hour");
  assert.match(key, /^2026-07-04T12@-?\d+$/);
});

test("fixed selection returns the requested simulation", () => {
  assert.equal(Core.pickMode(Date.now(), "fixed", "granular"), "granular");
});

test("random selection is reproducible inside its bucket", () => {
  const start = new Date(2026, 3, 3, 9, 22, 0, 0).getTime();
  const first = Core.pickMode(start + 1, "minute", "structural");
  const second = Core.pickMode(start + 58_900, "minute", "structural");
  assert.equal(first, second);
  assert.ok(Core.MODES.includes(first));
});

test("random selection responds to cadence boundaries", () => {
  const start = new Date(2026, 3, 3, 9, 22, 0, 0).getTime();
  assert.notEqual(Core.bucketFor(start + 59_999, "minute"), Core.bucketFor(start + 60_000, "minute"));
});

test("progress override remains deterministic for visual review", () => {
  const state = Core.experimentState(Date.now(), 0.37);
  assert.equal(state.progress, 0.37);
  assert.equal(state.elapsedMs, 22_200);
  assert.equal(state.cadence, "minute");
  assert.equal(state.durationMs, 60_000);
});

test("invalid progress overrides fall back to the live interval", () => {
  const now = new Date(2026, 6, 4, 12, 9, 30, 0).getTime();
  const state = Core.experimentState(now, Number.NaN);
  assert.equal(state.progress, 0.5);
});

test("cohesive damage follows its traction-separation thresholds", () => {
  assert.equal(Core.cohesiveDamage(0.001, 0.002, 0.004), 0);
  assert.equal(Core.cohesiveDamage(0.004, 0.002, 0.004), 1);
  assert.ok(Core.cohesiveDamage(0.003, 0.002, 0.004) > 0);
});

test("RC step response charges rapidly and remains bounded", () => {
  assert.equal(Core.rcStepResponse(0, 0.18), 0);
  assert.ok(Core.rcStepResponse(0.18, 0.18) > 0.63);
  assert.ok(Core.rcStepResponse(0.9, 0.18) > 0.99);
  assert.ok(Core.rcStepResponse(60, 0.18) <= 1);
});

test("Coulomb field respects symmetry for equal charges", () => {
  const field = Core.electricField(0, 0, [
    { x: -1, y: 0, q: 1 },
    { x: 1, y: 0, q: 1 }
  ]);
  assert.ok(Math.abs(field.x) < 1e-12);
  assert.ok(Math.abs(field.y) < 1e-12);
});

test("settings validation preserves valid independent choices", () => {
  assert.deepEqual(Core.sanitizeSettings({
    clockFormat: "hhmmss",
    selectionCadence: "day",
    fixedMode: "granular",
    view: "technical"
  }), {
    clockFormat: "hhmmss",
    selectionCadence: "day",
    fixedMode: "granular",
    view: "technical"
  });
});

test("settings validation removes legacy second cadence", () => {
  assert.equal(Core.sanitizeSettings({ selectionCadence: "second" }).selectionCadence, "minute");
});

test("settings validation safely repairs unknown values", () => {
  assert.deepEqual(Core.sanitizeSettings({
    clockFormat: "bogus",
    selectionCadence: "weekly",
    fixedMode: "telepathy",
    view: "noisy"
  }), Core.DEFAULTS);
});

test("presentation time brackets continuous solver samples without moving either endpoint", () => {
  assert.deepEqual(Core.presentationSample(0, 600), { lower: 0, upper: 0, fraction: 0 });
  assert.deepEqual(Core.presentationSample(1, 600), { lower: 600, upper: 600, fraction: 0 });
  assert.deepEqual(Core.presentationSample(0.125, 10), { lower: 1, upper: 2, fraction: 0.25 });
  assert.deepEqual(Core.presentationSample(0.125, 10, false), { lower: 1, upper: 1, fraction: 0 });
});
