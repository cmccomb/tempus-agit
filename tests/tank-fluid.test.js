const test = require("node:test");
const assert = require("node:assert/strict");
const coupling = require("../src/tank-fluid.js");

function fixture() {
  const columns = 22, rows = 18, pitch = 0.01;
  const grid = coupling.createCoupling(columns, rows, pitch, pitch);
  const body = { x: 0.11, y: 0.09, angle: 0, rasterRadius: 0.03, vx: 0, vy: 0, spin: 0,
    contains: (x, y) => Math.abs(x) < 0.019 && Math.abs(y) < 0.019 };
  coupling.rasterize(grid, [body]);
  grid.owners.set(grid.nextOwners);
  const active = grid.owners.map(occupied => Number(!occupied));
  const fluid = { active, water: Float64Array.from(active), pressure: new Float64Array(active.length),
    gasMass: new Float64Array(active.length) };
  return { columns, rows, pitch, grid, body, fluid };
}

test("tank pressure under uniform hydrostatic gradient gives buoyancy on exposed faces", () => {
  const { columns, pitch, body, grid, fluid } = fixture();
  const density = 998, gravity = 9.81;
  for (let i = 0; i < fluid.pressure.length; i++) {
    if (fluid.active[i]) fluid.pressure[i] = 101325 + density * gravity * (Math.floor(i / columns) + 0.5) * pitch;
  }
  const [load] = coupling.pressureLoads(grid, fluid, [body]);
  const solidArea = grid.owners.reduce((sum, owner) => sum + Number(Boolean(owner)), 0) * pitch ** 2;
  assert.ok(Math.abs(load.y + density * gravity * solidArea) < 1e-9);
  assert.ok(Math.abs(load.x) < 1e-9);
  assert.ok(Math.abs(load.torque) < 1e-9);
});

test("translated and rotating tank obstacles conserve both phase inventories", () => {
  const { columns, pitch, body, grid, fluid } = fixture();
  for (let i = 0; i < fluid.active.length; i++) {
    fluid.water[i] = fluid.active[i] && i >= columns * 9 ? 1 : 0;
    fluid.gasMass[i] = fluid.active[i] && !fluid.water[i] ? 1.2 * pitch ** 2 : 0;
    fluid.pressure[i] = 101325;
  }
  const sum = array => array.reduce((a, b) => a + b, 0);
  const water = sum(fluid.water), gas = sum(fluid.gasMass), solidCells = sum(grid.owners);
  Object.assign(body, { x: 0.12, angle: 0.2, vx: 0.3, vy: -0.2, spin: 0.4 });
  assert.ok(coupling.updateObstacles(grid, fluid, [body]) > 0);
  assert.equal(sum(grid.owners), solidCells);
  assert.equal(sum(fluid.water), water);
  assert.ok(Math.abs(sum(fluid.gasMass) - gas) < 1e-12);
  for (let i = 0; i < fluid.water.length; i++) {
    if (fluid.active[i]) {
      assert.ok(fluid.water[i] >= 0 && fluid.water[i] <= 1);
    } else {
      assert.equal(fluid.gasMass[i], 0);
      assert.equal(fluid.water[i], 0);
    }
  }
  coupling.updateWallVelocities(grid, [body]);
  assert.ok(grid.wallU.some(value => value > 0.28));
  assert.ok(grid.wallV.some(value => value < -0.18));
});

test("subgrid closure does not destroy an isolated pocket", () => {
  const grid = coupling.createCoupling(3, 3, 0.01, 0.01);
  grid.owners.fill(1);
  grid.owners[4] = 0;
  const active = grid.owners.map(owner => Number(!owner));
  const fluid = { active, water: new Float64Array(9), pressure: new Float64Array(9).fill(101325),
    gasMass: new Float64Array(9), cellVolume: 0.0001 };
  fluid.gasMass[4] = 0.000123;
  const body = { x: 0.015, y: 0.015, angle: 0, rasterRadius: 0.03, contains: () => true };
  assert.equal(coupling.updateObstacles(grid, fluid, [body]), 0);
  assert.equal(fluid.active[4], 1);
  assert.equal(fluid.gasMass[4], 0.000123);
  assert.equal(coupling.gasPockets(grid, fluid).chambers[0].gasMass, 0.000123);
});

