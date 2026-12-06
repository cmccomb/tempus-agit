(function (root) {
  "use strict";
  const { glyphGeometry, plate, spring, line } = root.CoupledMotion;
  const dt = 1 / 120;
  const gravity = 9.81;
  const caches = new WeakMap();

  function newPair(a, b, pitch) {
    // A physical pendulum has equivalent length d + Rg²/d. Match the two periods.
    const unit = pitch;
    const radius = [a, b].map((g) => g.radius2 / (unit * unit));
    const length = Math.max(1.32, 2 * Math.sqrt(Math.max(...radius)) + 0.04);
    const bodies = [a, b].map((g, i) => {
      const d = (length + Math.sqrt(length * length - 4 * radius[i])) / 2;
      return { g, d, inertia: g.mass * (radius[i] + d * d), px: g.x / unit, py: g.y / unit - d };
    });
    const springY = Math.max(...bodies.map((p) => p.py)) + 0.25;
    for (const body of bodies) body.lever = springY - body.py;
    const rest = bodies[1].px - bodies[0].px;
    // Set a beat interval of about 16 s for two matched plates.
    const natural = Math.sqrt(gravity / length);
    const split = Math.PI / 16;
    const k =
      ((natural + split) ** 2 - natural ** 2) / bodies.reduce((sum, p) => sum + p.lever ** 2 / p.inertia, 0);
    const gap = Math.max(0.05, (b.minX - a.maxX) / pitch);
    const swing = Math.min(0.135, gap / (Math.SQRT2 * (length + 0.6)));
    return { bodies, rest, k, natural, swing, theta: [0, 0], v: [natural * swing, 0], step: 0 };
  }

  function joint(body, angle) {
    return { x: body.px + body.lever * Math.sin(angle), y: body.py + body.lever * Math.cos(angle) };
  }

  function advance(pair, time, dissipate = true) {
    const target = Math.round(time / dt);
    if (target < pair.step) {
      pair.step = 0;
      pair.theta = [0, 0];
      pair.v = [pair.natural * pair.swing, 0];
    }
    while (pair.step < target) {
      const [a, b] = pair.bodies.map((p, i) => joint(p, pair.theta[i]));
      const dx = b.x - a.x,
        dy = b.y - a.y;
      const distance = Math.hypot(dx, dy);
      const force = (pair.k * (distance - pair.rest)) / distance;
      const damping = dissipate ? 0.012 + Math.min(1, Math.max(0, (pair.step * dt - 47) / 4)) * 1.45 : 0;
      for (let i = 0; i < 2; i++) {
        const p = pair.bodies[i],
          angle = pair.theta[i];
        const springTorque = (i ? -1 : 1) * force * p.lever * (dx * Math.cos(angle) - dy * Math.sin(angle));
        const torque = springTorque - p.g.mass * gravity * p.d * Math.sin(angle);
        pair.v[i] += dt * (torque / p.inertia - damping * pair.v[i]);
        pair.theta[i] += dt * pair.v[i];
      }
      pair.step++;
    }
    return pair;
  }

  function draw({ ctx, mask, progress, geometry: sceneGeometry }, colors) {
    const geo = glyphGeometry(mask);
    if (!caches.has(mask))
      caches.set(mask, [
        newPair(geo.digits[0], geo.digits[1], geo.pitch),
        newPair(geo.digits[2], geo.digits[3], geo.pitch)
      ]);
    const pairs = caches.get(mask);
    const t = 60 * progress,
      unit = geo.pitch;
    const opacity = root.CoupledMotion.apparatusOpacity(progress);
    ctx.save();
    ctx.globalAlpha = opacity;
    ctx.lineWidth = Math.max(1.2, unit * 0.012);
    for (const pair of pairs) {
      advance(pair, t);
      const points = pair.bodies.map((p, i) => joint(p, pair.theta[i]));
      ctx.save();
      const dx = points[1].x - points[0].x,
        dy = points[1].y - points[0].y;
      ctx.translate(points[0].x * unit, points[0].y * unit);
      ctx.rotate(Math.atan2(dy, dx));
      ctx.strokeStyle = colors.orange;
      spring(ctx, 0, Math.hypot(dx, dy) * unit, 0, unit * 0.024);
      ctx.restore();
      pair.bodies.forEach((body, i) => {
        const x = body.px * unit,
          y = body.py * unit;
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(-pair.theta[i]);
        ctx.translate(-x, -y);
        ctx.strokeStyle = colors.cyan;
        line(ctx, x, y, body.g.x, body.g.y);
        ctx.globalAlpha = 1;
        plate(ctx, geo, body.g, colors, opacity * 0.65);
        ctx.restore();
        ctx.fillStyle = colors.paper;
        ctx.beginPath();
        ctx.arc(x, y, Math.max(2, unit * 0.027), 0, 2 * Math.PI);
        ctx.fill();
        ctx.strokeStyle = colors.cyanDim;
        line(ctx, x - unit * 0.11, y - unit * 0.035, x + unit * 0.11, y - unit * 0.035);
      });
    }
    ctx.globalAlpha = 1;
    plate(ctx, geo, geo.glyphs[2], colors, opacity * 0.48);
    ctx.restore();
    const angles = pairs.flatMap((pair) => pair.theta);
    if (sceneGeometry) {
      const bodies = pairs.flatMap((pair) => pair.bodies);
      sceneGeometry.plateDisplacement = (slot, x, y) => {
        if (slot === 2) return { dx: 0, dy: 0 };
        const i = slot < 2 ? slot : slot - 1;
        const rx = x - bodies[i].px * unit,
          ry = y - bodies[i].py * unit;
        const c = Math.cos(angles[i]),
          s = Math.sin(angles[i]);
        return { dx: (c - 1) * rx + s * ry, dy: -s * rx + (c - 1) * ry };
      };
    }
    return {
      values: { angles, angularVelocity: pairs.flatMap((pair) => pair.v) },
      readout: `COUPLED PHYSICAL PENDULUMS · TWO SPRING-LINKED PAIRS\n${t >= 47 ? "DAMPED RETURN" : "ENERGY EXCHANGE"} · FIRST PAIR ${angles
        .slice(0, 2)
        .map((x) => ((x * 180) / Math.PI).toFixed(1) + "°")
        .join(" / ")}`
    };
  }
  root.NumeralPendulums = { newPair, advance, joint, draw };
  if (typeof module === "object" && module.exports) module.exports = root.NumeralPendulums;
})(globalThis);
