(function (root) {
  "use strict";
  const index = 1.5;
  const caches = new WeakMap();

  // Smooth a signed distance map of the actual glyphs, including their counters.
  function glassField(mask, pitch) {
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
    const bins = new Uint16Array(Math.ceil(w / 4) + 1);
    for (let i = 0; i < 45 && light > 0; i++) {
      const x = center + span * (i / 44 - 0.5) - Math.tan(angle) * (bounds.cy - sourceY);
      const ray = trace(field, x, sourceY, dx, dy, screen);
      crossings += ray.hits;
      reflections += ray.reflections;
      const pts = ray.points,
        end = pts[pts.length - 1];
      if (Math.abs(end[1] - receiverY) < 0.1) bins[Math.floor(end[0] / 4)]++;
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
        ctx.globalAlpha = light * Math.min(1, 0.23 + bins[i] * 0.16);
        ctx.fillRect(i * 4, receiverY + 1, 4, Math.min(11, 1 + 2.4 * bins[i]));
      }
    ctx.restore();
    return {
      values: { crossings, reflections, angle, index },
      readout: `GEOMETRIC OPTICS · SNELL REFRACTION · TOTAL INTERNAL REFLECTION\nGLASS INDEX 1.50 · INCIDENCE ${((angle * 180) / Math.PI).toFixed(1)}° FROM VERTICAL · ${reflections} INTERNAL REFLECTIONS`
    };
  }
  root.GlassOptics = { draw, trace, refract, glassField, surfaceNormal, index };
  if (typeof module === "object" && module.exports) module.exports = root.GlassOptics;
})(globalThis);
