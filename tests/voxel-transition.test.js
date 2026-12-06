const test = require("node:test");
const assert = require("node:assert/strict");
require("../src/core.js");
const { cellMorph, paint, prepare } = require("../src/transitions.js");

test("the voxel handoff replaces differing cells one complete row at a time", () => {
  const shape = rows => ({
    cells: {
      columns: rows[0].length, rows: rows.length, cellWidth: 6, cellHeight: 6,
      slotAt: x => x < 36 ? 0 : x >= 42 ? 1 : null,
      active: Uint8Array.from(rows.join(""), cell => Number(cell))
    }
  });
  const source = shape([
    "01110001110",
    "11111001110",
    "11011001110",
    "11111001110",
    "01110001110"
  ]);
  const target = shape([
    "01110001110",
    "10001001111",
    "10001001111",
    "10001001111",
    "01110001110"
  ]);
  const grid = cellMorph(source, target);
  assert.equal(cellMorph(source, {}), null);
  const tones = new Map([[0, [55, 65, 75]], [1, [66, 71, 85]]]);
  const state = { cellMorph: grid, source, target, sourceColors: tones, targetColors: tones };
  const ctx = {
    save() {}, restore() {}, fillRect() {}, beginPath() {}, fill() {},
    rect(x, y, width, height) {
      assert(Math.abs(x - 0.45 - 6 * Math.round(x / 6)) < 1e-9);
      assert(Math.abs(y - 0.45 - 6 * Math.round(y / 6)) < 1e-9);
      assert.equal(width, 5.1);
      assert.equal(height, 5.1);
    }
  };
  const draw = elapsed => paint(ctx, state, elapsed, 66, 30, { ink: "#080b0e" });
  draw(2350);
  assert.deepEqual(grid.active, source.cells.active);
  const previous = grid.active.slice();
  const removed = [], added = [];
  for (let elapsed = 2355; elapsed <= 4700; elapsed += 5) {
    draw(elapsed);
    grid.active.forEach((active, index) => {
      if (previous[index] && !active) {
        assert.equal(added.length, 0);
        removed.push(Math.floor(index / 11));
      }
      if (!previous[index] && active) {
        assert.equal(removed.length, 8);
        added.push(Math.floor(index / 11));
      }
      if (index % 11 === 6) assert.equal(active, 0);
      if (grid.from[index] === grid.to[index]) assert.equal(active, grid.from[index]);
      if (elapsed === 3525) assert.equal(active, grid.from[index] && grid.to[index]);
    });
    previous.set(grid.active);
  }
  assert.deepEqual(removed, [1, 1, 1, 2, 2, 3, 3, 3]);
  assert.deepEqual(added, [1, 2, 3]);
  assert.deepEqual(grid.active, target.cells.active);
});

test("lattice members build and recede along successive joints", () => {
  const lattice = (x, side) => ({
    grid: { cellHeight: 10 },
    nodes: [0, 10, 20].flatMap(y => [
      { key: "joint" + y, x: 20, y, dx: 0, dy: 0, slot: 0 },
      { key: side + y, x, y, dx: 0, dy: 0, slot: 0 }
    ]),
    bonds: [
      { a: 0, b: 1 }, { a: 2, b: 3 }, { a: 4, b: 5 },
      { a: 0, b: 2 }, { a: 2, b: 4 }
    ]
  });
  const colors = new Map([[0, [55, 65, 75]]]);
  const state = {
    source: { lattice: lattice(10, "outgoing") }, target: { lattice: lattice(30, "incoming") },
    sourceColors: colors, targetColors: colors
  };
  state.representation = prepare(state);
  assert.equal(state.representation, "lattice");
  let segments = [], point;
  const ctx = {
    save() {}, restore() {}, fillRect() {}, beginPath() {}, fill() {}, rect() {}, stroke() {},
    moveTo(x, y) { point = [x, y]; },
    lineTo(x, y) { segments.push([point, [x, y]]); }
  };
  function draw(fraction) {
    segments = [];
    paint(ctx, state, 2350 + 2350 * fraction, 80, 80, { ink: "#080b0e", cyanDim: "#456789" });
    return segments;
  }
  assert(draw(0.225).some(([[x, y], [tip]]) => x === 20 && y === 10 && tip > 10 && tip < 20));
  assert(draw(0.225).some(([[x, y], [tip]]) => x === 20 && y === 20 && tip === 10));
  assert(draw(0.225).every(([, [tip]]) => tip <= 20));
  const middle = draw(0.5).filter(([[x, y], [tip, endY]]) => y === endY && x !== tip);
  assert.deepEqual(middle, []);
  assert(draw(0.775).some(([[x, y], [tip]]) => x === 20 && y === 10 && tip > 20 && tip < 30));
  assert(draw(0.775).some(([[x, y], [tip]]) => x === 20 && y === 0 && tip === 30));
  assert(draw(0.775).every(([, [tip]]) => tip >= 20));
  for (const frame of [draw(0), draw(0.5), draw(1)]) {
    assert(frame.some(([[x, y], [tip, endY]]) =>
      x === 20 && tip === 20 && Math.min(y, endY) === 0 && Math.max(y, endY) === 10));
  }
});

test("structural identity erodes and builds complete right-triangle pieces", () => {
  const piece = (x, y) => {
    const vertices = [[x, y], [x + 10, y], [x, y + 10]].map(([px, py]) =>
      ({ key: `${px}:${py}`, x: px, y: py, dx: 0, dy: 0, slot: 0 }));
    return { key: `${x}:${y}`, vertices, slot: 0, row: y };
  };
  const common = piece(20, 10);
  const shape = triangles => ({
    edgeWidth: 1,
    lattice: {
      grid: { cellHeight: 10 }, nodes: triangles.flatMap(triangle => triangle.vertices),
      bonds: [], triangles
    }
  });
  const tones = new Map([[0, [140, 160, 180]]]);
  const state = {
    source: shape([piece(5, 0), piece(5, 10), common]),
    target: shape([piece(35, 0), piece(35, 10), common]),
    sourceColors: tones, targetColors: tones
  };
  assert.equal(prepare(state), "lattice");
  let current, paths, triangles;
  const ctx = {
    save() {}, restore() {}, fillRect() {}, stroke() {},
    beginPath() { paths = []; },
    moveTo(x, y) { current = [[x, y]]; paths.push(current); },
    lineTo(x, y) { current.push([x, y]); },
    closePath() {},
    fill() { triangles.push(...paths); }
  };
  function draw(fraction) {
    triangles = [];
    paint(ctx, state, 2350 + 2350 * fraction, 80, 40, { ink: "#080b0e", cyanDim: "#456789" });
    for (const points of triangles) {
      assert.equal(points.length, 3);
      const [origin, right, bottom] = points;
      assert.deepEqual(right, [origin[0] + 10, origin[1]]);
      assert.deepEqual(bottom, [origin[0], origin[1] + 10]);
    }
    return triangles.map(([origin]) => origin.join(":")).sort();
  }
  assert.deepEqual(draw(0), ["20:10", "5:0", "5:10"]);
  assert.deepEqual(draw(0.225), ["20:10", "5:10"]);
  assert.deepEqual(draw(0.5), ["20:10"]);
  assert.deepEqual(draw(0.775), ["20:10", "35:0"]);
  assert.deepEqual(draw(1), ["20:10", "35:0", "35:10"]);
});