test("light submerged body rises under coupled pressure while weight alone moves it down", () => {
  const flow = require("../src/two-phase-flow.js");
  const { columns, rows, pitch, body, grid, fluid: { active } } = fixture();
  const dt = 0.006, gravity = 9.81;
  const waterDensity = flow.waterDensity;
  const solidArea = grid.owners.reduce((sum, owner) => sum + Number(Boolean(owner)), 0) * pitch ** 2;
  body.free = true;
  body.mass = solidArea * waterDensity * 0.45;
  body.inertia = body.mass * 0.04 ** 2 / 6;
  body.vy = dt * gravity; // The no-pressure trajectory moves downward.
  const withoutPressure = body.vy;
  const fluid = flow.create({ columns, rows, dx: pitch, active, fill: 1, gravity,
    gasPressurePa: Float64Array.from(active,
      (_, i) => flow.atmospherePa + waterDensity * gravity * (Math.floor(i / columns) + 0.5) * pitch) });
  const ports = Array.from({ length: columns }, (_, cell) => ({ cell, direction: "top", pressurePa: flow.atmospherePa, fill: 1 }));
  coupling.updateWallVelocities(grid, [body]);
  const rigidBodies = coupling.attachPressureFaces(grid, fluid, [body]);
  flow.step(fluid, dt, { ports, wallU: grid.wallU, wallV: grid.wallV, rigidBodies });
  assert.ok(withoutPressure > 0 && body.vy < 0);
  assert.ok(Math.abs(body.vx) < 1e-7 && Math.abs(body.spin) < 1e-6);
  assert.ok(Math.abs(body.mass * (body.vy - withoutPressure) - body.load.y * dt) < 1e-12);
  assert.ok(-body.vy < dt * gravity * (1 / 0.45 - 1)); // Added fluid inertia reduces the free acceleration.
  assert.ok(fluid.pressureResidual < 0.001);
});

test("half-cell hydrostatic face correction keeps a neutral submerged box at rest", () => {
  const flow = require("../src/two-phase-flow.js");
  const { columns, rows, pitch, body, grid, fluid: { active } } = fixture();
  const dt = 0.006, gravity = 9.81, density = flow.waterDensity;
  body.free = true;
  body.mass = grid.owners.reduce((sum, owner) => sum + Number(Boolean(owner)), 0) * pitch ** 2 * density;
  body.inertia = body.mass * 0.04 ** 2 / 6;
  const fluid = flow.create({ columns, rows, dx: pitch, active, fill: 1, gravity,
    gasPressurePa: Float64Array.from(active,
      (_, i) => flow.atmospherePa + density * gravity * (Math.floor(i / columns) + 0.5) * pitch) });
  const rigidBodies = coupling.attachPressureFaces(grid, fluid, [body]);
  const correction = coupling.verticalHeadCorrection(body, fluid, gravity, density);
  body.vy = dt * (gravity + correction.y / body.mass);
  body.spin = dt * correction.torque / body.inertia;
  coupling.updateWallVelocities(grid, [body]);
  const ports = Array.from({ length: columns }, (_, cell) => ({ cell, direction: "top", pressurePa: flow.atmospherePa, fill: 1 }));
  flow.step(fluid, dt, { ports, wallU: grid.wallU, wallV: grid.wallV, rigidBodies });
  assert.ok(Math.abs(body.vy) < 1e-5, `neutral velocity ${body.vy}`);
});

test("resolved gas pockets mix without exchanging mass through a liquid seal", () => {
  const grid = coupling.createCoupling(5, 1, 0.01, 0.01);
  const fluid = {
    water: Float64Array.from([0.2, 0.4, 1, 0.6, 0.2]),
    gasMass: Float64Array.from([0.00014, 0.000014, 0, 0.00004, 0.0002])
  };
  coupling.equalizeConnectedAir(grid, fluid);
  const gas = fluid.gasMass;
  assert.ok(Math.abs(gas[0] + gas[1] - 0.000154) < 1e-15);
  assert.ok(Math.abs(gas[3] + gas[4] - 0.00024) < 1e-15);
  assert.ok(Math.abs(gas[0] / 0.8 - gas[1] / 0.6) < 1e-15);
  assert.ok(Math.abs(gas[3] / 0.4 - gas[4] / 0.8) < 1e-15);
});
