(function (root) {
  "use strict";

  function contours(slots, size, baseline) {
    const { digits, unitsPerEm } = root.ChronoNumeralCurves;
    const scale = size / unitsPerEm;
    return slots.flatMap(({ char, left }) => (digits[char] || []).map(commands => {
      const points = [];
      const point = (x, y) => ({ x: left + x * scale, y: baseline - y * scale, dx: 0, dy: 0 });
      for (const [kind, x, y, endX, endY] of commands) {
        if (kind !== "Q") {
          points.push(point(x, y));
          continue;
        }
        const start = points.at(-1);
        const control = point(x, y);
        const end = point(endX, endY);
        // Bound the chord error below a tenth of a CSS pixel at every size.
        const curvature = Math.hypot(start.x - 2 * control.x + end.x, start.y - 2 * control.y + end.y);
        const segments = Math.max(1, Math.ceil(Math.sqrt(curvature / 0.4)));
        for (let i = 1; i <= segments; i++) {
          const t = i / segments;
          const u = 1 - t;
          points.push({
            x: u * u * start.x + 2 * u * t * control.x + t * t * end.x,
            y: u * u * start.y + 2 * u * t * control.y + t * t * end.y, dx: 0, dy: 0
          });
        }
      }
      const last = points.at(-1);
      if (last.x === points[0].x && last.y === points[0].y) points.pop();
      return points;
    }));
  }

  function proximity(x, y, loops, limit = Infinity) {
    let nearest = null;
    let best = limit ** 2;
    for (const loop of loops) {
      for (let i = 0; i < loop.length; i++) {
        const a = loop[i], b = loop[(i + 1) % loop.length];
        const dx = b.x - a.x, dy = b.y - a.y;
        const length = dx * dx + dy * dy;
        if (!length) continue;
        const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / length));
        const px = a.x + t * dx, py = a.y + t * dy;
        const distance = (px - x) ** 2 + (py - y) ** 2;
        if (distance < best) {
          nearest = { x: px, y: py, distance: Math.sqrt(distance) };
          best = distance;
        }
      }
    }
    return nearest;
  }

  function fitLattice(points, restX, restY, mask, step) {
    const loops = (mask.voidMask || mask).contours;
    if (!loops) return null;
    const byKey = new Map(points.map(({ gx, gy }, i) => [`${gx}:${gy}`, i]));
    const index = (gx, gy) => byKey.get(`${gx}:${gy}`);
    const offsets = [[-1, 0], [1, 0], [0, -1], [0, 1]];
    const fittedX = restX.slice(), fittedY = restY.slice();
    let fitted = 0, originalGap = 0, fittedGap = 0;
    const area = (x, y, a, b, c) => (x[b] - x[a]) * (y[c] - y[a]) - (x[c] - x[a]) * (y[b] - y[a]);
    const triangles = [];
    const squares = new Set();
    for (const { gx, gy } of points) {
      for (const dx of [-1, 0]) {
        for (const dy of [-1, 0]) squares.add(`${gx + dx}:${gy + dy}`);
      }
    }
    for (const key of squares) {
      const [gx, gy] = key.split(":").map(Number);
      const corners = [index(gx, gy), index(gx + 1, gy), index(gx + 1, gy + 1), index(gx, gy + 1)];
      const occupied = corners.filter(corner => corner != null);
      if (occupied.length === 3) triangles.push(occupied);
      else if (occupied.length === 4) {
        for (let j = 0; j < 4; j++) triangles.push([corners[j], corners[(j + 1) % 4], corners[(j + 2) % 4]]);
      }
    }
    for (let i = 0; i < points.length; i++) {
      const { gx, gy } = points[i];
      const exposed = offsets.some(([dx, dy]) => {
        if (index(gx + dx, gy + dy) != null) return false;
        return !mask.negativeSpace || mask.voidMask.contains(points[i].x + step * dx, points[i].y + step * dy);
      });
      if (!exposed) continue;
      const nearest = proximity(restX[i], restY[i], loops, step * 1.2);
      if (!nearest || nearest.distance < 0.01) continue;
      // Preserve node ordering and the rest lattice density at narrow tips.
      const weight = Math.min(0.76, step * 0.34 / nearest.distance);
      fittedX[i] += weight * (nearest.x - restX[i]);
      fittedY[i] += weight * (nearest.y - restY[i]);
      fitted++;
      originalGap += nearest.distance;
      fittedGap += (1 - weight) * nearest.distance;
    }
    if (!fitted) return null;
    let weight = 1, minimumAreaRatio = 1;
    while (true) {
      minimumAreaRatio = triangles.reduce((minimum, [a, b, c]) =>
        Math.min(minimum, area(fittedX, fittedY, a, b, c) / area(restX, restY, a, b, c)), 1);
      if (minimumAreaRatio >= 0.34) break;
      weight *= 0.5;
      for (let i = 0; i < points.length; i++) {
        fittedX[i] = (restX[i] + fittedX[i]) * 0.5;
        fittedY[i] = (restY[i] + fittedY[i]) * 0.5;
      }
    }
    restX.set(fittedX);
    restY.set(fittedY);
    return { fitted, minimumAreaRatio, gapBefore: originalGap / fitted, gapAfter: (originalGap + weight * (fittedGap - originalGap)) / fitted };
  }

  root.NumeralGeometry = { contours, proximity, fitLattice };
})(globalThis);
