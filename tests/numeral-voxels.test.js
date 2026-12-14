const test = require("node:test");
const assert = require("node:assert/strict");
require("../src/numeral-curves.js");
require("../src/numeral-geometry.js");
const { atlas } = require("../src/numeral-voxels.js");
const { contours, proximity, gridContours, fitLattice, conformingMesh } = globalThis.NumeralGeometry;

function continuousContains(x, y, loops) {
  let inside = false;
  for (const points of loops) {
    for (let i = 0; i < points.length; i++) {
      const a = points[i], b = points[(i + 1) % points.length];
      if ((a.y > y) !== (b.y > y) && x < a.x + (y - a.y) / (b.y - a.y) * (b.x - a.x)) inside = !inside;
    }
  }
  return inside;
}

test("all ten voxel stencils follow the bundled contours at both sampling tiers", () => {
  const cache = atlas(contours);
  for (const size of [110, 320]) {
    for (const char of "0123456789") {
      const slots = [{ char, left: 23.25, index: 0 }];
      const baseline = size + 11.62;
      const stamp = cache.layout(slots, size, baseline);
      const vector = contours(slots, size, baseline);
      const w = size + 45, h = size + 40, columns = 137, rows = 121;
      const { active } = stamp.grid(w, h, columns, rows);
      let ink = 0, disagreements = 0;
      active.forEach((occupied, i) => {
        const x = (i % columns + 0.5) * (w / columns);
        const y = (Math.floor(i / columns) + 0.5) * (h / rows);
        assert.equal(Boolean(occupied), stamp.contains(x, y));
        ink += occupied;
        if (Boolean(occupied) !== continuousContains(x, y, vector)) {
          disagreements++;
          assert(proximity(x, y, vector).distance < 0.6, char);
        }
      });
      assert(ink > 1200 && ink < active.length / 2, char);
      assert(disagreements < 80, char);
    }
  }
});

test("four-place swaps retain reusable stencil instances, but never share mutable solver cells", () => {
  const cache = atlas(contours);
  function slots(clock) {
    return [...clock].map((char, i) => ({ char, index: i === 2 ? null : i - (i > 2 ? 1 : 0), left: 11 + 77 * i }));
  }
  const from = cache.layout(slots("09 59"), 80, 115);
  const to = cache.layout(slots("10 00"), 80, 115);
  assert.deepEqual(to.digits.map(digit => digit.char), ["1", "0", "0", "0"]);
  for (const digit of to.digits.slice(1)) assert.equal(digit.stencil, from.digits[0].stencil);
  assert.equal(to.contains(190, 75), false);
  const held = cache.layout(slots("10 01"), 80, 115);
  for (let i = 0; i < 3; i++) assert.equal(to.digits[i].stencil, held.digits[i].stencil);
  const a = to.grid(412, 155, 144, 64);
  const b = to.grid(412, 155, 144, 64);
  assert.deepEqual(a.active, b.active);
  a.active.fill(0);
  assert(b.active.some(Boolean));
});

test("zero preserves its vertical mirror and connected upper opening at either atlas tier", () => {
  const cache = atlas(contours);
  for (const size of [120, 360]) {
    const left = 17.375;
    const baseline = size + 9.125;
    const slots = [{ char: "0", left, index: 0 }];
    const [loop] = contours(slots, size, baseline);
    const edges = loop.map(point => point.x);
    const axis = (Math.min(...edges) + Math.max(...edges)) / 2;
    for (const { x, y } of loop) {
      assert(proximity(2 * axis - x, y, [loop]).distance < 1e-9);
    }
    const stamp = cache.layout(slots, size, baseline);
    const pitch = size / stamp.resolution;
    const { top, bottom } = stamp.digits[0].stencil;
    for (let y = top; y < bottom; y++) {
      for (let x = 0; x < stamp.resolution / 2; x++) {
        const dx = (x + 0.5) * pitch;
        const py = baseline + (y + 0.5) * pitch;
        assert.equal(stamp.contains(axis - dx, py), stamp.contains(axis + dx, py));
      }
    }
    assert(!stamp.contains(axis, baseline - size * 0.9), "the top opens through the stroke");
    assert(!stamp.contains(axis, baseline - size * 0.43), "the inner pocket stays clear");
    assert(stamp.contains(axis, baseline - size * 0.1), "the lower stroke connects the sides");
  }
});

