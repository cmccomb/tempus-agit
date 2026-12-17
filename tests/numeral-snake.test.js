const test = require("node:test");
const assert = require("node:assert/strict");
require("../src/numeral-curves.js");
require("../src/numeral-geometry.js");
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
    const { route, sourceLength, targetLength } = plan;
    for (let index = sourceLength - 1; index <= route.length - targetLength; index++) {
      const a = route[index - 1], b = route[index], c = route[index + 1];
      const dot = (b.x - a.x) * (c.x - b.x) + (b.y - a.y) * (c.y - b.y);
      assert.ok(Math.abs(Math.atan2(cross(a, b, c), dot)) < 0.20,
        `${digit}→${(digit + 1) % 10} turned sharply off the authored stroke`);
    }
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

test("18:39 to 18:40 reaches the four's exact steady slot before the terminal handoff", () => {
  const size = 360;
  const baseline = 620;
  const advance = 825 * size / ChronoNumeralCurves.unitsPerEm;
  const gap = 180 * size / ChronoNumeralCurves.unitsPerEm;
  const slots = text => {
    let left = 100;
    let index = 0;
    return Array.from(text, char => {
      const width = char === " " ? gap : advance;
      const slot = { char, left, right: left + width, index: char === " " ? null : index++ };
      left += width;
      return slot;
    });
  };
  const source = { text: "18 39", fontSize: size, baseline, slots: slots("18 39") };
  const target = { text: "18 40", fontSize: size, baseline, slots: slots("18 40") };
  const plan = snake.planDigits(source, target).find(item => item.fromChar === "3" && item.toChar === "4");
  assert.ok(plan);
  const pose = snake.poseAt(plan, 1 - 1e-9);
  const contour = NumeralGeometry.contours([plan.targetSlot], size, baseline).flat();
  const centerX = points => {
    const xs = points.map(point => point.x);
    return (Math.min(...xs) + Math.max(...xs)) / 2;
  };

  assert.ok(Math.abs(centerX(pose.body) - centerX(contour)) < 0.01,
    `terminal four was offset by ${centerX(pose.body) - centerX(contour)} px`);
});

test("every snake endpoint uses its authored numeral's horizontal registration", () => {
  const size = ChronoNumeralCurves.unitsPerEm;
  const baseline = 920;
  const bounds = points => {
    const xs = points.map(point => point.x);
    return { left: Math.min(...xs), right: Math.max(...xs) };
  };
  for (let digit = 0; digit < 10; digit++) {
    const from = String((digit + 9) % 10);
    const to = String(digit);
    const slot = char => ({ char, left: 100, right: 925, index: 0 });
    const source = { fontSize: size, baseline, slots: [slot(from)] };
    const target = { fontSize: size, baseline, slots: [slot(to)] };
    const pose = snake.poseAt(snake.planDigits(source, target)[0], 1 - 1e-9);
    const poseBounds = bounds([...pose.body, ...(pose.branch || [])]);
    const contourBounds = bounds(NumeralGeometry.contours(target.slots, size, baseline).flat());
    assert.ok(Math.abs((poseBounds.left + poseBounds.right)
      - (contourBounds.left + contourBounds.right)) < 0.11, `digit ${to} endpoint drifted`);
  }
});

test("digit timing fully withdraws, moves, settles, and reveals in sequence", () => {
  const state = { digits: true };
  assert.ok(transitions.freezeMs >= 500);
  assert.ok(transitions.startupDurationMs - transitions.freezeMs >= 1200);
  assert.ok(transitions.withdrawalEnd(state) - transitions.freezeMs >= 600);
  assert.ok(transitions.digitMorphMs - transitions.withdrawalEnd(state) >= 4000);
  assert.ok(transitions.digitDurationMs - transitions.digitMorphMs >= 1400);
});

test("the digit rim uses one weight and palette color across both transition types", () => {
  const shape = (char, edgeWidth) => ({
    text: char, edgeWidth, fontSize: 360, baseline: 620,
    slots: [{ char, left: 100, right: 925, index: 0 }],
    loops: [{ slot: 0, x: 125, y: 225, area: 2500, hole: false,
      points: [[100, 200], [150, 200], [150, 250], [100, 250]].map(([x, y]) => ({ x, y, dx: 0, dy: 0 })) }]
  });
  const source = shape("7", 1.25);
  const target = shape("8", 2.5);
  const colors = { ink: "#001122", outline: "#abcdef" };
  const stroke = "rgb(171,205,239)";
  const background = "rgb(0,17,34)";
  const width = 1.4;
  let seen;
  const ctx = {
    save() {}, restore() {}, beginPath() {}, closePath() {}, moveTo() {}, lineTo() {}, fillRect() {},
    stroke() { seen.push([this.strokeStyle, this.lineWidth, this.globalAlpha]); }
  };
  for (const digits of [true, false]) {
    const state = transitions.plan({
      digits, source, target, startMs: 0, boundaryMs: transitions.revealMs,
      sourceColors: new Map([[0, [52, 68, 84]]]), targetColors: new Map([[0, [250, 250, 250]]])
    }, () => shape("8", source.edgeWidth));
    const start = digits ? transitions.withdrawalEnd(state) : state.cross.numeralStart;
    const end = digits ? transitions.digitMorphMs : state.cross.numeralEnd;
    const samples = [];
    const poseAt = ChronoNumeralSnake.poseAt;
    ChronoNumeralSnake.poseAt = (plan, progress) => {
      samples.push(progress);
      return poseAt(plan, progress);
    };
    try {
      for (const fraction of [0.1, 0.2, 0.4, 0.5, 0.8, 0.9]) {
        seen = [];
        transitions.paint(ctx, state, start + fraction * (end - start), 1100, 720, colors);
        assert.deepEqual(seen.map(([tone, , alpha]) => [tone, alpha]), [[stroke, 1], [background, 1]]);
        assert.ok(Math.abs(seen[0][1] - seen[1][1] - 2 * width) < 1e-10);
        assert.equal((seen[0][1] + seen[1][1]) / 2,
          ChronoNumeralCurves.strokeWidth * source.fontSize / ChronoNumeralCurves.unitsPerEm);
      }
    } finally {
      ChronoNumeralSnake.poseAt = poseAt;
    }
    const [early, next, beforeMiddle, middle, beforeLate, late] = samples;
    assert(next - early < middle - beforeMiddle);
    assert(late - beforeLate < middle - beforeMiddle);
    const arrivals = digits ? [end, end + 500] : [end, state.cross.conversionStart + 100, state.revealMs + 100];
    for (const time of arrivals) {
      seen = [];
      transitions.paint(ctx, state, time, 1100, 720, colors);
      assert.deepEqual(seen, [[background, 3.4, 1], [stroke, width, 1]]);
    }
  }
});
