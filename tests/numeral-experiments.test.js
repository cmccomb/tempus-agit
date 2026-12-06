const test = require("node:test");
const assert = require("node:assert/strict");
require("../src/core");
const motion = require("../src/coupled-motion");
const pendulums = require("../src/pendulums");
const glass = require("../src/glass-optics");
const materials = require("../src/glyph-materials");
const foam = require("../src/foam");

test("the driven chain transmits motion, loses energy after release, and replays on seek", () => {
  const chain = motion.newChain([0.68, 0.44, 0.61, 0.67]);
  motion.advanceChain(chain, 0.15);
  assert.ok(Math.abs(chain.x[0]) > 100 * Math.abs(chain.x[3]));
  motion.advanceChain(chain, 18);
  const original = [...chain.x];
  assert.ok(Math.abs(chain.x[3]) > 0.015);
  assert.deepEqual(motion.actuator(44), { x: 0, v: 0 });
  const energy = () => {
    const x = [0, ...chain.x, 0];
    return (
      chain.masses.reduce((e, m, i) => e + 0.5 * m * chain.v[i] ** 2, 0) +
      x.slice(1).reduce((e, v, i) => e + 4 * (v - x[i]) ** 2, 0)
    );
  };
  motion.advanceChain(chain, 44);
  let previous = energy();
  for (let t = 45; t <= 60; t++) {
    motion.advanceChain(chain, t);
    assert.ok(energy() <= previous);
    previous = energy();
  }
  assert.ok(Math.max(...chain.x.map(Math.abs)) < 0.001);
  motion.advanceChain(chain, 18);
  assert.deepEqual(chain.x, original);
});

test("matched pendulums exchange energy through their spring and conserve it without damping", () => {
  const plate = { x: 10, y: 30, mass: 0.7, radius2: 60, minX: 0, maxX: 20 };
  const pair = pendulums.newPair(plate, { ...plate, x: 40, minX: 30, maxX: 50 }, 30);
  const bodyEnergy = (i) => {
    const p = pair.bodies[i];
    return 0.5 * p.inertia * pair.v[i] ** 2 + p.g.mass * 9.81 * p.d * (1 - Math.cos(pair.theta[i]));
  };
  const total = () => {
    const [a, b] = pair.bodies.map((p, i) => pendulums.joint(p, pair.theta[i]));
    return bodyEnergy(0) + bodyEnergy(1) + 0.5 * pair.k * (Math.hypot(a.x - b.x, a.y - b.y) - pair.rest) ** 2;
  };
  const initial = total();
  let transfer = 0,
    drift = 0;
  for (let n = 1; n <= 360; n++) {
    pendulums.advance(pair, n / 10, false);
    transfer = Math.max(transfer, bodyEnergy(1) / initial);
    drift = Math.max(drift, Math.abs(total() / initial - 1));
  }
  assert.ok(transfer > 0.95, String(transfer));
  assert.ok(drift < 0.025, String(drift));
});

test("ray tracing through a parallel slab preserves direction and gives the Snell-law offset", () => {
  const slab = {
    cell: 0.01,
    box: { left: -12, right: 12, top: -1, bottom: 3 },
    sample: (_, y) => Math.max(-y, y - 2)
  };
  const screen = { left: -15, right: 15, top: -2, bottom: 6 };
  const i = 0.5,
    r = Math.asin(Math.sin(i) / 1.5);
  const ray = glass.trace(slab, 0, -2, Math.sin(i), Math.cos(i), screen);
  assert.equal(ray.hits, 2);
  assert.equal(ray.reflections, 0);
  const [x, y] = ray.points.at(-1);
  assert.ok(Math.abs(x - (6 * Math.tan(i) + 2 * Math.tan(r))) < 0.01);
  assert.ok(Math.abs((x - ray.points[2][0]) / (y - ray.points[2][1]) - Math.tan(i)) < 0.001);
  const reflected = glass.refract(Math.sin(1), Math.cos(1), 0, -1, 1.5);
  assert.ok(reflected.reflected && reflected.dy < 0);
});

function chamber() {
  return materials.materialGrid(
    {
      bounds: { left: 0, top: 0, width: 60, height: 38 },
      contains: (x, y) => x >= 0 && x < 60 && y >= 0 && y < 38 && (x < 26 || x >= 32)
    },
    32,
    32
  );
}

test("a magnetic field cycle retains opposite magnetization at the same zero field and replays on seek", () => {
  const magnet = materials.newMagnet(chamber(), 47);
  const mean = () => magnet.spins.reduce((a, b) => a + b, 0) / magnet.spins.length;
  materials.advanceMagnet(magnet, 6);
  assert.equal(Math.abs(magnet.field), 0);
  assert.ok(mean() < -0.75);
  materials.advanceMagnet(magnet, 36);
  assert.equal(Math.abs(magnet.field), 0);
  assert.ok(mean() > 0.75);
  const before = magnet.spins.slice();
  materials.advanceMagnet(magnet, 60);
  assert.ok(mean() < -0.99);
  materials.advanceMagnet(magnet, 36);
  assert.deepEqual(magnet.spins, before);
});

