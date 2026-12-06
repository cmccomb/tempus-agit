const test = require("node:test");
const assert = require("node:assert/strict");
const { createAirState, updateGas, advanceVessel } = require("../src/water-filling.js");

const atmosphere = 101.325;
const supplyGauge = 67;

function passage(cells, ports, inletGauge, exhaust = ports) {
  const columns = 14;
  const active = new Uint8Array(columns * 5);
  const opening = new Uint8Array(active.length);
  const airOpening = new Uint8Array(active.length);
  for (const i of cells) active[i] = 1;
  for (const i of ports) opening[i] = 1;
  for (const i of exhaust) airOpening[i] = 1;
  return createAirState({
    active, opening, airOpening, columns, depth: new Float64Array(active.length),
    volumes: [{ cells, ports, index: 0, fronts: [], inletConductance: 1 }],
  }, inletGauge);
}

function near(a, b, tolerance = 1e-9) {
  assert.ok(Math.abs(a - b) < tolerance, `${a} != ${b}`);
}

test("a blind passage reaches the isothermal equilibrium under a finite inlet head", () => {
  const cells = [15, 16, 17, 18, 19, 20, 21, 22];
  const state = passage(cells, [15]);
  advanceVessel(state, 3);
  assert.equal(state.pockets[1].vented, false);
  near(state.pockets[1].mass, 7);
  const earlyRate = state.volumes[0].rate;
  assert.ok(earlyRate > 0);
  advanceVessel(state, 59);
  const gas = state.pockets[1];
  near(gas.pressure, atmosphere + supplyGauge, 0.02);
  near(gas.volume, 7 * atmosphere / (atmosphere + supplyGauge), 0.001);
  near(gas.mass, 7);
  near(gas.mass + state.escaped, cells.length);
  near(state.water.reduce((sum, x) => sum + x, 0), state.volumes[0].delivered);
  near(state.volumes[0].rate, 0, 1e-4);

  // Resetting within the same minute cold-starts all phase state.
  advanceVessel(state, 1);
  assert.equal(state.pockets[1].vented, true);
  near(state.pockets[1].pressure, atmosphere);
  near(state.volumes[0].delivered, 0);
  near(state.escaped, 0);
});

test("wet shared faces split and merge gas without losing or inventing mass", () => {
  const state = passage([15, 16, 17, 18, 19], [15]);
  state.water[15] = 1;
  updateGas(state);
  near(state.pockets[1].mass, 4);
  state.water[17] = 1;
  updateGas(state);
  const [left, right] = state.pockets.slice(1);
  assert.equal(state.pockets.length, 3);
  near(left.mass, 4 / 3);
  near(right.mass, 8 / 3);
  near(left.pressure, atmosphere * 4 / 3);
  near(right.pressure, left.pressure);
  state.water[17] = 0;
  updateGas(state);
  assert.equal(state.pockets.length, 2);
  near(state.pockets[1].mass, 4);
  near(state.pockets[1].volume, 4);

  state.water[16] = 0.5;
  updateGas(state);
  assert.ok(state.pockets[1].pressure > atmosphere);
  state.water[15] = 0;
  updateGas(state);
  assert.equal(state.pockets[1].vented, true);
  near(state.pockets[1].pressure, atmosphere);
  near(state.pockets[1].mass + state.escaped, 5);
});

test("a real dry path to a second aperture stays atmospheric, without diagonal leaks", () => {
  const state = passage([15, 16, 17, 32], [15, 32]);
  state.water[15] = 1;
  updateGas(state);
  const [blind, open] = state.pockets.slice(1);
  assert.equal(blind.vented, false);
  assert.equal(open.vented, true);
  state.water[17] = 0.5;
  state.water[32] = 0.5;
  updateGas(state);
  near(state.pockets[1].pressure, atmosphere * 2 / 1.5);
  near(state.pockets[2].pressure, atmosphere);
});

test("low reservoir head traps more air at the same geometry", () => {
  const cells = [15, 16, 17, 18, 19, 20, 21, 22];
  const shallowHead = 3; // About 31 cm of water above the roof opening.
  const shallow = passage(cells, [15], shallowHead);
  const powered = passage(cells, [15]);
  advanceVessel(shallow, 300);
  advanceVessel(powered, 300);
  near(shallow.pockets[1].pressure, atmosphere + shallowHead, 0.002);
  near(shallow.pockets[1].volume, 7 * atmosphere / (atmosphere + shallowHead), 0.001);
  assert.ok(shallow.pockets[1].volume > powered.pockets[1].volume);
});

test("a separate floor breather vents the inlet path but leaves a sealed side branch", () => {
  const cells = [17, 31, 32, 33, 34, 45, 59];
  const state = passage(cells, [17], supplyGauge, [59]);
  advanceVessel(state, 2.12);
  assert.ok(state.volumes[0].gasExhausted > 0);
  assert.equal(state.pockets.find(pocket => pocket?.vented)?.pressure, atmosphere);
  advanceVessel(state, 59.95);
  near(state.water[59], 1, 1e-8);
  assert.equal(state.volumes[0].gasExhaustRate, 0);
  assert.ok(state.pockets.slice(1).every(pocket => !pocket.vented));
  assert.ok(state.pockets.slice(1).some(pocket => pocket.pressure > atmosphere + 10));
  near(state.pockets.slice(1).reduce((mass, pocket) => mass + pocket.mass, 0) + state.escaped, cells.length);
  near(state.water.reduce((total, cell) => total + cell, 0), state.volumes[0].delivered);
});
