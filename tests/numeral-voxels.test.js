const test = require("node:test");
const assert = require("node:assert/strict");
require("../src/numeral-curves.js");
require("../src/numeral-geometry.js");
const { atlas } = require("../src/numeral-voxels.js");
const { contours, proximity } = globalThis.NumeralGeometry;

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
