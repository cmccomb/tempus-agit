(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory(require("./core.js"));
  else root.SoftStructures = factory(root.ChronoCore);
})(globalThis, function (Core) {
  "use strict";

  const poisson = 0.44;
  const fractureSteps = 48;
  const compressionStrain = 0.042;
  const plateTraction = 0.012;
  const tensionStrain = 0.055;
  const shearMotionScale = 22;
  const scenes = new WeakMap();

  function sampleMesh(mask, spacing, seamY) {
    const { left, right, top, bottom } = mask.bounds;
    const x0 = left - spacing * 0.53;
    const y0 = seamY == null ? top - spacing * 0.53 : seamY - Math.ceil((seamY - top) / spacing + 0.5) * spacing;
    const columns = Math.ceil((right - x0) / spacing) + 2;
    const rows = Math.ceil((bottom - y0) / spacing) + 2;
    const samples = Array.from({ length: columns * rows }, (_, i) => {
      const x = x0 + i % columns * spacing;
      const flatY = y0 + Math.floor(i / columns) * spacing;
      const level = seamY == null ? 0 : flatY - seamY;
      const warp = spacing * (0.38 * Math.sin(x / (spacing * 1.7)) + 0.24 * Math.sin(x / (spacing * 0.83)));
      const y = seamY == null ? flatY : flatY + warp * Math.exp(-Math.abs(level) / (spacing * 3));
      return { x, y, level, inside: mask.contains(x, y), id: -1, key: i };
    });
    const nodes = [], triangles = [], cuts = new Map();
    const vertex = (sample) => {
      if (sample.id < 0) {
        sample.id = nodes.length;
        nodes.push({ x: sample.x, y: sample.y, level: sample.level });
      }
      return sample.id;
    };
    function intersection(a, b) {
      const key = Math.min(a.key, b.key) * samples.length + Math.max(a.key, b.key);
      if (cuts.has(key)) return cuts.get(key);
      let inside = a.inside ? 0 : 1, outside = 1 - inside;
      for (let i = 0; i < 8; i++) {
        const t = (inside + outside) * 0.5;
        if (mask.contains(a.x + t * (b.x - a.x), a.y + t * (b.y - a.y))) inside = t;
        else outside = t;
      }
      // Avoid ill-conditioned slivers while retaining a sub-cell boundary.
      const t = Core.clamp((inside + outside) * 0.5, 0.12, 0.88);
      const id = vertex({ x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y),
        level: a.level + t * (b.level - a.level), id: -1 });
      cuts.set(key, id);
      return id;
    }
    function clip(a, b, c) {
      const source = [a, b, c], polygon = [];
      for (let i = 0; i < 3; i++) {
        const from = source[i], to = source[(i + 1) % 3];
        if (from.inside) polygon.push(vertex(from));
        if (from.inside !== to.inside) polygon.push(intersection(from, to));
      }
      for (let i = 1; i < polygon.length - 1; i++) triangles.push([polygon[0], polygon[i], polygon[i + 1]]);
    }
    for (let row = 0; row < rows - 1; row++) {
      for (let col = 0; col < columns - 1; col++) {
        const index = row * columns + col;
        const a = samples[index], b = samples[index + 1], c = samples[index + columns + 1], d = samples[index + columns];
        if ((row + col) % 2 === 0) {
          clip(a, b, c);
          clip(a, c, d);
        } else {
          clip(a, b, d);
          clip(b, c, d);
        }
      }
    }
    return { nodes, triangles };
  }

  function topology(nodes, triangles) {
    const parent = nodes.map((_, i) => i);
    function root(i) {
      while (parent[i] !== i) {
        parent[i] = parent[parent[i]];
        i = parent[i];
      }
      return i;
    }
    const edges = new Map();
    for (const [a, b, c] of triangles) {
      parent[root(b)] = root(a);
      parent[root(c)] = root(a);
      for (const [from, to] of [[a, b], [b, c], [c, a]]) {
        const key = Math.min(from, to) * nodes.length + Math.max(from, to);
        const edge = edges.get(key);
        if (edge) edge.shared = true;
        else edges.set(key, { from, to, shared: false });
      }
    }
    const groups = new Map();
    const regionForNode = new Int32Array(nodes.length);
    for (let i = 0; i < nodes.length; i++) {
      const key = root(i);
      if (!groups.has(key)) groups.set(key, { index: groups.size, ids: [], left: Infinity, right: -Infinity, top: Infinity, bottom: -Infinity });
      const group = groups.get(key), { x, y } = nodes[i];
      group.ids.push(i);
      group.left = Math.min(group.left, x);
      group.right = Math.max(group.right, x);
      group.top = Math.min(group.top, y);
      group.bottom = Math.max(group.bottom, y);
      regionForNode[i] = group.index;
    }
    const regions = [...groups.values()];
    return { edges: [...edges.values()], regions, regionForNode };
  }

  function splitInterface(mesh, topo, spacing, seed, loaded) {
    const { nodes, triangles } = mesh;
    const { edges, regions, regionForNode } = topo;
    const copies = new Map();
    const seamEdges = [];
    function link(id) {
      if (!copies.has(id)) {
        const lower = nodes.length;
        nodes.push(nodes[id]);
        copies.set(id, { upper: id, lower, length: 0, damage: 0, degree: 0 });
      }
      return copies.get(id);
    }
    for (const { from, to, shared } of edges) {
      if (!shared || !loaded.has(regionForNode[from])) continue;
      if (Math.max(Math.abs(nodes[from].level), Math.abs(nodes[to].level)) > 1e-5) continue;
      const [left, right] = nodes[from].x < nodes[to].x ? [from, to] : [to, from];
      const a = link(left), b = link(right), length = nodes[right].x - nodes[left].x;
      a.length += length * 0.5;
      b.length += length * 0.5;
      a.degree++;
      b.degree++;
      seamEdges.push({ a, b, length });
    }
    for (const triangle of triangles) {
      if (triangle.some(id => nodes[id].level > 1e-5)) {
        for (let i = 0; i < 3; i++) triangle[i] = copies.get(triangle[i])?.lower ?? triangle[i];
      }
    }
    const links = [...copies.values()];
    for (const link of links) {
      const region = regions[regionForNode[link.upper]];
      const noise = Core.random01(Core.hashString(`${seed}:cohesive:${link.upper}`));
      const weakness = link.degree === 1 ? 0.52 : 1;
      link.stiffness = 11 * link.length / spacing;
      link.onset = (region.bottom - region.top) * 0.00014 * weakness * (0.88 + noise * 0.24);
      link.failure = link.onset * 4;
    }
    return { links, seamEdges, copies };
  }

  function element(nodes, ids) {
    const [a, b, c] = ids.map(i => nodes[i]);
    const twiceArea = (b.x - a.x) * (c.y - a.y) - (c.x - a.x) * (b.y - a.y);
    return {
      ids,
      area: twiceArea * 0.5,
      gx: [(b.y - c.y) / twiceArea, (c.y - a.y) / twiceArea, (a.y - b.y) / twiceArea],
      gy: [(c.x - b.x) / twiceArea, (a.x - c.x) / twiceArea, (b.x - a.x) / twiceArea]
    };
  }

  function matrix(elements, size) {
    const rows = Array.from({ length: size }, (_, i) => new Map([[i, 1e-7]]));
    const diagonal = new Float64Array(size);
    // Constant-strain triangles, E = 1, unit thickness and plane stress.
    const normal = 1 / (1 - poisson * poisson), coupling = normal * poisson, shear = normal * (1 - poisson) * 0.5;
    function add(row, col, value) {
      rows[row].set(col, (rows[row].get(col) || 0) + value);
    }
    for (const { ids, gx, gy, area } of elements) {
      for (let i = 0; i < 3; i++) {
        const a = 2 * ids[i];
        for (let j = 0; j < 3; j++) {
          const b = 2 * ids[j];
          add(a, b, area * (normal * gx[i] * gx[j] + shear * gy[i] * gy[j]));
          add(a, b + 1, area * (coupling * gx[i] * gy[j] + shear * gy[i] * gx[j]));
          add(a + 1, b, area * (coupling * gy[i] * gx[j] + shear * gx[i] * gy[j]));
          add(a + 1, b + 1, area * (normal * gy[i] * gy[j] + shear * gx[i] * gx[j]));
        }
      }
    }
    const offsets = new Uint32Array(size + 1);
    const length = rows.reduce((sum, row) => sum + row.size, 0);
    const columns = new Uint32Array(length), values = new Float64Array(length);
    let cursor = 0;
    for (let i = 0; i < size; i++) {
      offsets[i] = cursor;
      diagonal[i] = rows[i].get(i);
      for (const [j, value] of rows[i]) {
        columns[cursor] = j;
        values[cursor++] = value;
      }
    }
    offsets[size] = cursor;
    return { offsets, columns, values, diagonal };
  }

  function multiply(state, input, output) {
    const { offsets, columns, values } = state.stiffness;
    for (let i = 0; i < input.length; i++) {
      let result = 0;
      for (let k = offsets[i]; k < offsets[i + 1]; k++) result += values[k] * input[columns[k]];
      output[i] = result;
    }
    for (const link of state.links) {
      const upper = 2 * link.upper, lower = 2 * link.lower;
      const k = link.stiffness * (1 - link.damage);
      const tx = k * 0.45 * (input[lower] - input[upper]);
      const ty = k * (input[lower + 1] - input[upper + 1]);
      output[upper] -= tx;
      output[lower] += tx;
      output[upper + 1] -= ty;
      output[lower + 1] += ty;
    }
  }

  function* equilibriumIterations(state, load) {
    const { u, dofs, prescribed, residual, direction, inverse, product } = state;
    for (let i = 0; i < u.length; i++) if (dofs[i]) u[i] = prescribed[i] * load;
    inverse.set(state.stiffness.diagonal);
    for (const link of state.links) {
      const k = link.stiffness * (1 - link.damage);
      for (const id of [link.upper, link.lower]) {
        inverse[id * 2] += k * 0.45;
        inverse[id * 2 + 1] += k;
      }
    }
    multiply(state, u, product);
    let norm = 0;
    for (let i = 0; i < u.length; i++) {
      inverse[i] = dofs[i] ? 0 : 1 / inverse[i];
      residual[i] = dofs[i] ? 0 : state.force[i] * load - product[i];
      direction[i] = residual[i] * inverse[i];
      norm += direction[i] * residual[i];
    }
    const initialNorm = norm;
    const tolerance = Math.max(1e-13, initialNorm * 1e-10);
    const iterations = state.faceLoad ? 1800 : 380;
    let iteration = 0;
    for (; iteration < iterations && norm > tolerance; iteration++) {
      multiply(state, direction, product);
      let curvature = 0;
      for (let i = 0; i < u.length; i++) curvature += direction[i] * product[i];
      if (curvature <= 1e-16) break;
      const scale = norm / curvature;
      let updated = 0;
      for (let i = 0; i < u.length; i++) {
        u[i] += scale * direction[i];
        if (dofs[i]) continue;
        residual[i] -= scale * product[i];
        updated += residual[i] * residual[i] * inverse[i];
      }
      const ratio = updated / norm;
      for (let i = 0; i < u.length; i++) direction[i] = residual[i] * inverse[i] + ratio * direction[i];
      norm = updated;
      if ((iteration & 15) === 15) yield;
    }
    state.iterations = iteration;
    state.residualNorm = initialNorm > 0 ? Math.sqrt(norm / initialNorm) : 0;
  }

  function faceNodes(nodes, ids) {
    const sorted = [...ids].sort((a, b) => nodes[a].x - nodes[b].x);
    return sorted.map((id, i) => {
      const left = sorted[Math.max(0, i - 1)];
      const right = sorted[Math.min(sorted.length - 1, i + 1)];
      return { id, width: (nodes[right].x - nodes[left].x) * 0.5 };
    });
  }

  function applyFaceTraction(nodes, top, bottom, dofs, force) {
    const topFace = faceNodes(nodes, top), bottomFace = faceNodes(nodes, bottom);
    const topLength = topFace.reduce((sum, node) => sum + node.width, 0);
    const bottomLength = bottomFace.reduce((sum, node) => sum + node.width, 0);
    // E is normalized to the grid's reference axial stiffness per pitch.
    // The dimensionless line load is therefore the lattice's 0.012 as well.
    const resultant = plateTraction * Math.min(topLength, bottomLength);
    if (!resultant) return null;
    for (const { id, width } of topFace) force[2 * id + 1] = resultant * width / topLength;
    for (const { id, width } of bottomFace) force[2 * id + 1] = -resultant * width / bottomLength;
    const left = bottomFace[0].id, right = bottomFace.at(-1).id;
    dofs[2 * left] = dofs[2 * left + 1] = dofs[2 * right + 1] = 1;
    return { pins: [left, right], topFace, bottomFace, topLength, bottomLength, resultant };
  }

  function create(mask, spacing, fracture = false, seed = 0) {
    const { bounds, negativeSpace } = mask;
    const random = Core.random01(Core.hashString(`${seed}:0:void-notch-height`));
    const seamY = fracture ? bounds.cy + (negativeSpace ? (random - 0.5) * bounds.height * 0.30 : -bounds.height * 0.02) : null;
    const mesh = sampleMesh(mask, spacing, seamY);
    const { nodes, triangles } = mesh;
    const topo = topology(nodes, triangles);
    const largest = topo.regions.reduce((best, region) => !best || region.ids.length > best.ids.length ? region : best, null);
    const loaded = new Set(topo.regions.filter(region => negativeSpace
      ? region === largest : region.bottom - region.top >= bounds.height * 0.34).map(region => region.index));
    const split = fracture ? splitInterface(mesh, topo, spacing, seed, loaded) : { links: [], seamEdges: [], copies: new Map() };
    const elements = triangles.map(ids => element(nodes, ids));
    const size = nodes.length * 2;
    const dofs = new Uint8Array(size), prescribed = new Float64Array(size), force = new Float64Array(size);
    const fixtures = [];
    let faceLoad = null;
    for (const region of topo.regions) {
      const height = region.bottom - region.top;
      const { ids } = region;
      if (!loaded.has(region.index)) {
        for (const i of ids) dofs[2 * i] = dofs[2 * i + 1] = 1;
        continue;
      }
      const band = spacing * (negativeSpace ? 0.16 : 0.8);
      const top = ids.filter(i => nodes[i].y <= region.top + band);
      const bottom = ids.filter(i => nodes[i].y >= region.bottom - band);
      if (negativeSpace && !fracture) faceLoad = applyFaceTraction(nodes, top, bottom, dofs, force);
      if (!faceLoad) {
        for (const i of top) {
          dofs[2 * i] = Number(fracture);
          dofs[2 * i + 1] = 1;
          prescribed[2 * i + 1] = height * (fracture ? -tensionStrain / 2 : compressionStrain);
        }
        for (const i of bottom) {
          dofs[2 * i] = dofs[2 * i + 1] = 1;
          prescribed[2 * i + 1] = fracture ? height * tensionStrain / 2 : 0;
        }
      }
      fixtures.push({ top, bottom, region });
    }
    const boundary = topo.edges.filter(edge => !edge.shared).map(({ from, to }) => {
      // Follow the matching face at a seam meeting a free edge.
      const down = nodes[from].level + nodes[to].level > 1e-5;
      return down && fracture ? [split.copies.get(from)?.lower ?? from, split.copies.get(to)?.lower ?? to] : [from, to];
    });
    const state = { ...mesh, ...split, fixtures, spacing, boundary, elements, fracture,
      regions: topo.regions, dofs, prescribed, force, faceLoad, stiffness: matrix(elements, size),
      u: new Float64Array(size), residual: new Float64Array(size), direction: new Float64Array(size),
      inverse: new Float64Array(size), product: new Float64Array(size),
      levels: [], residualNorm: 0, failures: [], previousLoad: 0 };
    if (fracture) state.levels.push({ u: state.u.slice(), damage: new Float32Array(split.links.length) });
    else {
      for (const _ of equilibriumIterations(state, 1)) { /* Finish a single elastic solve. */ }
    }
    return state;
  }

  function* fractureLevels(state) {
    while (state.levels.length <= fractureSteps) {
      const step = state.levels.length;
      const load = Core.smoothstep(0, 1, step / fractureSteps);
      // An equilibrium scales with grip travel until the stiffness changes.
      if (state.previousLoad > 0) {
        for (let i = 0; i < state.u.length; i++) state.u[i] *= load / state.previousLoad;
      } else {
        yield* equilibriumIterations(state, load);
      }
      state.previousLoad = load;
      for (let sweep = 0; sweep < 8; sweep++) {
        let changed = 0;
        for (const link of state.links) {
          const dy = state.u[link.lower * 2 + 1] - state.u[link.upper * 2 + 1];
          if (dy <= link.onset || link.damage >= 1) continue;
          const damage = dy >= link.failure ? 1
            : link.failure * (dy - link.onset) / (dy * (link.failure - link.onset));
          if (damage > link.damage) {
            changed = Math.max(changed, damage - link.damage);
            if (damage === 1) state.failures.push({ step, x: state.nodes[link.upper].x });
            link.damage = damage;
          }
        }
        if (changed <= 0) break;
        yield* equilibriumIterations(state, load);
        if (changed < 0.002) break;
      }
      state.levels.push({ u: state.u.slice(), damage: Float32Array.from(state.links, link => link.damage) });
      yield;
    }
  }

  function sample(state, progress, synchronous = true) {
    const load = Core.smoothstep(0, 1, progress);
    if (!state.fracture) return { u: state.u, load, factor: load, damaged: () => 0, step: 0 };
    const bracket = Core.presentationSample(progress, fractureSteps, true);
    state.solver ??= fractureLevels(state);
    // In live playback spend a few milliseconds per frame on upcoming loads.
    // Explicit scrubs and export resolve the requested step before drawing.
    const deadline = synchronous ? Infinity : performance.now() + 3;
    const target = Math.min(fractureSteps, bracket.upper + (synchronous ? 0 : 4));
    while (state.levels.length <= target && performance.now() < deadline) state.solver.next();
    const last = state.levels.length - 1;
    const lower = Math.min(bracket.lower, last), upper = Math.min(bracket.upper, last);
    const before = state.levels[lower], after = state.levels[upper];
    const failedIncrement = lower !== upper && state.failures.some(event => event.step === upper);
    const blend = failedIncrement ? 0 : bracket.fraction;
    const shownLoad = last < bracket.upper && last < bracket.lower ? Core.smoothstep(0, 1, last / fractureSteps) : load;
    const u = Float64Array.from(before.u, (value, i) =>
      state.dofs[i] ? state.prescribed[i] * shownLoad : value + blend * (after.u[i] - value)
    );
    return { u, load: shownLoad, factor: 1, damaged: i => before.damage[i], step: lower };
  }

  function positions(state, response, scale) {
    const { nodes } = state, { u, factor } = response;
    const x = new Float64Array(nodes.length), y = new Float64Array(nodes.length);
    for (let i = 0; i < nodes.length; i++) {
      x[i] = nodes[i].x + scale * factor * u[2 * i];
      y[i] = nodes[i].y + scale * factor * u[2 * i + 1];
    }
    return { x, y };
  }

  function compressionDisplayScale(state) {
    // Display magnification can close a very narrow aperture even when the
    // physical solution does not. Check the moving boundary before exaggerating it.
    const { boundary, nodes, u } = state;
    const end = positions(state, { u, factor: 1 }, 2.4);
    const edges = boundary.map(([a, b]) => {
      const xs = [nodes[a].x, nodes[b].x, end.x[a], end.x[b]];
      const ys = [nodes[a].y, nodes[b].y, end.y[a], end.y[b]];
      return { a, b, left: Math.min(...xs), right: Math.max(...xs), top: Math.min(...ys), bottom: Math.max(...ys) };
    });
    const candidates = [];
    for (let i = 0; i < edges.length; i++) {
      const p = edges[i];
      for (let j = i + 1; j < edges.length; j++) {
        const q = edges[j];
        if (p.a === q.a || p.a === q.b || p.b === q.a || p.b === q.b) continue;
        if (p.right < q.left || q.right < p.left || p.bottom < q.top || q.bottom < p.top) continue;
        candidates.push([p.a, p.b, q.a, q.b]);
      }
    }
    for (let tick = 1; tick <= 24; tick++) {
      const { x, y } = positions(state, { u, factor: 1 }, tick / 10);
      const side = (a, b, c) => (x[b] - x[a]) * (y[c] - y[a]) - (x[c] - x[a]) * (y[b] - y[a]);
      if (candidates.some(([a, b, c, d]) => side(a, b, c) * side(a, b, d) < -1e-6
          && side(c, d, a) * side(c, d, b) < -1e-6)) return Math.max(0, tick - 1) / 10;
    }
    return 2.4;
  }

  function surfaceLoops(state, opened) {
    const edges = new Map(), stride = state.nodes.length;
    function add(a, b) {
      const key = Math.min(a, b) * stride + Math.max(a, b);
      if (edges.has(key)) edges.delete(key);
      else edges.set(key, [a, b]);
    }
    for (const [a, b] of state.boundary) add(a, b);
    for (let i = 0; i < state.seamEdges.length; i++) {
      const { a, b } = state.seamEdges[i];
      if (opened[i]) {
        add(b.upper, a.upper);
        add(a.lower, b.lower);
      } else {
        add(b.upper, b.lower);
        add(a.lower, a.upper);
      }
    }
    const next = new Map();
    for (const [a, b] of edges.values()) {
      if (!next.has(a)) next.set(a, []);
      next.get(a).push(b);
    }
    const loops = [];
    while (next.size) {
      const start = next.keys().next().value, loop = [];
      let i = start;
      do {
        loop.push(i);
        const outgoing = next.get(i);
        if (!outgoing?.length) break;
        const to = outgoing.pop();
        if (!outgoing.length) next.delete(i);
        i = to;
      } while (i !== start);
      if (i === start && loop.length > 2) loops.push(loop);
    }
    return loops;
  }

  function paintSurface(ctx, state, pose, field, opened, colors) {
    const { x, y } = pose;
    const surface = new Path2D(), split = new Path2D();
    const topology = opened.map(Number).join("");
    if (state.outlineTopology !== topology) {
      state.outlineTopology = topology;
      state.outlines = surfaceLoops(state, opened);
    }
    for (const loop of state.outlines) {
      surface.moveTo(x[loop[0]], y[loop[0]]);
      for (let i = 1; i < loop.length; i++) surface.lineTo(x[loop[i]], y[loop[i]]);
      surface.closePath();
    }
    for (let i = 0; i < state.seamEdges.length; i++) {
      if (!opened[i]) continue;
      const { a, b } = state.seamEdges[i];
      split.moveTo(x[a.upper], y[a.upper]);
      split.lineTo(x[b.upper], y[b.upper]);
      split.moveTo(x[a.lower], y[a.lower]);
      split.lineTo(x[b.lower], y[b.lower]);
    }
    const top = Math.min(...state.regions.map(region => region.top));
    const bottom = Math.max(...state.regions.map(region => region.bottom));
    if (!(top < bottom)) return;
    const fill = ctx.createLinearGradient(0, top, 0, bottom);
    fill.addColorStop(0, colors.cyan);
    fill.addColorStop(0.42, colors.cyanDim);
    fill.addColorStop(1, colors.blue);
    const color = ctx.createLinearGradient(0, top, 0, bottom);
    for (let i = 0; i < field.length; i++) {
      const alpha = Math.round(Core.clamp(Math.abs(field[i]), 0, 0.8) * 150).toString(16).padStart(2, "0");
      color.addColorStop((i + 0.5) / field.length, (field[i] < 0 ? colors.blue : colors.orange) + alpha);
    }
    ctx.save();
    ctx.globalAlpha = 0.59;
    ctx.fillStyle = fill;
    ctx.fill(surface, "evenodd");
    ctx.globalAlpha = 1;
    ctx.fillStyle = color;
    ctx.fill(surface, "evenodd");
    ctx.globalAlpha = 0.68;
    ctx.strokeStyle = colors.paper;
    ctx.lineWidth = 1.1;
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    ctx.stroke(surface);
    ctx.globalAlpha = 0.88;
    ctx.strokeStyle = colors.sand;
    ctx.stroke(split);
    ctx.restore();
  }

  function fixturePlate(ctx, left, right, y, colors) {
    ctx.globalAlpha = 0.26;
    ctx.fillStyle = colors.paper;
    ctx.fillRect(left, y - 2.5, right - left, 5);
    ctx.globalAlpha = 0.70;
    ctx.strokeStyle = colors.paper;
    ctx.strokeRect(left, y - 2.5, right - left, 5);
  }

  function drawFixtures(ctx, state, pose, load, colors) {
    const { x, y } = pose;
    ctx.save();
    ctx.lineWidth = 1;
    for (const { top, bottom } of state.fixtures) {
      for (const [nodes, upper] of [[top, true], [bottom, false]]) {
        if (!nodes.length) continue;
        const left = Math.min(...nodes.map(id => x[id])) - 9, right = Math.max(...nodes.map(id => x[id])) + 9;
        const height = upper ? Math.min(...nodes.map(id => y[id])) : Math.max(...nodes.map(id => y[id]));
        const rail = height + (upper ? -3.8 : 3.8);
        if (!state.faceLoad) fixturePlate(ctx, left, right, rail, colors);
        ctx.beginPath();
        if (upper || state.fracture || state.faceLoad) {
          const length = 13 + 18 * load, count = Math.max(1, Math.round((right - left) / 46));
          const sign = (upper ? 1 : -1) * (state.fracture ? -1 : 1);
          const outside = upper ? -1 : 1;
          const near = rail + outside * 5;
          const tail = Math.min(near, near + outside * length);
          const tip = Math.max(near, near + outside * length);
          for (let k = 0; k < count; k++) {
            const px = left + (k + 0.5) * (right - left) / count;
            const nearest = state.faceLoad ? nodes.reduce((a, b) => Math.abs(px - x[a]) < Math.abs(px - x[b]) ? a : b) : null;
            const offset = nearest === null ? 0 : y[nearest] - height;
            const arrow = (sign > 0 ? tip : tail) + offset;
            ctx.moveTo(px, tail + offset);
            ctx.lineTo(px, tip + offset);
            ctx.moveTo(px - 4, arrow - 5 * sign);
            ctx.lineTo(px, arrow);
            ctx.lineTo(px + 4, arrow - 5 * sign);
          }
          ctx.strokeStyle = colors.orange;
          ctx.globalAlpha = 0.55 + load * 0.32;
        } else {
          for (let px = left + 13; px < right; px += 21) {
            ctx.moveTo(px, rail + 2.5);
            ctx.lineTo(px - 6, rail + 10);
            ctx.lineTo(px + 6, rail + 10);
            ctx.closePath();
          }
          ctx.moveTo(left, rail + 10);
          ctx.lineTo(right, rail + 10);
          ctx.strokeStyle = colors.cyan;
          ctx.globalAlpha = 0.64;
        }
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  function drawStabilizers(ctx, state, pose, colors) {
    if (!state.faceLoad) return;
    ctx.save();
    ctx.strokeStyle = colors.cyan;
    ctx.globalAlpha = 0.7;
    ctx.lineWidth = 1.1;
    ctx.beginPath();
    for (const id of state.faceLoad.pins) {
      const x = pose.x[id], y = pose.y[id] + 1;
      ctx.moveTo(x, y);
      ctx.lineTo(x - 6, y + 8);
      ctx.lineTo(x + 6, y + 8);
      ctx.closePath();
    }
    ctx.stroke();
    ctx.restore();
  }

  function measure(state, response, pose, apertureMask) {
    let area = 0, axial = 0, transverse = 0, minAreaRatio = Infinity, outerBulge = 0;
    let apertureMotion = 0, supportError = 0;
    const heightBins = new Float64Array(9), weights = new Float64Array(9);
    const top = Math.min(...state.regions.map(region => region.top));
    const bottom = Math.max(...state.regions.map(region => region.bottom));
    for (const { ids, gx, gy, area: originalArea } of state.elements) {
      let ex = 0, ey = 0;
      for (let i = 0; i < 3; i++) {
        ex += gx[i] * response.u[ids[i] * 2] * response.factor;
        ey += gy[i] * response.u[ids[i] * 2 + 1] * response.factor;
      }
      area += originalArea;
      axial += originalArea * ey;
      transverse += originalArea * ex;
      const [a, b, c] = ids;
      const { x, y } = pose;
      const areaRatio = ((x[b] - x[a]) * (y[c] - y[a]) - (y[b] - y[a]) * (x[c] - x[a])) / (originalArea * 2);
      minAreaRatio = Math.min(minAreaRatio, areaRatio);
      const restHeight = (state.nodes[a].y + state.nodes[b].y + state.nodes[c].y) / 3;
      const bin = Math.min(heightBins.length - 1, Math.floor(heightBins.length * (restHeight - top) / (bottom - top)));
      heightBins[bin] += originalArea * ey;
      weights[bin] += originalArea;
    }
    const levels = heightBins.map((sum, i) => weights[i] ? sum / weights[i] / 0.036 : 0);
    const main = state.fixtures[0]?.region;
    if (main && apertureMask) {
      for (const i of main.ids) {
        const { x, y } = state.nodes[i], dx = pose.x[i] - x, dy = pose.y[i] - y;
        const nearEdge = Math.abs(x - main.left) < state.spacing * 0.24 || Math.abs(x - main.right) < state.spacing * 0.24;
        if (nearEdge) outerBulge = Math.max(outerBulge, dx * Math.sign(x - (main.left + main.right) / 2));
        if (apertureMask.contains(x + state.spacing * 0.4, y) || apertureMask.contains(x - state.spacing * 0.4, y) ||
            apertureMask.contains(x, y + state.spacing * 0.4) || apertureMask.contains(x, y - state.spacing * 0.4)) {
          apertureMotion = Math.max(apertureMotion, Math.hypot(dx, dy));
        }
      }
    }
    const scale = state.fracture ? 2 : 2.4;
    for (const { top, bottom } of state.fixtures) {
      for (const i of [...top, ...bottom]) {
        if (!state.dofs[2 * i + 1]) continue;
        const expected = state.nodes[i].y + state.prescribed[2 * i + 1] * response.load * scale;
        supportError = Math.max(supportError, Math.abs(pose.y[i] - expected));
      }
    }
    return { levels, materialArea: area, axialStrain: axial / area, transverseStrain: transverse / area,
      minAreaRatio, outerBulge, apertureMotion, supportError };
  }

  function referenceGridStep({ w, h, mask }) {
    const viewportStep = Math.max(12, Math.round(Math.min(w, h) / 56));
    const fontSize = (mask.voidMask ?? mask).fontSize;
    const fontStep = fontSize ? Math.max(3, Math.round(fontSize / 23)) : viewportStep;
    return Math.min(viewportStep, fontStep);
  }

  function drawStatic(env, colors, fracture) {
    const { mask, progress, ctx, fg, seed, geometry } = env;
    let modes = scenes.get(mask);
    if (!modes) scenes.set(mask, modes = new Map());
    let state = modes.get(fracture);
    if (!state) {
      const spacing = Math.max(3.5, mask.bounds.height / (fracture ? (mask.negativeSpace ? 24 : 27) : 32));
      state = create(mask, spacing, fracture, seed);
      state.displayScale = state.faceLoad ? compressionDisplayScale(state) : fracture ? 2 : 2.4;
      modes.set(fracture, state);
    }
    const scale = state.displayScale;
    const response = sample(state, progress, env.seek);
    const pose = positions(state, response, scale);
    const { levels, ...measurements } = measure(state, response, pose, mask.voidMask);
    const damage = new Map(state.links.map((link, i) => [link, response.damaged(i)]));
    const opened = state.seamEdges.map(({ a, b }) => damage.get(a) >= 1 || damage.get(b) >= 1);
    let openLength = 0, maxOpening = 0, seamLength = 0;
    for (let i = 0; i < state.seamEdges.length; i++) {
      const edge = state.seamEdges[i];
      seamLength += edge.length;
      if (!opened[i]) continue;
      openLength += edge.length;
      for (const { upper, lower } of [edge.a, edge.b]) {
        maxOpening = Math.max(maxOpening, pose.y[lower] - pose.y[upper]);
      }
    }
    if (geometry) {
      geometry.pitch = Math.max(2, state.spacing * 0.35);
      geometry.plateDisplacement = (_, x, y) => {
        let nearest = -1, distance = Infinity;
        for (const [i] of state.boundary) {
          const point = state.nodes[i];
          const squared = (point.x - x) ** 2 + (point.y - y) ** 2;
          if (squared < distance) {
            nearest = i;
            distance = squared;
          }
        }
        return nearest < 0 ? { dx: 0, dy: 0 }
          : { dx: pose.x[nearest] - state.nodes[nearest].x, dy: pose.y[nearest] - state.nodes[nearest].y };
      };
    }
    paintSurface(ctx, state, pose, levels, opened, colors);
    drawFixtures(fg || ctx, state, pose, response.load, colors);
    drawStabilizers(fg || ctx, state, pose, colors);
    const face = state.faceLoad;
    let delta = response.load * (fracture ? tensionStrain : compressionStrain);
    let forces = {};
    if (face) {
      const gridStep = referenceGridStep(env);
      const forceScale = 69e9 * 2.8e-5 / gridStep;
      const topResultantN = face.resultant * response.load * forceScale;
      const average = (side, length) => side.reduce((sum, { id, width }) => sum + width * state.u[id * 2 + 1], 0) / length;
      const { top, bottom } = state.fixtures[0].region;
      delta = response.load * (average(face.topFace, face.topLength) - average(face.bottomFace, face.bottomLength)) / (bottom - top);
      forces = { boundaryControl: "uniform-nominal-face-traction",
        topResultantN, bottomResultantN: -topResultantN, nominalTractionNPerPx: topResultantN / face.topLength,
        equilibriumResidual: state.residualNorm, shortening: delta };
    }
    const failures = state.failures.filter(event => event.step <= response.step);
    const description = mask.negativeSpace ? " · NUMERAL APERTURES" : " · SOLID NUMERALS";
    return {
      values: { ...measurements, ...forces, deformationScale: scale, maxOpening, openLength, seamLength, failures, solvedThrough: fracture ? (state.levels.length - 1) / fractureSteps : 1, load: response.load, strain: delta,
        elements: state.elements.length, fixtures: state.fixtures.length },
      readout: fracture
        ? `COHESIVE PLANE-STRESS CONTINUUM${description} · Δ/H ${(100 * delta).toFixed(2)} % · DEFORMATION ×${scale}\nOPEN INTERFACE ${(seamLength ? 100 * openLength / seamLength : 0).toFixed(1)} % · FAILED SITES ${failures.length}`
        : `ELASTIC PLANE-STRESS CONTINUUM${description} · Δ/H ${(100 * delta).toFixed(2)} % · DEFORMATION ×${scale}\n${face ? `UNIFORM FACE LOAD ±${(forces.topResultantN / 1000).toFixed(1)} kN · ` : ""}MEAN AXIAL STRAIN ${(100 * measurements.axialStrain).toFixed(2)} % · MEAN TRANSVERSE STRAIN ${(100 * measurements.transverseStrain).toFixed(2)} %`
    };
  }

  const shearScenes = new WeakMap();
  function drawShear(env, colors, state) {
    const { mask, ctx, fg, w, h, geometry } = env;
    let soft = shearScenes.get(mask);
    if (!soft) {
      const spacing = Math.max(3, mask.bounds.height / 34);
      const mesh = sampleMesh(mask, spacing, null);
      const { edges, regions, regionForNode } = topology(mesh.nodes, mesh.triangles);
      const cellWidth = w / state.columns, cellHeight = h / state.rows;
      const modeForRegion = regions.map(region => {
        const cx = (region.left + region.right) / 2, cy = (region.top + region.bottom) / 2;
        let best = 0, closest = Infinity;
        state.components.forEach((component, i) => {
          const dx = cx - (component.left + component.right + 1) * 0.5 * cellWidth;
          const dy = cy - (component.top + component.bottom + 1) * 0.5 * cellHeight;
          if (dx * dx + dy * dy < closest) {
            closest = dx * dx + dy * dy;
            best = i;
          }
        });
        return best;
      });
      const unitShape = mesh.nodes.map(({ y }, i) => {
        const region = regions[regionForNode[i]];
        return Math.sin(Math.PI * 0.5 * (region.bottom - y) / Math.max(1, region.bottom - region.top));
      });
      soft = { ...mesh, regions, regionForNode, modeForRegion, unitShape,
        seamEdges: [], boundary: edges.filter(edge => !edge.shared).map(edge => [edge.from, edge.to]) };
      shearScenes.set(mask, soft);
    }
    const baseShift = state.baseDisplacement * shearMotionScale;
    const shiftX = i => baseShift + soft.unitShape[i] * state.modes[soft.modeForRegion[soft.regionForNode[i]]].displacement * shearMotionScale;
    const x = Float64Array.from(soft.nodes, (p, i) => p.x + shiftX(i));
    const y = Float64Array.from(soft.nodes, p => p.y);
    const mean = state.modes.reduce((sum, mode) => sum + mode.displacement, 0) / Math.max(1, state.modes.length);
    const levels = Array.from({ length: 9 }, (_, i) => -mean / state.colorDisplacementRange * Math.sin(i / 8 * Math.PI * 0.5));
    paintSurface(ctx, soft, { x, y }, levels, [], colors);
    const fixtureCtx = fg || ctx;
    fixtureCtx.save();
    fixtureCtx.lineWidth = 1;
    for (const region of soft.regions) {
      if (region.bottom - region.top < mask.bounds.height * 0.35) continue;
      fixturePlate(fixtureCtx, region.left + baseShift - 9, region.right + baseShift + 9, region.bottom + 4, colors);
    }
    fixtureCtx.restore();
    if (geometry) geometry.plateDisplacement = (slot, px, py) => {
      const region = soft.regions.find(r => px >= r.left - 1 && px <= r.right + 1);
      if (!region) return { dx: baseShift, dy: 0 };
      const shape = Math.sin(Math.PI * 0.5 * Core.clamp((region.bottom - py) / Math.max(1, region.bottom - region.top)));
      return { dx: baseShift + shape * state.modes[soft.modeForRegion[region.index]].displacement * shearMotionScale, dy: 0 };
    };
    return {
      values: { baseShift, signedRelativeMin: state.minimumSignedDisplacement, signedRelativeMax: state.maximumSignedDisplacement,
        maxShear: state.maximumStrain, fixedFootRelativeDisplacement: 0, elements: soft.triangles.length },
      readout: `FIRST-MODE SHEAR CONTINUUM · DEFORMED MATERIAL SURFACE · MOTION ×${shearMotionScale}\nBASE DRIVE ${state.driveFrequency.toFixed(2)} Hz · |γ|max ${(100 * state.maximumStrain).toFixed(2)} %`
    };
  }

  return { create, sample, positions, measure, drawStatic, drawShear };
});
