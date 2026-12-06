const test = require("node:test");
const assert = require("node:assert/strict");
const { create, sample, positions, measure } = require("../src/soft-structures");

const bounds = { left: 0, right: 132, top: 0, bottom: 84, width: 132, height: 84, cx: 66, cy: 42 };

function plateWithHole() {
  function hole(x, y) {
    return ((x - 66) / 21) ** 2 + ((y - 42) / 14) ** 2 < 1;
  }
  return {
    bounds,
    negativeSpace: true,
    voidMask: { contains: hole },
    contains: (x, y) => x >= 0 && x <= 132 && y >= 0 && y <= 84 && !hole(x, y)
  };
}

test("perforated continuum shortens, bulges, keeps a real hole under balanced traction", () => {
  const mask = plateWithHole();
  const state = create(mask, 3);
  const response = sample(state, 1);
  const pose = positions(state, response, 2.4);
  const result = measure(state, response, pose, mask.voidMask);
  assert.ok(result.materialArea < bounds.width * bounds.height * 0.95);
  assert.ok(!state.elements.some(({ ids }) => {
    const center = axis => ids.reduce((sum, i) => sum + state.nodes[i][axis], 0) / 3;
    return ((center("x") - 66) / 19) ** 2 + ((center("y") - 42) / 12) ** 2 < 1;
  }));
  const { topFace, bottomFace, resultant } = state.faceLoad;
  const sum = face => face.reduce((total, { id }) => total + state.force[2 * id + 1], 0);
  assert.ok(Math.abs(sum(topFace) - resultant) < 1e-12);
  assert.ok(Math.abs(sum(bottomFace) + resultant) < 1e-12);
  assert.equal(state.dofs.reduce((total, value) => total + value, 0), 3);
  assert.ok(result.axialStrain < -0.01);
  assert.ok(result.transverseStrain > 0.004);
  assert.ok(result.outerBulge > 0.8 && result.apertureMotion > 1);
  assert.ok(result.minAreaRatio > 0.7);
  assert.ok(result.supportError < 1e-8);
});

test("cohesive failures irreversibly open separated material faces when the grips keep moving", () => {
  const mask = plateWithHole();
  const state = create(mask, 3, true, 51);
  const start = sample(state, 0.12);
  assert.equal(state.links.filter((_, i) => start.damaged(i) >= 1).length, 0);
  const final = sample(state, 1);
  const failed = state.links.filter((_, i) => final.damaged(i) >= 1);
  const open = positions(state, final, 2);
  assert.ok(failed.length > 1);
  assert.ok(failed.some(({ lower, upper }) => open.y[lower] - open.y[upper] > 3));
  assert.ok(measure(state, final, open, mask.voidMask).supportError < 1e-8);
  assert.deepEqual(sample(state, 0.12).u, start.u);
  assert.deepEqual(sample(state, 1).u, final.u);
});
