(function (root) {
  "use strict";
  const { glyphGeometry, plate, spring } = root.CoupledMotion;
  const dt = 1 / 120;
  const gravity = 9.81;
  const caches = new WeakMap();

  function newChain(glyphs, pitch) {
    const axialRadius2 = glyphs.map(g => g.radius2 / (pitch * pitch));
    const nominalLength = Math.max(1.32, 2 * Math.sqrt(Math.max(...axialRadius2)) + 0.04);
    const centerY = glyphs.reduce((sum, g) => sum + g.y / pitch, 0) / glyphs.length;
    const meanRadius2 = axialRadius2.reduce((sum, radius2) => sum + radius2, 0) / glyphs.length;
    const nominalDistance = (nominalLength + Math.sqrt(nominalLength ** 2 - 4 * meanRadius2)) / 2;
    const railY = centerY - nominalDistance;
    const springY = railY + 0.25;
    const bodies = glyphs.map((g, i) => {
      // Each plate pivots above its real centroid on the same fixed rail.
      // Parallel-axis inertia and the gravity moment use its own distance.
      const d = g.y / pitch - railY;
      const inertia = g.mass * (axialRadius2[i] + d * d);
      const natural = Math.sqrt(g.mass * gravity * d / inertia);
      return { g, d, inertia, natural, px: g.x / pitch, py: railY, lever: springY - railY };
    });
    const split = Math.PI / 16;
    const rests = bodies.slice(1).map((b, i) => b.px - bodies[i].px);
    const referenceRest = Math.min(...rests);
    const links = rests.map((rest, i) => {
      const adjacent = [bodies[i], bodies[i + 1]];
      const mobility = adjacent.reduce((sum, p) => sum + p.lever ** 2 / p.inertia, 0);
      const reference = (adjacent[0].natural + adjacent[1].natural) / 2;
      const k = ((reference + split) ** 2 - reference ** 2) / mobility * referenceRest / rest;
      return { a: i, b: i + 1, rest, k };
    });
    const gap = Math.max(0.05, Math.min(...glyphs.slice(1).map((g, i) => (g.minX - glyphs[i].maxX) / pitch)));
    const longest = Math.max(...bodies.map(body => body.d));
    const swing = Math.min(0.135, gap / (Math.SQRT2 * (longest + 0.6)));
    const initialVelocity = bodies.map((body, i) => i === 0 ? body.natural * swing : 0);
    return {
      bodies, links, railY, springY, initialVelocity,
      theta: bodies.map(() => 0), v: [...initialVelocity],
      previousTheta: bodies.map(() => 0), previousV: [...initialVelocity],
      torque: bodies.map(() => 0), step: 0
    };
  }

  function joint(body, angle) {
    return { x: body.px + body.lever * Math.sin(angle), y: body.py + body.lever * Math.cos(angle) };
  }

  function rotatedPoint(body, x, y, unit, angle) {
    const rx = x - body.px * unit, ry = y - body.py * unit;
    const c = Math.cos(angle), s = Math.sin(angle);
    return { x: body.px * unit + c * rx + s * ry, y: body.py * unit - s * rx + c * ry };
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
    // Integrate through the step just beyond the requested presentation time.
    // poseAt() then interpolates between the two physical states instead of
    // displaying the nearest 1/120 s state as a tiny stop-motion jump.
    const target = Math.ceil(time / dt - 1e-9);
    const { bodies, links, theta, v, previousTheta, previousV, torque } = chain;
    if (target < chain.step) {
      chain.step = 0;
      theta.fill(0);
      previousTheta.fill(0);
      for (let i = 0; i < bodies.length; i++) {
        v[i] = chain.initialVelocity[i];
        previousV[i] = chain.initialVelocity[i];
      }
    }
    while (chain.step < target) {
      for (let i = 0; i < bodies.length; i++) {
        previousTheta[i] = theta[i];
        previousV[i] = v[i];
      }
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

  function poseAt(chain, time, dissipate = true) {
    advance(chain, time, dissipate);
    if (chain.step === 0) return { angles: [...chain.theta], angularVelocity: [...chain.v] };

    const lowerTime = (chain.step - 1) * dt;
    const alpha = Math.max(0, Math.min(1, (time - lowerTime) / dt));
    const a2 = alpha * alpha;
    const a3 = a2 * alpha;
    const h00 = 2 * a3 - 3 * a2 + 1;
    const h10 = a3 - 2 * a2 + alpha;
    const h01 = -2 * a3 + 3 * a2;
    const h11 = a3 - a2;
    const d00 = (6 * a2 - 6 * alpha) / dt;
    const d10 = 3 * a2 - 4 * alpha + 1;
    const d01 = (-6 * a2 + 6 * alpha) / dt;
    const d11 = 3 * a2 - 2 * alpha;
    const angles = chain.theta.map((angle, i) =>
      h00 * chain.previousTheta[i] + h10 * dt * chain.previousV[i]
      + h01 * angle + h11 * dt * chain.v[i]);
    const angularVelocity = chain.theta.map((angle, i) =>
      d00 * chain.previousTheta[i] + d10 * chain.previousV[i]
      + d01 * angle + d11 * chain.v[i]);
    return { angles, angularVelocity };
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
    const pose = poseAt(chain, t);
    const angles = pose.angles;
    const points = chain.bodies.map((p, i) => joint(p, angles[i]));
    ctx.save();
    const railY = chain.railY * unit;
    const margin = unit * 0.16;
    ctx.globalAlpha = 0.32 + opacity * 0.36;
    ctx.strokeStyle = colors.cyanDim;
    ctx.lineWidth = Math.max(0.9, unit * 0.008);
    ctx.beginPath();
    ctx.moveTo(chain.bodies[0].px * unit - margin, railY);
    ctx.lineTo(chain.bodies.at(-1).px * unit + margin, railY);
    ctx.stroke();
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
    const centers = chain.bodies.map((body, i) =>
      rotatedPoint(body, body.g.x, body.g.y, unit, angles[i]));
    chain.bodies.forEach((body, i) => {
      ctx.globalAlpha = opacity;
      const x = body.px * unit,
        y = body.py * unit;
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(-angles[i]);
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
      ctx.globalAlpha = 1;
      ctx.fillStyle = colors.paper;
      ctx.beginPath();
      ctx.arc(x, y, Math.max(1.7, unit * 0.014), 0, 2 * Math.PI);
      ctx.fill();
      // The marker sits at the mass centroid, which can lie inside a counter.
      const center = centers[i];
      ctx.globalAlpha = 1;
      ctx.beginPath();
      ctx.arc(center.x, center.y, Math.max(2.3, unit * 0.014), 0, 2 * Math.PI);
      ctx.fillStyle = colors.ink;
      ctx.fill();
      ctx.lineWidth = Math.max(0.95, unit * 0.005);
      ctx.strokeStyle = colors.paper;
      ctx.stroke();
    });
    if (t < 2) {
      const first = chain.bodies[0];
      const { minX, maxX, bottom } = first.g;
      const left = Math.min(...[minX, maxX].flatMap(x => [geo.bounds.top, bottom]
        .map(y => rotatedPoint(first, x, y, unit, angles[0]).x)));
      const tip = left - Math.max(4, unit * 0.06);
      const y = centers[0].y;
      ctx.globalAlpha = Math.min(1, (2 - t) / 1.15);
      ctx.strokeStyle = colors.orange;
      ctx.lineWidth = Math.max(1.2, unit * 0.009);
      root.ChronoForces.arrow(ctx, tip - unit * 0.2, y, tip, y, Math.max(3, unit * 0.032));
    }
    ctx.restore();
    if (sceneGeometry) {
      const { bodies } = chain;
      sceneGeometry.plateDisplacement = (i, x, y) => {
        const point = rotatedPoint(bodies[i], x, y, unit, angles[i]);
        return { dx: point.x - x, dy: point.y - y };
      };
    }
    return {
      values: {
        angles, angularVelocity: pose.angularVelocity, links: chain.links.map(({ a, b }) => [a + 1, b + 1]),
        pivotY: chain.bodies.map(body => body.py * unit), springRestY: chain.springY * unit,
        joints: points.map(({ x, y }) => ({ x: x * unit, y: y * unit })), centers,
        uncoupledPeriodSeconds: chain.bodies.map(body => 2 * Math.PI / body.natural),
        initialVelocity: [...chain.initialVelocity], impulseVisible: t < 2, modelEnergy: energy(chain)
      },
      readout: `COUPLED PHYSICAL PENDULUMS · FOUR-PLATE CHAIN · THREE SPRINGS\n${t >= 47 ? "DAMPED RETURN" : "ENERGY EXCHANGE"} · ANGLES ${angles
        .map(x => ((x * 180) / Math.PI).toFixed(1) + "°")
        .join(" / ")}`
    };
  }
  root.NumeralPendulums = { newChain, advance, poseAt, joint, energy, suspensionAnchor, draw };
  if (typeof module === "object" && module.exports) module.exports = root.NumeralPendulums;
})(globalThis);
