const test = require("node:test");
const assert = require("node:assert/strict");
require("../src/core");
const { materialGrid } = require("../src/glyph-materials");
const { solve, arrivalTime } = require("../src/solidification");

test("the capture time integrates mobility only below the liquidus", () => {
  assert.equal(arrivalTime(2, 6, 4, 2), 8);
  assert.equal(arrivalTime(9, 6, 7, 2), 10);
});

test("the directional front fills separate numeral material without crossing gaps or counters", () => {
  const bounds = { left: 0, top: 0, width: 58, height: 40 };
  const grid = materialGrid(
    {
      bounds,
      contains: (x, y) =>
        y >= 0 &&
        y < 40 &&
        ((x >= 0 && x < 25 && !(x > 6 && x < 19 && y > 8 && y < 32)) || (x >= 33 && x < 58))
    },
    40,
    40
  );
  const state = solve(grid, 752);
  const { time, labels, liquidus, parent, edges } = state;
  const leftGrains = new Set(),
    rightGrains = new Set();
  for (const [i, cell] of grid.cells.entries()) {
    assert.ok(labels[i] >= 0 && time[i] >= liquidus[i] && time[i] < 60);
    const grains = cell.x < 25 ? leftGrains : rightGrains;
    grains.add(labels[i]);
    if (parent[i] < 0) continue;
    const from = parent[i] * 8;
    assert.ok(grid.neighbors.subarray(from, from + 8).includes(i));
    assert.equal(labels[parent[i]], labels[i]);
    assert.ok(time[parent[i]] < time[i]);
  }
  assert.ok(leftGrains.size >= 2 && rightGrains.size >= 2);
  assert.ok([...leftGrains].every((grain) => !rightGrains.has(grain)));
  assert.ok(edges.some((edge) => edge.grainBoundary));
  assert.ok(
    !grid.cells.some(
      (cell) => (cell.x >= 25 && cell.x < 33) || (cell.x > 6 && cell.x < 19 && cell.y > 8 && cell.y < 32)
    )
  );
  assert.deepEqual(solve(grid, 752).labels, labels);
});
