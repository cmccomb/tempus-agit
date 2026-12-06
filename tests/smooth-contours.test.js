const test = require("node:test");
const assert = require("node:assert/strict");
const { loops, trace } = require("../src/smooth-contours.js");

const grid = { left: 0, top: 0, pitch: 1, columns: 24, rows: 22 };
const disk = (x, y, centerX, centerY, r) => Math.hypot(x - centerX, y - centerY) - r;
const sample = fn => Float32Array.from({ length: grid.columns * grid.rows }, (_, i) =>
  fn(i % grid.columns, Math.floor(i / grid.columns)));

function filled(paths, x, y) {
  let inside = false;
  for (const path of paths) for (let i = 0; i < path.length; i++) {
    const a = path[i], b = path[(i + 1) % path.length];
    if ((a.y > y) === (b.y > y)) continue;
    if (x < a.x + (y - a.y) * (b.x - a.x) / (b.y - a.y)) inside = !inside;
  }
  return inside;
}

test("smooth contours retain independent components and close counters independently", () => {
  const outline = (x, y) => Math.min(disk(x, y, 8, 10, 6.5), disk(x, y, 19, 10, 2.1));
  const topHole = (x, y) => -disk(x, y, 8, 7, 2.3);
  const bottomHole = (x, y) => -disk(x, y, 8, 13, 2.3);
  const first = sample((x, y) => Math.max(outline(x, y), topHole(x, y), bottomHole(x, y)));
  const last = sample((x, y) => Math.max(outline(x, y), topHole(x, y)));
  const field = { ...grid, first, home: first, last };
  let paths, current;
  const pen = {
    beginPath() { paths = []; },
    moveTo(x, y) { current = [{ x, y }]; },
    lineTo(x, y) { current.push({ x, y }); },
    closePath() { paths.push(current); }
  };
  for (let frame = 0; frame <= 100; frame++) {
    trace(pen, field, frame / 100, 1);
    assert.ok(filled(paths, 19, 10), "the separate component remains filled");
    assert.ok(!filled(paths, 8, 7), "the common counter remains an aperture");
    assert.ok(filled(paths, 8, 10), "the bridge between the two counters remains material");
    assert.equal(paths.length, filled(paths, 8, 13) ? 3 : 4);
    if (frame === 0) assert.ok(!filled(paths, 8, 13));
    if (frame === 100) assert.ok(filled(paths, 8, 13));
  }
});

test("vertices on the contour and diagonal necks never produce crossing paths", () => {
  const lattice = { left: 0, top: 0, columns: 4, rows: 4, pitch: 1 };
  for (const neck of [-1, -Number.EPSILON, 0, Number.EPSILON, 1]) {
    const values = [1, 1, 1, 1, 1, -1, 0, 1, 1, 0, neck, 1, 1, 1, 1, 1];
    const paths = loops(lattice, values);
    assert.equal(paths.length, 1);
    assert.equal(new Set(paths.flat().map(p => p.x + "," + p.y)).size, paths[0].length);
    assert.ok(filled(paths, 1, 1));
    assert.equal(filled(paths, 2, 2), neck < 0);
  }
});
