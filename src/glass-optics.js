(function (root) {
  "use strict";
  const index = 1.5;
  const caches = new WeakMap();
  const opaqueCaches = new WeakMap();

  function contourField(mask) {
    const unit = (x, y) => { const length = Math.hypot(x, y); return { x: x / length, y: y / length }; };
    const edges = mask.contours.flatMap(loop => {
      const normals = loop.map((a, i) => {
        const b = loop[(i + 1) % loop.length];
        return unit(b.y - a.y, a.x - b.x);
      });
      const blend = (a, b) => a.x * b.x + a.y * b.y > 0.7 ? unit(a.x + b.x, a.y + b.y) : b;
      return loop.map((a, i) => {
        const b = loop[(i + 1) % loop.length], normal = normals[i];
        return { a, b, first: blend(normals[(i + loop.length - 1) % loop.length], normal),
          last: blend(normals[(i + 1) % loop.length], normal),
          left: Math.min(a.x, b.x), right: Math.max(a.x, b.x),
          top: Math.min(a.y, b.y), bottom: Math.max(a.y, b.y) };
      });
    });
    function tree(edges) {
      const box = { left: Math.min(...edges.map(e => e.left)), right: Math.max(...edges.map(e => e.right)),
        top: Math.min(...edges.map(e => e.top)), bottom: Math.max(...edges.map(e => e.bottom)) };
      if (edges.length <= 8) return { box, edges };
      const axis = box.right - box.left > box.bottom - box.top ? 'x' : 'y';
      edges.sort((a, b) => a.a[axis] + a.b[axis] - b.a[axis] - b.b[axis]);
      const middle = Math.floor(edges.length / 2);
      return { box, children: [tree(edges.slice(0, middle)), tree(edges.slice(middle))] };
    }
    const hierarchy = tree(edges);
    const epsilon = 1e-5;
    function intersect(x, y, dx, dy) {
      let nearest = null, distance = Infinity;
      const visit = node => {
        const range = interval(x, y, dx, dy, { left: node.box.left - epsilon, right: node.box.right + epsilon,
          top: node.box.top - epsilon, bottom: node.box.bottom + epsilon });
        if (!range || range[0] > distance) return;
        if (node.children) { node.children.forEach(visit); return; }
        for (const edge of node.edges) {
          const ex = edge.b.x - edge.a.x, ey = edge.b.y - edge.a.y;
          const determinant = dx * ey - dy * ex;
          if (Math.abs(determinant) < 1e-10) continue;
          const ax = edge.a.x - x, ay = edge.a.y - y;
          const t = (ax * ey - ay * ex) / determinant;
          const u = (ax * dy - ay * dx) / determinant;
          if (t <= epsilon || t >= distance || u < 0 || u > 1) continue;
          distance = t;
          nearest = { x: x + t * dx, y: y + t * dy,
            normal: unit(edge.first.x * (1 - u) + edge.last.x * u,
              edge.first.y * (1 - u) + edge.last.y * u) };
        }
      };
      visit(hierarchy);
      return nearest;
    }
    return { intersect, contains: (x, y) => root.NumeralGeometry.contains(x, y, mask.contours), epsilon };
  }

  // The ray intersects the authored boundary directly. Interpolating its
  // adjacent normals removes the grid-normal jumps of a raster distance map.
  function traceContours(field, x, y, dx, dy, screen, { maxHits, interfaces, exteriorGlass, opaque }) {
    const points = [[x, y]];
    let inside = field.contains(x, y) !== exteriorGlass, hits = 0, reflections = 0;
    while (hits < maxHits) {
      const crossing = field.intersect(x, y, dx, dy);
      const extent = interval(x, y, dx, dy, screen);
      const stop = opaque?.intersect(x, y, dx, dy);
      if (stop) {
        const distance = Math.hypot(stop.x - x, stop.y - y);
        if (distance < Math.min(extent?.[1] ?? Infinity,
          crossing ? Math.hypot(crossing.x - x, crossing.y - y) : Infinity)) {
          points.push([stop.x, stop.y]);
          return { points, hits, reflections, blocked: true };
        }
      }
      if (!crossing || (extent && Math.hypot(crossing.x - x, crossing.y - y) > extent[1])) {
        if (extent) points.push([x + extent[1] * dx, y + extent[1] * dy]);
        break;
      }
      const { normal } = crossing;
      points.push([crossing.x, crossing.y]);
      const direction = refract(dx, dy, normal.x, normal.y, inside ? index : 1 / index);
      if (interfaces) interfaces.push({ inside, reflected: direction.reflected, point: points.length - 1,
        incidence: Math.acos(Math.min(1, Math.abs(dx * normal.x + dy * normal.y))) });
      hits++;
      if (direction.reflected) reflections++;
      else inside = !inside;
      ({ dx, dy } = direction);
      x = crossing.x + dx * field.epsilon * 2;
      y = crossing.y + dy * field.epsilon * 2;
    }
    return { points, hits, reflections };
  }

  // Smooth a signed distance map of the actual glyphs, including their counters.
  function glassField(mask, pitch) {
    if (mask.contours?.length && root.NumeralGeometry) return contourField(mask);
    const cell = Math.max(1, pitch / 90);
    const x0 = mask.bounds.left - cell * 8,
      y0 = mask.bounds.top - cell * 8;
    const w = Math.ceil(mask.bounds.width / cell) + 17;
    const h = Math.ceil(mask.bounds.height / cell) + 17;
    const inside = new Uint8Array(w * h);
    const distances = new Float32Array(w * h).fill(w + h);
    for (let y = 1; y < h - 1; y++)
      for (let x = 1; x < w - 1; x++) {
        inside[y * w + x] = mask.contains(x0 + x * cell, y0 + y * cell) ? 1 : 0;
      }
    for (let i = w; i < distances.length - w; i++) {
      if ([1, -1, w, -w].some((step) => inside[i] !== inside[i + step])) distances[i] = 0.5;
    }
    for (const s of [1, -1]) {
      for (let row = 1; row < h - 1; row++)
        for (let col = 1; col < w - 1; col++) {
          const i = s > 0 ? row * w + col : (h - row - 1) * w + w - col - 1;
          distances[i] = Math.min(
            distances[i],
            distances[i - s] + 1,
            distances[i - w * s] + 1,
            distances[i - (w + 1) * s] + Math.SQRT2,
            distances[i - (w - 1) * s] + Math.SQRT2
          );
        }
    }
    for (let i = 0; i < distances.length; i++)
      distances[i] = (inside[i] ? -1 : 1) * Math.min(8 + w, distances[i]) * cell;
    const smooth = distances.slice();
    for (let y = 2; y < h - 2; y++)
      for (let x = 2; x < w - 2; x++) {
        const i = y * w + x;
        smooth[i] =
          (4 * distances[i] +
            2 * (distances[i - 1] + distances[i + 1] + distances[i - w] + distances[i + w]) +
            distances[i - w - 1] +
            distances[i - w + 1] +
            distances[i + w - 1] +
            distances[i + w + 1]) /
          16;
      }
    const box = {
      left: x0 + cell * 2,
      right: x0 + (w - 3) * cell,
      top: y0 + 2 * cell,
      bottom: y0 + (h - 3) * cell
    };
    function sample(x, y) {
      const gx = Math.min(w - 1.001, Math.max(0, (x - x0) / cell));
      const gy = Math.min(h - 1.001, Math.max(0, (y - y0) / cell));
      const ix = Math.floor(gx),
        iy = Math.floor(gy),
        i = iy * w + ix;
      const fx = gx - ix,
        fy = gy - iy;
      return (
        (1 - fy) * ((1 - fx) * smooth[i] + fx * smooth[i + 1]) +
        fy * ((1 - fx) * smooth[i + w] + fx * smooth[i + w + 1])
      );
    }
    return { cell, box, sample };
  }

  function refract(dx, dy, nx, ny, ratio) {
    if (dx * nx + dy * ny > 0) {
      nx = -nx;
      ny = -ny;
    }
    const cosine = -(dx * nx + dy * ny);
    const discriminant = 1 - ratio * ratio * (1 - cosine * cosine);
    if (discriminant < 0) return { dx: dx + 2 * cosine * nx, dy: dy + 2 * cosine * ny, reflected: true };
    const k = ratio * cosine - Math.sqrt(discriminant);
    return { dx: ratio * dx + k * nx, dy: ratio * dy + k * ny, reflected: false };
  }

  function interval(x, y, dx, dy, box) {
    let near = 0,
      far = Infinity;
    for (const [p, d, lo, hi] of [
      [x, dx, box.left, box.right],
      [y, dy, box.top, box.bottom]
    ]) {
      if (Math.abs(d) < 1e-9) {
        if (p < lo || p > hi) return null;
        continue;
      }
      const a = (lo - p) / d,
        b = (hi - p) / d;
      near = Math.max(near, Math.min(a, b));
      far = Math.min(far, Math.max(a, b));
    }
    return near < far ? [near, far] : null;
  }

  function surfaceNormal(field, x, y) {
    const e = field.cell * 1.6;
    const gx = field.sample(x + e, y) - field.sample(x - e, y);
    const gy = field.sample(x, y + e) - field.sample(x, y - e);
    const length = Math.hypot(gx, gy);
    return length < 1e-7 ? null : { x: gx / length, y: gy / length };
  }

  function trace(field, originX, originY, dx, dy, screen,
    { maxHits = 12, interfaces = null, exteriorGlass = false, opaque = null } = {}) {
    if (field.intersect) return traceContours(field, originX, originY, dx, dy, screen, { maxHits, interfaces, exteriorGlass, opaque });
    let x = originX,
      y = originY,
      hits = 0,
      reflections = 0;
    const points = [[x, y]],
      { sample, cell } = field;
    for (; hits < maxHits; hits++) {
      const range = interval(x, y, dx, dy, field.box);
      let intersected = false;
      if (range) {
        let t = range[0];
        let f = sample(x + t * dx, y + t * dy);
        for (let j = 0; j < 1500 && t < range[1]; j++) {
          const end = Math.min(range[1], t + Math.max(cell * 0.27, Math.abs(f) * 0.75));
          const next = sample(x + end * dx, y + end * dy);
          if (f < 0 !== next < 0) {
            let lo = t,
              hi = end;
            for (let n = 0; n < 8; n++) {
              const mid = (lo + hi) / 2;
              if (sample(x + mid * dx, y + mid * dy) < 0 === f < 0) lo = mid;
              else hi = mid;
            }
            const at = (lo + hi) / 2;
            x += at * dx;
            y += at * dy;
            points.push([x, y]);
            const normal = surfaceNormal(field, x, y);
            if (!normal) return { points, hits, reflections };
            const inside = (f < 0) !== exteriorGlass;
            const nx = normal.x,
              ny = normal.y;
            const dir = refract(dx, dy, nx, ny, inside ? index : 1 / index);
            if (interfaces) {
              interfaces.push({
                inside,
                reflected: dir.reflected,
                point: points.length - 1,
                incidence: Math.acos(Math.min(1, Math.abs(dx * nx + dy * ny)))
              });
            }
            dx = dir.dx;
            dy = dir.dy;
            if (dir.reflected) reflections++;
            const side = f < 0 === dir.reflected ? -1 : 1;
            x += nx * side * cell * 0.2;
            y += ny * side * cell * 0.2;
            intersected = true;
            break;
          }
          f = next;
          t = end;
        }
      }
      if (!intersected) {
        const extent = interval(x, y, dx, dy, screen);
        if (extent) points.push([x + extent[1] * dx, y + extent[1] * dy]);
        break;
      }
    }
    return { points, hits, reflections };
  }

  function spotlight(geo, screen, progress, seed, exteriorGlass) {
    const { ChronoCore: Core } = root;
    const { pitch, bounds } = geo;
    const orientation = Core.seededOrientation(seed, "optical-source");
    // One eased traverse per experiment, at half the former sweep speed.
    const fraction = 0.5 - 0.5 * Math.cos(Math.PI * progress);
    const travel = Core.random01(Core.hashString(`${seed}:optical-sweep`)) < 0.5 ? fraction : 1 - fraction;
    const { right: w, bottom: h } = screen;
    const center = geo.glyphs[0].cx + travel * (geo.glyphs[3].cx - geo.glyphs[0].cx);
    if (exteriorGlass) {
      const { x: dx, y: dy } = orientation.vector;
      const transverse = Math.abs(dy) * bounds.width + Math.abs(dx) * bounds.height;
      const sweepOffset = (travel - 0.5) * transverse * 0.72;
      const span = Math.min(pitch * 1.05, (Math.abs(dy) * w + Math.abs(dx) * h) * 0.35);
      const back = Math.hypot(w, h);
      return {
        dx, dy, angle: orientation.angle, travel, sweepOffset,
        start(fraction) {
          const offset = sweepOffset + (fraction - 0.5) * span;
          const x = bounds.cx - dy * offset - dx * back;
          const y = bounds.cy + dx * offset - dy * back;
          const entry = interval(x, y, dx, dy, screen)?.[0];
          return entry == null ? null : [Core.clamp(x + dx * entry, 0, w), Core.clamp(y + dy * entry, 0, h)];
        }
      };
    }

    const span = Math.min(w, pitch * 1.05);
    const desiredSlope = Math.tan(0.24 * Math.sin(orientation.angle)
      + 0.11 * Math.sin(orientation.angle + Math.PI * progress));
    // Keep the full beam on the top edge, including on narrow screens.
    const slope = Core.clamp(desiredSlope, (center - w + span / 2) / bounds.cy,
      (center - span / 2) / bounds.cy);
    const angle = Math.atan(slope);
    const sourceLeft = Core.clamp(center - slope * bounds.cy - span / 2, 0, w - span);
    return { dx: Math.sin(angle), dy: Math.cos(angle), angle, travel, sweepOffset: center - bounds.cx,
      start: fraction => [sourceLeft + span * fraction, screen.top] };
  }

  function draw({ ctx, mask, progress, seed, w, h, geometry, sharedRim, legendObstacle }, colors, exteriorGlass = false) {
    if (geometry && sharedRim) geometry.rim = colors.outline;
    if (geometry?.plate && exteriorGlass) geometry.plate.filled = false;
    const geo = root.CoupledMotion.glyphGeometry(mask);
    if (!caches.has(mask)) caches.set(mask, glassField(mask, geo.pitch));
    const field = caches.get(mask);
    const { pitch } = geo;
    const screen = { left: 0, right: w, top: 0, bottom: h };
    const { dx, dy, angle, travel, sweepOffset, start } = spotlight(geo, screen, progress, seed, exteriorGlass);
    if (legendObstacle && !opaqueCaches.has(legendObstacle)) {
      opaqueCaches.set(legendObstacle, contourField({ contours: [legendObstacle.contour] }));
    }
    const rayOptions = { exteriorGlass, opaque: opaqueCaches.get(legendObstacle) };
    let crossings = 0, reflections = 0, beamRayCount = 0, blockedByLegend = 0;
    ctx.save();
    if (exteriorGlass) {
      root.NumeralGeometry.trace(ctx, mask.contours, w, h, true);
      ctx.fillStyle = colors.cyanDim;
      ctx.globalAlpha = 0.13;
      ctx.fill("evenodd");
      if (!sharedRim) {
        root.NumeralGeometry.trace(ctx, mask.contours, w, h);
        ctx.strokeStyle = colors.outline;
        ctx.lineWidth = Math.max(0.9, pitch * 0.009);
        ctx.globalAlpha = 1;
        ctx.stroke();
      }
    } else {
      for (const glyph of geo.glyphs) root.CoupledMotion.plate(ctx, geo, glyph, colors, 0.28, !sharedRim);
    }
    for (let i = 0; i < 45; i++) {
      const origin = start(i / 44);
      if (!origin) continue;
      const ray = trace(field, ...origin, dx, dy, screen, rayOptions);
      crossings += ray.hits;
      reflections += ray.reflections;
      beamRayCount++;
      blockedByLegend += Number(Boolean(ray.blocked));
      const pts = ray.points;
      ctx.globalAlpha = (0.38 + 0.62 * Math.sin((Math.PI * i) / 44)) * (i % 5 === 2 ? 0.88 : 0.23);
      ctx.strokeStyle = i % 5 === 2 ? colors.rampNeutral : colors.rampLow;
      ctx.lineWidth = i % 5 === 2 ? Math.max(1.1, pitch * 0.01) : 0.85;
      ctx.beginPath();
      ctx.moveTo(...pts[0]);
      for (let n = 1; n < pts.length; n++) ctx.lineTo(...pts[n]);
      ctx.stroke();
    }
    ctx.restore();
    const directionLabel = exteriorGlass ? "BEAM HEADING" : "INCIDENCE";
    const domainLabel = exteriorGlass ? "NUMERAL-SHAPED AIR GAPS IN GLASS" : "GLASS NUMERALS IN AIR";
    return {
      values: { crossings, reflections, angle, index, travel, sweepOffset, beamRayCount, exteriorGlass, blockedByLegend,
        beamDirection: { x: dx, y: dy } },
      readout: `GEOMETRIC OPTICS · ${domainLabel} · SNELL REFRACTION\nGLASS INDEX 1.50 · ${directionLabel} ${((angle * 180) / Math.PI).toFixed(1)}° FROM ${exteriorGlass ? "RIGHT" : "VERTICAL"} · ${reflections} INTERNAL REFLECTIONS`
    };
  }
  const drawExternal = (env, colors) => draw(env, colors, true);
  root.GlassOptics = { draw, drawExternal, trace, refract, glassField, surfaceNormal, contourField, index };
  if (typeof module === "object" && module.exports) module.exports = root.GlassOptics;
})(globalThis);
