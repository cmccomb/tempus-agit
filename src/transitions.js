(function (root, factory) {
  const api = factory(root.ChronoCore, root.ChronoSmoothContours);
  if (typeof module === "object" && module.exports) module.exports = api;
  root.ChronoTransitions = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (Core, Smooth) {
  "use strict";

  // Times are elapsed display milliseconds at a selection boundary.
  const revealMs = 4700;
  const durationMs = 6700;
  const digitMorphMs = 820;
  const digitDurationMs = 1180;
  const mix = (a, b, t) => a + (b - a) * t;
  const rimWidth = 1.4;
  // The ink underlay separates the fine boundary from moving field pixels.
  const rimBacking = 3.4;
  const rimCache = new WeakMap();

  function sampledGrid(mask, w, h, cellWidth, cellHeight, originX = 0, originY = 0) {
    const columns = Math.ceil((w - originX) / cellWidth);
    const rows = Math.ceil((h - originY) / cellHeight);
    const active = new Uint8Array(columns * rows);
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < columns; x++) {
        active[y * columns + x] = mask.contains(originX + (x + 0.5) * cellWidth, originY + (y + 0.5) * cellHeight);
      }
    }
    return { columns, rows, active, cellWidth, cellHeight, originX, originY };
  }

  function latticeDomain(mesh, slotAt) {
    const { state, renderX, renderY, step, negative } = mesh;
    // Use actual occupied lattice sites. A solver can dilate a specimen or
    // cut stencil apertures before meshing, independently of the text mask.
    const points = state.mesh.points;
    const left = Math.min(...points.map(p => p.gx)), right = Math.max(...points.map(p => p.gx));
    const top = Math.min(...points.map(p => p.gy)), bottom = Math.max(...points.map(p => p.gy));
    const columns = points.length ? right - left + 1 : 0;
    const rows = points.length ? bottom - top + 1 : 0;
    const first = points[0];
    const originX = first ? first.x - (first.gx - left + 0.5) * step : 0;
    const originY = first ? first.y - (first.gy - top + 0.5) * step : 0;
    const active = new Uint8Array(columns * rows);
    // For the rectangular perforated plate, the empty sites inside its
    // perimeter are the numeral apertures, including their material islands.
    if (negative) active.fill(1);
    const grid = { columns, rows, active, cellWidth: step, cellHeight: step, originX, originY };
    const joints = new Map();
    const failedNeighbors = new Map();
    for (const { ia, ib, damage } of state.bonds) {
      if (damage < 0.985) continue;
      if (!failedNeighbors.has(ia)) failedNeighbors.set(ia, new Set());
      failedNeighbors.get(ia).add(ib);
    }
    const nodes = state.mesh.points.map((point, i) => {
      const cell = (point.gy - top) * columns + point.gx - left;
      joints.set(cell, i);
      active[cell] = negative ? 0 : 1;
      const x = state.restX[i];
      const y = state.restY[i];
      return { x, y, dx: renderX(i) - x, dy: renderY(i) - y, key: `${point.gx}:${point.gy}`, slot: slotAt(point.x) };
    });
    // Pull the sampled skin onto the perimeter joints. In a perforated plate
    // those joints belong to the material *outside* each numeral-shaped void.
    grid.vertex = (gx, gy, adjacent) => {
      const x = originX + gx * step;
      const y = originY + gy * step;
      const indices = adjacent.filter(cell => joints.has(cell)).map(cell => joints.get(cell));
      const broken = indices.some(i => indices.some(j => failedNeighbors.get(i)?.has(j)));
      const touching = indices.map(i => nodes[i]);
      if (!touching.length) return { x, y, dx: 0, dy: 0 };
      const mean = key => touching.reduce((sum, node) => sum + node[key], 0) / touching.length;
      return { x: mix(x, mean("x"), 0.88), y: mix(y, mean("y"), 0.88), dx: mean("dx"), dy: mean("dy"), broken };
    };
    const members = negative ? state.bonds : state.bonds.filter(bond =>
      slotAt(nodes[bond.ia].x) != null && slotAt(nodes[bond.ib].x) != null);
    const skinNodes = new Map();
    for (let cell = 0; cell < active.length; cell++) {
      if (!active[cell]) continue;
      const gx = cell % columns, gy = Math.floor(cell / columns);
      const x = originX + (gx + 0.5) * step, y = originY + (gy + 0.5) * step;
      const slot = slotAt(x);
      if (slot == null) continue;
      if (!negative) {
        const index = joints.get(cell);
        skinNodes.set(cell, { key: nodes[index].key, index, x, y, dx: renderX(index) - x, dy: renderY(index) - y, slot });
      } else {
        const adjacent = [cell - columns, cell + columns, gx > 0 ? cell - 1 : -1, gx + 1 < columns ? cell + 1 : -1];
        const material = adjacent.filter(next => joints.has(next)).map(next => nodes[joints.get(next)]);
        const displacement = axis => material.reduce((sum, node) => sum + node[axis], 0) / Math.max(1, material.length);
        skinNodes.set(cell, { key: `${gx + left}:${gy + top}`, x, y, dx: displacement("dx"), dy: displacement("dy"), slot });
      }
    }

    // Split occupied lattice squares along a real diagonal. A partial square
    // with three native joints contributes its one complete right triangle.
    const triangles = [];
    for (let gy = 0; gy + 1 < rows; gy++) {
      for (let gx = 0; gx + 1 < columns; gx++) {
        const cell = gy * columns + gx;
        const corners = [cell, cell + 1, cell + columns + 1, cell + columns];
        const occupied = corners.filter(index => skinNodes.has(index));
        if (occupied.length < 3) continue;
        const faces = occupied.length === 3 ? [occupied]
          : [[corners[0], corners[1], corners[2]], [corners[0], corners[2], corners[3]]];
        for (const face of faces) {
          const vertices = face.map(index => skinNodes.get(index));
          const slot = vertices[0].slot;
          if (slot == null || vertices.some(vertex => vertex.slot !== slot)) continue;
          const indices = face.map(index => joints.get(index));
          const failed = !negative && indices.some(i => indices.some(j => failedNeighbors.get(i)?.has(j)));
          triangles.push({
            vertices, slot, failed, row: vertices[0].y,
            key: vertices.map(vertex => vertex.key).sort().join("/")
          });
        }
      }
    }
    return { grid, nodes, triangles, skinNodes, memberWidth: mesh.memberWidth, bonds: members.map(bond => ({
      a: bond.ia, b: bond.ib, failed: bond.damage >= 0.985
    })) };
  }

  function triangleLoops(triangles) {
    const exterior = new Map();
    for (const { vertices } of triangles) {
      for (let i = 0; i < vertices.length; i++) {
        const from = vertices[i], to = vertices[(i + 1) % vertices.length];
        if (!exterior.delete(to.key + "/" + from.key)) exterior.set(from.key + "/" + to.key, { from, to });
      }
    }
    const byStart = new Map();
    for (const edge of exterior.values()) {
      if (!byStart.has(edge.from.key)) byStart.set(edge.from.key, new Set());
      byStart.get(edge.from.key).add(edge);
    }
    const angle = (from, to) => Math.atan2(to.y - from.y, to.x - from.x);
    const turn = (from, to) => Math.atan2(Math.sin(to - from), Math.cos(to - from));
    const loops = [];
    while (exterior.size) {
      const first = exterior.values().next().value;
      const points = [];
      let edge = first;
      while (edge) {
        const { from, to } = edge;
        points.push(from);
        byStart.get(from.key).delete(edge);
        exterior.delete(from.key + "/" + to.key);
        if (to.key === first.from.key) break;
        const incoming = angle(from, to);
        edge = Array.from(byStart.get(to.key) || []).sort((a, b) =>
          turn(incoming, angle(b.from, b.to)) - turn(incoming, angle(a.from, a.to)))[0];
      }
      if (edge && points.length >= 3) loops.push(points);
    }
    return loops;
  }

  // Walk oriented cell edges. At a diagonal contact turn right to stay on the
  // same material island. Opposite winding retains the two counters of an 8.
  function gridLoops(grid) {
    const { active, columns, rows, cellWidth, cellHeight } = grid;
    const stride = columns + 1;
    const edges = new Map();
    const add = (start, direction) => edges.set(start, (edges.get(start) || 0) | (1 << direction));
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < columns; x++) {
        const cell = y * columns + x;
        if (!active[cell]) continue;
        const corner = y * stride + x;
        if (y === 0 || !active[cell - columns]) add(corner, 0);
        if (x === columns - 1 || !active[cell + 1]) add(corner + 1, 1);
        if (y === rows - 1 || !active[cell + columns]) add(corner + stride + 1, 2);
        if (x === 0 || !active[cell - 1]) add(corner + stride, 3);
      }
    }
    const loops = [];
    const delta = [1, stride, -1, -stride];
    while (edges.size) {
      const [start, directions] = edges.entries().next().value;
      let at = start;
      let dir = [0, 1, 2, 3].find(index => directions & (1 << index));
      const loop = [];
      do {
        const x = at % stride;
        const y = Math.floor(at / stride);
        if (grid.vertex) {
          const adjacent = [];
          for (const cy of [y - 1, y]) for (const cx of [x - 1, x]) {
            if (cx >= 0 && cx < columns && cy >= 0 && cy < rows) adjacent.push(cy * columns + cx);
          }
          loop.push(grid.vertex(x, y, adjacent));
        } else {
          loop.push({ x: x * cellWidth + (grid.originX || 0), y: y * cellHeight + (grid.originY || 0), dx: 0, dy: 0 });
        }
        const remaining = edges.get(at) & ~(1 << dir);
        if (remaining) edges.set(at, remaining);
        else edges.delete(at);
        at += delta[dir];
        const choices = edges.get(at) || 0;
        dir = [(dir + 1) % 4, dir, (dir + 3) % 4].find(index => choices & (1 << index));
      } while (at !== start);
      loops.push(loop);
    }
    return loops;
  }

  function describe(points, slotAt) {
    let twiceArea = 0;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (let i = 0; i < points.length; i++) {
      const p = points[i], q = points[(i + 1) % points.length];
      twiceArea += p.x * q.y - q.x * p.y;
      minX = Math.min(minX, p.x);
      minY = Math.min(minY, p.y);
      maxX = Math.max(maxX, p.x);
      maxY = Math.max(maxY, p.y);
    }
    const x = (minX + maxX) / 2, y = (minY + maxY) / 2;
    return { points, x, y, slot: slotAt(x), hole: twiceArea < 0, area: Math.abs(twiceArea / 2) };
  }

  function capture(env) {
    if (env.rimShape) return env.rimShape;
    const { mask, w, h, geometry } = env;
    let grid, lattice, cells;
    if (geometry.mesh) {
      lattice = latticeDomain(geometry.mesh, mask.slotAt);
      grid = lattice.grid;
    } else if (geometry.grid && !geometry.wall) {
      const { columns, rows } = geometry.grid;
      grid = { columns, rows, active: geometry.active, cellWidth: w / columns, cellHeight: h / rows };
      cells = { ...grid, slotAt: mask.slotAt, shifts: geometry.shiftX
        ? Float32Array.from(grid.active, (active, index) => active ? geometry.shiftX(index) : 0)
        : null };
      if (geometry.shiftX) {
        grid.vertex = (gx, gy, adjacent) => {
          const material = adjacent.filter(cell => grid.active[cell]);
          const dx = material.reduce((sum, cell) => sum + geometry.shiftX(cell), 0) / material.length;
          return { x: gx * grid.cellWidth, y: gy * grid.cellHeight, dx, dy: 0 };
        };
      }
    } else {
      // Continuous collision walls have no display mesh. Sample only their
      // transition contour, independently of particle/contact resolution.
      const pitch = geometry.pitch || Math.max(2, Math.min(w, h) / 360);
      const origin = geometry.pitch ? Math.floor(pitch / 2) - pitch / 2 : 0;
      grid = sampledGrid(geometry.wall || mask, w, h, pitch, pitch, origin, origin);
    }
    let boundaries = lattice?.triangles.length ? triangleLoops(lattice.triangles) : gridLoops(grid);
    if (geometry.wall) {
      // Smooth over the small sampling stair steps of the contact mask. Each
      // closed loop is filtered separately so the counters stay independent.
      boundaries = boundaries.map(points => points.map((p, i) => {
        const before = points[(i + points.length - 1) % points.length];
        const after = points[(i + 1) % points.length];
        return { x: (before.x + 2 * p.x + after.x) / 4, y: (before.y + 2 * p.y + after.y) / 4, dx: 0, dy: 0 };
      }));
    }
    const loops = boundaries.map(points => describe(points, mask.slotAt)).filter(loop => loop.slot != null);
    if (geometry.plateDisplacement) {
      for (const loop of loops) {
        for (const p of loop.points) Object.assign(p, geometry.plateDisplacement(loop.slot, p.x, p.y));
      }
    }
    const particles = geometry.particles?.filter(p => p.active !== false).map(p => ({
      x: p.x, y: p.y, r: p.radius ?? 1.25, slot: mask.slotAt(p.x), accent: p.accent
    }));
    const continuum = geometry.continuum || (env.mode?.startsWith("soft") && Boolean(geometry.plateDisplacement));
    // The continuum exposes the aperture skin, which bounds a void.
    const plate = continuum && env.mode.startsWith("softvoid") && geometry.plate
      ? { ...geometry.plate, filled: false } : geometry.plate;
    return {
      loops, lattice, cells, particles, text: mask.text, particleKind: geometry.particleKind,
      wall: geometry.wall, plate, continuum, slots: mask.slots,
      steadyEdge: geometry.steadyEdge, rim: geometry.rim,
      edgeWidth: geometry.rim ? rimWidth : geometry.edgeWidth || geometry.plate?.edgeWidth || Math.max(1, Math.min(1.7, h / 710))
    };
  }

  function neighbors(index, columns, length) {
    return [
      index % columns > 0 ? index - 1 : -1,
      index % columns < columns - 1 ? index + 1 : -1,
      index - columns,
      index + columns < length ? index + columns : -1
    ];
  }

  function cellMorph(source, target) {
    const a = source.cells, b = target.cells;
    if (!a || !b) return null;
    // Sample both native occupied regions on the finer existing lattice.
    // With equal pitches this is a cell-for-cell handoff.
    const grid = a.active.length >= b.active.length ? a : b;
    const { columns, rows, cellWidth, cellHeight } = grid;
    const unchanged = [0, 1, 3, 4].map(index =>
      source.text && target.text && source.text[index] === target.text[index]);
    const from = new Uint8Array(columns * rows);
    const to = new Uint8Array(from.length);
    let firstChangedRow = rows, lastChangedRow = -1;
    const digits = Array.from({ length: 4 }, () => []);
    const sampleIndex = (native, x, y) => Math.min(native.rows - 1, Math.floor(y / native.cellHeight)) * native.columns
      + Math.min(native.columns - 1, Math.floor(x / native.cellWidth));
    for (let row = 0; row < rows; row++) {
      for (let column = 0; column < columns; column++) {
        const x = (column + 0.5) * cellWidth, y = (row + 0.5) * cellHeight;
        const slot = grid.slotAt(x);
        if (slot == null) continue;
        const at = row * columns + column;
        const i = sampleIndex(a, x, y);
        from[at] = a.active[i];
        to[at] = unchanged[slot] ? from[at] : b.active[sampleIndex(b, x, y)];
        if (from[at] !== to[at]) {
          firstChangedRow = Math.min(firstChangedRow, row);
          lastChangedRow = row;
        }
        if (from[at] || to[at]) digits[slot].push({
          at, row, x: column * cellWidth, y: row * cellHeight, shift: a.shifts?.[i] ?? 0,
          neighbors: neighbors(at, columns, from.length)
        });
      }
    }
    return {
      cellWidth, cellHeight, from, to, firstChangedRow, lastChangedRow, digits,
      active: new Uint8Array(from.length)
    };
  }

  function paintCells(ctx, state, morph, recover, erosion, build, ink) {
    const { active, digits, from, to, firstChangedRow, lastChangedRow, cellWidth, cellHeight } = state.cellMorph;
    const seam = Math.min(1, Math.min(cellWidth, cellHeight) * 0.15);
    // Keep a whole row on one side of the front. Material common to both
    // silhouettes is present even as the front crosses its row.
    const rowAt = progress => firstChangedRow - 0.5 + progress * (lastChangedRow - firstChangedRow + 1);
    const eroded = rowAt(erosion), built = rowAt(build);
    for (const digit of digits) for (const { at, row } of digit) {
      active[at] = from[at] ? to[at] || row > eroded : to[at] && row <= built;
    }
    for (let slot = 0; slot < digits.length; slot++) {
      const a = state.sourceColors.get(slot) || state.targetColors.get(slot);
      if (!a) continue;
      const b = state.targetColors.get(slot) || a;
      const tone = blendColor(a, b, morph);
      for (const border of [false, true]) {
        ctx.fillStyle = cssColor(blendColor(ink, tone, border && !state.edgeContinuity ? 0.62 : 0.23));
        ctx.beginPath();
        for (const cell of digits[slot]) {
          if (!active[cell.at] || cell.neighbors.some(next => !active[next]) !== border) continue;
          ctx.rect(cell.x + cell.shift * (1 - recover) + seam / 2, cell.y + seam / 2,
            cellWidth - seam, cellHeight - seam);
        }
        ctx.fill();
      }
      const rim = state.sharedRim ? tone : state.edgeContinuity?.tones.get(slot);
      if (rim && !state.exactRim) {
        ctx.beginPath();
        for (const { at, x, y, neighbors } of digits[slot]) {
          if (!active[at]) continue;
          const right = x + cellWidth, bottom = y + cellHeight;
          if (!active[neighbors[0]]) { ctx.moveTo(x, y); ctx.lineTo(x, bottom); }
          if (!active[neighbors[1]]) { ctx.moveTo(right, y); ctx.lineTo(right, bottom); }
          if (!active[neighbors[2]]) { ctx.moveTo(x, y); ctx.lineTo(right, y); }
          if (!active[neighbors[3]]) { ctx.moveTo(x, bottom); ctx.lineTo(right, bottom); }
        }
        strokeRim(ctx, rim, state.edgeContinuity.width, state.sharedRim ? ink : null);
      }
    }
    if (state.exactRim) drawEdge(ctx, state.target, state.edgeContinuity.tones, state.edgeContinuity.width,
      state.sharedRim ? ink : null);
  }

  function rgb(hex) {
    return [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
  }

  function blendColor(a, b, t) {
    return a.map((channel, i) => mix(channel, b[i], t));
  }

  const luma = color => 0.2126 * color[0] + 0.7152 * color[1] + 0.0722 * color[2];
  const cssColor = color => `rgb(${color.map(Math.round).join(",")})`;

  // Sample the rendered material along its own boundary once per endpoint.
  // The local peak finds fine struts and walls. A per-glyph median rejects
  // isolated highlights, arrows and cracks. Only the numeral bounds are read.
  function sampleBoundaryColors(shape, layers, w, h, palette, displaced) {
    if (shape.rim || palette.outlineCustomized) return rimTones(palette);
    const ink = rgb(palette.ink);
    const fallback = blendColor(ink, rgb(palette.cyanDim), 0.32);
    const sites = shape.loops.flatMap(loop => loop.points.map(p => ({
      slot: loop.slot, x: Math.round(p.x + (displaced ? p.dx : 0)), y: Math.round(p.y + (displaced ? p.dy : 0))
    })));
    if (!sites.length) return new Map();
    const radius = Math.max(2, Math.min(5, Math.round(h / 300)));
    const left = Math.max(0, Math.min(...sites.map(p => p.x)) - radius);
    const top = Math.max(0, Math.min(...sites.map(p => p.y)) - radius);
    const right = Math.min(w, Math.max(...sites.map(p => p.x)) + radius + 1);
    const bottom = Math.min(h, Math.max(...sites.map(p => p.y)) + radius + 1);
    const sw = Math.max(1, right - left), sh = Math.max(1, bottom - top);
    const region = document.createElement("canvas");
    region.width = sw;
    region.height = sh;
    const read = region.getContext("2d", { willReadFrequently: true });
    for (const layer of layers) read.drawImage(layer, -left, -top, w, h);
    const pixels = read.getImageData(0, 0, sw, sh).data;
    const samples = new Map();
    for (const site of sites) {
      if (!samples.has(site.slot)) samples.set(site.slot, []);
      let best = -1, peak = 0;
      for (let y = Math.max(0, site.y - top - radius); y <= Math.min(sh - 1, site.y - top + radius); y++) {
        for (let x = Math.max(0, site.x - left - radius); x <= Math.min(sw - 1, site.x - left + radius); x++) {
          const i = (y * sw + x) * 4;
          const level = 0.2126 * pixels[i] + 0.7152 * pixels[i + 1] + 0.0722 * pixels[i + 2];
          if (level > peak) { peak = level; best = i; }
        }
      }
      if (best >= 0) samples.get(site.slot).push({ peak, color: Array.from(pixels.subarray(best, best + 3)) });
    }
    const tones = new Map();
    for (const [slot, values] of samples) {
      values.sort((a, b) => a.peak - b.peak);
      const sample = values[Math.floor(values.length * 0.55)];
      // Unlit obstacles still need a quiet silhouette. Bright material can be
      // followed without reproducing a specular highlight as an entire rim.
      const contrast = sample ? sample.peak - luma(ink) : 0;
      const tone = contrast > 3
        ? blendColor(ink, sample.color, Math.min(0.86, 84 / contrast))
        : fallback;
      tones.set(slot, tone);
    }
    return tones;
  }

  function arcSamples(points, count) {
    const lengths = [0];
    for (let i = 0; i < points.length; i++) {
      const p = points[i], q = points[(i + 1) % points.length];
      lengths.push(lengths[i] + Math.hypot(q.x - p.x, q.y - p.y));
    }
    let segment = 0;
    return Array.from({ length: count }, (_, index) => {
      const s = lengths[points.length] * index / count;
      while (segment < points.length - 1 && lengths[segment + 1] <= s) segment++;
      const a = points[segment], b = points[(segment + 1) % points.length];
      const t = (s - lengths[segment]) / (lengths[segment + 1] - lengths[segment] || 1);
      return { x: mix(a.x, b.x, t), y: mix(a.y, b.y, t), dx: mix(a.dx ?? 0, b.dx ?? 0, t), dy: mix(a.dy ?? 0, b.dy ?? 0, t) };
    });
  }

  function closestPhase(a, b) {
    // Register the closed curves by least travel. Sparse probes are enough to
    // pick the cyclic origin, while the final drawn path keeps fine samples.
    let best = 0, minimum = Infinity;
    const stride = Math.max(1, Math.floor(a.length / 48));
    for (let offset = 0; offset < b.length; offset++) {
      let cost = 0;
      for (let i = 0; i < a.length; i += stride) {
        const q = b[(i + offset) % b.length];
        cost += (a[i].x - q.x) ** 2 + (a[i].y - q.y) ** 2;
        if (cost >= minimum) break;
      }
      if (cost < minimum) { best = offset; minimum = cost; }
    }
    return best;
  }

  function anchor(loop, opposite) {
    // New and disappearing counters pinch into the nearest same-digit stroke.
    const candidates = opposite.filter(other => other.slot === loop.slot && !other.hole);
    let best = loop, distance = Infinity;
    for (const other of candidates) for (const p of other.points) {
      const d = (p.x - loop.x) ** 2 + (p.y - loop.y) ** 2;
      if (d < distance) { best = p; distance = d; }
    }
    return best;
  }

  function cornerPairs(a, b, phase) {
    function measure(points) {
      const distances = [0];
      for (let i = 0; i < points.length; i++) {
        const p = points[i], q = points[(i + 1) % points.length];
        distances.push(distances[i] + Math.hypot(q.x - p.x, q.y - p.y));
      }
      return distances.map(distance => distance / distances[points.length]);
    }
    const aLengths = measure(a), bLengths = measure(b);
    const wrap = t => (t + 1) % 1;
    const samples = [...new Set([...aLengths.slice(0, -1), ...bLengths.slice(0, -1).map(t => wrap(t - phase))])].sort((x, y) => x - y);
    function pointAt(points, lengths, t) {
      let left = 0, right = points.length;
      while (left + 1 < right) {
        const middle = (left + right) >> 1;
        if (t < lengths[middle]) right = middle;
        else left = middle;
      }
      const p = points[left], q = points[right % points.length];
      const ratio = (t - lengths[left]) / (lengths[right] - lengths[left] || 1);
      return Object.fromEntries(["x", "y", "dx", "dy"].map(key => [key, mix(p[key] || 0, q[key] || 0, ratio)]));
    }
    return {
      from: samples.map(t => pointAt(a, aLengths, t)),
      to: samples.map(t => pointAt(b, bLengths, wrap(t + phase)))
    };
  }

  function correspond(source, target, preserveCorners = false) {
    const pairs = [];
    function pair(a, b) {
      const count = Math.max(32, Math.min(1400, 4 * Math.max(a?.points.length || 0, b?.points.length || 0)));
      const from = a ? arcSamples(a.points, count) : Array(count).fill(anchor(b, source.loops));
      const to = b ? arcSamples(b.points, count) : Array(count).fill(anchor(a, target.loops));
      const offset = a && b ? closestPhase(from, to) : 0;
      const aligned = preserveCorners && a && b ? cornerPairs(a.points, b.points, offset / count)
        : { from, to: to.slice(offset).concat(to.slice(0, offset)) };
      pairs.push({ slot: (a || b).slot, ...aligned });
    }
    const candidates = [];
    for (const a of source.loops) for (const b of target.loops) {
      if (a.slot !== b.slot || a.hole !== b.hole) continue;
      const cost = Math.hypot(a.x - b.x, a.y - b.y) + Math.abs(Math.sqrt(a.area) - Math.sqrt(b.area));
      candidates.push({ a, b, cost });
    }
    // Match the nearest surviving counter before closing the others (8 → 9).
    const unmatchedFrom = new Set(source.loops), unmatchedTo = new Set(target.loops);
    for (const { a, b } of candidates.sort((u, v) => u.cost - v.cost)) {
      if (!unmatchedFrom.has(a) || !unmatchedTo.has(b)) continue;
      pair(a, b);
      unmatchedFrom.delete(a);
      unmatchedTo.delete(b);
    }
    for (const a of unmatchedFrom) pair(a, null);
    for (const b of unmatchedTo) pair(null, b);
    return pairs;
  }

  function recoverLattice(ctx, lattice, recovery, opacity, colors) {
    if (!lattice || opacity <= 0) return;
    const nodes = lattice.nodes.map(p => ({ x: p.x + p.dx * (1 - recovery), y: p.y + p.dy * (1 - recovery) }));
    ctx.lineWidth = lattice.memberWidth ?? 1;
    for (const failed of [false, true]) {
      ctx.beginPath();
      for (const bond of lattice.bonds) {
        if (bond.failed !== failed) continue;
        const a = nodes[bond.a], b = nodes[bond.b];
        ctx.moveTo(a.x, a.y);
        if (failed) {
          ctx.lineTo(mix(a.x, b.x, recovery / 2), mix(a.y, b.y, recovery / 2));
          ctx.moveTo(mix(b.x, a.x, recovery / 2), mix(b.y, a.y, recovery / 2));
        }
        ctx.lineTo(b.x, b.y);
      }
      ctx.strokeStyle = colors;
      ctx.globalAlpha = opacity * (failed ? 0.92 : 0.74);
      ctx.stroke();
    }
  }

  function prepare(state) {
    const { source, target } = state;
    if (source.lattice && target.lattice) {
      const nodes = new Map();
      const members = new Map();
      for (const [end, mesh] of [["from", source.lattice], ["to", target.lattice]]) {
        for (const node of mesh.nodes) {
          const fixed = state.fixedSlots?.has(node.slot);
          if (fixed && end === "to") continue;
          if (!nodes.has(node.key)) nodes.set(node.key, {});
          const pair = nodes.get(node.key);
          pair[end] = node;
          if (fixed) pair.to = { ...node, dx: 0, dy: 0 };
        }
        for (const bond of mesh.bonds) {
          const left = mesh.nodes[bond.a], right = mesh.nodes[bond.b];
          const a = left.key, b = right.key;
          const fixed = state.fixedSlots?.has(left.slot) && state.fixedSlots.has(right.slot);
          if (end === "to" && (fixed || !nodes.has(a) || !nodes.has(b))) continue;
          const key = a < b ? a + "/" + b : b + "/" + a;
          if (!members.has(key)) members.set(key, { a, b });
          const pair = members.get(key);
          pair[end] = bond;
          if (fixed) pair.to = { ...bond, failed: false };
        }
      }
      const rows = [...nodes.values()].map(pair => (pair.from || pair.to).y);
      const top = Math.min(...rows), bottom = Math.max(...rows);
      const rowHeight = Math.max(source.lattice.grid.cellHeight, target.lattice.grid.cellHeight);
      const triangles = new Map();
      for (const [end, mesh] of [["from", source.lattice], ["to", target.lattice]]) {
        for (const triangle of mesh.triangles || []) {
          const fixed = state.fixedSlots?.has(triangle.slot);
          if (fixed && end === "to") continue;
          if (!triangles.has(triangle.key)) triangles.set(triangle.key, {});
          const pair = triangles.get(triangle.key);
          pair[end] = triangle;
          if (fixed) pair.to = { ...triangle, failed: false };
        }
      }
      const pieceRows = [...triangles.values()].map(({ from, to }) => (from || to).row);
      const firstRow = pieceRows.length ? Math.min(...pieceRows) : top;
      const lastRow = pieceRows.length ? Math.max(...pieceRows) : bottom;
      state.meshMorph = { nodes, members: [...members.values()], top: firstRow, bottom: lastRow, rowHeight, triangles };
      return "lattice";
    }
    state.cellMorph = cellMorph(source, target);
    if (state.cellMorph) return "cells";
    if (source.particleKind && source.particleKind === target.particleKind) {
      state.particlePairs = matchParticles(source, target);
    }
    if (source.wall && target.wall) return state.particlePairs ? "walls-and-grains" : "walls";
    return state.particlePairs ? "particles" : "contours";
  }

  function representationOf(shape) {
    if (shape.lattice) return "structural";
    if (shape.cells) return "stair-step";
    return "rounded";
  }

  function pairContours(state, continuous = false, preserveCorners = false) {
    const { source, target, fixedSlots } = state;
    const targetLoops = fixedSlots ? [
      ...target.loops.filter(loop => !fixedSlots.has(loop.slot)),
      ...source.loops.filter(loop => fixedSlots.has(loop.slot)).map(loop => ({
        ...loop, points: loop.points.map(point => ({ ...point, dx: 0, dy: 0 }))
      }))
    ] : target.loops;
    state.byDigit = new Map();
    for (const slot of new Set([...source.loops, ...targetLoops].map(loop => loop.slot))) {
      const curves = {
        source: source.loops.filter(loop => loop.slot === slot),
        target: targetLoops.filter(loop => loop.slot === slot)
      };
      const registration = source.slots?.find(item => item.index === slot);
      if (continuous && Smooth && registration) {
        curves.field = Smooth.prepare(curves.source, curves.target, registration);
      } else {
        curves.pairs = correspond({ loops: curves.source }, { loops: curves.target }, preserveCorners);
      }
      state.byDigit.set(slot, curves);
    }
  }

  function preparePair(state) {
    state.representation = prepare(state);
    const family = representationOf(state.source);
    if (!state.cellMorph && !state.meshMorph && state.representation !== "particles") {
      pairContours(state, family === "rounded" && family === representationOf(state.target));
    }
    return state;
  }

  function plan(state, captureNewDigits) {
    const sourceFamily = representationOf(state.source);
    const targetFamily = representationOf(state.target);
    if (state.digits) {
      return preparePair(state);
    }
    // The bridge is a third geometry capture, on the incoming clock with
    // the outgoing drawer. Neither endpoint's display image defines it.
    const bridge = state.source.text === state.target.text ? state.source : captureNewDigits();
    if (!bridge || representationOf(bridge) !== sourceFamily || bridge.text !== state.target.text) {
      return preparePair(state);
    }
    const fixedSlots = new Set([0, 1, 3, 4].flatMap((index, slot) =>
      state.source.text[index] === bridge.text[index] ? [slot] : []));
    const numerals = preparePair({
      source: state.source, target: bridge, sourceColors: state.sourceColors, targetColors: state.sourceColors,
      fixedSlots
    });
    const conversion = {
      source: bridge, target: state.target, sourceColors: state.sourceColors, targetColors: state.targetColors
    };
    pairContours(conversion, sourceFamily === "rounded" && targetFamily === "rounded", true);
    const leadIn = state.boundaryMs - state.startMs;
    const numeralEnd = leadIn || 3350;
    const numeralStart = numeralEnd - 1700;
    state.revealMs = leadIn ? 5700 : 5000;
    state.representation = "cross-domain";
    state.cross = {
      sourceFamily, targetFamily, bridge, numerals, conversion,
      numeralStart, numeralEnd, conversionStart: numeralEnd + 240, reveal: state.revealMs,
      arrival: preparePair({
        source: state.target, target: state.target, sourceColors: state.targetColors, targetColors: state.targetColors
      })
    };
    return state;
  }

  function trianglePath(ctx, points, displacement) {
    for (let i = 0; i < points.length; i++) {
      const point = points[i];
      const x = point.x + point.dx * displacement, y = point.y + point.dy * displacement;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.closePath();
  }

  function paintMesh(ctx, state, morph, recover, erosion, build, colors) {
    const { nodes, members, top, bottom, rowHeight, triangles } = state.meshMorph;
    const frontY = progress => mix(top - rowHeight, bottom + rowHeight, progress);
    const eroded = frontY(erosion), built = frontY(build);
    if (triangles.size) {
      const active = [];
      for (const { from, to } of triangles.values()) {
        if (from && to) active.push(from);
        else if (from && from.row > eroded) active.push(from);
        else if (to && to.row <= built) active.push(to);
      }
      const intact = recover < 1 ? active.filter(piece => !piece.failed) : active;
      const displacement = state.targetPose ? 1 : 1 - recover;
      const ink = rgb(colors.ink);
      const loops = new Map();
      for (const points of triangleLoops(intact)) {
        const { slot } = points[0];
        if (!loops.has(slot)) loops.set(slot, []);
        loops.get(slot).push({ points });
      }
      ctx.lineJoin = "round";
      for (const [slot, boundaries] of loops) {
        const from = state.sourceColors.get(slot) || rgb(colors.cyanDim);
        const to = state.targetColors.get(slot) || from;
        const tone = blendColor(from, to, morph);
        // Fill and draw complete triangles, with subdued interior members.
        ctx.beginPath();
        for (const piece of intact) {
          if (piece.slot !== slot) continue;
          trianglePath(ctx, piece.vertices, displacement);
        }
        ctx.fillStyle = cssColor(blendColor(ink, tone, 0.15));
        ctx.fill();
        ctx.strokeStyle = cssColor(blendColor(ink, tone, 0.38));
        ctx.lineWidth = 0.65;
        ctx.stroke();
        contours(ctx, boundaries, displacement);
        const width = state.edgeContinuity?.width ?? mix(state.source.edgeWidth, state.target.edgeWidth, morph);
        strokeRim(ctx, tone, width, state.sharedRim ? ink : null);
      }
      return;
    }
    const atRow = (y, front) => Core.smoothstep(y - rowHeight * 0.8, y + rowHeight * 0.8, front);
    const positions = new Map();
    for (const [key, pair] of nodes) {
      const a = pair.from || pair.to, b = pair.to || pair.from;
      const shared = Boolean(pair.from && pair.to);
      const visibility = shared ? 1 : pair.from ? 1 - atRow(a.y, eroded) : atRow(b.y, built);
      // Register matched joints on the incoming native lattice during
      // recovery. They hold those positions through both passes.
      positions.set(key, {
        x: mix(a.x + a.dx, b.x + (pair.to ? b.dx : 0), recover),
        y: mix(a.y + a.dy, b.y + (pair.to ? b.dy : 0), recover),
        restY: b.y, slot: a.slot, shared, visibility
      });
    }
    ctx.lineWidth = mix(state.source.lattice.memberWidth ?? 0.92, state.target.lattice.memberWidth ?? 0.92, morph);
    ctx.lineCap = "round";
    for (const slot of [0, 1, 2, 3, null]) {
      const a = state.sourceColors.get(slot) || rgb(colors.cyanDim);
      const b = state.targetColors.get(slot) || a;
      const tone = blendColor(rgb(colors.ink), blendColor(a, b, morph), slot == null ? 0.32 : 0.78);
      ctx.strokeStyle = cssColor(tone);
      ctx.fillStyle = ctx.strokeStyle;
      ctx.beginPath();
      for (const bond of members) {
        const p = positions.get(bond.a), q = positions.get(bond.b);
        if ((p.slot ?? q.slot) !== slot) continue;
        const from = bond.from ? (bond.from.failed ? recover : 1) : 0;
        const to = bond.to && !bond.to.failed ? 1 : 0;
        const row = (p.restY + q.restY) / 2;
        const span = bond.from && to ? from
          : from ? from * (1 - atRow(row, eroded)) : to * atRow(row, built);
        if (span <= 0) continue;
        // New members extend from the assembled side of the front and old
        // members retract toward the side that remains. Prefer a shared joint.
        const aFirst = p.restY < q.restY || (p.restY === q.restY && p.x <= q.x);
        const keepA = p.shared !== q.shared ? p.shared : (to > from ? aFirst : !aFirst);
        const anchor = keepA ? p : q, tip = keepA ? q : p;
        ctx.moveTo(anchor.x, anchor.y);
        ctx.lineTo(mix(anchor.x, tip.x, span), mix(anchor.y, tip.y, span));
      }
      ctx.stroke();
      ctx.beginPath();
      for (const p of positions.values()) {
        if (p.slot !== slot || !p.visibility) continue;
        const r = 0.9 * p.visibility;
        ctx.rect(p.x - r, p.y - r, r * 2, r * 2);
      }
      ctx.fill();
    }
  }

  function matchParticles(source, target) {
    const remaining = new Set(target.particles);
    const pairs = source.particles.map(a => {
      let nearest, best = 24 ** 2;
      for (const b of remaining) {
        if (b.slot !== a.slot || b.accent !== a.accent) continue;
        const distance = (a.x - b.x) ** 2 + (a.y - b.y) ** 2;
        if (distance >= best) continue;
        // Match nearby disks on the same side of both endpoint walls.
        const clear = [source.wall, target.wall].every(wall => {
          if (!wall) return true;
          const inside = wall.contains(a.x, a.y);
          return [0.25, 0.5, 0.75, 1].every(t =>
            wall.contains(mix(a.x, b.x, t), mix(a.y, b.y, t)) === inside);
        });
        if (clear) { nearest = b; best = distance; }
      }
      if (nearest) remaining.delete(nearest);
      return [a, nearest];
    });
    for (const b of remaining) pairs.push([null, b]);
    return pairs;
  }

  function paintParticles(ctx, state, morph, colors) {
    const ink = rgb(colors.ink);
    for (const accent of [false, true]) {
      const material = rgb(accent ? colors.rampHigh : colors.particle);
      ctx.fillStyle = cssColor(blendColor(ink, material, 0.32));
      ctx.beginPath();
      for (const [from, to] of state.particlePairs) {
        const a = from || to, b = to || from;
        if (Boolean(a.accent) !== accent) continue;
        const r = mix(from ? from.r : 0, to ? to.r : 0, morph);
        if (r <= 0) continue;
        const x = mix(a.x, b.x, morph), y = mix(a.y, b.y, morph);
        ctx.moveTo(x + r, y);
        ctx.arc(x, y, r, 0, Math.PI * 2);
      }
      ctx.fill();
    }
  }

  function contours(ctx, loops, displacement, filled) {
    ctx.beginPath();
    for (const loop of loops) {
      const start = loop.points[0];
      ctx.moveTo(start.x + start.dx * displacement, start.y + start.dy * displacement);
      for (let i = 0; i < loop.points.length; i++) {
        const p = loop.points[i], q = loop.points[(i + 1) % loop.points.length];
        const x = q.x + q.dx * displacement, y = q.y + q.dy * displacement;
        if (displacement > 0 && (p.broken || q.broken)) {
          const px = p.x + p.dx * displacement, py = p.y + p.dy * displacement;
          const end = (1 - displacement) / 2;
          ctx.lineTo(mix(px, x, end), mix(py, y, end));
          ctx.moveTo(mix(x, px, end), mix(y, py, end));
        }
        ctx.lineTo(x, y);
      }
      if (filled) ctx.closePath();
    }
    if (filled) ctx.fill("evenodd");
  }

  function paintNative(ctx, state, elapsed, colors, morph, recover, front) {
    // Leave the intersection visible on its own before assembly begins.
    const erosion = Core.clamp(front / 0.45);
    const build = Core.clamp((front - 0.55) / 0.45);
    if (state.cellMorph) paintCells(ctx, state, morph, recover, erosion, build, rgb(colors.ink));
    else if (state.meshMorph) paintMesh(ctx, state, morph, recover, erosion, build, colors);
    else {
      if (state.representation !== "particles") paintContours(ctx, state, elapsed, colors, morph, recover);
      if (state.particlePairs) paintParticles(ctx, state, morph, colors);
    }
  }

  function strokeRim(ctx, tone, width, backing) {
    if (backing) {
      ctx.strokeStyle = cssColor(backing);
      ctx.lineWidth = rimBacking;
      ctx.stroke();
    }
    ctx.strokeStyle = cssColor(tone);
    ctx.lineWidth = width;
    ctx.stroke();
  }

  function drawEdge(ctx, shape, tones, width, backing, displacement = 0) {
    ctx.save();
    ctx.globalAlpha = 1;
    ctx.lineWidth = width;
    ctx.lineJoin = "round";
    for (const [slot, tone] of tones) {
      contours(ctx, shape.loops.filter(loop => loop.slot === slot), displacement);
      strokeRim(ctx, tone, width, backing);
    }
    ctx.restore();
  }

  // Raster coverage of the real strokes, including thin subpixel walls at
  // the current display scale. Use the middle of each native edge segment
  // so brighter joins do not set the entire numeral's exposure.
  function edgeCoverage(shape, w, h, dpr) {
    const layer = document.createElement("canvas");
    layer.width = Math.round(w * dpr);
    layer.height = Math.round(h * dpr);
    const ctx = layer.getContext("2d", { willReadFrequently: true });
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const tones = new Map([...new Set(shape.loops.map(loop => loop.slot))].map(slot => [slot, [255, 255, 255]]));
    drawEdge(ctx, shape, tones, shape.edgeWidth);
    const pixels = ctx.getImageData(0, 0, layer.width, layer.height).data;
    const perDigit = new Map();
    for (const loop of shape.loops) {
      if (!perDigit.has(loop.slot)) perDigit.set(loop.slot, []);
      const values = perDigit.get(loop.slot);
      for (let index = 0; index < loop.points.length; index++) {
        const a = loop.points[index], b = loop.points[(index + 1) % loop.points.length];
        const length = Math.hypot(b.x - a.x, b.y - a.y);
        if (length < 1) continue;
        const nx = (b.y - a.y) / length, ny = (a.x - b.x) / length;
        const x = (a.x + b.x) / 2, y = (a.y + b.y) / 2;
        let peak = 0;
        for (let offset = -2; offset <= 2; offset++) {
          const px = Math.round((x + nx * offset) * dpr), py = Math.round((y + ny * offset) * dpr);
          peak = Math.max(peak, pixels[(py * layer.width + px) * 4 + 3] || 0);
        }
        values.push(peak / 255);
      }
    }
    for (const [slot, values] of perDigit) {
      values.sort((a, b) => a - b);
      perDigit.set(slot, Math.max(0.25, values[Math.floor(values.length / 2)] || 0.5));
    }
    return perDigit;
  }

  function tintAtContrast(ink, tone, contrast) {
    const scale = contrast / Math.max(1, luma(tone) - luma(ink));
    return blendColor(ink, tone, scale).map(channel => Core.clamp(channel, 0, 255));
  }

  function rimTones(colors) {
    const tone = rgb(colors.outline);
    return new Map([0, 1, 2, 3].map(slot => [slot, tone]));
  }

  function prepareSteadyEdge(state, w, h, dpr, colors) {
    const cross = state.cross;
    if (cross && state.source.rim) {
      // Identity is still drawn in the outgoing appearance even when the
      // incoming simulation supplies its own boundary renderer.
      cross.numerals.sharedRim = true;
      cross.numerals.edgeContinuity = { tones: state.sourceColors, width: rimWidth };
    }
    if (state.source.rim && state.target.rim) {
      const { sourceColors: source, targetColors: target } = state;
      Object.assign(state, { sourceColors: source, targetColors: target, sharedRim: true });
      const outgoingEdge = { tones: source, width: rimWidth };
      const incomingEdge = { tones: target, width: rimWidth };
      state.edgeContinuity = outgoingEdge;
      if (cross) {
        Object.assign(cross.numerals, { sourceColors: source, targetColors: source, sharedRim: true, edgeContinuity: outgoingEdge });
        Object.assign(cross.conversion, { sourceColors: source, targetColors: target, sharedRim: true });
        Object.assign(cross.arrival, { sourceColors: target, targetColors: target, sharedRim: true, edgeContinuity: incomingEdge, exactRim: true, targetPose: true });
        const fill = shape => shape.lattice ? 0.15 : shape.plate?.filled ? 0.16 : 0;
        cross.conversion.edgeFill = [fill(cross.bridge), fill(state.target)];
      }
      return null;
    }
    if (cross && state.source.rim && state.source.lattice && state.target.lattice && !state.target.rim) {
      // Keep the quiet structural perimeter through the geometry change and
      // let the upcoming strain-colored lattice enter in the normal reveal.
      // The live fracture renderer still draws its own broken members.
      const tones = state.sourceColors;
      const edgeContinuity = { tones, width: rimWidth };
      Object.assign(cross.conversion, { targetColors: tones, edgeContinuity, sharedRim: true, edgeFill: [0.15, 0.15] });
      Object.assign(cross.arrival, { sourceColors: tones, targetColors: tones, edgeContinuity, sharedRim: true, targetPose: true });
      return null;
    }
    if (!cross || !state.target.steadyEdge || cross.targetFamily !== "stair-step"
      || cross.sourceFamily !== "rounded") return null;
    const ink = rgb(colors.ink);
    const sourceCoverage = edgeCoverage(cross.bridge, w, h, dpr);
    const targetCoverage = edgeCoverage(state.target, w, h, dpr);
    const source = state.sourceColors, target = state.targetColors;
    const tones = new Map(), levels = new Map();
    for (const [slot, coverage] of targetCoverage) {
      const a = source.get(slot) || target.get(slot) || rgb(colors.cyanDim);
      const b = target.get(slot) || a;
      const contrast = (luma(a) - luma(ink)) * (sourceCoverage.get(slot) || 1);
      levels.set(slot, contrast);
      tones.set(slot, tintAtContrast(ink, b, contrast / coverage));
    }
    const anchor = { mode: state.toMode, width: state.target.edgeWidth, tones, levels, shape: state.target };
    cross.conversion.targetColors = tones;
    cross.conversion.edgeFill = [cross.bridge.plate?.filled ? 0.36 : 0, 0];
    cross.arrival.edgeContinuity = anchor;
    cross.arrival.exactRim = true;
    return anchor;
  }


  function recolorOutline(state, steadyEdge, outline) {
    // Existing transition maps are also referenced by its planned stages.
    // Update the stored pigments without rebuilding the geometry or timeline.
    const tint = rgb(outline);
    const stages = [state, state?.cross?.numerals, state?.cross?.conversion, state?.cross?.arrival];
    const maps = new Set([steadyEdge?.tones]);
    for (const stage of stages) {
      if (stage) {
        maps.add(stage.sourceColors);
        maps.add(stage.targetColors);
        maps.add(stage.edgeContinuity?.tones);
      }
    }
    for (const map of maps) {
      if (map) for (const slot of map.keys()) map.set(slot, tint);
    }
  }

  function paintSteadyEdge(scene, anchor, colors) {
    if ((!anchor || !scene.geometry.steadyEdge) && scene.geometry.rim) {
      const { active, wall, mesh, rim } = scene.geometry;
      const key = active || wall || mesh.state;
      if (!rimCache.has(key)) rimCache.set(key, capture(scene));
      scene.rimShape = { ...rimCache.get(key), rim };
      if (mesh) {
        for (const point of scene.rimShape.lattice.skinNodes.values()) {
          point.dx = mesh.renderX(point.index) - point.x;
          point.dy = mesh.renderY(point.index) - point.y;
        }
      }
      const ink = rgb(colors.ink);
      drawEdge(scene.fg, scene.rimShape, rimTones(colors), rimWidth, ink, mesh ? 1 : 0);
      return;
    }
    if (!anchor || !scene.geometry.steadyEdge) return;
    if (anchor.grid !== scene.geometry.active) {
      anchor.grid = scene.geometry.active;
      if (anchor.shape.cells.active !== anchor.grid) anchor.shape = capture(scene);
    }
    drawEdge(scene.fg, anchor.shape, anchor.tones, anchor.width);
  }

  function paintCross(ctx, cross, elapsed, colors) {
    const { numeralStart, numeralEnd, conversionStart, reveal } = cross;
    if (elapsed <= conversionStart) {
      const progress = Core.clamp((elapsed - numeralStart) / (numeralEnd - numeralStart));
      const recover = Core.smoothstep(900, Math.min(2750, numeralStart - 40), elapsed);
      paintNative(ctx, cross.numerals, elapsed, colors, Core.smoothstep(0, 1, progress), recover, progress);
      return elapsed >= numeralEnd ? "registered" : elapsed >= numeralStart ? "numerals" : "";
    }
    const progress = Core.smoothstep(conversionStart, reveal, elapsed);
    if (progress === 1) paintNative(ctx, cross.arrival, revealMs, colors, 1, 1, 1);
    else paintContours(ctx, cross.conversion, revealMs, colors, progress, 1);
    return "representation";
  }

  function paint(ctx, state, elapsed, w, h, colors) {
    const local = state.digits;
    const depart = local ? 1 : Core.smoothstep(0, 1150, elapsed);
    const progressive = state.cellMorph || state.meshMorph;
    const morphStart = local ? 120 : state.cross ? state.cross.numeralStart : progressive ? 2350 : 2800;
    const morphEnd = local ? digitMorphMs : state.revealMs ?? revealMs;
    const recover = local ? Core.smoothstep(0, progressive ? morphStart : 360, elapsed)
      : Core.smoothstep(900, morphStart - 50, elapsed);
    const morph = Core.smoothstep(morphStart, morphEnd, elapsed);
    const front = Core.clamp((elapsed - morphStart) / (morphEnd - morphStart));
    ctx.save();
    if (local) {
      ctx.beginPath();
      for (const { x, y, width, height } of local) ctx.rect(x, y, width, height);
      ctx.clip();
    }
    // The entire opaque outline layer will be composited over the live scene
    // with one opacity. Intersecting contours cannot add light to the reveal.
    ctx.fillStyle = colors.ink;
    ctx.globalAlpha = 1;
    ctx.fillRect(0, 0, w, h);
    if (state.cross) state.stage = paintCross(ctx, state.cross, elapsed, colors);
    else paintNative(ctx, state, elapsed, colors, morph, recover, front);
    if (depart < 1) {
      ctx.globalAlpha = 1 - depart;
      ctx.drawImage(state.snapshot, 0, 0, w, h);
    }
    ctx.restore();
    return local ? (elapsed < digitMorphMs ? "morph" : "reveal")
      : elapsed < 1150 ? "withdraw" : elapsed < morphStart ? "recover" : elapsed < morphEnd ? "morph" : "reveal";
  }

  function paintContours(ctx, state, elapsed, colors, morph, recover) {
    const sourceColors = state.sourceColors;
    const tones = [...sourceColors.values()];
    const latticeTone = tones.length
      ? [0, 1, 2].map(i => tones.reduce((sum, tone) => sum + tone[i], 0) / tones.length)
      : blendColor(rgb(colors.ink), rgb(colors.cyanDim), 0.32);
    if (state.source.lattice) {
      recoverLattice(ctx, state.source.lattice, recover, 1 - Core.smoothstep(1850, 2780, elapsed), cssColor(latticeTone));
    }
    const width = state.edgeContinuity?.width ?? mix(state.source.edgeWidth, state.target.edgeWidth, morph);
    const ink = rgb(colors.ink);
    ctx.lineJoin = "round";
    ctx.globalAlpha = state.source.lattice ? Core.smoothstep(0.1, 0.9, recover) : 1;
    for (const [slot, curves] of state.byDigit) {
      const a = sourceColors.get(slot) || state.targetColors.get(slot);
      const b = state.targetColors.get(slot) || a;
      const tone = blendColor(a, b, morph);
      const plate = state.source.plate && state.target.plate;
      const opacity = state.sharedRim ? 0.16 : 0.36;
      const fill = state.edgeFill ? mix(...state.edgeFill, morph)
        : plate && mix(state.source.plate.filled ? opacity : 0, state.target.plate.filled ? opacity : 0, morph);
      if (fill) ctx.fillStyle = cssColor(blendColor(rgb(colors.ink), tone, fill));
      if (curves.field && ((morph > 0 && morph < 1) || recover < 1)) {
        Smooth.trace(ctx, curves.field, morph, recover);
        if (fill) ctx.fill("evenodd");
      } else if (morph === 0) contours(ctx, curves.source, 1 - recover, fill);
      else if (morph === 1) contours(ctx, curves.target, 1, fill);
      else {
        ctx.beginPath();
        for (const { from, to } of curves.pairs) {
          for (let i = 0; i < from.length; i++) {
            const a = from[i], b = to[i];
            const x = mix(a.x + (a.dx || 0) * (1 - recover), b.x + (b.dx || 0), morph);
            const y = mix(a.y + (a.dy || 0) * (1 - recover), b.y + (b.dy || 0), morph);
            if (i === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
          }
          ctx.closePath();
        }
        if (fill) ctx.fill("evenodd");
      }
      strokeRim(ctx, tone, width, state.sharedRim ? ink : null);
    }
  }

  return { capture, cellMorph, correspond, sampleBoundaryColors, prepare, plan, paint,
    prepareSteadyEdge, paintSteadyEdge, recolorOutline,
    revealMs, durationMs, digitMorphMs, digitDurationMs };
});