test("cut-cell contours keep the rounded outline while terminating at native grid lines", () => {
  const original = contours([{ char: "3", left: 21.25, index: 0 }], 310, 336.5);
  const cellWidth = 17;
  const cellHeight = 13;
  const fitted = gridContours(original, cellWidth, cellHeight);
  assert(fitted.flat().length > original.flat().length);
  for (const loop of fitted) {
    for (let index = 0; index < loop.length; index++) {
      const a = loop[index];
      const b = loop[(index + 1) % loop.length];
      assert(proximity(a.x, a.y, original).distance < 1e-7);
      for (const [from, to, spacing] of [[a.x, b.x, cellWidth], [a.y, b.y, cellHeight]]) {
        const low = Math.min(from, to);
        const high = Math.max(from, to);
        const first = Math.floor(low / spacing) + 1;
        const last = Math.ceil(high / spacing) - 1;
        assert(first > last, `boundary segment crosses a ${spacing}px grid line`);
      }
    }
  }
});

test("structural skin nodes fit the authored contour without inverting adjacent elements", () => {
  const outline = contours([{ char: "2", left: 20, index: 0 }], 280, 310);
  const step = 12;
  const points = [];
  for (let gy = 0; gy < 29; gy++) for (let gx = 0; gx < 28; gx++) {
    const x = gx * step + step / 2;
    const y = gy * step + step / 2;
    if (continuousContains(x, y, outline)) points.push({ x, y, gx, gy });
  }
  const restX = Float64Array.from(points, point => point.x);
  const restY = Float64Array.from(points, point => point.y);
  const result = fitLattice(points, restX, restY, { contours: outline }, step);
  assert(result.fitted > 20);
  assert(result.minimumAreaRatio >= 0.34);
  assert(result.gapAfter < result.gapBefore * 0.55);
});

test("exterior triangular display meshes conform to the authored numeral boundary", () => {
  const outline = contours([{ char: "8", left: 105, index: 0 }], 280, 315);
  const mesh = conformingMesh(outline, 500, 360, 14, true);
  assert(mesh.nodes.length > 1200);
  assert(mesh.triangles.length > 2000);
  assert(mesh.contourNodeCount > 80);
  assert(mesh.boundaryEdges.length > 100);
  for (const node of mesh.nodes.filter(point => point.boundary === "contour")) {
    assert(proximity(node.x, node.y, outline).distance < 1e-7);
  }
  for (const triangle of mesh.triangles) {
    const [a, b, c] = triangle.map(index => mesh.nodes[index]);
    const area = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
    assert(area > 1e-8, "mesh triangle must retain positive area");
    const centroid = { x: (a.x + b.x + c.x) / 3, y: (a.y + b.y + c.y) / 3 };
    assert(!continuousContains(centroid.x, centroid.y, outline), "exterior mesh entered the numeral");
  }
  const obliqueEdges = mesh.edges.filter(([aIndex, bIndex]) => {
    const a = mesh.nodes[aIndex], b = mesh.nodes[bIndex];
    return Math.abs(a.x - b.x) > 1 && Math.abs(a.y - b.y) > 1;
  });
  assert(obliqueEdges.length > mesh.edges.length * 0.45, "mesh must read as triangular rather than Cartesian");
});

test("one has a visible right foot without changing its tabular advance", () => {
  const [one] = contours([{ char: "1", left: 0, index: 0 }], 925, 925);
  assert(Math.max(...one.map(point => point.x)) >= 668);
  assert(Math.min(...one.map(point => point.x)) >= 180);
});
