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

test("prescribed displacement uses a dashed shaft and an open solid head", () => {
  const ctx = context();
  Forces.drawDisplacement(ctx, {
    x: 10, y: 20, fy: 4, reference: 4, maxLength: 40,
    color: "#f80", ink: "#000"
  });
  assert.ok(ctx.calls.some(call => call[0] === "dash" && call.length === 3));
  assert.ok(ctx.calls.some(call => call[0] === "dash" && call.length === 1));
  const points = ctx.calls.filter(([name]) => name === "lineTo");
  assert.ok(points.some(([, x, y]) => x === 10 && y > 20));
});

test("force legends distinguish reaction and prescribed motion", () => {
  const legend = Forces.legend({ title: "Stress", keys: [] }, {
    forceApplied: "#f80", forceReaction: "#08f"
  }, null, "Support reaction", "Prescribed compression");
  assert.deepEqual(legend.keys, [
    ["displacement", "#f80", "Prescribed compression"],
    ["force", "#08f", "Support reaction"]
  ]);
});
