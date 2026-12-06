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

test("cold mold walls and counters freeze before stroke cores and retain fine chill grains", () => {
  const bounds = { left: 0, top: 0, width: 135, height: 95 };
  const grid = materialGrid(
    {
      bounds,
      contains: (x, y) =>
        y >= 0 &&
        y < 95 &&
        ((x >= 0 && x < 58 && !(x > 16 && x < 42 && y > 22 && y < 72)) || (x >= 74 && x < 133))
    },
    112,
    112
  );
  const state = solve(grid, 752);
  const accepted = state.sites.filter((site) => site.birth !== undefined).sort((a, b) => a.birth - b.birth);
  const core = accepted.filter((site) => site.family === "core");
  const columns = accepted.filter((site) => site.family === "columnar");
  const rim = accepted.filter((site) => site.family === "rim");

  assert.ok(core.length > 2 && columns.length > 12 && rim.length > columns.length);
  const firstBirth = cohort => Math.min(...cohort.map(site => site.birth));
  assert.ok(firstBirth(rim) < firstBirth(columns) && firstBirth(columns) < firstBirth(core));
  assert.ok(core.every(site => state.depth[site.site] >= 0.65));
  assert.ok(rim.every(site => state.depth[site.site] < 0.17));
  const nearest = (x, y) => grid.cells.reduce((best, cell, i) =>
    Math.hypot(cell.x - x, cell.y - y) < Math.hypot(grid.cells[best].x - x, grid.cells[best].y - y) ? i : best, 0);
  for (const x of [0, 16]) {
    const wall = nearest(x, 48), interior = nearest(8, 48);
    assert.ok(state.liquidus[wall] < state.liquidus[interior]);
    assert.ok(state.time[wall] + 3 < state.time[interior]);
  }
  assert.ok(state.depth[nearest(104, 48)] > state.depth[nearest(80, 48)]);
  for (const [i, site] of state.sites.entries()) {
    const thresholdTime = state.liquidus[site.site] + site.undercooling / 3;
    if (site.birth === undefined) {
      assert.ok(state.time[site.site] <= thresholdTime);
      assert.equal(site.area, 0);
    } else {
      assert.equal(site.birth, thresholdTime);
      assert.equal(state.time[site.site], thresholdTime);
      assert.equal(state.labels[site.site], i);
      assert.equal(state.parent[site.site], -1);
    }
  }
  const medianArea = (cohort) => {
    const areas = cohort.map((site) => site.area).sort((a, b) => a - b);
    return areas[Math.floor(areas.length / 2)];
  };
  assert.ok(medianArea(core) > medianArea(rim));
  assert.ok(medianArea(columns) > medianArea(rim));
  assert.equal(
    accepted.reduce((sum, site) => sum + site.area, 0),
    grid.cells.length
  );
});

test("a closed cold numeral wall chills the outer melt and its counter independently", () => {
  const bounds = { left: 0, top: 0, width: 95, height: 64 };
  const insideOuter = (x, y) => x >= 28 && x < 67 && y >= 16 && y < 49;
  const insideInner = (x, y) => x >= 34 && x < 61 && y >= 22 && y < 43;
  const closedWall = (x, y) => insideOuter(x, y) && !insideInner(x, y);
  const openWall = (x, y) => closedWall(x, y) && !(x >= 45 && x < 50 && y < 25);
  const bath = (wall) =>
    materialGrid(
      {
        bounds,
        contains: (x, y) => x >= 0 && x < 95 && y >= 0 && y < 64 && !wall(x, y)
      },
      43,
      43
    );
  const grid = bath(closedWall);
  const model = solve(grid, 872, closedWall);
  const insideGrains = new Set(),
    outsideGrains = new Set();
  let counterFinished = 0,
    outsideFinished = 0;
  assert.equal(model.counterChambers, 1);
  for (const [i, { x, y }] of grid.cells.entries()) {
    assert.ok(!closedWall(x, y));
    assert.equal(Boolean(model.counters[i]), insideInner(x, y));
    assert.ok(model.time[i] >= model.liquidus[i] && model.time[i] < 60);
    if (model.counters[i]) {
      insideGrains.add(model.labels[i]);
      counterFinished = Math.max(counterFinished, model.time[i]);
    } else {
      outsideGrains.add(model.labels[i]);
      outsideFinished = Math.max(outsideFinished, model.time[i]);
    }
  }
  assert.ok(insideGrains.size > 1);
  assert.ok([...insideGrains].every((grain) => !outsideGrains.has(grain)));
  assert.ok(counterFinished < outsideFinished);
  assert.equal(solve(bath(openWall), 872, openWall).counterChambers, 0);
});
