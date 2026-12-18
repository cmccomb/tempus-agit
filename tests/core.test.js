const test = require("node:test");
const assert = require("node:assert/strict");
const Core = require("../src/core.js");
const Catalog = require("../src/modes.js");

test("registers the numeral experiments and the existing physical modes once", () => {
  assert.equal(Core.MODES, Catalog.MODES);
  assert.equal(new Set(Core.MODES).size, Core.MODES.length);
  assert.ok(!Core.MODES.some(mode => mode === "waterfill" || mode === "watertank"));
  assert.deepEqual(Core.MODES, Object.keys(Catalog.META));
  for (const { name, quantity, geometry } of Object.values(Catalog.META)) {
    assert.ok(name && quantity);
    assert.ok(Object.values(Catalog.GEOMETRY).includes(geometry));
  }
  for (const mode of ["aerodynamics", "internalflow", "seismic", "voidfracture", "granular", "granularflow", "electrostatics", "drivenwave", "turing", "turingfield",
    "springchain", "optics", "opticsfield", "pendulums", "magneticfield", "foam", "foamfield",
    "solidification", "solidificationfield", "softvoidcompression", "softstructural",
    "softvoidfracture", "softfracture", "softseismic", "plasticpress"]) {
    assert.ok(Core.MODES.includes(mode), mode);
  }
});

test("the reaction family separates excitable waves from diffusion-driven pattern formation", () => {
  assert.equal(Catalog.META.reaction.geometry, Catalog.GEOMETRY.INTERNAL_DOMAIN);
  assert.equal(Catalog.META.turing.geometry, Catalog.GEOMETRY.INTERNAL_DOMAIN);
  assert.equal(Catalog.META.turingfield.geometry, Catalog.GEOMETRY.EXTERNAL_FIELD);
  assert.equal(Catalog.META.reactionfield.geometry, Catalog.GEOMETRY.EXTERNAL_FIELD);
  assert.equal(Catalog.META.turing.quantity, "MORPHOGEN CONCENTRATION");
  assert.equal(Catalog.META.turingfield.quantity, "MORPHOGEN CONCENTRATION");
});

test("field-mode labels name the solved quantities that the renderer exposes", () => {
  assert.equal(Catalog.META.electrostatics.quantity, "ELECTRIC FIELD");
  assert.equal(Catalog.META.magneticfield.quantity, "MAGNETIC FIELD");
});

test("the wave family exposes exactly the three distinct physical source cases", () => {
  assert.deepEqual(
    Core.MODES.filter(mode => mode.includes("wave")),
    ["wave", "wavescattering", "drivenwave"]
  );
  assert.equal(Catalog.META.wave.geometry, Catalog.GEOMETRY.INTERNAL_DOMAIN);
  assert.equal(Catalog.META.wavescattering.geometry, Catalog.GEOMETRY.EXTERNAL_FIELD);
  assert.equal(Catalog.META.drivenwave.geometry, Catalog.GEOMETRY.EXTERNAL_FIELD);
});

test("formats HH:MM without seconds", () => {
  const date = new Date(2026, 0, 2, 3, 4, 5);
  assert.equal(Core.formatClock(date, "hhmm"), "03:04");
});

test("formats HH:MM:SS with tabular padding", () => {
  const date = new Date(2026, 0, 2, 3, 4, 5);
  assert.equal(Core.formatClock(date, "hhmmss"), "03:04:05");
});

