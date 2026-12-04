const test = require("node:test");
const assert = require("node:assert/strict");
const Core = require("../src/core.js");

test("ships the preserved nine-mode simulation library", () => {
  assert.equal(Core.MODES.length, 9);
  assert.deepEqual(Core.MODES.slice(-3), ["fracture", "granular", "electrostatics"]);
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
  assert.equal(Core.intervalMs("second"), 1000);
  assert.equal(Core.intervalMs("minute"), 60_000);
  assert.equal(Core.intervalMs("hour"), 3_600_000);
  assert.equal(Core.intervalMs("day"), 86_400_000);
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

test("sync duration follows a random selection cadence", () => {
  assert.equal(Core.resolveDuration("sync", "second"), "second");
  assert.equal(Core.resolveDuration("sync", "hour"), "hour");
});

test("sync duration falls back to a minute for fixed selection", () => {
  assert.equal(Core.resolveDuration("sync", "fixed"), "minute");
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

test("rapid experiment exposes four distinct phases", () => {
  assert.equal(Core.rapidPhase(0.05).name, "charge");
  assert.equal(Core.rapidPhase(0.3).name, "act");
  assert.equal(Core.rapidPhase(0.75).name, "settle");
  assert.equal(Core.rapidPhase(0.96).name, "reset");
});

test("progress override remains deterministic for visual review", () => {
  const state = Core.experimentState(Date.now(), "minute", "minute", 0.37);
  assert.equal(state.progress, 0.37);
  assert.equal(state.elapsedMs, 22_200);
});

test("granular metering conserves every grain", () => {
  for (const p of [0, 0.1, 0.5, 0.9, 1]) {
    const meter = Core.granularMeter(p, 400);
    assert.equal(meter.top + meter.stream + meter.bottom, 400);
  }
});

test("granular metering drains monotonically", () => {
  const values = [0, 0.2, 0.4, 0.6, 0.8, 1].map((p) => Core.granularMeter(p, 300).top);
  assert.deepEqual(values, [...values].sort((a, b) => b - a));
});

test("fracture damage is gradual and monotonic", () => {
  const values = Array.from({ length: 21 }, (_, index) => Core.fractureDamage(index / 20));
  assert.equal(values[0], 0);
  assert.ok(values.at(-1) > 0.99);
  for (let index = 1; index < values.length; index += 1) assert.ok(values[index] >= values[index - 1]);
});

test("fracture retains an incubation period", () => {
  assert.ok(Core.fractureDamage(0.08) < 0.03);
  assert.ok(Core.fractureDamage(0.5) > Core.fractureDamage(0.25));
});

test("structural compression increases with controlled load", () => {
  const low = Core.structuralLoad(0.2);
  const high = Core.structuralLoad(0.8);
  assert.ok(high.load > low.load);
  assert.ok(high.compression > low.compression);
  assert.ok(high.lateral > low.lateral);
});

test("settings validation preserves valid independent choices", () => {
  assert.deepEqual(Core.sanitizeSettings({
    clockFormat: "hhmmss",
    selectionCadence: "day",
    fixedMode: "granular",
    experimentDuration: "second",
    view: "technical"
  }), {
    clockFormat: "hhmmss",
    selectionCadence: "day",
    fixedMode: "granular",
    experimentDuration: "second",
    view: "technical"
  });
});

test("settings validation safely repairs unknown values", () => {
  assert.deepEqual(Core.sanitizeSettings({
    clockFormat: "bogus",
    selectionCadence: "weekly",
    fixedMode: "telepathy",
    experimentDuration: "forever",
    view: "noisy"
  }), Core.DEFAULTS);
});