test("foam loses bubbles while preserving area and gas in each sealed chamber", () => {
  const grid = chamber();
  const model = foam.newFoam(grid, 17);
  const left = new Set(grid.cells.flatMap((p, i) => (p.x < 26 ? [model.labels[i]] : [])));
  const gasLeft = () => [...left].reduce((n, id) => n + model.gas[id], 0);
  const before = gasLeft();
  foam.advanceFoam(model, 240);
  const afterTwentySeconds = model.area.filter((a) => a > 0).length;
  assert.ok(afterTwentySeconds <= 0.85 * model.initial);
  foam.advanceFoam(model, 720);
  assert.ok(model.area.filter((a) => a > 0).length < afterTwentySeconds);
  assert.equal(
    model.area.reduce((n, a) => n + a, 0),
    grid.cells.length
  );
  assert.ok(model.gas.every((n) => n >= 0));
  assert.ok(Math.abs(gasLeft() - before) < 1e-8);
  assert.ok(Math.abs(model.gas.reduce((n, q) => n + q, 0) - model.initialGas) < 1e-8);
  assert.ok(grid.cells.every((p, i) => left.has(model.labels[i]) === p.x < 26));
  const labels = model.labels.slice();
  foam.advanceFoam(model, 12);
  foam.advanceFoam(model, 720);
  assert.deepEqual(model.labels, labels);
});

test("a drained shared film ruptures and joins two bubbles in one step", () => {
  const model = foam.newFoam(chamber(), 17);
  foam.advanceFoam(model, 720);
  const [event] = model.ruptures;
  assert.ok(event && event.filmLength >= 3);
  foam.advanceFoam(model, event.step - 1);
  assert.equal(model.ruptures.length, 0);
  const { survivor, removed } = event;
  const a = model.area[survivor],
    b = model.area[removed];
  assert.ok(a >= 10 && b >= 10);
  assert.equal(model.chamberOfBubble[survivor], model.chamberOfBubble[removed]);
  foam.advanceFoam(model, event.step);
  assert.deepEqual(model.ruptures[0], event);
  assert.equal(event.mergedArea, a + b);
  assert.equal(model.area[removed], 0);
  assert.equal(model.gas[removed], 0);
  assert.ok(!model.labels.includes(removed));
  assert.ok(Math.abs(model.gas.reduce((sum, amount) => sum + amount, 0) - model.initialGas) < 1e-8);
});

test("a free three-film junction balances equal tensions at 120 degrees", () => {
  const neighbors = [
    [1.1, 0],
    [-0.65, (1.3 * Math.sqrt(3)) / 2],
    [-0.4, (-0.8 * Math.sqrt(3)) / 2]
  ].map(([x, y]) => ({ x, y }));
  const v = foam.balanceJunction({ x: 0.04, y: 0.07 }, neighbors);
  const angles = neighbors.map((p) => Math.atan2(p.y - v.y, p.x - v.x)).sort((a, b) => a - b);
  for (let i = 0; i < 3; i++) {
    const separation = (angles[(i + 1) % 3] - angles[i] + 2 * Math.PI) % (2 * Math.PI);
    assert.ok(Math.abs(separation - (2 * Math.PI) / 3) < 0.001);
  }
});

test("an internally launched slab ray stays guided above the critical angle and escapes below it", () => {
  const field = {
    cell: 0.01,
    box: { left: -16, right: 16, top: -2, bottom: 2 },
    sample: (_, y) => Math.abs(y) - 1
  };
  const screen = { left: -15, right: 15, top: -4, bottom: 4 };
  const critical = Math.asin(1 / glass.index);
  for (const [incidence, confined] of [
    [critical + 0.08, true],
    [critical - 0.08, false]
  ]) {
    const events = [];
    const ray = glass.trace(field, 0, 0, Math.sin(incidence), Math.cos(incidence), screen, {
      interfaces: events
    });
    assert.equal(events[0].inside, true);
    assert.equal(events[0].reflected, confined);
    assert.ok(Math.abs(events[0].incidence - incidence) < 1e-5);
    if (confined) {
      assert.ok(ray.reflections > 2);
      assert.ok(ray.points.every(([, y]) => Math.abs(y) < 1.001));
    } else {
      assert.ok(ray.points.at(-1)[1] > 1);
    }
  }
});

test("the inner wall of a counter both reflects and transmits internally launched rays", () => {
  const box = { left: -3, right: 3, top: -3, bottom: 3 };
  const field = {
    cell: 0.01,
    box,
    sample: (x, y) => {
      const radius = Math.hypot(x, y);
      return Math.max(1 - radius, radius - 2);
    }
  };
  for (const offset of [0, 0.9]) {
    const events = [];
    const sine = offset / 1.6;
    const ray = glass.trace(field, 1.6, 0, -Math.sqrt(1 - sine ** 2), sine, box, {
      maxHits: 2,
      interfaces: events
    });
    const contact = ray.points[events[0].point];
    assert.ok(Math.abs(Math.hypot(...contact) - 1) < 0.001);
    assert.equal(events[0].inside, true);
    assert.equal(events[0].reflected, Boolean(offset));
  }
});
