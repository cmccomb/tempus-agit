const test = require("node:test");
const assert = require("node:assert/strict");
const flow = require("../src/two-phase-flow.js");
const { createVessel, advanceVessel, observeVessel } = require("../src/water-filling.js");

function near(actual, expected, tolerance) {
  assert.ok(Math.abs(actual - expected) < tolerance, `${actual} != ${expected} within ${tolerance}`);
}

function advance(state, time, ports) {
  while (state.time < time - 1e-9) {
    flow.step(state, Math.min(flow.stableDt(state, 0.03), time - state.time), { ports });
    assert.ok(Number.isFinite(state.maximumSpeed));
    assert.ok(state.fractionError < 1e-6, `Unbounded volume fraction: ${state.fractionError}`);
  }
}

function duct() {
  const columns = 20;
  const rows = 3;
  const dx = 0.05;
  return { columns, rows, dx, active: new Uint8Array(columns * rows).fill(1) };
}

test("air and water in a closed vertical column remain hydrostatic", () => {
  const params = duct();
  const { columns, dx, active } = params;
  const rhoAir = flow.atmospherePa / flow.airConstant;
  const p = Float64Array.from(active, (_, i) => {
    const j = Math.floor(i / columns);
    if (j === 0) return flow.atmospherePa;
    const depth = j === 1 ? 0 : dx;
    return flow.atmospherePa + 9.81 * ((rhoAir + flow.waterDensity) * dx / 2 + flow.waterDensity * depth);
  });
  const fill = Uint8Array.from(active, (_, i) => Number(i >= columns));
  const state = flow.create({ ...params, fill, gasPressurePa: p });
  const before = flow.inventory(state);
  advance(state, 0.25, []);
  assert.ok(state.maximumSpeed < 5e-5);
  near(state.pressure[2 * columns], p[2 * columns], 0.1);
  near(flow.inventory(state).waterVolume, before.waterVolume, 1e-10);
  near(flow.inventory(state).gasMass, before.gasMass, 1e-10);
  for (let x = 0; x < columns; x++) {
    assert.equal(state.v[x], 0);
    assert.equal(state.v[state.rows * columns + x], 0);
  }
  for (let y = 0; y < state.rows; y++) {
    assert.equal(state.u[y * (columns + 1)], 0);
    assert.equal(state.u[y * (columns + 1) + columns], 0);
  }
});

test("sealed air mass and pressure oppose the inlet and limit water entry at the isothermal equilibrium", () => {
  const params = duct();
  const state = flow.create({ ...params, gravity: 0, drag: 2 });
  const p = 168325;
  const ports = [{ cell: 20, direction: "left", pressurePa: p, fill: 1, resistance: 350000 }];
  const before = flow.inventory(state);
  advance(state, 0.5, ports);
  const entering = state.portFlows.get(ports[0]).water;
  const earlySpeed = state.maximumSpeed;
  const earlyPressure = state.pressure[40];
  assert.ok(earlySpeed > 0.1);
  assert.ok(entering > 0);
  advance(state, 42, ports);
  const after = flow.inventory(state);
  const capacity = state.cellVolume * params.active.length;
  near(after.gasMass, before.gasMass, 1e-9);
  near(after.waterVolume, after.waterIn - after.waterOut, 1e-9);
  near(after.waterVolume, capacity * (1 - flow.atmospherePa / p), 0.0004);
  near(state.pressure[40], p, 350);
  assert.ok(state.pressure[40] > earlyPressure);
  assert.ok(state.maximumSpeed < earlySpeed / 20);
});

test("an actual dry vent exhausts gas while a wet membrane passes neither phase", () => {
  const params = duct();
  const inlet = { cell: 20, direction: "left", pressurePa: 168325, fill: 1, resistance: 350000 };
  const outlet = { cell: 39, direction: "right", pressurePa: flow.atmospherePa, fill: 0,
    gasOnly: true, wetThreshold: 0.9, resistance: 5000 };
  const state = flow.create({ ...params, gravity: 0, drag: 2 });
  const before = flow.inventory(state);
  advance(state, 8, [inlet, outlet]);
  const after = flow.inventory(state);
  assert.ok(after.gasOut > 0.04);
  assert.ok(after.waterVolume > 0.07);
  assert.ok(state.pressure[39] < 115000);
  assert.equal(state.portFlows.get(outlet).water, 0);
  near(after.gasMass, before.gasMass + after.gasIn - after.gasOut, 1e-9);
  near(after.waterVolume, after.waterIn - after.waterOut, 1e-9);
  const wet = flow.create({ ...params, fill: 1, gravity: 0, gasPressurePa: 135000 });
  advance(wet, 0.5, [outlet]);
  assert.equal(wet.u[params.columns * 2 + 1], 0);
  assert.equal(wet.waterOut, 0);
  assert.equal(wet.gasOut, 0);
});

test("a vessel rewind recreates the physical fields and preserves its matching inlet and vent geometry", () => {
  const mask = { pitch: 100, bounds: { left: 0, top: 0, width: 31, height: 66 },
    contains: (x, y) => x >= 0 && x < 31 && y >= 0 && y < 66 };
  const state = createVessel(mask);
  assert.equal(state.volumes.length, 1);
  assert.ok(state.volumes[0].ports.length >= 1);
  assert.notEqual(state.volumes[0].outlet, state.volumes[0].ports[0]);
  advanceVessel(state, 0.3);
  const earlier = observeVessel(state).inventory;
  advanceVessel(state, 0.9);
  assert.ok(observeVessel(state).inventory.waterVolume > earlier.waterVolume);
  advanceVessel(state, 0);
  const reset = observeVessel(state).inventory;
  assert.equal(reset.waterVolume, 0);
  assert.equal(reset.gasOut, 0);
  near(reset.gasMass, state.initialGasMass, 1e-12);
});

test("a wider atmospheric domain preserves low-Mach air hydrostatics with a bounded pressure solve", () => {
  const columns = 112;
  const rows = 49;
  const dx = 0.008;
  const gravity = 9.81;
  const active = new Uint8Array(columns * rows).fill(1);
  const gasPressurePa = Float64Array.from(active, (_, i) =>
    flow.atmospherePa * Math.exp(gravity * (Math.floor(i / columns) + 0.5) * dx / flow.airConstant));
  const state = flow.create({ columns, rows, dx, active, gasPressurePa, gravity, maximumIterations: 64,
    viscosity: 0.000006 });
  const ports = Array.from({ length: columns }, (_, cell) =>
    ({ cell, direction: "top", pressurePa: flow.atmospherePa, fill: 0, gasOnly: true }));
  const before = flow.inventory(state);
  advance(state, 0.24, ports);
  const after = flow.inventory(state);
  assert.ok(state.maximumSpeed < 2e-6);
  assert.ok(state.pressureResidual < 5e-6);
  near(after.gasMass, before.gasMass + after.gasIn - after.gasOut, 1e-10);
  near(state.pressure.at(-1), gasPressurePa.at(-1), 1e-4);
});
