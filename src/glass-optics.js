(function (root) {
  "use strict";
  const index = 1.5;
  const caches = new WeakMap();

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
  function traceContours(field, x, y, dx, dy, screen, { maxHits, interfaces }) {
    const points = [[x, y]];
    let inside = field.contains(x, y), hits = 0, reflections = 0;
    while (hits < maxHits) {
      const crossing = field.intersect(x, y, dx, dy);
      const extent = interval(x, y, dx, dy, screen);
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

  function trace(field, originX, originY, dx, dy, screen, { maxHits = 12, interfaces = null } = {}) {
    if (field.intersect) return traceContours(field, originX, originY, dx, dy, screen, { maxHits, interfaces });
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
            const inside = f < 0;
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

  function draw({ ctx, mask, progress, w, geometry, sharedRim }, colors) {
    if (geometry && sharedRim) geometry.rim = colors.outline;
    const geo = root.CoupledMotion.glyphGeometry(mask);
    if (!caches.has(mask)) caches.set(mask, glassField(mask, geo.pitch));
    const field = caches.get(mask),
      { pitch, bounds } = geo;
    const sourceY = bounds.top - pitch * 0.66,
      receiverY = bounds.bottom + pitch * 0.78;
    const screen = { left: 0, right: w, top: sourceY - 0.05, bottom: receiverY };
    const angle = 0.5 * Math.sin(2 * Math.PI * (progress - 0.12));
    const dx = Math.sin(angle),
      dy = Math.cos(angle);
    const light = Math.min(1, progress * 17, (1 - progress) * 17);
    const span = pitch * 1.05;
    const travel = 0.5 - 0.5 * Math.cos(2 * Math.PI * progress);
    const center = geo.glyphs[0].cx + travel * (geo.glyphs[3].cx - geo.glyphs[0].cx);
    let crossings = 0,
      reflections = 0;
    ctx.save();
    for (const g of geo.glyphs) root.CoupledMotion.plate(ctx, geo, g, colors, light * 0.28, !sharedRim);
    const bins = new Float32Array(Math.ceil(w / 4) + 1);
    for (let i = 0; i < 45 && light > 0; i++) {
      const x = center + span * (i / 44 - 0.5) - Math.tan(angle) * (bounds.cy - sourceY);
      const ray = trace(field, x, sourceY, dx, dy, screen);
      crossings += ray.hits;
      reflections += ray.reflections;
      const pts = ray.points,
        end = pts[pts.length - 1];
      if (Math.abs(end[1] - receiverY) < 0.1) {
        // Deposit continuously across receiver pixels instead of jumping a
        // complete hit between four-pixel histogram bars.
        const position = end[0] / 4, bin = Math.floor(position), fraction = position - bin;
        if (bin >= 0 && bin < bins.length) bins[bin] += 1 - fraction;
        if (bin + 1 >= 0 && bin + 1 < bins.length) bins[bin + 1] += fraction;
      }
      ctx.globalAlpha = light * (0.38 + 0.62 * Math.sin((Math.PI * i) / 44)) * (i % 5 === 2 ? 0.88 : 0.23);
      ctx.strokeStyle = i % 5 === 2 ? colors.rampNeutral : colors.rampLow;
      ctx.lineWidth = i % 5 === 2 ? Math.max(1.1, pitch * 0.01) : 0.85;
      ctx.beginPath();
      ctx.moveTo(...pts[0]);
      for (let n = 1; n < pts.length; n++) ctx.lineTo(...pts[n]);
      ctx.stroke();
    }
    ctx.globalAlpha = light * 0.62;
    ctx.fillStyle = colors.rampNeutral;
    ctx.fillRect(0, receiverY, w, 1);
    ctx.fillStyle = colors.rampHigh;
    for (let i = 0; i < bins.length; i++)
      if (bins[i]) {
        ctx.globalAlpha = light * Math.min(1, bins[i] * 0.39);
        ctx.fillRect(i * 4, receiverY + 1, 4, Math.min(11, 1 + 2.4 * bins[i]));
      }
    ctx.restore();
    return {
      values: { crossings, reflections, angle, index },
      readout: `GEOMETRIC OPTICS · SNELL REFRACTION · TOTAL INTERNAL REFLECTION\nGLASS INDEX 1.50 · INCIDENCE ${((angle * 180) / Math.PI).toFixed(1)}° FROM VERTICAL · ${reflections} INTERNAL REFLECTIONS`
    };
  }
  root.GlassOptics = { draw, trace, refract, glassField, surfaceNormal, contourField, index };
  if (typeof module === "object" && module.exports) module.exports = root.GlassOptics;
})(globalThis);
