(function (root, factory) {
  if (typeof module === "object" && module.exports) require("./numeral-curves.js");
  const api = factory(root.ChronoNumeralCurves);
  if (typeof module === "object" && module.exports) module.exports = api;
  root.ChronoNumeralSnake = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (Curves) {
  "use strict";

  const { centerlines, digits, strokeWidth, unitsPerEm } = Curves;
  const FONT_ASCENT = 920;
  const SPACING = 7;
  const prototypeCache = new Map();
  const pathCache = new Map();
  const registrationCache = new Map();
  const mix = (a, b, t) => a + (b - a) * t;
  const clamp = value => Math.max(0, Math.min(1, value));
  const smooth = value => { const x = clamp(value); return x * x * (3 - 2 * x); };
  const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

  function resample(points, spacing = SPACING) {
    const lengths = [0];
    for (let index = 1; index < points.length; index++) {
      lengths.push(lengths.at(-1) + distance(points[index - 1], points[index]));
    }
    const total = lengths.at(-1);
    const count = Math.max(2, Math.round(total / spacing) + 1);
    let segment = 1;
    return Array.from({ length: count }, (_, index) => {
      const at = total * index / (count - 1);
      while (segment < lengths.length - 1 && lengths[segment] < at) segment++;
      const previous = segment - 1;
      const local = (at - lengths[previous]) / (lengths[segment] - lengths[previous] || 1);
      return {
        x: mix(points[previous].x, points[segment].x, local),
        y: mix(points[previous].y, points[segment].y, local)
      };
    });
  }

  function sample(commands) {
    const points = [];
    let current = null, first = null;
    const add = point => { points.push(point); current = point; if (!first) first = point; };
    for (const command of commands) {
      const [kind, ...values] = command;
      if (kind === "M") { add({ x: values[0], y: values[1] }); continue; }
      if (kind === "Z") { if (first) add({ ...first }); continue; }
      const end = kind === "L" ? { x: values[0], y: values[1] }
        : kind === "Q" ? { x: values[2], y: values[3] }
          : { x: values[4], y: values[5] };
      const estimate = kind === "L" ? distance(current, end)
        : kind === "Q" ? distance(current, { x: values[0], y: values[1] })
          + distance({ x: values[0], y: values[1] }, end)
          : distance(current, { x: values[0], y: values[1] })
            + distance({ x: values[0], y: values[1] }, { x: values[2], y: values[3] })
            + distance({ x: values[2], y: values[3] }, end);
      const steps = Math.max(2, Math.ceil(estimate / 5));
      const start = current;
      for (let step = 1; step <= steps; step++) {
        const t = step / steps, u = 1 - t;
        if (kind === "L") add({ x: mix(start.x, end.x, t), y: mix(start.y, end.y, t) });
        else if (kind === "Q") {
          const control = { x: values[0], y: values[1] };
          add({
            x: u * u * start.x + 2 * u * t * control.x + t * t * end.x,
            y: u * u * start.y + 2 * u * t * control.y + t * t * end.y
          });
        } else {
          const a = { x: values[0], y: values[1] }, b = { x: values[2], y: values[3] };
          add({
            x: u ** 3 * start.x + 3 * u * u * t * a.x + 3 * u * t * t * b.x + t ** 3 * end.x,
            y: u ** 3 * start.y + 3 * u * u * t * a.y + 3 * u * t * t * b.y + t ** 3 * end.y
          });
        }
      }
    }
    return resample(points);
  }

  function pathsFor(char) {
    if (!pathCache.has(char)) pathCache.set(char, centerlines[char].map(sample));
    return pathCache.get(char);
  }

  function horizontalRegistration(char) {
    if (registrationCache.has(char)) return registrationCache.get(char);
    const centerline = pathsFor(char).flat();
    const outline = digits[char].flatMap(sample);
    const extent = points => points.reduce((bounds, point) => ({
      left: Math.min(bounds.left, point.x),
      right: Math.max(bounds.right, point.x)
    }), { left: Infinity, right: -Infinity });
    const pathBounds = extent(centerline);
    const outlineBounds = extent(outline);
    // The centerlines and authored outlines have digit-specific side bearings.
    // Register their horizontal centers so the final moving stroke already
    // occupies the exact steady slot before the outline representation takes over.
    const registration = (outlineBounds.left + outlineBounds.right
      - pathBounds.left - pathBounds.right) / 2;
    registrationCache.set(char, registration);
    return registration;
  }

  function stitch(a, b) {
    const options = [a, a.slice().reverse()].flatMap(first =>
      [b, b.slice().reverse()].map(second => ({ first, second, gap: distance(first.at(-1), second[0]) })));
    const best = options.sort((left, right) => left.gap - right.gap)[0];
    return resample([...best.first, ...best.second.slice(best.gap < 2 ? 1 : 0)]);
  }

  function mainPath(char) {
    const paths = pathsFor(char);
    return char === "8" ? stitch(paths[0], paths[1]) : paths[0];
  }

  function branchPath(char) {
    return char === "1" ? pathsFor(char)[1] : null;
  }

  function bezier(points, subdivisions = 260) {
    const degree = points.length - 1;
    const coefficients = degree === 3 ? [1, 3, 3, 1] : [1, 5, 10, 10, 5, 1];
    return Array.from({ length: subdivisions + 1 }, (_, index) => {
      const t = index / subdivisions;
      let x = 0, y = 0;
      for (let i = 0; i < points.length; i++) {
        const weight = coefficients[i] * t ** i * (1 - t) ** (degree - i);
        x += points[i].x * weight;
        y += points[i].y * weight;
      }
      return { x, y };
    });
  }

  function properIntersection(a, b, c, d) {
    const cross = (p, q, r) => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
    const abC = cross(a, b, c), abD = cross(a, b, d), cdA = cross(c, d, a), cdB = cross(c, d, b);
    return abC * abD < -1e-4 && cdA * cdB < -1e-4;
  }

  function collisionCost(route, sourceLength, targetLength) {
    let total = 0;
    for (let frame = 0; frame <= 28; frame++) {
      const progress = frame / 28;
      const bodyLength = Math.round(mix(sourceLength, targetLength, progress));
      const start = Math.round((route.length - bodyLength) * progress);
      const body = route.slice(start, start + bodyLength);
      for (let i = 0; i < body.length - 1; i += 4) {
        for (let j = i + 24; j < body.length - 1; j += 4) {
          if (properIntersection(body[i], body[i + 1], body[j], body[j + 1])) total += 100;
          const clearance = distance(body[i], body[j]);
          if (clearance < strokeWidth + 10) total += (strokeWidth + 10 - clearance) / (strokeWidth + 10);
        }
      }
    }
    return total;
  }

  function crossesWithinBody({ route, sourceLength, targetLength }) {
    const reach = Math.max(sourceLength, targetLength);
    for (let from = 0; from < route.length - 1; from++) {
      const a = route[from], b = route[from + 1];
      const end = Math.min(from + reach, route.length - 1);
      for (let other = from + 2; other < end; other++) {
        const c = route[other], d = route[other + 1];
        if (Math.max(a.x, b.x) < Math.min(c.x, d.x) || Math.max(c.x, d.x) < Math.min(a.x, b.x)
          || Math.max(a.y, b.y) < Math.min(c.y, d.y) || Math.max(c.y, d.y) < Math.min(a.y, b.y)) continue;
        if (properIntersection(a, b, c, d)) return true;
      }
    }
    return false;
  }

  function connectorBend(points) {
    let maximum = 0;
    let energy = 0;
    for (let i = 1; i < points.length - 1; i++) {
      const a = points[i - 1], b = points[i], c = points[i + 1];
      const ax = b.x - a.x, ay = b.y - a.y;
      const bx = c.x - b.x, by = c.y - b.y;
      const turn = Math.abs(Math.atan2(ax * by - ay * bx, ax * bx + ay * by));
      maximum = Math.max(maximum, turn);
      energy += turn * turn;
    }
    return { maximum, energy };
  }

  function prototypePlan(fromChar, toChar) {
    const key = `${fromChar}>${toChar}`;
    if (prototypeCache.has(key)) return prototypeCache.get(key);
    const source = mainPath(fromChar), target = mainPath(toChar);
    const bounds = source.reduce((box, point) => ({
      left: Math.min(box.left, point.x), right: Math.max(box.right, point.x),
      top: Math.min(box.top, point.y), bottom: Math.max(box.bottom, point.y)
    }), { left: Infinity, right: -Infinity, top: Infinity, bottom: -Infinity });
    const candidates = [];
    function evaluate(from, to, curve) {
      const connector = resample(curve);
      const route = [...from, ...connector.slice(1), ...to.slice(1)];
      const collisions = collisionCost(route, from.length, to.length);
      const span = (connector.length - 1) * SPACING;
      const bend = connectorBend([from.at(-2), ...connector, to[1]]);
      const sharpTurn = Math.max(0, bend.maximum - 0.16);
      const routeCost = span + bend.energy * 1900 + sharpTurn ** 2 * 2e7;
      const collisionPenalty = collisions >= 100 ? collisions * 1e6 : collisions * 1200;
      candidates.push({ route, sourceLength: from.length, targetLength: to.length,
        maximumConnectorTurn: bend.maximum, score: collisionPenalty + routeCost, collisionCost: collisions });
    }

    function suggestRoutes(split) {
      for (const from of [source, source.slice().reverse()]) for (const to of [target, target.slice().reverse()]) {
        const start = from.at(-1), before = from.at(-2), end = to[0], after = to[1];
        const outNorm = distance(start, before) || 1;
        const inNorm = distance(end, after) || 1;
        for (const padding of [90, 130, 175, 225, 285, 350]) {
          const handle = 165 + (padding - 90) * 0.65;
          const out = { x: start.x + (start.x - before.x) / outNorm * handle,
            y: start.y + (start.y - before.y) / outNorm * handle };
          const inward = { x: end.x + (end.x - after.x) / inNorm * handle,
            y: end.y + (end.y - after.y) / inNorm * handle };
          const lanes = [
            [{ x: out.x, y: bounds.top - padding }, { x: inward.x, y: bounds.top - padding }],
            [{ x: out.x, y: bounds.bottom + padding }, { x: inward.x, y: bounds.bottom + padding }],
            [{ x: bounds.left - padding, y: out.y }, { x: bounds.left - padding, y: inward.y }],
            [{ x: bounds.right + padding, y: out.y }, { x: bounds.right + padding, y: inward.y }]
          ];
          for (const [a, b] of lanes) {
            if (!split) {
              evaluate(from, to, bezier([start, out, a, b, inward, end]));
              continue;
            }
            const span = distance(a, b);
            if (span < 1) continue;
            const center = { x: mix(a.x, b.x, 0.5), y: mix(a.y, b.y, 0.5) };
            const scale = Math.max(100, span * 0.35) / span;
            const dx = (b.x - a.x) * scale, dy = (b.y - a.y) * scale;
            // Equal, collinear handles keep the two cubics tangent through
            // the lane, independent of the digit's approach angles.
            const first = bezier([start, out, { x: center.x - dx, y: center.y - dy }, center], 130);
            const second = bezier([center, { x: center.x + dx, y: center.y + dy }, inward, end], 130);
            evaluate(from, to, first.concat(second.slice(1)));
          }
        }
      }
    }

    function selectPlan() {
      candidates.sort((a, b) => a.score - b.score);
      return candidates.find(candidate => !crossesWithinBody(candidate)) ?? candidates[0];
    }
    suggestRoutes(false);
    let plan = selectPlan();
    if (plan.maximumConnectorTurn > 0.18) {
      suggestRoutes(true);
      plan = selectPlan();
    }
    prototypeCache.set(key, plan);
    return plan;
  }

  function fractionalSlice(points, start, length) {
    return Array.from({ length: Math.ceil(length) + 1 }, (_, offset) => {
      const position = Math.min(points.length - 1, start + Math.min(length, offset));
      const left = Math.floor(position), right = Math.min(points.length - 1, left + 1);
      return {
        x: mix(points[left].x, points[right].x, position - left),
        y: mix(points[left].y, points[right].y, position - left)
      };
    });
  }

  function mapPoints(points, left, size, baseline, registration) {
    const scale = size / unitsPerEm;
    return points.map(point => ({
      x: left + (point.x + registration) * scale,
      y: baseline - (FONT_ASCENT - point.y) * scale
    }));
  }

  function createPlan(fromChar, toChar, sourceSlot, targetSlot, source, target) {
    return {
      fromChar, toChar, sourceSlot, targetSlot,
      sourceSize: source.fontSize, targetSize: target.fontSize,
      sourceBaseline: source.baseline, targetBaseline: target.baseline,
      sourceRegistration: horizontalRegistration(fromChar),
      targetRegistration: horizontalRegistration(toChar),
      prototype: fromChar === toChar ? null : prototypePlan(fromChar, toChar)
    };
  }

  function poseAt(plan, progress) {
    const p = clamp(progress);
    const left = mix(plan.sourceSlot.left, plan.targetSlot.left, p);
    const size = mix(plan.sourceSize, plan.targetSize, p);
    const baseline = mix(plan.sourceBaseline, plan.targetBaseline, p);
    const registration = mix(plan.sourceRegistration, plan.targetRegistration, p);
    let body;
    if (!plan.prototype) body = mainPath(plan.fromChar);
    else {
      const { route, sourceLength, targetLength } = plan.prototype;
      const length = mix(sourceLength - 1, targetLength - 1, p);
      body = fractionalSlice(route, p * (route.length - 1 - length), length);
    }
    let branch = null;
    if (plan.fromChar === "1" || plan.toChar === "1") {
      let amount = 0;
      if (plan.fromChar === "1") amount = 1 - smooth(p / 0.28);
      else amount = smooth((p - 0.72) / 0.28);
      const authored = branchPath("1");
      const count = Math.round(amount * authored.length);
      if (count > 1) branch = authored.slice(0, count);
    }
    const mapped = mapPoints(body, left, size, baseline, registration);
    return {
      body: mapped,
      branch: branch ? mapPoints(branch, left, size, baseline, registration) : null,
      head: plan.prototype ? mapped.at(-1) : null,
      strokeWidth: strokeWidth * size / unitsPerEm
    };
  }

  function planDigits(source, target) {
    const sourceBySlot = new Map(source.slots.filter(slot => slot.index != null).map(slot => [slot.index, slot]));
    const targetBySlot = new Map(target.slots.filter(slot => slot.index != null).map(slot => [slot.index, slot]));
    return [...targetBySlot.keys()].map(slot => createPlan(
      sourceBySlot.get(slot).char, targetBySlot.get(slot).char,
      sourceBySlot.get(slot), targetBySlot.get(slot), source, target
    ));
  }

  function prewarm() {
    const pending = ["01", "12", "23", "34", "45", "56", "67", "78", "89", "90", "50", "10", "21", "20"];
    const run = deadline => {
      // One route can outlast an idle slice. Yield between routes, including
      // when WebKit runs a timed-out callback without an idle budget.
      if (pending.length && (!deadline || deadline.timeRemaining() > 4 || deadline.didTimeout)) {
        const [from, to] = pending.shift();
        prototypePlan(from, to);
      }
      if (!pending.length) return;
      if (typeof requestIdleCallback === "function") requestIdleCallback(run, { timeout: 1800 });
      else setTimeout(() => run(null), 20);
    };
    if (typeof requestIdleCallback === "function") requestIdleCallback(run, { timeout: 1800 });
    else if (typeof setTimeout === "function") setTimeout(() => run(null), 20);
  }

  return { branchPath, collisionCost, horizontalRegistration, mainPath, planDigits, poseAt, prewarm,
    prototypePlan, resample, stitch };
});
