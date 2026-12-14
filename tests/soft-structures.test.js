const test = require("node:test");
const assert = require("node:assert/strict");
const { create, sample, positions, measure } = require("../src/soft-structures");
require("../src/numeral-curves");
require("../src/numeral-geometry");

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
  const idle = sample(state, 0);
  assert.equal(measure(state, idle, positions(state, idle, 1), mask.voidMask).stressMax, 0);
  const unamplified = measure(state, response, positions(state, response, 1), mask.voidMask);
  assert.deepEqual(result.stress, unamplified.stress);
  const near = [], far = [];
  for (const [i, { ids }] of state.elements.entries()) {
    const x = ids.reduce((sum, id) => sum + state.nodes[id].x, 0) / 3;
    const y = ids.reduce((sum, id) => sum + state.nodes[id].y, 0) / 3;
    const radius = Math.abs(x - 66);
    if (Math.abs(y - 42) >= 7) continue;
    if (radius > 20 && radius < 28) near.push(result.stress[i]);
    if (radius > 42 && radius < 58) far.push(result.stress[i]);
  }
  const average = values => values.reduce((a, b) => a + b, 0) / values.length;
  assert.ok(average(near) > 2.5 * average(far));
});

test("cohesive failures irreversibly open separated material faces when the grips keep moving", () => {
  const mask = plateWithHole();
  const state = create(mask, 3, true, 51);
  const start = sample(state, 0.12);
  assert.equal(state.links.filter((_, i) => start.damaged(i) >= 1).length, 0);
  const loaded = sample(state, 0.45);
  const loadingStress = measure(state, loaded, positions(state, loaded, 1), mask.voidMask);
  assert.ok(loadingStress.stressMean > 0.01);
  const final = sample(state, 1);
  const failed = state.links.filter((_, i) => final.damaged(i) >= 1);
  const open = positions(state, final, 2);
  assert.ok(failed.length > 1);
  assert.ok(failed.some(({ lower, upper }) => open.y[lower] - open.y[upper] > 3));
  const released = measure(state, final, open, mask.voidMask);
  assert.ok(released.supportError < 1e-8);
  assert.ok(released.stressMean < loadingStress.stressMean * 0.05);
  assert.deepEqual(sample(state, 0.12).u, start.u);
  assert.deepEqual(sample(state, 1).u, final.u);
});

test("shake-table presentation moves between solver ticks and replays across frame rates", () => {
  const { sampleShear } = require("../src/soft-structures");
  const scene = () => ({ step: 0, modes: [{ omega: 2 * Math.PI * 0.93, participation: 1.25, displacement: 0, velocity: 0 }] });
  const env = seconds => ({ progress: seconds / 60, nowMs: Date.UTC(2026, 0, 1, 12, 8) + seconds * 1000,
    mask: { text: "12 08" } });
  const state = scene();
  const start = sampleShear(state, env(20));
  const between = sampleShear(state, env(20.003));
  const end = sampleShear(state, env(20 + 1 / 120));
  assert.equal(between.seconds, 20.003);
  assert.notEqual(between.modes[0].displacement, start.modes[0].displacement);
  assert.notEqual(between.base, start.base);
  assert(Math.abs(between.modes[0].displacement
    - (start.modes[0].displacement * 0.64 + end.modes[0].displacement * 0.36)) < 1e-12);
  const replay = sampleShear(state, env(20.003));
  assert.deepEqual(replay, between);
  assert.deepEqual(sampleShear(scene(), env(20.003)), between);
  const fast = scene();
  for (let time = 19.9; time < 20.003; time += 1 / 240) sampleShear(fast, env(time));
  assert.deepEqual(sampleShear(fast, env(20.003)), between);
  const prior = sampleShear(state, env(20 + 1 / 120 - 1e-8));
  const after = sampleShear(state, env(20 + 1 / 120 + 1e-8));
  assert(Math.abs(prior.modes[0].displacement - after.modes[0].displacement) < 1e-8);
  assert.deepEqual(sampleShear(scene(), { ...env(20.003), interpolate: false }).modes, start.modes);
});

test("the same material bends differently in a thin digit and a broad digit", () => {
  const { numeralShearMode } = require("../src/soft-structures");
  const regions = ["1", "8"].map(char => {
    const boundaries = NumeralGeometry.contours([{ char, left: 0 }], 280, 300);
    const points = boundaries.flat();
    const left = Math.min(...points.map(p => p.x)), right = Math.max(...points.map(p => p.x));
    const top = Math.min(...points.map(p => p.y)), bottom = Math.max(...points.map(p => p.y));
    return { boundaries, left, right, top, bottom, height: bottom - top };
  });
  const referenceHeight = Math.max(...regions.map(region => region.height));
  const [thin, broad] = regions.map(region => numeralShearMode(region, referenceHeight));
  assert.ok(broad.frequency - thin.frequency > 0.04);
  const [a, b] = regions.map((region, i) => {
    const { left, right, bottom, height } = region;
    const mode = [thin, broad][i];
    const center = (left + right) / 2;
    const y = bottom - height / 2;
    const sample = mode.shape(center, y);
    const foot = mode.shape(center, bottom);
    assert.equal(foot.ux, 0);
    assert.equal(foot.uy, 0);
    const step = 0.0001;
    const dudy = (mode.shape(center, y + step).ux - mode.shape(center, y - step).ux) / (2 * step);
    const dvdx = (mode.shape(center + step, y).uy - mode.shape(center - step, y).uy) / (2 * step);
    assert.ok(Math.abs(sample.gamma - referenceHeight * (dudy + dvdx)) < 1e-6);
    assert.ok(Math.abs(mode.shape(left, y).uy - mode.shape(right, y).uy) > 0.1);
    return sample.ux;
  });
  assert.ok(Math.abs(a - b) > 0.07);
});

test("fracture interfaces are replayable per seed and materially vary between seeds", () => {
  const first = create(plateWithHole(), 3, true, 51);
  const replay = create(plateWithHole(), 3, true, 51);
  const alternate = create(plateWithHole(), 3, true, 93);
  assert.deepEqual(first.fractureVariant, replay.fractureVariant);
  assert.deepEqual(
    first.links.map(({ onset, failure, initiationFactor }) => [onset, failure, initiationFactor]),
    replay.links.map(({ onset, failure, initiationFactor }) => [onset, failure, initiationFactor])
  );
  assert.notDeepEqual(first.fractureVariant, alternate.fractureVariant);
  assert.notDeepEqual(
    first.links.map(({ onset, failure }) => [onset, failure]),
    alternate.links.map(({ onset, failure }) => [onset, failure])
  );
  assert.ok(Math.abs(first.fractureVariant.slope) > 0.01);
  assert.ok(first.fractureVariant.amplitude > 1);
});
