(function (root) {
  "use strict";
  const { glyphGeometry, plate, spring } = root.CoupledMotion;
  const dt = 1 / 120;
  const gravity = 9.81;
  const caches = new WeakMap();

  function newChain(glyphs, pitch) {
    // Choose each suspension distance for the same small-angle natural period.
    const radius = glyphs.map(g => g.radius2 / (pitch * pitch));
    const length = Math.max(1.32, 2 * Math.sqrt(Math.max(...radius)) + 0.04);
    const bodies = glyphs.map((g, i) => {
      const d = (length + Math.sqrt(length * length - 4 * radius[i])) / 2;
      return { g, d, inertia: g.mass * (radius[i] + d * d), px: g.x / pitch, py: g.y / pitch - d };
    });
    const springY = Math.max(...bodies.map(p => p.py)) + 0.25;
    for (const body of bodies) body.lever = springY - body.py;
    const natural = Math.sqrt(gravity / length);
    const split = Math.PI / 16;
    const rests = bodies.slice(1).map((b, i) => b.px - bodies[i].px);
    const referenceRest = Math.min(...rests);
    const links = rests.map((rest, i) => {
      const mobility = [bodies[i], bodies[i + 1]].reduce((sum, p) => sum + p.lever ** 2 / p.inertia, 0);
      const k = ((natural + split) ** 2 - natural ** 2) / mobility * referenceRest / rest;
      return { a: i, b: i + 1, rest, k };
    });
    const gap = Math.max(0.05, Math.min(...glyphs.slice(1).map((g, i) => (g.minX - glyphs[i].maxX) / pitch)));
    const swing = Math.min(0.135, gap / (Math.SQRT2 * (length + 0.6)));
    const initialVelocity = bodies.map((_, i) => i === 0 ? natural * swing : 0);
    return { bodies, links, initialVelocity, theta: bodies.map(() => 0), v: [...initialVelocity], torque: bodies.map(() => 0), step: 0 };
  }

  function joint(body, angle) {
    return { x: body.px + body.lever * Math.sin(angle), y: body.py + body.lever * Math.cos(angle) };
  }

  function energy(chain) {
    let total = 0;
    for (let i = 0; i < chain.bodies.length; i++) {
      const p = chain.bodies[i];
      total += 0.5 * p.inertia * chain.v[i] ** 2 + p.g.mass * gravity * p.d * (1 - Math.cos(chain.theta[i]));
    }
    for (const { a, b, k, rest } of chain.links) {
      const left = joint(chain.bodies[a], chain.theta[a]), right = joint(chain.bodies[b], chain.theta[b]);
      total += 0.5 * k * (Math.hypot(right.x - left.x, right.y - left.y) - rest) ** 2;
    }
    return total;
  }

  function advance(chain, time, dissipate = true) {
    const target = Math.round(time / dt);
    const { bodies, links, theta, v, torque } = chain;
    if (target < chain.step) {
      chain.step = 0;
      theta.fill(0);
      for (let i = 0; i < bodies.length; i++) v[i] = chain.initialVelocity[i];
    }
    while (chain.step < target) {
      const points = bodies.map((p, i) => joint(p, theta[i]));
      torque.fill(0);
      for (const { a, b, k, rest } of links) {
        const dx = points[b].x - points[a].x, dy = points[b].y - points[a].y;
        const distance = Math.hypot(dx, dy);
        const force = k * (distance - rest) / Math.max(1e-8, distance);
        torque[a] += force * bodies[a].lever * (dx * Math.cos(theta[a]) - dy * Math.sin(theta[a]));
        torque[b] -= force * bodies[b].lever * (dx * Math.cos(theta[b]) - dy * Math.sin(theta[b]));
      }
      const damping = dissipate ? 0.012 + Math.min(1, Math.max(0, (chain.step * dt - 47) / 4)) * 1.45 : 0;
      for (let i = 0; i < bodies.length; i++) {
        const p = bodies[i];
        const acceleration = (torque[i] - p.g.mass * gravity * p.d * Math.sin(theta[i])) / p.inertia;
        v[i] += dt * (acceleration - damping * v[i]);
        theta[i] += dt * v[i];
      }
      chain.step++;
    }
    return chain;
  }

  function firstContact(contains, origin, target) {
    const dx = target.x - origin.x, dy = target.y - origin.y;
    const steps = Math.max(1, Math.ceil(2 * Math.hypot(dx, dy)));
    const hasMaterial = t => contains(origin.x + t * dx, origin.y + t * dy);
    for (let i = 1; i <= steps; i++) {
      let inside = i / steps;
      if (!hasMaterial(inside)) continue;
      let outside = (i - 1) / steps;
      for (let refinement = 0; refinement < 7; refinement++) {
        const middle = (inside + outside) / 2;
        if (hasMaterial(middle)) inside = middle;
        else outside = middle;
      }
      return { x: origin.x + outside * dx, y: origin.y + outside * dy };
    }
    return null;
  }

  function suspensionAnchor(mask, glyph, origin) {
    const stride = Math.max(1, mask.pitch / 100);
    const top = Math.max(mask.bounds.top - 2, origin.y);
    let best = null, bestScore = Infinity;
    // Test the top-facing outline of the actual glyph. Where the centerline
    // looks into a notch, prefer a nearby shoulder over running down the gap.
    const columns = [origin.x];
    for (let x = glyph.minX; x <= glyph.maxX; x += stride) columns.push(x);
    for (const x of columns) {
      let y = top;
      while (y <= glyph.bottom && !mask.contains(x, y)) y++;
      if (y > glyph.bottom) continue;
      const hit = firstContact(mask.contains, origin, { x, y });
      if (!hit) continue;
      const score = hit.y + 0.60 * Math.abs(hit.x - origin.x);
      if (score < bestScore) {
        bestScore = score;
        best = hit;
      }
    }
    return best;
  }

  function draw({ ctx, mask, progress, geometry: sceneGeometry }, colors) {
    const geo = glyphGeometry(mask);
    const unit = geo.pitch;
    if (!caches.has(mask)) {
      const chain = newChain(geo.glyphs, unit);
      const mounts = chain.bodies.map(body => {
        const springJoint = joint(body, 0);
        const origin = { x: springJoint.x * unit, y: springJoint.y * unit };
        return { origin, anchor: suspensionAnchor(mask, body.g, origin) };
      });
      caches.set(mask, { chain, mounts });
    }
    const { chain, mounts } = caches.get(mask);
    const t = 60 * progress;
    const opacity = root.CoupledMotion.apparatusOpacity(progress);
    advance(chain, t);
    const points = chain.bodies.map((p, i) => joint(p, chain.theta[i]));
    ctx.save();
    ctx.globalAlpha = opacity;
    ctx.lineWidth = Math.max(1.2, unit * 0.012);
    for (const { a, b } of chain.links) {
      ctx.save();
      const dx = points[b].x - points[a].x,
        dy = points[b].y - points[a].y;
      ctx.translate(points[a].x * unit, points[a].y * unit);
      ctx.rotate(Math.atan2(dy, dx));
      ctx.strokeStyle = colors.orange;
      spring(ctx, 0, Math.hypot(dx, dy) * unit, 0, unit * 0.024);
      ctx.restore();
    }
    chain.bodies.forEach((body, i) => {
      const x = body.px * unit,
        y = body.py * unit;
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(-chain.theta[i]);
      ctx.translate(-x, -y);
      const { origin, anchor } = mounts[i];
      ctx.strokeStyle = colors.cyan;
      ctx.lineWidth = Math.max(0.95, unit * 0.0065);
      ctx.lineJoin = "round";
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(origin.x, origin.y);
      if (anchor) ctx.lineTo(anchor.x, anchor.y);
      ctx.stroke();
      ctx.globalAlpha = 1;
      plate(ctx, geo, body.g, colors, opacity * 0.65);
      ctx.restore();
      ctx.fillStyle = colors.paper;
      ctx.beginPath();
      ctx.arc(x, y, Math.max(1.7, unit * 0.014), 0, 2 * Math.PI);
      ctx.fill();
    });
    ctx.restore();
    const angles = [...chain.theta];
    if (sceneGeometry) {
      const { bodies } = chain;
      sceneGeometry.plateDisplacement = (i, x, y) => {
        const rx = x - bodies[i].px * unit,
          ry = y - bodies[i].py * unit;
        const c = Math.cos(angles[i]),
          s = Math.sin(angles[i]);
        return { dx: (c - 1) * rx + s * ry, dy: -s * rx + (c - 1) * ry };
      };
    }
    return {
      values: { angles, angularVelocity: [...chain.v], links: chain.links.map(({ a, b }) => [a + 1, b + 1]) },
      readout: `COUPLED PHYSICAL PENDULUMS · FOUR-PLATE CHAIN · THREE SPRINGS\n${t >= 47 ? "DAMPED RETURN" : "ENERGY EXCHANGE"} · ANGLES ${angles
        .map(x => ((x * 180) / Math.PI).toFixed(1) + "°")
        .join(" / ")}`
    };
  }
  root.NumeralPendulums = { newChain, advance, joint, energy, suspensionAnchor, draw };
  if (typeof module === "object" && module.exports) module.exports = root.NumeralPendulums;
})(globalThis);
