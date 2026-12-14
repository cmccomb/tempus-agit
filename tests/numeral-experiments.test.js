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

test("the pendulum chain transmits an hour-side impulse through the gap and preserves energy without damping", () => {
  const plates = [10, 40, 83, 113].map(x => ({ x, y: 30, mass: 0.7, radius2: 60, minX: x - 10, maxX: x + 10 }));
  const chain = pendulums.newChain(plates, 30);
  const disconnected = pendulums.newChain(plates, 30);
  disconnected.links.splice(1, 1);
  assert.deepEqual(chain.links.map(({ a, b }) => [a + 1, b + 1]), [[1, 2], [2, 3], [3, 4]]);
  assert.ok(chain.links[1].rest > chain.links[0].rest);
  assert.equal(chain.v[2], 0);
  assert.equal(chain.v[3], 0);
  const initial = pendulums.energy(chain);
  let farSwing = 0;
  let drift = 0;
  for (let n = 1; n <= 450; n++) {
    pendulums.advance(chain, n / 10, false);
    farSwing = Math.max(farSwing, Math.abs(chain.theta[3]));
    drift = Math.max(drift, Math.abs(pendulums.energy(chain) / initial - 1));
  }
  pendulums.advance(disconnected, 45, false);
  assert.deepEqual(disconnected.theta.slice(2), [0, 0]);
  assert.ok(farSwing > 0.035, String(farSwing));
  assert.ok(drift < 0.025, String(drift));
  const damped = pendulums.newChain(plates, 30);
  pendulums.advance(damped, 60);
  assert.ok(pendulums.energy(damped) < initial * 0.01);
});

test("pendulum presentation interpolates smoothly between physical solver steps", () => {
  const plates = [10, 40, 83, 113].map(x => ({ x, y: 30, mass: 0.7, radius2: 60, minX: x - 10, maxX: x + 10 }));
  const chain = pendulums.newChain(plates, 30);
  const substepAngles = Array.from({ length: 7 }, (_, index) =>
    pendulums.poseAt(chain, (index + 1) / 960, false).angles[0]);
  assert.equal(new Set(substepAngles).size, substepAngles.length);
  assert.ok(substepAngles.every((angle, index) => index === 0 || angle > substepAngles[index - 1]));

  const boundary = pendulums.newChain(plates, 30);
  const before = pendulums.poseAt(boundary, 1 / 120 - 1e-7, false);
  const after = pendulums.poseAt(boundary, 1 / 120 + 1e-7, false);
  assert.ok(Math.abs(after.angles[0] - before.angles[0]) < 1e-6);
  assert.ok(Math.abs(after.angularVelocity[0] - before.angularVelocity[0]) < 1e-6);
});

test("one physical rail preserves real centroid offsets and all three rest-height joints", () => {
  const pitch = 100;
  const glyphs = [[120, 310, 0.62, 900], [220, 322, 0.86, 1300],
    [365, 311, 0.78, 1100], [465, 340, 0.98, 1600]].map(([x, y, mass, radius2]) =>
    ({ x, y, mass, radius2, minX: x - 35, maxX: x + 35 }));
  const chain = pendulums.newChain(glyphs, pitch);
  for (const [i, body] of chain.bodies.entries()) {
    assert.equal(body.py, chain.railY);
    assert.equal(pendulums.joint(body, 0).y, chain.springY);
    const { y, mass, radius2 } = glyphs[i];
    const centroidDistance = y / pitch - chain.railY;
    assert.equal(body.d, centroidDistance);
    assert.equal(body.inertia, mass * (radius2 / pitch ** 2 + centroidDistance ** 2));
  }
  assert.ok(new Set(chain.bodies.map(body => body.natural)).size > 1);
  assert.ok(chain.initialVelocity[0] > 0);
  assert.deepEqual(chain.initialVelocity.slice(1), [0, 0, 0]);
  const initial = pendulums.energy(chain);
  let peakFourth = 0, worstEnergyError = 0;
  for (let frame = 1; frame <= 2700; frame++) {
    pendulums.advance(chain, frame / 60, false);
    peakFourth = Math.max(peakFourth, Math.abs(chain.theta[3]));
    worstEnergyError = Math.max(worstEnergyError, Math.abs(pendulums.energy(chain) / initial - 1));
  }
  assert.ok(peakFourth > 0.01, String(peakFourth));
  assert.ok(worstEnergyError < 0.025, String(worstEnergyError));
});

