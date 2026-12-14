(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory(require("./core.js"));
  else root.SoftStructures = factory(root.ChronoCore);
})(globalThis, function (Core) {
  "use strict";

  const poisson = 0.44;
  const TAU = Math.PI * 2;
  const fractureSteps = 48;
  const compressionStrain = 0.042;
  const plateTraction = 0.012;
  const tensionStrain = 0.055;
  const planeStressLimit = 0.08;
  const scenes = new WeakMap();

  function sampleMesh(mask, spacing, seam) {
    const { left, right, top, bottom } = mask.bounds;
    const seamY = seam?.y ?? null;
    const inMaterial = mask.contours
      ? (x, y) => globalThis.NumeralGeometry.contains(x, y, mask.contours)
      : mask.voidMask?.contours
        ? (x, y) => x >= left && x <= right && y >= top && y <= bottom
          && !globalThis.NumeralGeometry.contains(x, y, mask.voidMask.contours)
        : mask.contains;
    const x0 = left - spacing * 0.53;
    const y0 = seamY == null ? top - spacing * 0.53 : seamY - Math.ceil((seamY - top) / spacing + 0.5) * spacing;
    const columns = Math.ceil((right - x0) / spacing) + 2;
    const rows = Math.ceil((bottom - y0) / spacing) + 2;
    const samples = Array.from({ length: columns * rows }, (_, i) => {
      const x = x0 + i % columns * spacing;
      const flatY = y0 + Math.floor(i / columns) * spacing;
      const level = seamY == null ? 0 : flatY - seamY;
      const xn = (x - left) / Math.max(spacing, right - left);
      const warp = seamY == null ? 0
        : seam.slope * (xn - 0.5)
          + seam.amplitude * Math.sin(TAU * seam.frequency * xn + seam.phase)
          + seam.secondaryAmplitude * Math.sin(TAU * seam.secondaryFrequency * xn + seam.secondaryPhase);
      const y = seamY == null ? flatY : flatY + warp * Math.exp(-Math.abs(level) / (spacing * 3));
      return { x, y, level, inside: inMaterial(x, y), id: -1, key: i };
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
      for (let i = 0; i < 32; i++) {
        const t = (inside + outside) * 0.5;
        if (inMaterial(a.x + t * (b.x - a.x), a.y + t * (b.y - a.y))) inside = t;
        else outside = t;
      }
      // This intersection is both a solver node and a rendered node. Keep it
      // on the canonical contour instead of introducing a safer display-only
      // offset that would make the two geometries disagree.
      const t = (inside + outside) * 0.5;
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
      const x = nodes[link.upper].x;
      const xn = Core.clamp((x - region.left) / Math.max(spacing, region.right - region.left));
      const primaryX = 0.08 + 0.84 * Core.random01(Core.hashString(`${seed}:cohesive-primary:${region.index}`));
      const primaryWidth = 0.08 + 0.12 * Core.random01(Core.hashString(`${seed}:cohesive-width:${region.index}`));
      const secondary = Core.random01(Core.hashString(`${seed}:cohesive-secondary:${region.index}`)) > 0.54;
      const secondaryX = 1 - primaryX * 0.72
        + (Core.random01(Core.hashString(`${seed}:cohesive-secondary-x:${region.index}`)) - 0.5) * 0.16;
      const primaryBand = Math.exp(-(((xn - primaryX) / primaryWidth) ** 2));
      const secondaryBand = secondary
        ? Math.exp(-(((xn - secondaryX) / (primaryWidth * 0.8)) ** 2)) : 0;
      const localNoise = Core.random01(Core.hashString(`${seed}:cohesive:${link.upper}`));
      const phase = TAU * Core.random01(Core.hashString(`${seed}:cohesive-phase:${region.index}`));
      const correlatedNoise = 0.5 + 0.5 * Math.sin(TAU * (1.2 + 1.4 * primaryWidth) * xn + phase);
      const toughness = 0.84 + 0.36 * Core.random01(Core.hashString(`${seed}:cohesive-toughness:${region.index}`));
      const disorder = 0.82 + 0.26 * localNoise + 0.14 * correlatedNoise;
      const initiation = Math.min(1, 1 - 0.28 * primaryBand, 1 - 0.16 * secondaryBand);
      const edgeWeakness = link.degree === 1 ? 0.72 : 1;
      const weakness = Math.min(edgeWeakness, initiation);
      link.stiffness = 11 * link.length / spacing;
      link.onset = (region.bottom - region.top) * 0.00017 * weakness * disorder * toughness;
      link.failure = link.onset * (3.8 + Core.random01(Core.hashString(`${seed}:cohesive-ductility:${link.upper}`)));
      link.materialFactor = disorder * toughness;
      link.initiationFactor = weakness;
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
    return { topFace, bottomFace, topLength, bottomLength, resultant };
  }

  function create(mask, spacing, fracture = false, seed = 0) {
    const { bounds, negativeSpace } = mask;
    const random = salt => Core.random01(Core.hashString(`${seed}:fracture-path:${salt}`));
    const seam = fracture ? {
      y: bounds.cy + bounds.height * (negativeSpace
        ? (random("height") - 0.5) * 0.34
        : (random("height") - 0.5) * 0.22),
      slope: bounds.height * (random("slope") - 0.5) * 0.16,
      amplitude: spacing * (0.38 + random("amplitude") * 0.58),
      frequency: 0.72 + random("frequency") * 1.05,
      phase: TAU * random("phase"),
      secondaryAmplitude: spacing * (0.12 + random("secondary-amplitude") * 0.34),
      secondaryFrequency: 1.65 + random("secondary-frequency") * 1.75,
      secondaryPhase: TAU * random("secondary-phase")
    } : null;
    const mesh = sampleMesh(mask, spacing, seam);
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
    const fractureVariant = seam ? {
      seed,
      model: "seeded-meandering-cohesive-interface-v2",
      seamY: seam.y,
      slope: seam.slope,
      amplitude: seam.amplitude,
      frequency: seam.frequency,
      secondaryAmplitude: seam.secondaryAmplitude,
      secondaryFrequency: seam.secondaryFrequency
    } : null;
    const state = { ...mesh, ...split, fixtures, spacing, boundary, elements, fracture, fractureVariant,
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

  function stressPalette(state, colors) {
    const key = [colors.ink, colors.rampLow, colors.rampNeutral, colors.rampHigh].join();
    if (state.palette?.key === key) return state.palette;
    const rgb = hex => [1, 3, 5].map(i => Number.parseInt(hex.slice(i, i + 2), 16));
    const ink = rgb(colors.ink), low = rgb(colors.rampLow);
    const stops = [
      { at: 0, rgb: low.map((value, i) => value * 0.72 + ink[i] * 0.28) },
      { at: 0.18, rgb: low },
      { at: 0.5, rgb: rgb(colors.rampNeutral) },
      { at: 1, rgb: rgb(colors.rampHigh) }
    ];
    const table = new Uint8ClampedArray(256 * 3);
    for (let i = 0; i < 256; i++) {
      const value = i / 255;
      const upper = stops.findIndex(stop => value <= stop.at && stop.at > 0);
      const a = stops[upper - 1], b = stops[upper], t = (value - a.at) / (b.at - a.at);
      for (let c = 0; c < 3; c++) table[3 * i + c] = a.rgb[c] + (b.rgb[c] - a.rgb[c]) * t;
    }
    state.palette = { key, stops, table };
    return state.palette;
  }

  function recoverNodalStress(state, stress) {
    // Area-weight adjacent element values for continuous color. The two
    // sides of a cohesive interface have separate nodes throughout the solve.
    if (!state.stressProjection) {
      const totals = new Float64Array(state.nodes.length);
      const weights = Float64Array.from(state.triangles, ids => {
        const area = element(state.nodes, ids).area;
        for (const id of ids) totals[id] += area;
        return area;
      });
      state.stressProjection = { totals, weights, nodal: new Float64Array(state.nodes.length) };
    }
    const { totals, weights, nodal } = state.stressProjection;
    nodal.fill(0);
    for (let i = 0; i < state.triangles.length; i++) {
      const contribution = weights[i] * stress[i];
      for (const node of state.triangles[i]) nodal[node] += contribution;
    }
    for (let i = 0; i < nodal.length; i++) if (totals[i]) nodal[i] /= totals[i];
    return nodal;
  }

  function stressTexture(state, pose, stress, limit, table, w, h) {
    const ratio = Math.min(1, 640 / w, 360 / h);
    if (!state.texture) {
      const canvas = document.createElement("canvas");
      canvas.width = Math.ceil(w * ratio);
      canvas.height = Math.ceil(h * ratio);
      const renderer = canvas.getContext("2d");
      state.texture = { canvas, renderer, pixels: renderer.createImageData(canvas.width, canvas.height) };
    }
    const { canvas, renderer, pixels } = state.texture;
    const { width, height, data } = pixels;
    const { x, y } = pose;
    const nodal = recoverNodalStress(state, stress);
    data.fill(0);
    for (let i = 0; i < state.triangles.length; i++) {
      const [a, b, c] = state.triangles[i];
      const ax = x[a] * ratio - 0.5, ay = y[a] * ratio - 0.5;
      const bx = x[b] * ratio - 0.5, by = y[b] * ratio - 0.5;
      const cx = x[c] * ratio - 0.5, cy = y[c] * ratio - 0.5;
      const left = Math.max(0, Math.ceil(Math.min(ax, bx, cx)));
      const right = Math.min(width - 1, Math.floor(Math.max(ax, bx, cx)));
      const top = Math.max(0, Math.ceil(Math.min(ay, by, cy)));
      const bottom = Math.min(height - 1, Math.floor(Math.max(ay, by, cy)));
      const determinant = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
      const orient = Math.sign(determinant);
      if (!orient) continue;
      const da = (ay - by) * orient, db = (by - cy) * orient, dc = (cy - ay) * orient;
      const shade = 255 / (Math.abs(determinant) * limit);
      const sa = nodal[a] * shade, sb = nodal[b] * shade, sc = nodal[c] * shade;
      for (let row = top; row <= bottom; row++) {
        let ea = orient * (bx - ax) * (row - ay) + da * (left - ax);
        let eb = orient * (cx - bx) * (row - by) + db * (left - bx);
        let ec = orient * (ax - cx) * (row - cy) + dc * (left - cx);
        let index = 4 * (row * width + left);
        for (let col = left; col <= right; col++, index += 4) {
          if (Math.min(ea, eb, ec) >= -1e-5) {
            const color = 3 * Math.round(Core.clamp(eb * sa + ec * sb + ea * sc, 0, 255));
            data[index] = table[color];
            data[index + 1] = table[color + 1];
            data[index + 2] = table[color + 2];
            data[index + 3] = 255;
          }
          ea += da;
          eb += db;
          ec += dc;
        }
      }
    }
    renderer.putImageData(pixels, 0, 0);
    return canvas;
  }

  function stressLegend(palette, title, limit) {
    return {
      title,
      stops: palette.stops.map(({ at, rgb }) => [at, `rgb(${rgb.join(",")})`]),
      ticks: ["0", `≥ ${Number(limit.toPrecision(3))}`]
    };
  }

  function paintSurface(ctx, state, pose, stress, limit, opened, colors, w, h) {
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
    const palette = stressPalette(state, colors);
    const texture = stressTexture(state, pose, stress, limit, palette.table, w, h);
    ctx.save();
    ctx.save();
    ctx.clip(surface, "evenodd");
    ctx.fillStyle = `rgb(${palette.stops[0].rgb.join(",")})`;
    ctx.fillRect(0, 0, w, h);
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(texture, 0, 0, w, h);
    ctx.restore();
    ctx.globalAlpha = 0.68;
    ctx.strokeStyle = colors.outline;
    ctx.lineWidth = 1.1;
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    ctx.stroke(surface);
    ctx.globalAlpha = 0.88;
    ctx.strokeStyle = colors.sand;
    ctx.stroke(split);
    ctx.restore();
    return palette;
  }

  function fixturePlate(ctx, left, right, y, colors) {
    ctx.globalAlpha = 0.26;
    ctx.fillStyle = colors.paper;
    ctx.fillRect(left, y - 2.5, right - left, 5);
    ctx.globalAlpha = 0.70;
    ctx.strokeStyle = colors.paper;
    ctx.strokeRect(left, y - 2.5, right - left, 5);
  }

  function fixtureReactions(state, response) {
    if (!state.fracture && state.renderFixtureForces) return state.renderFixtureForces;
    const forces = state.renderFixtureForces ??= new Float64Array(response.u.length);
    const links = state.fracture
      ? state.links.map((link, index) => ({ ...link, damage: response.damaged(index) }))
      : state.links;
    // The drawing may be showing an earlier damage state than the solver.
    multiply({ stiffness: state.stiffness, links }, response.u, forces);
    return forces;
  }

  function drawFixtures(env, state, pose, response, colors, faceForce) {
    const Forces = globalThis.ChronoForces;
    const ctx = env.fg || env.ctx;
    const { x, y } = pose;
    const xAt = node => x[node], yAt = node => y[node];
    const limit = Forces.lengthLimit(env.w, env.h);
    if (faceForce) {
      const { topFace, bottomFace, topLength, bottomLength } = state.faceLoad;
      const style = { color: colors.forceApplied, ink: colors.ink, maxLength: limit, reference: faceForce.reference };
      for (const [face, traction] of [[topFace, faceForce.resultant / topLength],
        [bottomFace, -faceForce.resultant / bottomLength]]) {
        Forces.drawLineLoad(ctx, face.filter(node => node.width > 0).map(node => node.id),
          xAt, yAt, traction, style);
      }
      return;
    }
    const reactions = fixtureReactions(state, response);
    const forceLoads = [];
    const displacementLoads = [];
    ctx.save();
    ctx.lineWidth = 1;
    for (const { top, bottom, region } of state.fixtures) {
      for (const [nodes, upper] of [[top, true], [bottom, false]]) {
        if (!nodes.length) continue;
        const left = Math.min(...nodes.map(id => x[id])) - 9, right = Math.max(...nodes.map(id => x[id])) + 9;
        const height = upper ? Math.min(...nodes.map(id => y[id])) : Math.max(...nodes.map(id => y[id]));
        const rail = height + (upper ? -3.8 : 3.8);
        fixturePlate(ctx, left, right, rail, colors);
        const point = Forces.midpoint(nodes, xAt, yAt);
        const fy = response.factor * nodes.reduce((sum, node) => sum + reactions[2 * node + 1], 0);
        if (state.fracture || !upper) forceLoads.push({ ...point, fy });
        if (state.fracture || upper) {
          const travel = response.load * nodes.reduce((sum, node) =>
            sum + state.prescribed[2 * node + 1], 0) / nodes.length;
          displacementLoads.push({
            ...point, fy: travel,
            reference: Math.max(1, (region.bottom - region.top)
              * (state.fracture ? tensionStrain * 0.5 : compressionStrain))
          });
        }
      }
    }
    const reference = state.spacing * (state.fracture ? 0.24 : 0.40);
    const maxLength = Forces.gripLengthLimit(env.w, env.h, forceLoads, reference);
    ctx.globalAlpha = 1;
    for (const load of forceLoads) Forces.draw(ctx, {
      ...load, reference, maxLength, color: colors.forceReaction, ink: colors.ink
    });
    for (const motion of displacementLoads) Forces.drawDisplacement(ctx, {
      ...motion, maxLength, color: colors.forceApplied, ink: colors.ink
    });
    ctx.restore();
  }

  function measure(state, response, pose, apertureMask) {
    let area = 0, axial = 0, transverse = 0, minAreaRatio = Infinity, outerBulge = 0;
    let apertureMotion = 0, supportError = 0;
    const stress = new Float32Array(state.elements.length);
    let stressIntegral = 0, stressMax = 0;
    for (let e = 0; e < state.elements.length; e++) {
      const { ids, gx, gy, area: originalArea } = state.elements[e];
      let ex = 0, ey = 0, gamma = 0;
      for (let i = 0; i < 3; i++) {
        const ux = response.u[ids[i] * 2] * response.factor;
        const uy = response.u[ids[i] * 2 + 1] * response.factor;
        ex += gx[i] * ux;
        ey += gy[i] * uy;
        gamma += gy[i] * ux + gx[i] * uy;
      }
      const sx = (ex + poisson * ey) / (1 - poisson * poisson);
      const sy = (ey + poisson * ex) / (1 - poisson * poisson);
      const tau = gamma / (2 * (1 + poisson));
      const equivalent = Math.sqrt(sx * sx - sx * sy + sy * sy + 3 * tau * tau);
      stress[e] = equivalent;
      stressIntegral += originalArea * equivalent;
      stressMax = Math.max(stressMax, equivalent);
      area += originalArea;
      axial += originalArea * ey;
      transverse += originalArea * ex;
      const [a, b, c] = ids;
      const { x, y } = pose;
      const areaRatio = ((x[b] - x[a]) * (y[c] - y[a]) - (y[b] - y[a]) * (x[c] - x[a])) / (originalArea * 2);
      minAreaRatio = Math.min(minAreaRatio, areaRatio);
    }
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
    const scale = state.displayScale ?? (state.fracture ? 2 : 2.4);
    for (const { top, bottom } of state.fixtures) {
      for (const i of [...top, ...bottom]) {
        if (!state.dofs[2 * i + 1]) continue;
        const expected = state.nodes[i].y + state.prescribed[2 * i + 1] * response.load * scale;
        supportError = Math.max(supportError, Math.abs(pose.y[i] - expected));
      }
    }
    return { stress, stressMean: stressIntegral / area, stressMax, materialArea: area, axialStrain: axial / area, transverseStrain: transverse / area,
      minAreaRatio, outerBulge, apertureMotion, supportError };
  }

  function referenceGridStep({ w, h, mask }) {
    const viewportStep = Math.max(12, Math.round(Math.min(w, h) / 56));
    const fontSize = (mask.voidMask ?? mask).fontSize;
    const fontStep = fontSize ? Math.max(3, Math.round(fontSize / 23)) : viewportStep;
    return Math.min(viewportStep, fontStep);
  }

  function drawStatic(env, colors, fracture) {
    const { mask, progress, ctx, fg, seed, geometry, w, h } = env;
    let modes = scenes.get(mask);
    if (!modes) scenes.set(mask, modes = new Map());
    const modeKey = fracture ? `fracture:${seed}` : "elastic";
    let state = modes.get(modeKey);
    if (!state) {
      const spacing = Math.max(3.5, mask.bounds.height / (fracture ? (mask.negativeSpace ? 24 : 27) : 32));
      state = create(mask, spacing, fracture, seed);
      state.displayScale = state.faceLoad ? compressionDisplayScale(state) : fracture ? 2 : 2.4;
      modes.set(modeKey, state);
    }
    const scale = state.displayScale;
    const response = sample(state, progress, env.seek);
    const pose = positions(state, response, scale);
    const { stress, ...measurements } = measure(state, response, pose, mask.voidMask);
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
    const palette = paintSurface(ctx, state, pose, stress, planeStressLimit, opened, colors, w, h);
    const face = state.faceLoad;
    let delta = response.load * (fracture ? tensionStrain : compressionStrain);
    let forces = {};
    let faceForce = null;
    if (face) {
      const gridStep = referenceGridStep(env);
      const forceScale = 69e9 * 2.8e-5 / gridStep;
      const topResultantN = face.resultant * response.load * forceScale;
      faceForce = {
        resultant: topResultantN,
        reference: face.resultant * forceScale / Math.min(face.topLength, face.bottomLength)
      };
      const average = (side, length) => side.reduce((sum, { id, width }) => sum + width * state.u[id * 2 + 1], 0) / length;
      const { top, bottom } = state.fixtures[0].region;
      delta = response.load * (average(face.topFace, face.topLength) - average(face.bottomFace, face.bottomLength)) / (bottom - top);
      forces = { boundaryControl: "uniform-nominal-face-traction",
        topResultantN, bottomResultantN: -topResultantN, nominalTractionNPerPx: topResultantN / face.topLength,
        equilibriumResidual: state.residualNorm, shortening: delta };
    }
    drawFixtures(env, state, pose, response, colors, faceForce);
    const failures = state.failures.filter(event => event.step <= response.step);
    const description = mask.negativeSpace ? " · NUMERAL APERTURES" : " · SOLID NUMERALS";
    const stressSummary = `VON MISES / E · MEAN ${measurements.stressMean.toFixed(3)} · MAX ${measurements.stressMax.toFixed(3)}`;
    return {
      legend: globalThis.ChronoForces.legend(stressLegend(palette, "Von Mises stress / E", planeStressLimit), colors,
        face ? "Face load · N/px" : null,
        face ? null : fracture ? "Grip reaction · relative" : "Support reaction · relative",
        face ? null : fracture ? "Prescribed grip motion · relative" : "Prescribed compression · relative"),
      values: { ...measurements, ...forces, stressQuantity: "vonMisesOverE", stressLimit: planeStressLimit, deformationScale: scale, maxOpening, openLength, seamLength, failures, fractureVariant: state.fractureVariant, solvedThrough: fracture ? (state.levels.length - 1) / fractureSteps : 1, load: response.load, strain: delta,
        elements: state.elements.length, fixtures: state.fixtures.length },
      readout: fracture
        ? `COHESIVE PLANE-STRESS CONTINUUM${description} · Δ/H ${(100 * delta).toFixed(2)} % · DEFORMATION ×${scale}\nOPEN INTERFACE ${(seamLength ? 100 * openLength / seamLength : 0).toFixed(1)} % · FAILED SITES ${failures.length}\n${stressSummary}`
        : `ELASTIC PLANE-STRESS CONTINUUM${description} · Δ/H ${(100 * delta).toFixed(2)} % · DEFORMATION ×${scale}\n${face ? `UNIFORM FACE LOAD ±${(forces.topResultantN / 1000).toFixed(1)} kN · ` : ""}${stressSummary}`
    };
  }

  const shearScenes = new WeakMap();
  const shearMotionScale = 22;
  const shearDriveHz = 1;
  const shearDamping = 0.08;
  const shearStep = 1 / 120;
  // The model has no calibrated length. Express its previous 0.11-unit drive
  // on a 240-unit reference specimen and report displacements as fractions of H.
  const shearDriveAmplitude = 0.11 / 240;
  const shearDriveOmega = 2 * Math.PI * shearDriveHz;
  const shearParticipation = 4 / Math.PI;

  function shearScene(env) {
    const { mask } = env;
    if (shearScenes.has(mask)) return shearScenes.get(mask);
    const { loops } = globalThis.ChronoTransitions.capture({ ...env, geometry: {} });
    const regions = mask.slots.filter(slot => slot.index != null).flatMap(({ index }) => {
      const boundaries = loops.filter(loop => loop.slot === index).map(loop =>
        loop.points.flatMap((point, i) => {
          // Sample long straight runs too. They bend under the sinusoidal warp.
          const next = loop.points[(i + 1) % loop.points.length];
          const count = Math.max(1, Math.ceil(Math.hypot(next.x - point.x, next.y - point.y) / 4));
          return Array.from({ length: count }, (_, part) => ({
            x: point.x + (next.x - point.x) * part / count,
            y: point.y + (next.y - point.y) * part / count
          }));
        })
      );
      const points = boundaries.flat();
      if (!points.length) return [];
      const xs = points.map(point => point.x), ys = points.map(point => point.y);
      const top = Math.min(...ys), bottom = Math.max(...ys);
      return [{ index, boundaries, left: Math.min(...xs), right: Math.max(...xs), top, bottom,
        height: Math.max(1, bottom - top) }];
    });
    const referenceHeight = Math.max(1, ...regions.map(region => region.height));
    const modes = regions.map(region => {
      const frequency = Core.clamp(0.93 * referenceHeight / region.height, 0.82, 1.18);
      const omega = 2 * Math.PI * frequency;
      const stiffness = Math.hypot(omega * omega - shearDriveOmega * shearDriveOmega,
        2 * shearDamping * omega * shearDriveOmega);
      const response = shearParticipation * shearDriveAmplitude * shearDriveOmega ** 2 / stiffness;
      return { region, frequency, omega, limit: 1.15 * response, displacement: 0, velocity: 0 };
    });
    const displacementLimit = Math.max(0.12 / 240, ...modes.map(mode => mode.limit));
    const stressLimit = Math.max(0.003, ...modes.map(({ region, limit }) =>
      limit * Math.PI * 0.5 * referenceHeight / region.height
    ));
    const state = { modes, referenceHeight, displacementLimit, stressLimit, step: 0,
      boundaries: regions.flatMap(region => region.boundaries) };
    shearScenes.set(mask, state);
    return state;
  }

  function sampleShear(state, env) {
    // Both display quantities use the original seismic phase for this clock minute.
    const minute = Core.bucketFor(env.nowMs, "minute");
    const seed = Core.hashString(`seismic:${minute}:${env.mask.text}`);
    const seconds = Core.clamp(env.progress) * 60;
    const position = seconds / shearStep;
    const step = Math.floor(position + 1e-8);
    const fraction = env.interpolate === false ? 0 : Math.max(0, position - step);
    if (state.seed !== seed || step < state.step) {
      state.seed = seed;
      state.phase = Core.random01(Core.hashString(`${seed}:0:ground-motion-phase`)) * 2 * Math.PI;
      state.step = 0;
      for (const mode of state.modes) {
        mode.displacement = 0;
        mode.velocity = 0;
      }
    }
    const drive = (time) => shearDriveAmplitude * Math.sin(shearDriveOmega * time + state.phase)
      * Core.smoothstep(0, 4, time) * (1 - Core.smoothstep(53, 60, time));
    const driveAcceleration = time => (drive(time + shearStep) - 2 * drive(time) + drive(time - shearStep))
      / (shearStep * shearStep);
    const advanceVelocity = (mode, acceleration) => mode.velocity + shearStep * (
      -shearParticipation * acceleration - 2 * shearDamping * mode.omega * mode.velocity
      - mode.omega ** 2 * mode.displacement
    );
    while (state.step < step) {
      const time = ++state.step * shearStep;
      const baseAcceleration = driveAcceleration(time);
      for (const mode of state.modes) {
        mode.velocity = advanceVelocity(mode, baseAcceleration);
        mode.displacement += mode.velocity * shearStep;
      }
    }
    // Interpolate the fixed-step response without advancing the solver.
    const nextTime = (step + 1) * shearStep;
    const base = drive(step * shearStep);
    const nextBase = drive(nextTime);
    const nextAcceleration = driveAcceleration(nextTime);
    const modes = state.modes.map(mode => ({ ...mode,
      displacement: mode.displacement + fraction * advanceVelocity(mode, nextAcceleration) * shearStep
    }));
    return { modes, base: base + fraction * (nextBase - base), seconds: (step + fraction) * shearStep };
  }

  function drawShear(env, colors, displacementColor) {
    const { ctx, fg, geometry } = env;
    const state = shearScene(env);
    const response = sampleShear(state, env);
    const baseDisplacement = response.base;
    const motionPixels = state.referenceHeight * shearMotionScale;
    const baseShift = baseDisplacement * motionPixels;
    const poses = new Map();
    const palette = displacementColor ? null : stressPalette(state, colors);
    const panels = [];
    const plate = fg || ctx;
    ctx.save();
    ctx.strokeStyle = colors.outline;
    ctx.lineWidth = 0.9;
    ctx.lineJoin = "round";
    for (const { region, displacement } of response.modes) {
      const { index, top, bottom, height, boundaries } = region;
      // u/H = q sin(π z / 2), with z measured from the base. τ/G = ∂u/∂y;
      // rigid table translation adds no strain, and visual gain adds no stress.
      const relative = z => displacement * Math.sin(Math.PI * 0.5 * z);
      const baseShear = -displacement * Math.PI * 0.5 * state.referenceHeight / height;
      const shear = z => baseShear * Math.cos(Math.PI * 0.5 * z);
      const shift = y => baseShift + motionPixels * relative(Core.clamp((bottom - y) / height));
      poses.set(index, shift);
      panels.push({ slot: index, foot: relative(0), middle: relative(0.5), tip: relative(1),
        baseShear, middleShear: shear(0.5), tipShear: shear(1), height });
      const fill = ctx.createLinearGradient(0, bottom, 0, top);
      for (let sample = 0; sample <= 16; sample++) {
        const z = sample / 16;
        if (displacementColor) {
          fill.addColorStop(z, displacementColor(Core.clamp(relative(z) / state.displacementLimit, -1, 1)));
        } else {
          const i = 3 * Math.round(255 * Core.clamp(Math.abs(shear(z)) / state.stressLimit));
          const { table } = palette;
          fill.addColorStop(z, `rgb(${table[i]}, ${table[i + 1]}, ${table[i + 2]})`);
        }
      }
      ctx.beginPath();
      for (const boundary of boundaries) {
        const [first, ...rest] = boundary;
        ctx.moveTo(first.x + shift(first.y), first.y);
        for (const { x, y } of rest) ctx.lineTo(x + shift(y), y);
        ctx.closePath();
      }
      ctx.fillStyle = fill;
      ctx.fill("evenodd");
      ctx.globalAlpha = 0.68;
      ctx.stroke();
      ctx.globalAlpha = 1;
    }
    ctx.restore();
    plate.save();
    plate.lineWidth = 0.8;
    for (const { region: { left, right, bottom } } of state.modes) {
      fixturePlate(plate, left + baseShift, right + baseShift, bottom + 2.5, colors);
    }
    plate.restore();

    if (geometry) Object.assign(geometry, {
      continuum: true,
      contourLoops: state.boundaries,
      plateDisplacement: (slot, x, y) => ({ dx: poses.get(slot)?.(y) ?? baseShift, dy: 0 })
    });
    const minimum = Math.min(0, ...panels.map(panel => panel.tip));
    const maximum = Math.max(0, ...panels.map(panel => panel.tip));
    const stressMax = Math.max(0, ...panels.map(panel => Math.abs(panel.baseShear)));
    const freeDecayFrequencyHz = Math.min(0.93, ...state.modes.map(mode => mode.frequency))
      * Math.sqrt(1 - shearDamping ** 2);
    const drive = `BASE DRIVE ${shearDriveHz.toFixed(3)} Hz`;
    return {
      values: { baseShift, baseDisplacement, driveFrequencyHz: shearDriveHz, freeDecayFrequencyHz,
        sampledSeconds: response.seconds, referenceHeight: state.referenceHeight, motionScale: shearMotionScale,
        panels, signedColorQuantity: displacementColor ? "relativeDisplacement" : undefined,
        signedColorRange: state.displacementLimit, signedColorNeutral: 0,
        signedRelativeMin: minimum, signedRelativeMax: maximum,
        stressQuantity: displacementColor ? undefined : "absoluteShearOverG", stressMax, stressLimit: state.stressLimit },
      legend: palette && stressLegend(palette, "Shear stress |τ| / G", state.stressLimit),
      readout: `FIRST-MODE SHEAR CONTINUUM · DEFORMED MATERIAL SURFACE · MOTION ×${shearMotionScale}\n`
        + (displacementColor
          ? `${drive} · MODAL f₁ ${freeDecayFrequencyHz.toFixed(2)} Hz · RELATIVE ${(100 * minimum).toFixed(3)} TO ${(100 * maximum).toFixed(3)} %H`
          : `${drive} · PEAK |τ| / G ${stressMax.toFixed(4)}`)
    };
  }

  return { create, sample, positions, measure, drawStatic, drawShear, sampleShear };
});
