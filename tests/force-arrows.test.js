const test = require("node:test");
const assert = require("node:assert/strict");

const Forces = require("../src/force-arrows.js");

function context() {
  const calls = [];
  return {
    calls,
    beginPath() { calls.push(["beginPath"]); },
    moveTo(x, y) { calls.push(["moveTo", x, y]); },
    lineTo(x, y) { calls.push(["lineTo", x, y]); },
    stroke() { calls.push(["stroke"]); },
    save() { calls.push(["save"]); },
    restore() { calls.push(["restore"]); },
    setLineDash(pattern) { calls.push(["dash", ...pattern]); }
  };
}

test("force arrows use a solid shaft and point in the signed direction", () => {
  const ctx = context();
  Forces.draw(ctx, {
    x: 10, y: 20, fy: -4, reference: 4, maxLength: 40,
    color: "#f80", ink: "#000"
  });
  assert.equal(ctx.calls.some(([name]) => name === "dash"), false);
  const points = ctx.calls.filter(([name]) => name === "lineTo");
  assert.ok(points.some(([, x, y]) => x === 10 && y < 20));
});

test("fixture arrows keep their shafts and heads outside the deformed material", () => {
  const extent = { top: 150, bottom: 370 };
  for (const side of [-1, 1]) {
    for (const fy of [-4, 4]) {
      const ctx = context();
      Forces.drawFixtureLoads(ctx, 800, 540, extent, [{
        x: 120, y: side < 0 ? 160 : 360, side, fy, reference: 4,
        color: "#f80", ink: "#000"
      }]);
      const points = ctx.calls.filter(([name]) => name === "moveTo" || name === "lineTo");
      assert.ok(points.length >= 5);
      assert.equal(Math.sign(points[1][2] - points[0][2]), Math.sign(fy));
      // Include the half-width of the outer 3.4 px contrast stroke.
      assert.ok(points.every(([, , y]) => side < 0 ? y + 1.7 < extent.top : y - 1.7 > extent.bottom));
    }
  }
});

test("a narrow fixture gutter scales comparable loads together", () => {
  const ctx = context();
  Forces.drawFixtureLoads(ctx, 800, 540, { top: 24, bottom: 370 }, [
    { x: 120, y: 24, side: -1, fy: 4, reference: 4, color: "#f80", ink: "#000" },
    { x: 220, y: 370, side: 1, fy: -4, reference: 4, color: "#f80", ink: "#000" }
  ]);
  const shafts = ctx.calls.flatMap((call, index, calls) => {
    const next = calls[index + 1];
    return call[0] === "moveTo" && next?.[0] === "lineTo" && call[1] === next[1]
      ? [Math.abs(next[2] - call[2])] : [];
  });
  assert.deepEqual(shafts, [6, 6, 6, 6]);
});

test("distributed contact arrows retain their sampled nodal forces", () => {
  const loads = Forces.nodeLoads([0, 1, 2, 3], index => 20 * index, () => 80,
    index => [-4, -2, 3, 5][index], { side: -1, reference: 5 });
  assert.deepEqual(loads.map(({ x, y, fy }) => ({ x, y, fy })), [
    { x: 0, y: 80, fy: -4 },
    { x: 20, y: 80, fy: -2 },
    { x: 40, y: 80, fy: 3 },
    { x: 60, y: 80, fy: 5 }
  ]);
});

test("force legends contain force quantities only", () => {
  const legend = Forces.legend({ title: "Stress", keys: [] }, {
    forceApplied: "#f80", forceReaction: "#08f"
  }, "Applied force / support reaction");
  assert.deepEqual(legend.keys, [
    ["force", "#f80", "Applied force / support reaction"]
  ]);
});
