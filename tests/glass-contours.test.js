const test = require('node:test');
const assert = require('node:assert/strict');
require('../src/numeral-geometry');
const glass = require('../src/glass-optics');
const rect = (left, top, right, bottom) => [
  { x: left, y: top }, { x: right, y: top }, { x: right, y: bottom }, { x: left, y: bottom }
];

test('contour optics preserves Snell refraction through a parallel slab', () => {
  const field = glass.contourField({ contours: [rect(-12, 0, 12, 2)] });
  const angle = 0.5, refracted = Math.asin(Math.sin(angle) / 1.5);
  const ray = glass.trace(field, 0, -2, Math.sin(angle), Math.cos(angle),
    { left: -15, right: 15, top: -2, bottom: 6 });
  assert.equal(ray.hits, 2);
  assert.equal(ray.reflections, 0);
  assert(Math.abs(ray.points.at(-1)[0] - (6 * Math.tan(angle) + 2 * Math.tan(refracted))) < 1e-8);
});

test('contour rays keep counters hollow and internal reflection inside glass', () => {
  const field = glass.contourField({ contours: [rect(-10, -10, 10, 10), rect(-4, -4, 4, 4)] });
  const screen = { left: -20, right: 20, top: -20, bottom: 20 };
  const interfaces = [];
  const ray = glass.trace(field, 0, -15, 0, 1, screen, { interfaces });
  assert.equal(ray.hits, 4);
  assert.deepEqual(interfaces.map(hit => hit.inside), [false, true, false, true]);
  const reflected = glass.trace(glass.contourField({ contours: [rect(-100, -1, 100, 1)] }),
    0, 0, Math.sin(1), Math.cos(1), screen, { maxHits: 3 });
  assert.equal(reflected.reflections, 3);
});

test('moving rays cross curved segment joins without grid-normal jumps', () => {
  const circle = Array.from({ length: 256 }, (_, i) => ({
    x: 40 * Math.cos(i * Math.PI / 128), y: 40 * Math.sin(i * Math.PI / 128)
  }));
  const field = glass.contourField({ contours: [circle] });
  const endpoints = [];
  for (let i = 0; i <= 400; i++) {
    const ray = glass.trace(field, -4 + i * 0.02, -70, Math.sin(0.2), Math.cos(0.2),
      { left: -200, right: 200, top: -70, bottom: 110 });
    assert.equal(ray.hits, 2);
    assert.equal(ray.reflections, 0);
    endpoints.push(ray.points.at(-1)[0]);
  }
  const curvature = endpoints.slice(1, -1).map((x, i) => Math.abs(endpoints[i] - 2 * x + endpoints[i + 2]));
  assert(Math.max(...curvature) < 0.01, String(Math.max(...curvature)));
});

test('the opaque legend stops rays after refraction and leaves clear rays alone', () => {
  const glassSlab = glass.contourField({ contours: [rect(-12, 0, 12, 2)] });
  const legend = glass.contourField({ contours: [rect(-2, 4, 2, 7)] });
  const screen = { left: -15, right: 15, top: -2, bottom: 10 };
  const blocked = glass.trace(glassSlab, 0, -2, 0, 1, screen, { opaque: legend });
  assert.equal(blocked.hits, 2);
  assert.equal(blocked.blocked, true);
  assert.deepEqual(blocked.points.at(-1), [0, 4]);
  const clear = glass.trace(glassSlab, 8, -2, 0, 1, screen, { opaque: legend });
  assert.equal(clear.blocked, undefined);
  assert.deepEqual(clear.points.at(-1), [8, 10]);
});