test("formats visible clocks with a deliberate digit-group gap", () => {
  const date = new Date(2026, 0, 2, 3, 4, 5);
  assert.equal(Core.formatDisplayClock(date, "hhmm"), "03 04");
  assert.equal(Core.formatDisplayClock(date, "hhmmss"), "03 04 05");
  assert.equal(Core.formatClock(date, "hhmm"), "03:04");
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

test("fixed selection uses the requested simulation or the established fallback", () => {
  assert.equal(Core.pickMode(Date.now(), "fixed", "granular"), "granular");
  for (const removedMode of ["orbital", "magnetism", "waveguide"]) {
    assert.equal(Core.pickMode(Date.now(), "fixed", removedMode), "structural");
  }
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

test("the experiment and elapsed timer share the transition-free interval", () => {
  const interval = { start: 7400, end: 54_600 };
  assert.equal(Core.experimentState(4000, null, interval).progress, 0);
  const middle = Core.experimentState(31_000, null, interval);
  assert.equal(middle.progress, 0.5);
  assert.equal(middle.elapsedMs, 23_600);
  assert.equal(middle.durationMs, 47_200);
  assert.equal(Core.experimentState(59_999, null, interval).progress, 1);
  assert.equal(Core.experimentState(31_000, 0.25, interval).elapsedMs, 15_000);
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

for (const [label, dx, dy] of [
  ["square", 0.0015, 0.0015],
  ["rectangular", 0.0015, 0.0009],
]) {
  test(`electrostatics solves a known harmonic potential on ${label} cells`, () => {
    const columns = 29;
    const rows = 23;
    const solid = new Uint8Array(columns * rows);
    const potential = new Float32Array(solid.length);
    // The opposite curvatures cancel only when the two spacings are honored.
    const exact = (x, y) => 0.31 + 1.2 * x - 0.7 * y + 18 * (x * x - y * y);
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < columns; x++) {
        if (x === 0 || x === columns - 1 || y === 0 || y === rows - 1) {
          potential[y * columns + x] = exact(x * dx, y * dy);
        }
      }
    }

    const { fieldX, fieldY } = Core.solveElectrostaticField({ columns, rows, solid, potential, dx, dy });
    let potentialError = 0;
    let fieldError = 0;
    for (let y = 1; y < rows - 1; y++) {
      for (let x = 1; x < columns - 1; x++) {
        const cell = y * columns + x;
        const expectedX = -(1.2 + 36 * x * dx);
        const expectedY = 0.7 + 36 * y * dy;
        potentialError = Math.max(potentialError, Math.abs(potential[cell] - exact(x * dx, y * dy)));
        fieldError = Math.max(fieldError, Math.hypot(fieldX[cell] - expectedX, fieldY[cell] - expectedY));
      }
    }
    assert.ok(potentialError < 1e-5, `potential error ${potentialError}`);
    assert.ok(fieldError < 0.002, `field error ${fieldError}`);
  });
}

test("legacy display preferences normalize while other settings persist", () => {
  assert.deepEqual(Core.sanitizeSettings({
    clockFormat: "hhmmss",
    view: "technical",
    colorScheme: "oxide",
    enabledModes: ["thermal", "granular", "not-a-mode"],
    rotationMinutes: 7
  }), {
    clockFormat: "hhmm",
    view: "museum",
    colorScheme: "oxide",
    paletteOverrides: {},
    enabledModes: ["thermal", "granular"],
    rotationMinutes: 7
  });
});

test("legacy selection settings migrate without reintroducing second switching", () => {
  const fixed = Core.sanitizeSettings({ selectionCadence: "fixed", fixedMode: "granular" });
  assert.deepEqual(fixed.enabledModes, ["granular"]);
  assert.equal(fixed.rotationMinutes, 1);
  assert.equal("selectionCadence" in fixed, false);
  assert.equal("fixedMode" in fixed, false);
  assert.equal(Core.sanitizeSettings({ selectionCadence: "hour" }).rotationMinutes, 60);
  assert.equal(Core.sanitizeSettings({ selectionCadence: "day" }).rotationMinutes, 1440);
});

test("settings validation safely repairs unknown values", () => {
  assert.deepEqual(Core.sanitizeSettings({
    clockFormat: "bogus",
    selectionCadence: "weekly",
    fixedMode: "telepathy",
    view: "noisy",
    colorScheme: "infrared",
    enabledModes: ["telepathy"],
    rotationMinutes: -3
  }), Core.DEFAULTS);
});
test("palette overrides accept only editable hex colors for known presets", () => {
  const value = Core.sanitizeSettings({
    colorScheme: "oxide",
    paletteOverrides: {
      oxide: { ink: "#A3B315", rampHigh: "bad", foamFilm: Core.PALETTES.oxide.colors.foamFilm },
      verdigris: { grainBoundary: "#123456", paper: "#123456" },
      stalePreset: { ink: "#112233" },
      plum: 10
    }
  });
  assert.deepEqual(value.paletteOverrides, {
    oxide: { ink: "#a3b315" },
    verdigris: { grainBoundary: "#123456" }
  });
});
test("explicitly disabling all modes leaves no selection", () => {
  assert.deepEqual(Core.sanitizeSettings({ enabledModes: [] }).enabledModes, []);
  assert.equal(Core.pickEnabledMode(Date.now(), 1, []), null);
});

test("rotation uses positive whole minutes and real interval boundaries", () => {
  assert.equal(Core.sanitizeRotationMinutes(1.6), 2);
  assert.equal(Core.sanitizeRotationMinutes(0), 1);
  assert.equal(Core.sanitizeRotationMinutes(9000), 1440);
  const boundary = Date.parse("2026-01-01T12:00:00Z");
  assert.equal(Core.rotationBucketFor(boundary + 119_999, 2), Core.rotationBucketFor(boundary, 2));
  assert.notEqual(Core.rotationBucketFor(boundary + 120_000, 2), Core.rotationBucketFor(boundary, 2));
  assert.equal(Core.rotationBoundaryMs(boundary + 119_999, 2), boundary);
});

test("rotation selects only enabled modes and changes when more than one is enabled", () => {
  const enabled = ["thermal", "granular", "electrostatics"];
  const start = Date.parse("2026-01-01T12:00:00Z");
  const selections = Array.from({ length: 30 }, (_, index) => (
    Core.pickEnabledMode(start + index * 60_000, 1, enabled)
  ));
  assert.ok(selections.every(mode => enabled.includes(mode)));
  assert.ok(selections.slice(1).every((mode, index) => mode !== selections[index]));
});

test("default rotation keeps soft void fracture and makes its lattice counterpart opt-in", () => {
  const enabled = Core.sanitizeSettings().enabledModes;
  assert.deepEqual(enabled, Core.MODES.filter(mode => mode !== "voidfracture"));
  assert.deepEqual(Core.sanitizeSettings({ enabledModes: ["voidfracture"] }).enabledModes, ["voidfracture"]);
  const minuteMs = 60_000;
  const supplied = Date.parse("2026-01-01T12:00:00Z");
  const suppliedBucket = Math.floor(supplied / minuteMs);
  const cycleStart = supplied - (suppliedBucket % enabled.length) * minuteMs;
  const selections = Array.from({ length: enabled.length }, (_, index) => (
    Core.pickEnabledMode(cycleStart + index * minuteMs, 1, enabled)
  ));
  assert.deepEqual(new Set(selections), new Set(enabled));
});

test("one enabled mode behaves as a fixed selection", () => {
  const start = Date.parse("2026-01-01T12:00:00Z");
  for (let minute = 0; minute < 20; minute += 1) {
    assert.equal(Core.pickEnabledMode(start + minute * 60_000, 3, ["wave"]), "wave");
  }
});

test("presentation time brackets continuous solver samples without moving either endpoint", () => {
  assert.deepEqual(Core.presentationSample(0, 600), { lower: 0, upper: 0, fraction: 0 });
  assert.deepEqual(Core.presentationSample(1, 600), { lower: 600, upper: 600, fraction: 0 });
  assert.deepEqual(Core.presentationSample(0.125, 10), { lower: 1, upper: 2, fraction: 0.25 });
  assert.deepEqual(Core.presentationSample(0.125, 10, false), { lower: 1, upper: 1, fraction: 0 });
});
