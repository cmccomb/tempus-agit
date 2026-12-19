const test = require("node:test");
const assert = require("node:assert/strict");
require("../src/core.js");
const { cellMorph, paint, prepare, freezeMs } = require("../src/transitions.js");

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
  let previousPoint, sides;
  const ctx = {
    save() {}, restore() {}, fillRect() {}, beginPath() {}, stroke() {},
    fill() { throw new Error("The voxel transition filled a cell"); },
    moveTo(x, y) {
      assert.equal(x % 6, 0);
      assert.equal(y % 6, 0);
      previousPoint = [x, y];
    },
    lineTo(x, y) {
      assert.equal(Math.abs(x - previousPoint[0]) + Math.abs(y - previousPoint[1]), 6);
      sides.add([...previousPoint, x, y].join(":"));
    }
  };
  const draw = elapsed => {
    sides = new Set();
    paint(ctx, state, elapsed, 66, 30, { ink: "#080b0e" });
  };
  draw(freezeMs + 2350);
  // The single-cell counter is outlined on all four sides. An edge shared
  // by occupied cells remains invisible.
  for (const side of ["12:12:12:18", "18:12:18:18", "12:12:18:12", "12:18:18:18"]) assert(sides.has(side));
  assert(!sides.has("12:0:12:6"));
  assert.deepEqual(grid.active, source.cells.active);
  const previous = grid.active.slice();
  const removed = [], added = [];
  for (let elapsed = freezeMs + 2355; elapsed <= freezeMs + 4700; elapsed += 5) {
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
      if (elapsed === freezeMs + 3525) assert.equal(active, grid.from[index] && grid.to[index]);
    });
    previous.set(grid.active);
  }
  assert.deepEqual(removed, [1, 1, 1, 2, 2, 3, 3, 3]);
  assert.deepEqual(added, [1, 2, 3]);
  assert.deepEqual(grid.active, target.cells.active);
});

test("a triangular lattice renders its counter and exterior without interior member strokes", () => {
  const triangles = [];
  const makeVertex = (x, y) => ({ key: `${x}:${y}`, x, y, dx: 0, dy: 0, slot: 0 });
  for (let y = 0; y < 30; y += 10) for (let x = 0; x < 30; x += 10) {
    if (x === 10 && y === 10) continue;
    const a = makeVertex(x, y), b = makeVertex(x + 10, y);
    const c = makeVertex(x + 10, y + 10), d = makeVertex(x, y + 10);
    for (const vertices of [[a, b, c], [a, c, d]]) {
      triangles.push({ key: vertices.map(v => v.key).join("/"), vertices, row: y, slot: 0 });
    }
  }
  const shape = { edgeWidth: 1, lattice: { grid: { cellHeight: 10 }, triangles } };
  const tones = new Map([[0, [140, 160, 180]]]);
  const state = { source: shape, target: shape, sourceColors: tones, targetColors: tones };
  assert.equal(prepare(state), "lattice");
  let previous;
  const sides = new Set();
  const ctx = {
    save() {}, restore() {}, fillRect() {}, beginPath() {}, stroke() {},
    fill() { throw new Error("The structural transition filled a triangle"); },
    moveTo(x, y) { previous = [x,y]; },
    lineTo(x, y) {
      assert.equal(Math.abs(x - previous[0]) + Math.abs(y - previous[1]), 10);
      sides.add([previous.join(":"), [x,y].join(":")].sort().join("/"));
      previous = [x,y];
    }
  };
  paint(ctx, state, freezeMs + 3200, 30, 30, { ink: "#080b0e", outline: "#a0a8bc" });
  assert.equal(sides.size, 16);
  for (const side of ["10:10/10:20", "10:10/20:10", "10:20/20:20", "20:10/20:20"]) assert(sides.has(side));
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
    save() {}, restore() {}, fillRect() {},
    beginPath() { paths = []; },
    moveTo(x, y) { current = [[x, y]]; paths.push(current); },
    lineTo(x, y) { current.push([x, y]); },
    closePath() {},
    stroke() { triangles.push(...paths); },
    fill() { throw new Error("The structural transition filled a triangle"); }
  };
  function draw(fraction) {
    triangles = [];
    paint(ctx, state, freezeMs + 2350 + 2350 * fraction, 80, 40,
      { ink: "#080b0e", cyanDim: "#456789" });
    for (const points of triangles) {
      assert.equal(points.length, 4);
      const [origin, right, bottom, closure] = points;
      assert.deepEqual(right, [origin[0] + 10, origin[1]]);
      assert.deepEqual(bottom, [origin[0], origin[1] + 10]);
      assert.deepEqual(closure, origin);
    }
    return triangles.map(([origin]) => origin.join(":")).sort();
  }
  assert.deepEqual(draw(0), ["20:10", "5:0", "5:10"]);
  assert.deepEqual(draw(0.225), ["20:10", "5:10"]);
  assert.deepEqual(draw(0.5), ["20:10"]);
  assert.deepEqual(draw(0.775), ["20:10", "35:0"]);
  assert.deepEqual(draw(1), ["20:10", "35:0", "35:10"]);
});

test("detailed voxel handoffs preserve exact native occupancy and stationary matching slots", () => {
  const shape = (text, cells) => ({
    text,
    cells: {
      columns: 9, rows: 3, cellWidth: 6, cellHeight: 6, detailed: true,
      slotAt: x => x < 24 ? 0 : x > 30 ? 1 : null,
      active: Uint8Array.from(cells.join(""), Number)
    }
  });
  const source = shape("12 00", ["111001110", "101001010", "111001110"]);
  const target = shape("13 00", ["011000110", "101000010", "111000110"]);
  const result = cellMorph(source, target);
  assert.equal(result.cellHeight, 3);
  for (let row = 0; row < 6; row++) {
    const nativeSource = source.cells.active.slice(Math.floor(row / 2) * 9, (Math.floor(row / 2) + 1) * 9);
    const nativeTarget = target.cells.active.slice(Math.floor(row / 2) * 9, (Math.floor(row / 2) + 1) * 9);
    assert.deepEqual(result.from.slice(row * 9, (row + 1) * 9), nativeSource);
    assert.deepEqual(result.to.slice(row * 9, (row + 1) * 9), Uint8Array.from([...nativeSource.slice(0, 4), ...nativeTarget.slice(4)]));
  }
});
