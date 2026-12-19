const test = require("node:test");
const assert = require("node:assert/strict");
require("../src/numeral-curves.js");
require("../src/numeral-geometry.js");
const { atlas } = require("../src/numeral-voxels.js");
const { contours, proximity, prepareContains, conformingGrid, fitLattice, sharedFaceFractions,
  extendFieldToWall } = globalThis.NumeralGeometry;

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

test("prepared contact queries preserve exact contour crossings at band edges and counters", () => {
  const slots = [..."0123456789"].map((char, index) => ({ char, index, left: index * 70 }));
  const loops = contours(slots, 100, 56);
  const occupied = prepareContains(loops);
  const rows = [...Array.from({ length: 14 }, (_, index) => (index - 7) * 8), ...loops.flat().map(point => point.y)];
  for (const y of rows) {
    for (let x = -10; x < 720; x += 4.25) {
      assert.equal(occupied(x, y), continuousContains(x, y, loops), `query at ${x}, ${y}`);
    }
  }
});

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

test("cut cells exchange heat only across the shared material face", () => {
  const outline = [[{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 4, y: 4 }, { x: 0, y: 1 }]];
  const { east, south } = sharedFaceFractions(conformingGrid(outline, 4, 4, 2, 2));
  assert.equal(east[0], 1);
  assert.equal(east[2], 0.25);
  assert.ok(Math.abs(south[0] - 1 / 3) < 1e-7);
  assert.equal(south[1], 1);
  assert.equal(east[1], 0);
  assert.equal(south[3], 0);
});

test("a wall interpolation sample uses the neighboring field without changing solver cells", () => {
  const active = Uint8Array.of(1, 0, 1);
  const image = { data: Uint8ClampedArray.of(80, 120, 160, 255, 0, 0, 0, 0, 255, 0, 0, 0) };
  extendFieldToWall({ active, columns: 3, rows: 1 }, image);
  assert.deepEqual([...image.data], [80, 120, 160, 255, 80, 120, 160, 128, 255, 0, 0, 0]);
});

test("one conforming control-volume mesh owns both field values and the exact numeral boundary", () => {
  const outline = contours([{ char: "3", left: 35.5, index: 0 }], 250, 285.25);
  const interior = conformingGrid(outline, 340, 310, 68, 62);
  const exterior = conformingGrid(outline, 340, 310, 68, 62, true);
  let cutCells = 0;
  for (let cell = 0; cell < interior.active.length; cell++) {
    assert(Math.abs(interior.area[cell] + exterior.area[cell] - 1) < 2e-4, `cell ${cell} must partition once`);
    if (!interior.boundary[cell]) continue;
    cutCells++;
    assert(interior.elements[cell]?.length, "cut solver cells own their rendered elements");
    for (const triangle of interior.elements[cell]) {
      const center = triangle.reduce((sum, point) => ({ x: sum.x + point.x / 3, y: sum.y + point.y / 3 }), { x: 0, y: 0 });
      assert(continuousContains(center.x, center.y, outline), "interior element crossed the outline");
    }
  }
  assert(cutCells > 100);
  assert.deepEqual(interior.contours, outline);
  assert.deepEqual(exterior.contours, outline);
});

test("every canonical digit keeps rounded curves and complementary boundary elements", () => {
  for (const char of "0123456789") {
    const outline = contours([{ char, left: 23.25, index: 0 }], 240, 270.5);
    let gradualTurns = 0;
    for (const loop of outline) for (let index = 0; index < loop.length; index++) {
      const a = loop[(index + loop.length - 1) % loop.length];
      const b = loop[index];
      const c = loop[(index + 1) % loop.length];
      const ux = b.x - a.x, uy = b.y - a.y;
      const vx = c.x - b.x, vy = c.y - b.y;
      const turn = Math.abs(Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy));
      if (turn > 1e-3 && turn < 0.35) gradualTurns++;
    }
    assert(gradualTurns > 25, `${char} lost its rounded contour sampling`);

    const interior = conformingGrid(outline, 300, 300, 60, 60);
    const exterior = conformingGrid(outline, 300, 300, 60, 60, true);
    const cutCells = interior.boundary.reduce((sum, value) => sum + value, 0);
    assert(cutCells > 30, `${char} has no fitted boundary cells`);
    for (let cell = 0; cell < interior.active.length; cell++) {
      assert(Math.abs(interior.area[cell] + exterior.area[cell] - 1) < 2e-4, `${char}:${cell}`);
      if (interior.boundary[cell]) assert(interior.elements[cell]?.length, `${char}:${cell} lacks material elements`);
      if (exterior.boundary[cell]) assert(exterior.elements[cell]?.length, `${char}:${cell} lacks exterior elements`);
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

test("one has a balanced right foot without changing its tabular advance", () => {
  const [one] = contours([{ char: "1", left: 0, index: 0 }], 925, 925);
  const left = Math.min(...one.map(point => point.x));
  const right = Math.max(...one.map(point => point.x));
  assert(right >= 815 && right <= 825);
  assert(left >= 180);
  assert(Math.abs((519 - left) - (right - 519)) <= 40);
});

test("boundary elements cover every cell once, including concave digit tips", () => {
  for (const char of "0123456789") for (const [columns, rows] of [[60, 60], [37, 43]]) {
    const outline = contours([{ char, left: 23.25 }], 240, 270.5);
    const domains = [false, true].map(exterior => conformingGrid(outline, 300, 300, columns, rows, exterior));
    const cellArea = domains[0].cellWidth * domains[0].cellHeight;
    for (let cell = 0; cell < columns * rows; cell++) {
      // Measure actual geometry, not the normalized area metadata that can hide gaps.
      const covered = domains.reduce((sum, mesh) => sum + (mesh.full[cell] ? cellArea
        : (mesh.elements[cell] || []).reduce((area, [a, b, c]) => area
          + Math.abs((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)) / 2, 0)), 0);
      assert(Math.abs(covered / cellArea - 1) < 2e-5, `${char}:${columns}:${rows}:${cell}: ${covered / cellArea}`);
    }
  }
});

test("manifold union owns intersecting cells once and preserves the numeral mesh", () => {
  const outline = contours([{ char: "8", left: 23.25 }], 240, 270.5);
  const mesh = conformingGrid(outline, 300, 300, 60, 60);
  const original = { active: mesh.active.slice(), full: mesh.full.slice(), area: mesh.area.slice() };
  const region = Uint8Array.from(mesh.active, (_, cell) => Number(cell % 60 >= 19 && cell % 60 <= 25));
  const union = globalThis.NumeralGeometry.withGridRegion(mesh, region);
  assert.deepEqual(mesh.active, original.active);
  assert.deepEqual(mesh.full, original.full);
  assert.deepEqual(mesh.area, original.area);
  for (let cell = 0; cell < region.length; cell++) {
    assert.equal(union.active[cell], Number(Boolean(region[cell] || mesh.active[cell])));
    if (region[cell]) {
      assert.equal(union.area[cell], 1);
      assert.equal(union.full[cell], 1);
      assert.equal(union.boundary[cell], 0);
      assert.equal(union.elements[cell], undefined);
    } else assert.equal(union.elements[cell], mesh.elements[cell]);
  }
});
