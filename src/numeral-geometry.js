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

  function crossesRay(x, y, a, b) {
    return (a.y > y) !== (b.y > y) && x < a.x + (y - a.y) / (b.y - a.y) * (b.x - a.x);
  }

  function contains(x, y, loops) {
    let inside = false;
    for (const points of loops || []) {
      for (let i = 0; i < points.length; i++) {
        const a = points[i], b = points[(i + 1) % points.length];
        if (crossesRay(x, y, a, b)) inside = !inside;
      }
    }
    return inside;
  }

  function prepareContains(loops) {
    const bandHeight = 8;
    const bands = new Map();
    for (const points of loops) {
      for (let index = 0; index < points.length; index++) {
        const a = points[index], b = points[(index + 1) % points.length];
        if (a.y === b.y) continue;
        const first = Math.floor(Math.min(a.y, b.y) / bandHeight);
        const last = Math.floor(Math.max(a.y, b.y) / bandHeight);
        const edge = { a, b };
        // Repeated contact probes need only the exact edges that can cross this ray.
        for (let band = first; band <= last; band++) {
          if (!bands.has(band)) bands.set(band, []);
          bands.get(band).push(edge);
        }
      }
    }
    return (x, y) => {
      const edges = bands.get(Math.floor(y / bandHeight));
      if (!edges) return false;
      let inside = false;
      for (const { a, b } of edges) {
        if (crossesRay(x, y, a, b)) inside = !inside;
      }
      return inside;
    };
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

  function clippedTriangle(triangle, loops, exterior, segments) {
    // Partition into convex pieces before classifying. Sorting intersections by
    // angle joins unrelated boundary runs at concave tips and loses triangles.
    let pieces = [triangle];
    for (const { a, b } of segments) {
      if (!pointInTriangle(a, ...triangle) && !pointInTriangle(b, ...triangle)
        && !triangle.some((point, i) => segmentIntersection(point, triangle[(i + 1) % 3], a, b))) continue;
      const next = [];
      for (const polygon of pieces) {
        const distances = polygon.map(point => cross(a, b, point));
        if (!distances.some(value => value > 1e-10) || !distances.some(value => value < -1e-10)) {
          next.push(polygon);
          continue;
        }
        const positive = [], negative = [];
        for (let i = 0; i < polygon.length; i++) {
          const point = polygon[i], following = polygon[(i + 1) % polygon.length];
          const distance = distances[i], after = distances[(i + 1) % polygon.length];
          if (distance >= 0) positive.push(point);
          if (distance <= 0) negative.push(point);
          if ((distance > 0 && after < 0) || (distance < 0 && after > 0)) {
            const t = distance / (distance - after);
            const intersection = { x: point.x + t * (following.x - point.x),
              y: point.y + t * (following.y - point.y) };
            positive.push(intersection);
            negative.push(intersection);
          }
        }
        for (const part of [positive, negative]) {
          if (part.length >= 3 && Math.abs(polygonArea(part)) > 1e-10) next.push(part);
        }
      }
      pieces = next;
    }
    const triangles = [];
    for (const polygon of pieces) {
      const center = polygon.reduce((sum, point) => ({
        x: sum.x + point.x / polygon.length, y: sum.y + point.y / polygon.length
      }), { x: 0, y: 0 });
      if (contains(center.x, center.y, loops) === exterior) continue;
      for (let i = 1; i < polygon.length - 1; i++) {
        if (Math.abs(cross(polygon[0], polygon[i], polygon[i + 1])) > 1e-10) {
          triangles.push([polygon[0], polygon[i], polygon[i + 1]]);
        }
      }
    }
    return triangles;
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

  const meshPaths = new WeakMap();

  function traceCellBoundary(path, triangles) {
    const key = point => `${Math.round(point.x * 1e7)},${Math.round(point.y * 1e7)}`;
    const vertices = [...new Map(triangles.flat().map(point => [key(point), point])).values()];
    const edges = new Map();
    for (const triangle of triangles) {
      const points = cross(...triangle) >= 0 ? triangle : [triangle[0], triangle[2], triangle[1]];
      for (let i = 0; i < 3; i++) {
        const a = points[i], b = points[(i + 1) % 3];
        const dx = b.x - a.x, dy = b.y - a.y, length2 = dx * dx + dy * dy;
        if (length2 < 1e-16) continue;
        const cuts = vertices.map(point => ({ point,
          t: ((point.x - a.x) * dx + (point.y - a.y) * dy) / length2 }))
          .filter(({ point, t }) => t >= -1e-8 && t <= 1 + 1e-8
            && Math.abs(cross(a, b, point)) < 1e-7 * Math.sqrt(length2))
          .sort((a, b) => a.t - b.t);
        for (let j = 1; j < cuts.length; j++) {
          const from = cuts[j - 1].point, to = cuts[j].point;
          const first = key(from), last = key(to);
          if (first === last) continue;
          if (!edges.delete(`${last}:${first}`)) edges.set(`${first}:${last}`, { from, to, first, last });
        }
      }
    }
    const outgoing = new Map([...edges.values()].map(edge => [edge.first, edge]));
    for (const first of outgoing.values()) {
      if (first.visited) continue;
      path.moveTo(first.from.x, first.from.y);
      let edge = first;
      do {
        edge.visited = true;
        path.lineTo(edge.to.x, edge.to.y);
        edge = outgoing.get(edge.last);
      } while (edge && !edge.visited);
      path.closePath();
    }
  }

  function traceTriangle(ctx, triangle, scaleX, scaleY, originX, originY) {
    const [a, b, c] = cross(...triangle) >= 0 ? triangle : [triangle[0], triangle[2], triangle[1]];
    ctx.moveTo(originX + a.x * scaleX, originY + a.y * scaleY);
    ctx.lineTo(originX + b.x * scaleX, originY + b.y * scaleY);
    ctx.lineTo(originX + c.x * scaleX, originY + c.y * scaleY);
    ctx.closePath();
  }

  function meshPath(mesh) {
    if (meshPaths.has(mesh)) return meshPaths.get(mesh);
    const path = new Path2D();
    let renderedElements = 0;
    for (let row = 0; row < mesh.rows; row++) {
      let start = -1;
      for (let column = 0; column <= mesh.columns; column++) {
        const cell = row * mesh.columns + column;
        const full = column < mesh.columns && mesh.full[cell];
        if (full && start < 0) start = column;
        if (!full && start >= 0) {
          path.rect(start * mesh.cellWidth, row * mesh.cellHeight,
            (column - start) * mesh.cellWidth, mesh.cellHeight);
          start = -1;
        }
        if (column === mesh.columns || !mesh.boundary[cell]) continue;
        const triangles = mesh.elements[cell] || [];
        // Remove internal edges, including T junctions between partitions,
        // before Canvas rasterizes the union. Otherwise analytic antialiasing
        // can leave a partially covered pixel at a triangle junction.
        traceCellBoundary(path, triangles);
        renderedElements += triangles.length;
      }
    }
    mesh.renderedBoundaryElementCount = renderedElements;
    meshPaths.set(mesh, path);
    return path;
  }

  // A manifold cell owns its whole volume, including any overlapping numeral
  // fragment. The union is painted and used for streamline coverage only once.
  function withGridRegion(mesh, region) {
    const result = { ...mesh, active: mesh.active.slice(), full: mesh.full.slice(),
      boundary: mesh.boundary.slice(), area: mesh.area.slice(), elements: mesh.elements.slice() };
    for (let cell = 0; cell < region.length; cell++) {
      if (!region[cell]) continue;
      result.active[cell] = result.full[cell] = result.area[cell] = 1;
      result.boundary[cell] = 0;
      result.elements[cell] = undefined;
    }
    return result;
  }

  function sharedFaceFractions(mesh) {
    const { columns, rows, cellWidth, cellHeight, active, full, elements } = mesh;
    const east = new Float32Array(active.length);
    const south = new Float32Array(active.length);
    function coverage(cell, axis, at, lengthAxis, length) {
      if (full[cell]) return 1;
      let span = 0;
      for (const triangle of elements[cell] || []) {
        for (let i = 0; i < 3; i++) {
          const a = triangle[i], b = triangle[(i + 1) % 3];
          if (Math.abs(a[axis] - at) < 1e-7 && Math.abs(b[axis] - at) < 1e-7) {
            span += Math.abs(a[lengthAxis] - b[lengthAxis]);
          }
        }
      }
      return Math.min(1, span / length);
    }
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < columns; x++) {
        const cell = y * columns + x;
        if (!active[cell]) continue;
        if (x + 1 < columns && active[cell + 1]) {
          const at = (x + 1) * cellWidth;
          east[cell] = Math.min(coverage(cell, "x", at, "y", cellHeight),
            coverage(cell + 1, "x", at, "y", cellHeight));
        }
        if (y + 1 < rows && active[cell + columns]) {
          const at = (y + 1) * cellHeight;
          south[cell] = Math.min(coverage(cell, "y", at, "x", cellWidth),
            coverage(cell + columns, "y", at, "x", cellWidth));
        }
      }
    }
    return { east, south };
  }

  const rasterHalos = new WeakMap();

  function extendFieldToWall(mesh, { data }) {
    let halo = rasterHalos.get(mesh);
    if (!halo) {
      const { active, columns, rows } = mesh;
      halo = [];
      for (let y = 0; y < rows; y++) {
        for (let x = 0; x < columns; x++) {
          const cell = y * columns + x;
          if (active[cell]) continue;
          const neighbors = [];
          for (let ny = Math.max(0, y - 1); ny <= Math.min(rows - 1, y + 1); ny++) {
            for (let nx = Math.max(0, x - 1); nx <= Math.min(columns - 1, x + 1); nx++) {
              const adjacent = ny * columns + nx;
              if (active[adjacent]) neighbors.push(adjacent * 4);
            }
          }
          if (neighbors.length) halo.push([cell * 4, neighbors]);
        }
      }
      rasterHalos.set(mesh, halo);
    }
    // Extend color by one sample for interpolation at the wall. The cut-cell
    // path still clips the final paint at exactly the physical boundary.
    for (const [offset, neighbors] of halo) {
      let red = 0, green = 0, blue = 0, alpha = 0;
      for (const i of neighbors) {
        const coverage = data[i + 3];
        red += data[i] * coverage;
        green += data[i + 1] * coverage;
        blue += data[i + 2] * coverage;
        alpha += coverage;
      }
      if (alpha > 0) {
        data[offset] = red / alpha;
        data[offset + 1] = green / alpha;
        data[offset + 2] = blue / alpha;
      }
      data[offset + 3] = alpha / neighbors.length;
    }
  }

  // Apply the mesh's combined coverage once. Separately compositing the raster
  // interior and translucent edge elements creates antialiasing seams between
  // control volumes; the compound path has only the physical domain boundary.
  function paintConformingRaster(ctx, source, mesh, width = mesh.width, height = mesh.height,
    originX = 0, originY = 0, smoothInterior = true) {
    if (!mesh || source.width !== mesh.columns || source.height !== mesh.rows) return false;
    ctx.save();
    ctx.translate(originX, originY);
    ctx.scale(width / mesh.width, height / mesh.height);
    ctx.clip(meshPath(mesh));
    ctx.imageSmoothingEnabled = smoothInterior;
    // Interpolate full-screen fields without high-quality resampling at
    // display resolution. The conforming clip still sets the numeral edge.
    if (smoothInterior) ctx.imageSmoothingQuality = mesh.exterior ? "low" : "high";
    ctx.drawImage(source, 0, 0, mesh.width, mesh.height);
    ctx.restore();
    mesh.renderedAsElements = true;
    mesh.renderingModel = "single-pass-conforming-volume-union";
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

  const gridRasterPaths = new WeakMap();

  // The manifold owns whole cells. Clip their union and sample the field
  // across row and column boundaries in a single pass.
  function paintGridRaster(ctx, source, region, columns, rows, width, height) {
    let path = gridRasterPaths.get(region);
    if (!path) {
      path = new Path2D();
      for (let row = 0; row < rows; row++) {
        let start = -1;
        for (let column = 0; column <= columns; column++) {
          const active = column < columns && region[row * columns + column];
          if (active && start < 0) start = column;
          if (active || start < 0) continue;
          path.rect(start, row, column - start, 1);
          start = -1;
        }
      }
      gridRasterPaths.set(region, path);
    }
    ctx.save();
    ctx.scale(width / columns, height / rows);
    ctx.clip(path);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "low";
    ctx.drawImage(source, 0, 0, columns, rows);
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
    contours, proximity, trace, clip, contains, prepareContains, conformingGrid, conformingGridPair, fitLattice,
    paintConformingRaster, meshPath, withGridRegion, paintConformingCells, paintGridRaster,
    sharedFaceFractions, extendFieldToWall
  };
})(globalThis);
