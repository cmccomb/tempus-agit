const test = require("node:test");
const assert = require("node:assert/strict");
const ale = require("../src/tank-ale-pressure.js");

function near(a, b, tolerance) {
  assert.ok(Math.abs(a - b) <= tolerance, `${a} differs from ${b} (tolerance ${tolerance})`);
}

function initial(columns, rows, areas, faces, pressure = [], fractions = []) {
  const areaOld = Float64Array.from(areas);
  const active = new Uint8Array(areaOld.length).fill(1);
  const absolutePressure = Float64Array.from(areas, (_, i) => pressure[i] ?? ale.atmosphere);
  const water = Float64Array.from(areas, (_, i) => fractions[i] ?? 0);
  const gasMass = Float64Array.from(areas, (volume, i) => volume * (1 - water[i]) * absolutePressure[i] / ale.airRT);
  return ale.create({
    columns, rows, active, area: areaOld.slice(), areaOld, water, gasMass, pressure: absolutePressure, faces
  });
}

test("an internal ALE rezone preserves constant pressure and physical flow by geometric conservation", () => {
  const interior = { a: 0, b: 1, area: 0.02, distance: 0.03, swept: 0.0001, flux: 0 };
  const left = { a: 0, b: -1, area: 0.02, distance: 0, swept: 0 };
  const right = { a: 1, b: -1, area: 0.02, distance: 0, swept: 0 };
  const s = initial(2, 1, [0.0008, 0.0008], [interior, left, right]);
  s.area[0] += interior.swept;
  s.area[1] -= interior.swept;
  ale.project(s, 0.025);
  near(s.maximumGCLResidual, 0, 1e-14);
  near(s.maximumContinuityResidual, 0, 1e-14);
  for (const p of s.pressure) near(p, ale.atmosphere, 1e-9);
  near(interior.flux, 0, 1e-12);
  near(interior.relativeFlux, -0.004, 1e-12);
  assert.equal(left.relativeFlux, 0);
  assert.equal(right.relativeFlux, 0);
});

test("a sealed moving wall expands the actual air space and receives no second impulse in the mesh corrector", () => {
  const wall = { a: 0, b: -1, area: 0.04, body: 0, gx: 0.04, gy: 0, spin: 0, swept: 1e-7 };
  const s = initial(1, 1, [0.0008], [wall]);
  const bodies = [{ mass: 0.8, inertia: 0.001, vx: 0.02, vy: 0.01, omega: 0.1 }];
  s.area[0] += wall.swept;
  ale.project(s, 0.02, { bodies, coupleBodies: false });
  near(s.maximumGCLResidual, 0, 1e-14);
  // The pressure step uses a linearized ideal-gas correction.
  const exact = ale.atmosphere * s.areaOld[0] / s.area[0];
  near(s.pressure[0], exact, 0.01);
  near(wall.flux, wall.swept / 0.02, 1e-14);
  assert.equal(wall.relativeFlux, 0);
  assert.deepEqual(bodies, [{ mass: 0.8, inertia: 0.001, vx: 0.02, vy: 0.01, omega: 0.1 }]);
});

test("an implicit gas piston receives the same pressure impulse as its signed wall-area flux", () => {
  const length = 0.05;
  const area = 0.003;
  const dt = 0.02;
  const mass = 1.0;
  const pLeft = 102500;
  const pRight = 101000;
  const left = { a: 0, b: -1, area: length, body: 0, gx: length, gy: 0, spin: 0 };
  const right = { a: 1, b: -1, area: length, body: 0, gx: -length, gy: 0, spin: 0 };
  const s = initial(2, 1, [area, area], [left, right], [pLeft, pRight]);
  const piston = { mass, inertia: 0.001, vx: 0, vy: 0, omega: 0 };
  ale.project(s, dt, { bodies: [piston] });
  const cl = area / (pLeft * dt), cr = area / (pRight * dt);
  const exactV = (dt * length * (pLeft - pRight) / mass) /
    (1 + dt * length ** 2 * (1 / cl + 1 / cr) / mass);
  near(piston.vx, exactV, 1e-10);
  near(piston.load.x, length * (s.pressure[0] - s.pressure[1]), 1e-8);
  near(left.flux, length * piston.vx, 1e-12);
  near(right.flux, -left.flux, 1e-12);
  assert.equal(left.relativeFlux, 0);
  near(s.maximumContinuityResidual, 0, 1e-12);
});

test("an open roof pins the absolute pressure and a submerged gas layer remains hydrostatic", () => {
  const dx = 0.04, dt = 0.02, g = 9.81;
  const q0 = ale.atmosphere / (1 - g * dx / (2 * ale.airRT));
  const rhoGas = q0 / ale.airRT;
  const q1 = q0 + g * dx * (rhoGas + ale.waterDensity) / 2;
  const roof = { a: 0, b: -1, area: dx, distance: dx / 2, flux: -dt * g * dx,
    port: { pressurePa: ale.atmosphere } };
  const between = { a: 0, b: 1, area: dx, distance: dx, flux: dt * g * dx };
  const floor = { a: 1, b: -1, area: dx, distance: dx / 2 };
  const s = initial(1, 2, [dx * dx, dx * dx], [roof, between, floor], [q0, q1], [0, 1]);
  ale.project(s, dt);
  near(s.pressure[0], q0, 0.01);
  near(s.pressure[1], q1, 0.01);
  near(roof.flux, 0, 1e-8);
  near(between.flux, 0, 1e-8);
  assert.equal(floor.flux, 0);
});
