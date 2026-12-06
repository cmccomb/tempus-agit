const test = require("node:test");
const assert = require("node:assert/strict");
require("../src/core.js");
const { cellMorph, paint } = require("../src/transitions.js");

test("the voxel handoff changes one layer of border cells at a time", () => {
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
  draw(2800);
  assert.deepEqual(grid.active, source.cells.active);
  const previous = grid.active.slice();
  let changes = 0;
  for (let elapsed = 2805; elapsed <= 4700; elapsed += 5) {
    draw(elapsed);
    for (const digit of grid.digits) for (const { at, neighbors } of digit) {
      if (previous[at] === grid.active[at]) continue;
      if (grid.active[at]) assert(neighbors.some(next => previous[next]));
      else assert(neighbors.some(next => !previous[next]));
      changes++;
    }
    grid.active.forEach((active, index) => {
      if (index % 11 === 6) assert.equal(active, 0);
      if (grid.from[index] === grid.to[index]) assert.equal(active, grid.from[index]);
    });
    previous.set(grid.active);
  }
  assert.equal(changes, 11);
  assert.deepEqual(grid.active, target.cells.active);
});
