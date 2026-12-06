const test = require("node:test");
const assert = require("node:assert/strict");
const Core = require("../src/core.js");

test("ships the complete nine-mode simulation library", () => {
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

test("granular metering conserves every grain", () => {
  for (const p of [0, 0.1, 0.5, 0.9, 1]) {
    const meter = Core.granularMeter(p, 400);
    assert.equal(meter.top + meter.internal + meter.bottom + meter.outlet + meter.collected, 400);
  }
});

test("granular metering drains monotonically", () => {
  const values = [0, 0.2, 0.4, 0.6, 0.8, 1].map((p) => Core.granularMeter(p, 300).top);
  assert.deepEqual(values, [...values].sort((a, b) => b - a));
});

test("granular discharge accumulates monotonically below the numerals", () => {
  const values = [0, 0.2, 0.4, 0.6, 0.8, 1].map((p) => Core.granularMeter(p, 300).collected);
  assert.deepEqual(values, [...values].sort((a, b) => a - b));
});

test("granular flow fully settles at the interval boundary", () => {
  assert.deepEqual(Core.granularMeter(1, 400), {
    total: 400,
    top: 0,
    internal: 0,
    bottom: 0,
    outlet: 0,
    collected: 400,
    stream: 0,
    released: 400
  });
});

test("granular flight phases use literal one-minute gravity timing", () => {
  const internalFallS = Core.GRANULAR_PHASES.internalTransit * 60;
  const outletFallS = Core.GRANULAR_PHASES.outletTransit * 60;
  assert.ok(Math.abs(Core.ballisticFallDistance(internalFallS) - 0.09) < 1e-12);
  assert.ok(Math.abs(Core.ballisticFallDistance(outletFallS) - 0.28) < 1e-12);
  const finalArrival = Core.GRANULAR_PHASES.releaseEnd
    + Core.GRANULAR_PHASES.internalTransit
    + Core.GRANULAR_PHASES.lowerResidence
    + Core.GRANULAR_PHASES.outletTransit;
  assert.ok(finalArrival < 1);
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

test("cohesive damage follows its traction-separation thresholds", () => {
  assert.equal(Core.cohesiveDamage(0.001, 0.002, 0.004), 0);
  assert.equal(Core.cohesiveDamage(0.004, 0.002, 0.004), 1);
  assert.ok(Core.cohesiveDamage(0.003, 0.002, 0.004) > 0);
});

test("fracture state reports a monotonic LEFM driving ratio", () => {
  const low = Core.fractureState(0.2);
  const high = Core.fractureState(0.8);
  assert.ok(high.stressIntensityPaSqrtM > low.stressIntensityPaSqrtM);
  assert.ok(high.drivingRatio > low.drivingRatio);
});

test("structural compression increases with controlled load", () => {
  const low = Core.structuralLoad(0.2);
  const high = Core.structuralLoad(0.8);
  assert.ok(high.load > low.load);
  assert.ok(high.compression > low.compression);
  assert.ok(high.lateral > low.lateral);
});

test("imperfect Euler column enters the post-critical shortening regime", () => {
  const middle = Core.structuralLoad(0.5);
  const final = Core.structuralLoad(1);
  assert.equal(middle.postCritical, false);
  assert.equal(final.postCritical, true);
  assert.ok(final.loadRatio < 1);
  assert.ok(final.loadRatio > 0.9);
  assert.ok(final.bucklingAmplitudeM > middle.bucklingAmplitudeM * 4);
});

test("beam-column shortening separates into axial and geometric strain", () => {
  const state = Core.structuralLoad(0.86);
  assert.ok(Math.abs(state.commandedStrain - state.axialStrain - state.geometricStrain) < 1e-12);
  const forceBalance = state.loadN * state.totalLateralAmplitudeM;
  const restoring = state.criticalLoadN * state.bucklingAmplitudeM;
  assert.ok(Math.abs(forceBalance - restoring) / restoring < 1e-5);
});

test("Beverloo discharge closes below the effective aperture", () => {
  assert.equal(Core.beverlooMassFlow(1500, 9.81, 0.002, 0.002), 0);
  assert.ok(Core.beverlooMassFlow(1500, 9.81, 0.012, 0.002) > 0);
});

test("Beverloo aperture inversion recovers the requested mass flow", () => {
  const requested = 0.018;
  const aperture = Core.beverlooApertureForFlow(requested, 1550, 9.81, 0.0018);
  const recovered = Core.beverlooMassFlow(1550, 9.81, aperture, 0.0018);
  assert.ok(Math.abs(recovered - requested) / requested < 1e-12);
});

test("outlet grains follow constant-gravity ballistic fall", () => {
  assert.equal(Core.ballisticFallDistance(0), 0);
  assert.ok(Math.abs(Core.ballisticFallDistance(2, 9.81) - 19.62) < 1e-12);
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
