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

  function trace(ctx, loops, width, height, exterior = false) {
    ctx.beginPath();
    if (exterior) ctx.rect(0, 0, width, height);
    for (const loop of loops || []) {
      if (!loop.length) continue;
      ctx.moveTo(loop[0].x, loop[0].y);
      for (let i = 1; i < loop.length; i++) ctx.lineTo(loop[i].x, loop[i].y);
      ctx.closePath();
    }
  }

  function clip(ctx, mask, width, height, exterior = false) {
    if (!mask.contours) return false;
    trace(ctx, mask.contours, width, height, exterior);
    ctx.clip("evenodd");
    return true;
  }

  function contains(x, y, loops) {
    let inside = false;
    for (const points of loops || []) {
      for (let i = 0; i < points.length; i++) {
        const a = points[i], b = points[(i + 1) % points.length];
        if ((a.y > y) !== (b.y > y)
          && x < a.x + (y - a.y) / (b.y - a.y) * (b.x - a.x)) inside = !inside;
      }
    }
    return inside;
  }

  const cross = (a, b, c) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);

  function pointInTriangle(point, a, b, c) {
    const ab = cross(a, b, point), bc = cross(b, c, point), ca = cross(c, a, point);
    return (ab >= -1e-8 && bc >= -1e-8 && ca >= -1e-8)
      || (ab <= 1e-8 && bc <= 1e-8 && ca <= 1e-8);
  }

  function segmentIntersection(a, b, c, d) {
    const r = { x: b.x - a.x, y: b.y - a.y };
    const s = { x: d.x - c.x, y: d.y - c.y };
    const denominator = r.x * s.y - r.y * s.x;
    if (Math.abs(denominator) < 1e-10) return null;
    const dx = c.x - a.x, dy = c.y - a.y;
    const t = (dx * s.y - dy * s.x) / denominator;
    const u = (dx * r.y - dy * r.x) / denominator;
    if (t < -1e-9 || t > 1 + 1e-9 || u < -1e-9 || u > 1 + 1e-9) return null;
    return { x: a.x + t * r.x, y: a.y + t * r.y };
  }

  function polygonArea(points) {
    let area = 0;
    for (let i = 0; i < points.length; i++) {
      const a = points[i], b = points[(i + 1) % points.length];
      area += a.x * b.y - b.x * a.y;
    }
    return area / 2;
  }

  function triangulatePolygon(points, keep) {
    const polygon = [...points];
    const triangles = [];
    const orientation = Math.sign(polygonArea(polygon)) || 1;
    const insideEar = (point, a, b, c) => {
      const ab = cross(a, b, point) * orientation;
      const bc = cross(b, c, point) * orientation;
      const ca = cross(c, a, point) * orientation;
      return ab > 1e-8 && bc > 1e-8 && ca > 1e-8;
    };
    let guard = polygon.length * polygon.length;
    while (polygon.length > 3 && guard-- > 0) {
      let clipped = false;
      for (let i = 0; i < polygon.length; i++) {
        const a = polygon[(i + polygon.length - 1) % polygon.length];
        const b = polygon[i];
        const c = polygon[(i + 1) % polygon.length];
        if (cross(a, b, c) * orientation <= 1e-8) continue;
        if (polygon.some((point, index) => index !== i
          && index !== (i + 1) % polygon.length
          && index !== (i + polygon.length - 1) % polygon.length
          && insideEar(point, a, b, c))) continue;
        const center = { x: (a.x + b.x + c.x) / 3, y: (a.y + b.y + c.y) / 3 };
        if (keep(center)) triangles.push([a, b, c]);
        polygon.splice(i, 1);
        clipped = true;
        break;
      }
      if (!clipped) break;
    }
    if (polygon.length === 3) {
      const center = {
        x: (polygon[0].x + polygon[1].x + polygon[2].x) / 3,
        y: (polygon[0].y + polygon[1].y + polygon[2].y) / 3
      };
      if (keep(center)) triangles.push([polygon[0], polygon[1], polygon[2]]);
    }
    return triangles;
  }

  function clippedTriangle(triangle, loops, exterior, segments) {
    const keep = point => contains(point.x, point.y, loops) !== exterior;
    const candidates = triangle.filter(point => (point.inside ?? keep(point)) !== exterior)
      .map(({ x, y }) => ({ x, y }));
    for (const segment of segments) {
      for (const point of [segment.a, segment.b]) {
        if (pointInTriangle(point, ...triangle)) candidates.push({ x: point.x, y: point.y });
      }
      for (let edge = 0; edge < 3; edge++) {
        const intersection = segmentIntersection(
          triangle[edge], triangle[(edge + 1) % 3], segment.a, segment.b
        );
        if (intersection) candidates.push(intersection);
      }
    }
    const unique = [];
    for (const point of candidates) {
      if (!unique.some(candidate => Math.hypot(candidate.x - point.x, candidate.y - point.y) < 1e-6)) unique.push(point);
    }
    if (unique.length < 3) {
      const center = {
        x: (triangle[0].x + triangle[1].x + triangle[2].x) / 3,
        y: (triangle[0].y + triangle[1].y + triangle[2].y) / 3
      };
      return keep(center) ? [triangle] : [];
    }
    const center = unique.reduce((sum, point) => ({ x: sum.x + point.x, y: sum.y + point.y }), { x: 0, y: 0 });
    center.x /= unique.length;
    center.y /= unique.length;
    unique.sort((a, b) => Math.atan2(a.y - center.y, a.x - center.x)
      - Math.atan2(b.y - center.y, b.x - center.x));
    return triangulatePolygon(unique, keep);
  }

  // A field value lives on each returned control volume. Full cells remain
  // rectangular; only cells crossed by the canonical outline are split into
  // exact piecewise-linear triangles. Solvers and renderers therefore share
  // one index and one boundary instead of projecting onto a second skin.
  function indexContours(loops, width, height, columns, rows) {
    const cellWidth = width / columns, cellHeight = height / rows;
    const cornerInside = new Uint8Array((columns + 1) * (rows + 1));
    for (let row = 0; row <= rows; row++) for (let column = 0; column <= columns; column++) {
      cornerInside[row * (columns + 1) + column] = Number(contains(column * cellWidth, row * cellHeight, loops));
    }
    const segmentsByCell = Array.from({ length: columns * rows }, () => []);
    for (const loop of loops) for (let i = 0; i < loop.length; i++) {
      const segment = { a: loop[i], b: loop[(i + 1) % loop.length] };
      const left = Math.max(0, Math.min(columns - 1, Math.floor(Math.min(segment.a.x, segment.b.x) / cellWidth)));
      const right = Math.max(0, Math.min(columns - 1, Math.floor(Math.max(segment.a.x, segment.b.x) / cellWidth)));
      const top = Math.max(0, Math.min(rows - 1, Math.floor(Math.min(segment.a.y, segment.b.y) / cellHeight)));
      const bottom = Math.max(0, Math.min(rows - 1, Math.floor(Math.max(segment.a.y, segment.b.y) / cellHeight)));
      for (let row = top; row <= bottom; row++) for (let column = left; column <= right; column++) {
        segmentsByCell[row * columns + column].push(segment);
      }
    }
    return { cornerInside, segmentsByCell };
  }

  function buildConformingDomain(loops, width, height, columns, rows, exterior, index) {
    const cellWidth = width / columns, cellHeight = height / rows;
    const cellArea = cellWidth * cellHeight;
    const active = new Uint8Array(columns * rows);
    const full = new Uint8Array(active.length);
    const area = new Float32Array(active.length);
    const elements = new Array(active.length);
    const boundary = new Uint8Array(active.length);
    for (let row = 0; row < rows; row++) {
      for (let column = 0; column < columns; column++) {
        const cell = row * columns + column;
        const segments = index.segmentsByCell[cell];
        const stride = columns + 1;
        const cornerStates = [
          index.cornerInside[row * stride + column],
          index.cornerInside[row * stride + column + 1],
          index.cornerInside[(row + 1) * stride + column + 1],
          index.cornerInside[(row + 1) * stride + column]
        ];
        if (!segments.length && cornerStates.every(state => state === cornerStates[0])) {
          const included = Boolean(cornerStates[0]) !== exterior;
          area[cell] = Number(included);
          active[cell] = Number(included);
          full[cell] = Number(included);
          continue;
        }
        const left = column * cellWidth, top = row * cellHeight;
        const a = { x: left, y: top, inside: Boolean(cornerStates[0]) };
        const b = { x: left + cellWidth, y: top, inside: Boolean(cornerStates[1]) };
        const c = { x: left + cellWidth, y: top + cellHeight, inside: Boolean(cornerStates[2]) };
        const d = { x: left, y: top + cellHeight, inside: Boolean(cornerStates[3]) };
        const clipped = [
          ...clippedTriangle([a, b, c], loops, exterior, segments),
          ...clippedTriangle([a, c, d], loops, exterior, segments)
        ];
        const volume = clipped.reduce((sum, triangle) => sum + Math.abs(polygonArea(triangle)), 0);
        area[cell] = Math.min(1, volume / cellArea);
        if (area[cell] <= 1e-5) continue;
        active[cell] = 1;
        if (area[cell] >= 1 - 1e-5) full[cell] = 1;
        else {
          boundary[cell] = 1;
          elements[cell] = clipped;
        }
      }
    }
    return {
      width, height, columns, rows, cellWidth, cellHeight,
      active, full, area, elements, boundary, contours: loops, exterior
    };
  }

  const conformingGridCache = new WeakMap();

  function conformingGridPair(loops, width, height, columns, rows) {
    const key = `${width}:${height}:${columns}:${rows}`;
    let cache = conformingGridCache.get(loops);
    if (!cache) {
      cache = new Map();
      conformingGridCache.set(loops, cache);
    }
    if (cache.has(key)) return cache.get(key);
    const index = indexContours(loops, width, height, columns, rows);
    const material = buildConformingDomain(loops, width, height, columns, rows, false, index);
    const exterior = buildConformingDomain(loops, width, height, columns, rows, true, index);
    for (let cell = 0; cell < material.active.length; cell++) {
      const total = material.area[cell] + exterior.area[cell];
      if (total > 1e-8) {
        material.area[cell] /= total;
        exterior.area[cell] = 1 - material.area[cell];
      } else {
        const column = cell % columns, row = Math.floor(cell / columns);
        const inside = contains((column + 0.5) * material.cellWidth, (row + 0.5) * material.cellHeight, loops);
        material.area[cell] = inside ? 1 : 0;
        exterior.area[cell] = inside ? 0 : 1;
      }
      for (const domain of [material, exterior]) {
        domain.active[cell] = Number(domain.area[cell] > 1e-5);
        domain.full[cell] = Number(domain.area[cell] >= 1 - 1e-5);
        domain.boundary[cell] = Number(domain.active[cell] && !domain.full[cell]);
      }
    }
    const result = { material, exterior };
    cache.set(key, result);
    return result;
  }

  function conformingGrid(loops, width, height, columns, rows, exterior = false) {
    const pair = conformingGridPair(loops, width, height, columns, rows);
    return exterior ? pair.exterior : pair.material;
  }

  const rasterCaches = new WeakMap();

  function rasterCache(mesh) {
    let cache = rasterCaches.get(mesh);
    if (cache) return cache;
    const mask = document.createElement("canvas");
    mask.width = mesh.columns;
    mask.height = mesh.rows;
    const maskContext = mask.getContext("2d");
    const pixels = maskContext.createImageData(mesh.columns, mesh.rows);
    for (let cell = 0; cell < mesh.full.length; cell++) {
      if (mesh.full[cell]) pixels.data[cell * 4 + 3] = 255;
    }
    maskContext.putImageData(pixels, 0, 0);
    const interior = document.createElement("canvas");
    interior.width = mesh.columns;
    interior.height = mesh.rows;
    cache = { mask, interior, context: interior.getContext("2d", { willReadFrequently: true }) };
    rasterCaches.set(mesh, cache);
    return cache;
  }

  function traceTriangle(ctx, triangle, scaleX, scaleY, originX, originY) {
    ctx.moveTo(originX + triangle[0].x * scaleX, originY + triangle[0].y * scaleY);
    ctx.lineTo(originX + triangle[1].x * scaleX, originY + triangle[1].y * scaleY);
    ctx.lineTo(originX + triangle[2].x * scaleX, originY + triangle[2].y * scaleY);
    ctx.closePath();
  }

  // Paint the Cartesian interior as complete control volumes, then paint every
  // cut boundary volume from its actual triangles. Nothing is hidden by a
  // glyph-shaped canvas clip: the visible edge is the mesh edge itself.
  function paintConformingRaster(ctx, source, mesh, width = mesh.width, height = mesh.height,
    originX = 0, originY = 0) {
    if (!mesh || source.width !== mesh.columns || source.height !== mesh.rows) return false;
    const cache = rasterCache(mesh);
    cache.context.clearRect(0, 0, mesh.columns, mesh.rows);
    cache.context.globalCompositeOperation = "source-over";
    cache.context.drawImage(source, 0, 0);
    cache.context.globalCompositeOperation = "destination-in";
    cache.context.drawImage(cache.mask, 0, 0);
    cache.context.globalCompositeOperation = "source-over";

    ctx.save();
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(cache.interior, originX, originY, width, height);
    ctx.restore();

    const pixels = source.getContext("2d", { willReadFrequently: true })
      .getImageData(0, 0, mesh.columns, mesh.rows).data;
    const scaleX = width / mesh.width;
    const scaleY = height / mesh.height;
    let renderedElements = 0;
    for (let cell = 0; cell < mesh.boundary.length; cell++) {
      if (!mesh.boundary[cell]) continue;
      const offset = cell * 4;
      const alpha = pixels[offset + 3];
      if (!alpha) continue;
      ctx.fillStyle = `rgba(${pixels[offset]}, ${pixels[offset + 1]}, ${pixels[offset + 2]}, ${alpha / 255})`;
      ctx.beginPath();
      for (const triangle of mesh.elements[cell] || []) {
        traceTriangle(ctx, triangle, scaleX, scaleY, originX, originY);
        renderedElements++;
      }
      ctx.fill();
    }
    mesh.renderedAsElements = true;
    mesh.renderedBoundaryElementCount = renderedElements;
    mesh.renderingModel = "full-control-volumes-plus-boundary-elements";
    return true;
  }

  function paintConformingCells(ctx, mesh, styleAt, originX = 0, originY = 0,
    width = mesh.width, height = mesh.height) {
    const scaleX = width / mesh.width;
    const scaleY = height / mesh.height;
    let renderedElements = 0;
    for (let cell = 0; cell < mesh.active.length; cell++) {
      if (!mesh.active[cell]) continue;
      const style = styleAt(cell);
      if (!style) continue;
      ctx.fillStyle = style;
      if (mesh.full[cell]) {
        const column = cell % mesh.columns;
        const row = Math.floor(cell / mesh.columns);
        ctx.fillRect(
          originX + column * mesh.cellWidth * scaleX,
          originY + row * mesh.cellHeight * scaleY,
          mesh.cellWidth * scaleX,
          mesh.cellHeight * scaleY
        );
        continue;
      }
      ctx.beginPath();
      for (const triangle of mesh.elements[cell] || []) {
        traceTriangle(ctx, triangle, scaleX, scaleY, originX, originY);
        renderedElements++;
      }
      ctx.fill();
    }
    mesh.renderedAsElements = true;
    mesh.renderedBoundaryElementCount = renderedElements;
    mesh.renderingModel = "full-control-volumes-plus-boundary-elements";
    return true;
  }

  // Rectilinear apparatus extensions (headers, trunks, reservoirs) remain
  // legitimate full grid cells. Draw only explicitly owned runs so they can
  // join a conforming numeral mesh without a second clipping silhouette.
  function paintGridRaster(ctx, source, region, columns, rows, width, height) {
    const cellWidth = width / columns;
    const cellHeight = height / rows;
    ctx.save();
    ctx.imageSmoothingEnabled = false;
    for (let row = 0; row < rows; row++) {
      let start = -1;
      for (let column = 0; column <= columns; column++) {
        const active = column < columns && region[row * columns + column];
        if (active && start < 0) start = column;
        if (active || start < 0) continue;
        ctx.drawImage(
          source, start, row, column - start, 1,
          start * cellWidth, row * cellHeight, (column - start) * cellWidth, cellHeight
        );
        start = -1;
      }
    }
    ctx.restore();
  }

  function fitLattice(points, restX, restY, mask, step) {
    const loops = (mask.voidMask || mask).contours;
    if (!loops) return null;
    const byKey = new Map(points.map(({ gx, gy }, i) => [`${gx}:${gy}`, i]));
    const index = (gx, gy) => byKey.get(`${gx}:${gy}`);
    const offsets = [[-1, 0], [1, 0], [0, -1], [0, 1]];
    const fittedX = restX.slice(), fittedY = restY.slice();
    let fitted = 0, originalGap = 0;
    const boundary = [];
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
      // Land the display/solver skin on the authored contour. The area test
      // below backs the whole fit away uniformly if a narrow tip would invert
      // or nearly collapse an adjacent triangular element.
      fittedX[i] = nearest.x;
      fittedY[i] = nearest.y;
      fitted++;
      boundary.push(i);
      originalGap += nearest.distance;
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
    const fittedGap = boundary.reduce((sum, index) =>
      sum + (proximity(fittedX[index], fittedY[index], loops)?.distance || 0), 0);
    return { fitted, minimumAreaRatio, fitWeight: weight,
      gapBefore: originalGap / fitted, gapAfter: fittedGap / fitted };
  }

  root.NumeralGeometry = {
    contours, proximity, trace, clip, contains, conformingGrid, conformingGridPair, fitLattice,
    paintConformingRaster, paintConformingCells, paintGridRaster
  };
})(globalThis);
