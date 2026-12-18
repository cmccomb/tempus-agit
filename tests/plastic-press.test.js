const test = require("node:test");
const assert = require("node:assert/strict");
const Press = require("../src/plastic-press.js");
require("../src/numeral-curves");
require("../src/numeral-geometry");

function maskFromPolygons(polygons, width, height) {
  const contours = polygons.map(loop => loop.map(([x, y]) => ({ x, y })));
  return { contours, contains: globalThis.NumeralGeometry.prepareContains(contours),
    bounds: { left: 0, right: width, top: 0, bottom: height, height, width } };
}

test("the jaws pack rigid digits before local elastoplastic compression", () => {
  const mask = maskFromPolygons([0, 38, 76, 114].map(x =>
    [[x, 0], [x + 24, 0], [x + 17, 14], [x + 14, 48], [x, 50], [x + 3, 21]]), 140, 50);
  const state = Press.create(mask, 2.5);
  const initial = Press.frameAt(state, 0);
  const approach = Press.frameAt(state, 0.16);
  const sliding = Press.frameAt(state, 0.35);
  const loaded = Press.frameAt(state, 0.62);
  const released = Press.frameAt(state, 1);

  assert.equal(state.bodies.length, 4);
  assert.equal(initial.floorContactCount, 4);
  assert.deepEqual(approach.x, initial.x);
  assert.deepEqual(approach.y, initial.y);
  assert.ok(sliding.width < approach.width);
  assert.ok(sliding.x.some((position, id) => position !== initial.x[id]));
  assert.deepEqual(sliding.y, initial.y);
  for (const { ids } of state.bodies) {
    const displacement = sliding.x[ids[0]] - initial.x[ids[0]];
    assert.ok(ids.every(id => Math.abs(sliding.x[id] - initial.x[id] - displacement) < 1e-4));
  }
  assert.ok(sliding.walls.every(wall => wall.reaction === 0));
  assert.ok(sliding.meanElasticStrain < 1e-10);
  assert.equal(sliding.meanPlasticStrain, 0);
  assert.ok(loaded.width < sliding.width);
  assert.ok(loaded.width < 0.79 * state.packing.width);
  assert.deepEqual(loaded.pairs.map(({ a, b }) => [a, b]), [[0, 1], [1, 2], [2, 3]]);
  assert.ok(loaded.walls.slice(0, 2).every(wall => wall.reaction > 0));
  assert.ok(loaded.meanPlasticStrain > 0.001);
  assert.ok(loaded.meanElasticStrain > 0);
  assert.ok(loaded.maximumElasticStrain > loaded.meanElasticStrain * 2);
  assert.ok(loaded.yieldingElementCount > 0);
  assert.ok(loaded.plasticElementCount < state.elements.length * 0.5);
  assert.ok(loaded.pairs.every(pair => pair.depth < state.spacing * 0.3));
  assert.ok(Math.abs(loaded.areaRatio - 1) < 0.1);

  assert.equal(released.width, initial.width);
  assert.ok(released.walls.slice(0, 2).every(wall => wall.reaction === 0));
  assert.ok(released.areaRatio > loaded.areaRatio);
  assert.ok(state.frames.every(frame => frame.invertedElementCount === 0));
  assert.ok(released.meanElasticStrain < 0.65 * loaded.meanElasticStrain);
  assert.ok(released.meanPlasticStrain >= loaded.meanPlasticStrain);

  // Look for slow relaxation after the jaws let go.
  const lateFrames = state.frames.slice(Math.ceil(0.8 * (state.frames.length - 1)));
  let squaredMotion = 0;
  for (let step = 1; step < lateFrames.length; step++) {
    const before = lateFrames[step - 1], after = lateFrames[step];
    for (let id = 0; id < after.x.length; id++) {
      squaredMotion += (after.x[id] - before.x[id]) ** 2 + (after.y[id] - before.y[id]) ** 2;
    }
  }
  const rmsMotion = Math.sqrt(squaredMotion / ((lateFrames.length - 1) * state.nodes.length));
  assert.ok(rmsMotion < 0.0006 * mask.bounds.height);

  assert.deepEqual(Press.frameAt(state, 0.16), approach);
});

test("a digit inside a concavity keeps its clearance as the jaws approach", () => {
  const polygons = [
    [[0, 0], [44, 0], [44, 8], [10, 8], [10, 42], [44, 42], [44, 50], [0, 50]],
    [[18, 12], [30, 12], [30, 38], [18, 38]]
  ];
  const state = Press.create(maskFromPolygons(polygons, 44, 50), 2);
  const frame = Press.frameAt(state, 0.04);
  assert.equal(state.bodies.length, 2);
  assert.equal(frame.pairs.length, 0);
  assert.equal(frame.meanPlasticStrain, 0);
  assert.ok(frame.meanElasticStrain < 1e-10);
});
