const test = require("node:test");
const assert = require("node:assert/strict");
const { create, update, pressureLoad, addSweptFlux } = require("../src/rigid-occupancy.js");

const geometry = { columns: 64, rows: 48, dx: 0.01 };
const gauge = 101325;
const gravityHead = 997 * 9.81;
const cx = 0.312;
const cy = 0.234;

function potential(grid, pressureAt) {
  const { columns, rows, dx, dy } = grid;
  return Float64Array.from({ length: columns * rows }, (_, i) => {
    const x = (i % columns + 0.5) * dx;
    const y = (Math.floor(i / columns) + 0.5) * dy;
    return gauge + pressureAt(x, y);
  });
}

function disk(radius, rings = 24, spokes = 64) {
  const area = Math.PI * radius * radius / (rings * spokes);
  return Array.from({ length: rings * spokes }, (_, i) => {
    const r = radius * Math.sqrt((Math.floor(i / spokes) + 0.5) / rings);
    const angle = 2 * Math.PI * (i % spokes) / spokes;
    return { x: r * Math.cos(angle), y: r * Math.sin(angle), area };
  });
}

function beam(width, height, nx = 64, ny = 36) {
  const area = width * height / (nx * ny);
  return Array.from({ length: nx * ny }, (_, i) => ({
    x: width * ((i % nx + 0.5) / nx - 0.5),
    y: height * ((Math.floor(i / nx) + 0.5) / ny - 0.5),
    area
  }));
}

function near(a, b, tolerance) {
  assert.ok(Math.abs(a - b) <= tolerance, `${a} differs from ${b} by more than ${tolerance}`);
}

test("a circular body preserves area and buoyancy while crossing cell boundaries", () => {
  const radius = 0.0375;
  const area = Math.PI * radius ** 2;
  const grid = create(geometry);
  const p = potential(grid, (_, y) => gravityHead * y);
  const samples = disk(radius);
  const binaryErrors = [];
  for (let sample = 0; sample <= 20; sample++) {
    const pose = { x: cx + sample * grid.dx / 10, y: cy + sample * grid.dy / 17, angle: sample * 0.13 };
    update(grid, samples, pose);
    let areaSum = 0;
    let firstX = 0;
    let firstY = 0;
    for (const i of grid.cells) {
      areaSum += grid.area[i];
      firstX += grid.area[i] * (((i % grid.columns + 0.5) * grid.dx) - pose.x);
      firstY += grid.area[i] * (((Math.floor(i / grid.columns) + 0.5) * grid.dy) - pose.y);
    }
    near(areaSum, area, 1e-14);
    near(firstX, 0, 1e-14);
    near(firstY, 0, 1e-14);
    const f = pressureLoad(grid, p, gauge);
    near(f.x, 0, 1e-9);
    near(f.y, -gravityHead * area, 1e-9);
    near(f.torque, 0, 1e-9);
    let binaryArea = 0;
    for (let i = 0; i < p.length; i++) {
      const x = (i % grid.columns + 0.5) * grid.dx - pose.x;
      const y = (Math.floor(i / grid.columns) + 0.5) * grid.dy - pose.y;
      if (Math.hypot(x, y) <= radius) binaryArea += grid.cellArea;
    }
    binaryErrors.push(Math.abs(binaryArea / area - 1));
  }
  assert.ok(Math.max(...binaryErrors) > 0.04, "fixture must exercise the binary raster jumps");
});

test("a translating and rotating beam closes geometric volume, torque and pressure work", () => {
  const width = 0.127;
  const height = 0.041;
  const area = width * height;
  const gradient = 27000;
  const points = beam(width, height);
  const grid = create(geometry);
  const p = potential(grid, (x, y) => gravityHead * y + gradient * x * y);
  const v = { x: 0.009, y: -0.006, spin: 0.14 };
  const delta = 1e-5;
  for (let sample = 0; sample <= 12; sample++) {
    const pose = { x: cx + grid.dx * sample / 7, y: cy - grid.dy * sample / 11, angle: -0.35 + sample * 0.061 };
    update(grid, points, pose);
    const f = pressureLoad(grid, p, gauge);
    const torque = -gradient * area / 12 * (width * width - height * height) * Math.cos(2 * pose.angle);
    near(f.x, -area * gradient * pose.y, 1e-9);
    near(f.y, -area * (gravityHead + gradient * pose.x), 1e-9);
    near(f.torque, torque, 5e-5);
    const rate = addSweptFlux(grid, v, new Float64Array(p.length));
    let virtualWork = 0;
    for (const i of grid.cells) virtualWork += (p[i] - gauge) * rate[i];
    near(rate.reduce((sum, value) => sum + value, 0), 0, 1e-12);
    near(virtualWork + f.x * v.x + f.y * v.y + f.torque * v.spin, 0, 1e-10);
    // The pressure residual adds -Gv. With v = -dt M^-1 G^T p,
    // this contributes positive energy to the implicit pressure matrix.
    const inverseMass = 2, inverseInertia = 800, dt = 0.01;
    const bodyResponse = { x: f.x * inverseMass * dt, y: f.y * inverseMass * dt, spin: f.torque * inverseInertia * dt };
    const responseFlux = addSweptFlux(grid, bodyResponse, new Float64Array(p.length));
    let projectedEnergy = 0;
    for (const i of grid.cells) projectedEnergy -= (p[i] - gauge) * responseFlux[i];
    near(projectedEnergy, dt * (inverseMass * (f.x ** 2 + f.y ** 2) + inverseInertia * f.torque ** 2), 1e-7);

    const before = update(create(geometry), points, {
      x: pose.x - delta * v.x, y: pose.y - delta * v.y, angle: pose.angle - delta * v.spin
    });
    const after = update(create(geometry), points, {
      x: pose.x + delta * v.x, y: pose.y + delta * v.y, angle: pose.angle + delta * v.spin
    });
    for (let i = 0; i < rate.length; i++) near((after.area[i] - before.area[i]) / (2 * delta), rate[i], 1e-8);
  }
});
