const test = require("node:test");
const assert = require("node:assert/strict");
require("../src/numeral-curves.js");
const snake = require("../src/numeral-snake.js");
require("../src/core.js");
const transitions = require("../src/transitions.js");

function cross(a, b, c) {
  return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
}

function intersects(a, b, c, d) {
  return cross(a, b, c) * cross(a, b, d) < -1e-4
    && cross(c, d, a) * cross(c, d, b) < -1e-4;
}

function bodyAt(plan, progress) {
  const length = Math.round(plan.sourceLength + (plan.targetLength - plan.sourceLength) * progress);
  const start = Math.round((plan.route.length - length) * progress);
  return plan.route.slice(start, start + length);
}

test("canonical four is one uncrossed centerline and eight stitches through its shared waist", () => {
  assert.equal(globalThis.ChronoNumeralCurves.centerlines[4].length, 1);
  assert.ok(snake.mainPath("4").length > 150);
  assert.equal(globalThis.ChronoNumeralCurves.centerlines[8].length, 2);
  assert.ok(snake.mainPath("8").length > 280);
});

test("every adjacent snake trajectory remains a full, non-self-intersecting body", () => {
  for (let digit = 0; digit < 10; digit++) {
    const plan = snake.prototypePlan(String(digit), String((digit + 1) % 10));
    for (let frame = 0; frame <= 100; frame++) {
      const body = bodyAt(plan, frame / 100);
      assert.ok(body.length >= Math.min(plan.sourceLength, plan.targetLength));
      for (let a = 0; a < body.length - 1; a += 2) {
        for (let b = a + 8; b < body.length - 1; b += 2) {
          assert.equal(intersects(body[a], body[a + 1], body[b], body[b + 1]), false,
            `${digit}→${(digit + 1) % 10} crossed at frame ${frame}`);
        }
      }
    }
  }
});

test("the one foot joins locally while the main snake remains continuous", () => {
  const slot = char => ({ char, left: -35, right: 790, index: 0 });
  const source = { fontSize: 925, baseline: 920, slots: [slot("1")] };
  const target = { fontSize: 925, baseline: 920, slots: [slot("2")] };
  const forward = snake.planDigits(source, target)[0];
  assert.equal(snake.poseAt(forward, 0).branch.length, snake.branchPath("1").length);
  assert.equal(snake.poseAt(forward, 0.5).branch, null);
  assert.equal(snake.poseAt(forward, 1).branch, null);

  const reverse = snake.planDigits(target, source)[0];
  assert.equal(snake.poseAt(reverse, 0).branch, null);
  assert.equal(snake.poseAt(reverse, 0.5).branch, null);
  assert.equal(snake.poseAt(reverse, 1).branch.length, snake.branchPath("1").length);
});

test("fractional arc-length playback advances the snake head without sample-step jumps", () => {
  const slot = char => ({ char, left: 100, right: 925, index: 0 });
  const source = { fontSize: 360, baseline: 620, slots: [slot("3")] };
  const target = { fontSize: 360, baseline: 620, slots: [slot("4")] };
  const plan = snake.planDigits(source, target)[0];
  let previous = snake.poseAt(plan, 0.2).head;
  for (let frame = 1; frame <= 120; frame++) {
    const head = snake.poseAt(plan, 0.2 + frame / 120 * 0.6).head;
    assert.ok(Math.hypot(head.x - previous.x, head.y - previous.y) < 14);
    previous = head;
  }
});

test("digit timing fully withdraws, moves, settles, and reveals in sequence", () => {
  const state = { digits: true };
  assert.ok(transitions.withdrawalEnd(state) >= 600);
  assert.ok(transitions.digitMorphMs - transitions.withdrawalEnd(state) >= 4000);
  assert.ok(transitions.digitDurationMs - transitions.digitMorphMs >= 1400);
});

test("the moving digit and its arrival keep an opaque rim at the outgoing weight and tone", () => {
  const shape = (char, edgeWidth) => ({
    text: char, edgeWidth, fontSize: 360, baseline: 620,
    slots: [{ char, left: 100, right: 925, index: 0 }],
    loops: [{ slot: 0, x: 125, y: 225, area: 2500, hole: false,
      points: [[100, 200], [150, 200], [150, 250], [100, 250]].map(([x, y]) => ({ x, y, dx: 0, dy: 0 })) }]
  });
  const source = shape("7", 1.25);
  const target = shape("8", 2.5);
  const colors = { ink: "#001122", outline: "#abcdef" };
  const stroke = "rgb(52,68,84)";
  const background = "rgb(0,17,34)";
  let seen;
  const ctx = {
    save() {}, restore() {}, beginPath() {}, closePath() {}, moveTo() {}, lineTo() {}, fillRect() {},
    stroke() { seen.push([this.strokeStyle, this.lineWidth, this.globalAlpha]); }
  };
  for (const digits of [true, false]) {
    const state = transitions.plan({
      digits, source, target, startMs: 0, boundaryMs: 4700,
      sourceColors: new Map([[0, [52, 68, 84]]]), targetColors: new Map([[0, [250, 250, 250]]])
    }, () => shape("8", source.edgeWidth));
    const start = digits ? transitions.withdrawalEnd(state) : state.cross.numeralStart;
    const end = digits ? transitions.digitMorphMs : state.cross.numeralEnd;
    for (const time of [start + 10, (start + end) / 2, end - 10]) {
      seen = [];
      transitions.paint(ctx, state, time, 1100, 720, colors);
      assert.deepEqual(seen.map(([tone, , alpha]) => [tone, alpha]), [[stroke, 1], [background, 1]]);
      assert.equal(seen[0][1] - seen[1][1], 2 * source.edgeWidth);
      assert.equal((seen[0][1] + seen[1][1]) / 2, ChronoNumeralCurves.strokeWidth * source.fontSize / ChronoNumeralCurves.unitsPerEm);
    }
    const arrivals = digits ? [end, end + 500] : [end, state.cross.conversionStart + 100, state.revealMs + 100];
    for (const time of arrivals) {
      seen = [];
      transitions.paint(ctx, state, time, 1100, 720, colors);
      assert.deepEqual(seen, [[stroke, source.edgeWidth, 1]]);
    }
  }
});