test("a pendulum rod meets the first material on a shoulder beside an open notch", () => {
  const origin = { x: 30, y: 4 };
  const mask = {
    pitch: 50,
    bounds: { top: 19 },
    contains(x, y) {
      const shoulders = y >= 20 && y < 45 && ((x >= 17 && x <= 22) || (x >= 38 && x <= 43));
      const lowerBridge = y >= 45 && y <= 53 && x >= 17 && x <= 43;
      return shoulders || lowerBridge;
    }
  };
  const contact = pendulums.suspensionAnchor(mask, { minX: 17, maxX: 43, bottom: 53 }, origin);
  assert.ok(contact);
  assert.ok(Math.abs(contact.x - 30) >= 7.9);
  assert.ok(contact.y >= 19.98 && contact.y <= 20.02);
  assert.ok(!mask.contains(contact.x, contact.y));
  const outside = 1.002;
  assert.ok(mask.contains(origin.x + outside * (contact.x - origin.x), origin.y + outside * (contact.y - origin.y)));
  for (let i = 1; i < 100; i++) {
    const t = i / 100;
    assert.ok(!mask.contains(origin.x + t * (contact.x - origin.x), origin.y + t * (contact.y - origin.y)));
  }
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
  assert.ok(model.initial - afterTwentySeconds > model.ruptures.length);
  assert.equal(model.ruptureEpochs.reduce((sum, epoch) => sum + epoch, 0), model.ruptures.length);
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

test("exterior foam coarsens around a rigid wall and reaches only the open counter", () => {
  const w = 192, h = 120;
  const mask = {
    bounds: { left: 30, right: 155, top: 30, bottom: 85 },
    contains(x, y) {
      if (y < 30 || y > 85) return false;
      if (x >= 30 && x <= 80) {
        return (x < 35 || x > 75 || y < 35 || y > 80)
          && !(y < 35 && x > 50 && x < 61);
      }
      return x >= 105 && x <= 155 && (x < 110 || x > 150 || y < 35 || y > 80);
    }
  };
  const grid = foam.exteriorGrid(mask, w, h);
  const { cells, neighbors } = grid;
  assert.ok(grid.excludedPocketSites > 100);
  assert.ok(cells.some(p => p.x > 45 && p.x < 65 && p.y > 45 && p.y < 65));
  assert.ok(!cells.some(p => p.x > 110 && p.x < 150 && p.y > 35 && p.y < 80));
  for (const [i, a] of cells.entries()) {
    assert.ok(!mask.contains(a.x, a.y));
    for (let side = 0; side < 8; side++) {
      const j = neighbors[i * 8 + side];
      if (j < 0) continue;
      const reverse = side < 4 ? (side + 2) % 4 : 4 + (side - 2) % 4;
      assert.equal(neighbors[j * 8 + reverse], i);
      const b = cells[j];
      for (let t = 0; t <= 1; t += 0.1) {
        assert.ok(!mask.contains(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t));
      }
    }
  }
  const model = foam.newFoam(grid, 181);
  assert.equal(model.chambers, 1);
  assert.ok(model.initial > 300);
  foam.advanceFoam(model, 720);
  assert.ok(model.area.filter(Boolean).length < model.initial / 2);
  assert.equal(model.area.reduce((sum, area) => sum + area, 0), cells.length);
  assert.ok(model.gas.every(amount => amount >= 0));
  assert.ok(Math.abs(model.gas.reduce((sum, amount) => sum + amount, 0) - model.initialGas) < 1e-8);
  const seen = new Uint8Array(cells.length);
  const components = new Set();
  for (let i = 0; i < cells.length; i++) {
    if (seen[i]) continue;
    const label = model.labels[i];
    assert.ok(!components.has(label), `Fragmented bubble ${label}`);
    components.add(label);
    const queue = [i];
    seen[i] = 1;
    for (let n = 0; n < queue.length; n++) {
      for (let side = 0; side < 4; side++) {
        const j = neighbors[queue[n] * 8 + side];
        if (j >= 0 && !seen[j] && model.labels[j] === label) {
          seen[j] = 1;
          queue.push(j);
        }
      }
    }
    assert.equal(queue.length, model.area[label]);
  }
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
