(function (root, factory) {
  const api = factory(root.ChronoCore);
  if (typeof module === "object" && module.exports) module.exports = api;
  root.ChronoTransitions = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (Core) {
  "use strict";

  // Times are elapsed display milliseconds at a selection boundary.
  const revealMs = 4700;
  const durationMs = 6700;
  const mix = (a, b, t) => a + (b - a) * t;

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
      return { x, y, dx: renderX(i) - x, dy: renderY(i) - y };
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
    return { grid, nodes, bonds: members.map(bond => ({
      a: bond.ia, b: bond.ib, failed: bond.damage >= 0.985
    })) };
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
    const { mask, w, h, geometry } = env;
    let grid, lattice;
    if (geometry.mesh) {
      lattice = latticeDomain(geometry.mesh, mask.slotAt);
      grid = lattice.grid;
    } else if (geometry.grid) {
      const { columns, rows } = geometry.grid;
      grid = { columns, rows, active: geometry.active, cellWidth: w / columns, cellHeight: h / rows };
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
    let boundaries = gridLoops(grid);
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
    return { loops, lattice };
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
      return { x: mix(a.x, b.x, t), y: mix(a.y, b.y, t) };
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

  function correspond(source, target) {
    const pairs = [];
    function pair(a, b) {
      const count = Math.max(32, Math.min(1400, 4 * Math.max(a?.points.length || 0, b?.points.length || 0)));
      const from = a ? arcSamples(a.points, count) : Array(count).fill(anchor(b, source.loops));
      const to = b ? arcSamples(b.points, count) : Array(count).fill(anchor(a, target.loops));
      const offset = a && b ? closestPhase(from, to) : 0;
      pairs.push({ from, to: to.slice(offset).concat(to.slice(0, offset)) });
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
    ctx.lineWidth = 1;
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
      ctx.strokeStyle = failed ? colors.orange : colors.cyan;
      ctx.globalAlpha = opacity * (failed ? 0.75 : 0.46);
      ctx.stroke();
    }
  }

  function contours(ctx, loops, displacement) {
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
    }
    ctx.stroke();
  }

  function paint(ctx, state, elapsed, w, h, colors) {
    const depart = Core.smoothstep(0, 1150, elapsed);
    const recover = Core.smoothstep(900, 2750, elapsed);
    const morph = Core.smoothstep(2800, revealMs, elapsed);
    const reveal = Core.smoothstep(revealMs, durationMs, elapsed);
    ctx.save();
    ctx.fillStyle = colors.ink;
    ctx.globalAlpha = 1 - reveal;
    ctx.fillRect(0, 0, w, h);
    if (depart < 1) {
      ctx.globalAlpha = 1 - depart;
      ctx.drawImage(state.snapshot, 0, 0, w, h);
    }
    recoverLattice(ctx, state.source.lattice, recover, depart * (1 - Core.smoothstep(1850, 2780, elapsed)), colors);
    ctx.lineWidth = Math.max(1.25, Math.min(2.4, h / 500));
    ctx.lineJoin = "round";
    ctx.strokeStyle = colors.paper;
    const skin = state.source.lattice ? Core.smoothstep(0.1, 0.9, recover) : 1;
    ctx.globalAlpha = depart * skin * (1 - reveal) * 0.85;
    if (morph === 0) {
      contours(ctx, state.source.loops, 1 - recover);
    } else if (morph === 1) {
      contours(ctx, state.target.loops, 0);
    } else {
      ctx.beginPath();
      for (const { from, to } of state.pairs) {
        for (let i = 0; i < from.length; i++) {
          const x = mix(from[i].x, to[i].x, morph), y = mix(from[i].y, to[i].y, morph);
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.closePath();
      }
      ctx.stroke();
    }
    ctx.restore();
    return elapsed < 1150 ? "withdraw" : elapsed < 2800 ? "recover" : elapsed < revealMs ? "morph" : "reveal";
  }

  return { capture, correspond, paint, revealMs, durationMs };
});
