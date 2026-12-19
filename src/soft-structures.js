(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory(
    require("./core.js"), require("./gray-scott-kernel.js")
  );
  else root.SoftStructures = factory(root.ChronoCore, root.ChronoGrayScottKernel);
})(globalThis, function (Core, Kernels) {
  "use strict";

  const poisson = 0.44;
  const TAU = Math.PI * 2;
  const fractureSteps = 48;
  const compressionStrain = 0.042;
  const plateTraction = 0.012;
  const tensionStrain = 0.055;
  const planeStressLimit = 0.08;
  const scenes = new WeakMap();
  const solverFinalizer = typeof FinalizationRegistry === "function"
    ? new FinalizationRegistry(solver => solver.dispose()) : null;

  function sampleMesh(mask, spacing, seam, cutSnap = 0) {
    const { left, right, top, bottom } = mask.bounds;
    const seamY = seam?.y ?? null;
    const containsVoid = mask.voidMask?.contours
      ? globalThis.NumeralGeometry.prepareContains(mask.voidMask.contours) : null;
    const inMaterial = mask.contours
      ? globalThis.NumeralGeometry.prepareContains(mask.contours)
      : containsVoid
        ? (x, y) => x >= left && x <= right && y >= top && y <= bottom && !containsVoid(x, y)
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
      // The solver and renderer share the cut node. The press may collapse
      // near-coincident cuts onto the inside vertex to avoid thin sliver elements.
      const t = (inside + outside) * 0.5;
      const near = a.inside && t < cutSnap ? a : b.inside && 1 - t < cutSnap ? b : null;
      const id = near ? vertex(near) : vertex({ x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y),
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
      for (let i = 1; i < polygon.length - 1; i++) {
        const first = polygon[0], second = polygon[i], third = polygon[i + 1];
        if (first !== second && second !== third && third !== first) triangles.push([first, second, third]);
      }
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

  function topology(nodes, triangles, connections = []) {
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
    for (const [a, b] of connections) parent[root(b)] = root(a);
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

  function sampleSurface(mask, spacing, cutSnap) {
    const mesh = sampleMesh(mask, spacing, null, cutSnap);
    const { edges, regions } = topology(mesh.nodes, mesh.triangles);
    return { ...mesh, edges, regions };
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
    const iterations = state.faceLoad ? 1800 : state.fracture ? 1200 : 380;
    if (state.rustSolver) {
      for (let index = 0; index < state.links.length; index++) {
        state.linkDamage[index] = state.links[index].damage;
      }
      state.rustSolver.begin(state.u, state.linkDamage, load, iterations);
      while (!state.rustSolver.iterate(16)) yield;
      const result = state.rustSolver.result();
      state.iterations = result.iterations;
      state.residualNorm = result.residualNorm;
      return;
    }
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
    state.rustSolver = Kernels?.createSoftSolver?.(
      state.stiffness, state.links, state.dofs, state.prescribed, state.force
    ) ?? null;
    state.linkDamage = state.rustSolver ? new Float64Array(state.links.length) : null;
    if (state.rustSolver) solverFinalizer?.register(state, state.rustSolver, state);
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
    const lower = Math.min(bracket.lower, last);
    const firstElastic = lower === 0 && state.levels[1]?.damage.every(value => value === 0);
    const level = firstElastic ? 1 : lower;
    const solved = state.levels[level];
    const solvedLoad = Core.smoothstep(0, 1, level / fractureSteps);
    const shownLoad = !level ? 0 : last < bracket.lower ? solvedLoad : load;
    // Equilibrium is linear with the damage held fixed. Scale the entire
    // displacement together with the grips, then pick up damage at its step.
    return { u: solved.u, load: shownLoad, factor: solvedLoad ? shownLoad / solvedLoad : 0,
      damaged: i => solved.damage[i], step: lower };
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
    const table = new Uint8ClampedArray(256 * 4);
    for (let i = 0; i < 256; i++) {
      const value = i / 255;
      const upper = stops.findIndex(stop => value <= stop.at && stop.at > 0);
      const a = stops[upper - 1], b = stops[upper], t = (value - a.at) / (b.at - a.at);
      for (let c = 0; c < 3; c++) table[4 * i + c] = a.rgb[c] + (b.rgb[c] - a.rgb[c]) * t;
      table[4 * i + 3] = 255;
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

  function materialTexture(state, pose, field, normalize, table, w, h) {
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
      const shade = 1 / Math.abs(determinant);
      const sa = normalize(field[a]) * shade, sb = normalize(field[b]) * shade, sc = normalize(field[c]) * shade;
      for (let row = top; row <= bottom; row++) {
        let ea = orient * (bx - ax) * (row - ay) + da * (left - ax);
        let eb = orient * (cx - bx) * (row - by) + db * (left - bx);
        let ec = orient * (ax - cx) * (row - cy) + dc * (left - cx);
        let index = 4 * (row * width + left);
        for (let col = left; col <= right; col++, index += 4) {
          if (Math.min(ea, eb, ec) >= -1e-5) {
            const color = 4 * Math.round(255 * Core.clamp(eb * sa + ec * sb + ea * sc));
            data[index] = table[color];
            data[index + 1] = table[color + 1];
            data[index + 2] = table[color + 2];
            data[index + 3] = table[color + 3];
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

  function materialSurface(loops, xAt, yAt) {
    const path = new Path2D();
    for (const loop of loops) {
      path.moveTo(xAt(loop[0]), yAt(loop[0]));
      for (let i = 1; i < loop.length; i++) path.lineTo(xAt(loop[i]), yAt(loop[i]));
      path.closePath();
    }
    return path;
  }

  function paintSurface(ctx, state, pose, stress, limit, opened, colors, w, h) {
    const { x, y } = pose;
    const split = new Path2D();
    const topology = opened.map(Number).join("");
    if (state.outlineTopology !== topology) {
      state.outlineTopology = topology;
      state.outlines = surfaceLoops(state, opened);
    }
    const surface = materialSurface(state.outlines, i => x[i], i => y[i]);
    for (let i = 0; i < state.seamEdges.length; i++) {
      if (!opened[i]) continue;
      const { a, b } = state.seamEdges[i];
      split.moveTo(x[a.upper], y[a.upper]);
      split.lineTo(x[b.upper], y[b.upper]);
      split.moveTo(x[a.lower], y[a.lower]);
      split.lineTo(x[b.lower], y[b.lower]);
    }
    const palette = stressPalette(state, colors);
    const texture = materialTexture(state, pose, recoverNodalStress(state, stress),
      value => value / limit, palette.table, w, h);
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
    const extent = Forces.verticalExtent(y.length, yAt);
    if (faceForce) {
      const { topFace, bottomFace, topLength, bottomLength } = state.faceLoad;
      const style = { color: colors.forceApplied, ink: colors.ink };
      const loads = [[topFace, -1, 1, topLength], [bottomFace, 1, -1, bottomLength]]
        .flatMap(([face, side, direction, length]) => Forces.nodeLoads(
          face.filter(node => node.width > 0), node => x[node.id], node => y[node.id],
          node => direction * faceForce.resultant * node.width / length,
          { ...style, side, reference: faceForce.reference * length / face.length }));
      Forces.drawFixtureLoads(ctx, env.w, env.h, extent, loads);
      return {};
    }
    const reactions = fixtureReactions(state, response);
    const reactionAt = node => response.factor * reactions[2 * node + 1];
    const gripResultants = [];
    const loads = [];
    const forceReference = state.spacing * (state.fracture ? 0.24 : 0.40);
    ctx.save();
    ctx.lineWidth = 1;
    for (const { top, bottom, region } of state.fixtures) {
      const gripLoads = state.fracture ? [] : loads;
      if (state.fracture) {
        gripResultants.push({
          top: top.reduce((force, node) => force + reactionAt(node), 0),
          bottom: bottom.reduce((force, node) => force + reactionAt(node), 0)
        });
      }
      for (const [nodes, side] of [[top, -1], [bottom, 1]]) {
        if (!nodes.length) continue;
        const upper = side < 0;
        const left = Math.min(...nodes.map(id => x[id])) - 9, right = Math.max(...nodes.map(id => x[id])) + 9;
        const height = upper ? Math.min(...nodes.map(id => y[id])) : Math.max(...nodes.map(id => y[id]));
        const rail = height + side * 3.8;
        fixturePlate(ctx, left, right, rail, colors);
        const fixture = { side, y: rail + side * 2.5, ink: colors.ink };
        gripLoads.push(...Forces.nodeLoads(nodes, xAt, () => fixture.y, reactionAt, {
          ...fixture, reference: forceReference / nodes.length,
          color: state.fracture ? colors.forceReaction : colors.forceApplied
        }));
      }
      if (state.fracture) {
        ctx.globalAlpha = 1;
        const specimen = Forces.verticalExtent(region.ids.length, i => yAt(region.ids[i]));
        Forces.drawFixtureLoads(ctx, env.w, env.h, specimen, gripLoads);
      }
    }
    ctx.globalAlpha = 1;
    Forces.drawFixtureLoads(ctx, env.w, env.h, extent, loads);
    ctx.restore();
    return state.fracture ? { gripResultants } : {};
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
      if (fracture) {
        for (const [key, previous] of modes) {
          if (!key.startsWith("fracture:")) continue;
          solverFinalizer?.unregister(previous);
          previous.rustSolver?.dispose?.();
          modes.delete(key);
        }
      }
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
      if (fracture) {
        let separated, connected;
        geometry.paintFractureMaterial = (layer, remaining, colors) => {
          // Reuse the final solver pose and close its seam by returning both
          // banks to their common rest geometry. Paint only the material fill.
          const loops = remaining > 0
            ? (separated ??= surfaceLoops(state, opened))
            : (connected ??= surfaceLoops(state, opened.map(() => false)));
          const surface = materialSurface(loops,
            i => state.nodes[i].x + (pose.x[i] - state.nodes[i].x) * remaining,
            i => state.nodes[i].y + (pose.y[i] - state.nodes[i].y) * remaining);
          const { rgb } = stressPalette(state, colors).stops[0];
          layer.fillStyle = `rgb(${rgb.join(",")})`;
          layer.fill(surface, "evenodd");
        };
      }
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
    Object.assign(forces, drawFixtures(env, state, pose, response, colors, faceForce));
    const failures = state.failures.filter(event => event.step <= response.step);
    const description = mask.negativeSpace ? " · NUMERAL APERTURES" : " · SOLID NUMERALS";
    const stressSummary = `VON MISES / E · MEAN ${measurements.stressMean.toFixed(3)} · MAX ${measurements.stressMax.toFixed(3)}`;
    return {
      legend: globalThis.ChronoForces.legend(stressLegend(palette, "Von Mises stress / E", planeStressLimit), colors,
        face ? "Face load · N/px" : fracture ? null : "Applied force / support reaction · relative",
        fracture ? "Grip reaction · relative" : null),
      values: { ...measurements, ...forces, solverBackend: state.rustSolver?.backend ?? "javascript", stressQuantity: "vonMisesOverE", stressLimit: planeStressLimit, deformationScale: scale, maxOpening, openLength, seamLength, failures, fractureVariant: state.fractureVariant, solvedThrough: fracture ? (state.levels.length - 1) / fractureSteps : 1, load: response.load, strain: delta,
        elements: state.elements.length, fixtures: state.fixtures.length },
      readout: fracture
        ? `COHESIVE PLANE-STRESS CONTINUUM${description} · Δ/H ${(100 * delta).toFixed(2)} % · DEFORMATION ×${scale}\nOPEN INTERFACE ${(seamLength ? 100 * openLength / seamLength : 0).toFixed(1)} % · FAILED SITES ${failures.length}\n${stressSummary}`
        : `ELASTIC PLANE-STRESS CONTINUUM${description} · Δ/H ${(100 * delta).toFixed(2)} % · DEFORMATION ×${scale}\n${face ? `UNIFORM FACE LOAD ±${(forces.topResultantN / 1000).toFixed(1)} kN · ` : ""}${stressSummary}`
    };
  }

  const shearScenes = new WeakMap();
  const shearMotionScale = 38;
  const shearDriveHz = 1;
  const shearDamping = 0.08;
  const shearStep = 1 / 120;
  // The model has no calibrated length. Express its previous 0.11-unit drive
  // on a 240-unit reference specimen and report displacements as fractions of H.
  const shearDriveAmplitude = 0.11 / 240;
  const shearDriveOmega = 2 * Math.PI * shearDriveHz;
  // A single material speed sets the dimensionless stiffness-to-mass scale.
  // The digits share the material; their shapes set their different periods.
  const shearFrequencyScale = 1.65;

  function shearBasis(u, z, du, dz) {
    return [
      [z, 0, dz], [z ** 2, 0, 2 * z * dz], [z ** 3, 0, 3 * z ** 2 * dz],
      [u * z, z * du, u * dz], [u * z ** 2, z ** 2 * du, 2 * u * z * dz],
      [u ** 2 * z, 2 * u * z * du, u ** 2 * dz]
    ];
  }

  function solveSymmetric(matrix, load) {
    const result = load.slice();
    for (let row = 0; row < matrix.length; row++) {
      for (let col = 0; col <= row; col++) {
        let entry = matrix[row][col];
        for (let k = 0; k < col; k++) entry -= matrix[row][k] * matrix[col][k];
        matrix[row][col] = row === col ? Math.sqrt(entry) : entry / matrix[col][col];
      }
      for (let col = 0; col < row; col++) result[row] -= matrix[row][col] * result[col];
      result[row] /= matrix[row][row];
    }
    for (let row = matrix.length - 1; row >= 0; row--) {
      for (let col = row + 1; col < matrix.length; col++) result[row] -= matrix[col][row] * result[col];
      result[row] /= matrix[row][row];
    }
    return result;
  }

  function numeralShearMode(region, referenceHeight) {
    const { left, right, top, bottom, height, boundaries } = region;
    const cx = (left + right) * 0.5;
    const halfWidth = Math.max(1, (right - left) * 0.5);
    const basisAt = (x, y) => shearBasis((x - cx) / halfWidth, (bottom - y) / height,
      referenceHeight / halfWidth, -referenceHeight / height);
    const count = shearBasis(0, 0, 0, 0).length;
    const stiffness = Array.from({ length: 2 * count }, () => new Float64Array(2 * count));
    const load = new Float64Array(2 * count);
    const normal = 1 / (1 - poisson ** 2), coupling = normal * poisson, shear = 1 / (2 * (1 + poisson));
    const samples = [];
    // Integrate across the ink intervals of the real contour, excluding
    // counters. Every trial function vanishes at the clamped foot.
    const station = Math.sqrt(3 / 5);
    for (let row = 0; row < 48; row++) {
      const y = top + height * (row + 0.5) / 48;
      const edges = [];
      for (const loop of boundaries) {
        for (let i = 0; i < loop.length; i++) {
          const a = loop[i], b = loop[(i + 1) % loop.length];
          if ((a.y > y) !== (b.y > y)) edges.push(a.x + (b.x - a.x) * (y - a.y) / (b.y - a.y));
        }
      }
      edges.sort((a, b) => a - b);
      for (let i = 0; i + 1 < edges.length; i += 2) {
        const middle = (edges[i] + edges[i + 1]) * 0.5;
        const radius = (edges[i + 1] - edges[i]) * 0.5;
        for (const [offset, weight] of [[-station, 5 / 9], [0, 8 / 9], [station, 5 / 9]]) {
          const x = middle + offset * radius, area = weight * radius * height / (48 * referenceHeight ** 2);
          const basis = basisAt(x, y);
          samples.push({ x, y, area });
          for (let j = 0; j < count; j++) {
            const [value, dx, dy] = basis[j];
            load[2 * j] += area * value;
            for (let k = 0; k < count; k++) {
              const [, ex, ey] = basis[k];
              stiffness[2 * j][2 * k] += area * (normal * dx * ex + shear * dy * ey);
              stiffness[2 * j][2 * k + 1] += area * (coupling * dx * ey + shear * dy * ex);
              stiffness[2 * j + 1][2 * k] += area * (coupling * dy * ex + shear * dx * ey);
              stiffness[2 * j + 1][2 * k + 1] += area * (normal * dy * ey + shear * dx * ex);
            }
          }
        }
      }
    }
    // Reduce the static response to a horizontal inertial load to one mode.
    // Its period follows from the strain energy and distributed modal mass.
    const weights = solveSymmetric(stiffness, load);
    const shape = (x, y) => {
      const basis = basisAt(x, y);
      let ux = 0, uy = 0, gamma = 0;
      for (let i = 0; i < count; i++) {
        const [value, dx, dy] = basis[i];
        ux += weights[2 * i] * value;
        uy += weights[2 * i + 1] * value;
        gamma += weights[2 * i] * dy + weights[2 * i + 1] * dx;
      }
      return { ux, uy, gamma };
    };
    const probes = [...boundaries.flat(), ...samples];
    const peak = Math.max(...probes.map(({ x, y }) => Math.abs(shape(x, y).ux)));
    const stiffnessEnergy = weights.reduce((sum, value, i) => sum + value * load[i], 0) / peak ** 2;
    for (let i = 0; i < weights.length; i++) weights[i] /= peak;
    let mass = 0, force = 0;
    for (const { x, y, area } of samples) {
      const { ux, uy } = shape(x, y);
      mass += area * (ux ** 2 + uy ** 2);
      force += area * ux;
    }
    return {
      shape, frequency: shearFrequencyScale * Math.sqrt(stiffnessEnergy / mass),
      participation: force / mass,
      peakShear: Math.max(...probes.map(({ x, y }) => Math.abs(shape(x, y).gamma)))
    };
  }

  function fitShearMotion(modes, displacements, limit) {
    const fits = scale => {
      let previousRight = -Infinity;
      for (let i = 0; i < modes.length; i++) {
        const shift = scale * displacements[i];
        let left = Infinity, right = -Infinity;
        for (const { x, ux } of modes[i].skinPoints) {
          const shownX = x + shift * ux;
          left = Math.min(left, shownX);
          right = Math.max(right, shownX);
        }
        if (left - previousRight < 4) return false;
        previousRight = right;
      }
      return true;
    };
    if (fits(limit)) return limit;
    let low = 0, high = limit;
    for (let i = 0; i < 8; i++) {
      const middle = (low + high) * 0.5;
      if (fits(middle)) low = middle;
      else high = middle;
    }
    return low;
  }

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
      const { shape, frequency, participation, peakShear } = numeralShearMode(region, referenceHeight);
      const omega = 2 * Math.PI * frequency;
      const stiffness = omega ** 2 - shearDriveOmega ** 2;
      const damping = 2 * shearDamping * omega * shearDriveOmega;
      const forced = participation * shearDriveAmplitude * shearDriveOmega ** 2;
      const response = forced / Math.hypot(stiffness, damping);
      const lag = Math.atan2(damping, stiffness);
      const skin = region.boundaries.map(loop => loop.map(({ x, y }) => ({ x, y, ...shape(x, y) })));
      return { region, shape, frequency, participation, peakShear, omega,
        skin, skinPoints: skin.flat(), lag, limit: 1.2 * response, displacement: 0, velocity: 0 };
    });
    const displacementLimit = Math.max(0.12 / 240, ...modes.map(mode => mode.limit));
    const stressLimit = Math.max(0.003, ...modes.map(({ peakShear, limit }) => limit * peakShear));
    // Fit one display gain over the driven cycle. Neighboring digits often
    // move together, so their peaks should not be added as opposing motion.
    let motionPixels = shearMotionScale * referenceHeight;
    for (let frame = 0; frame < 32; frame++) {
      const phase = frame * TAU / 32;
      const displacements = modes.map(mode => mode.limit * Math.sin(phase - mode.lag));
      motionPixels = fitShearMotion(modes, displacements, motionPixels);
    }
    const nodes = [], triangles = [];
    modes.forEach(({ region, shape }, index) => {
      const mesh = sampleMesh({ bounds: region, contours: region.boundaries }, Math.max(2, referenceHeight / 32));
      const offset = nodes.length;
      for (const { x, y } of mesh.nodes) nodes.push({ x, y, index, ...shape(x, y) });
      for (const triangle of mesh.triangles) triangles.push(triangle.map(id => offset + id));
    });
    const field = new Float64Array(nodes.length);
    const pose = { x: field.slice(), y: field.slice() };
    const state = { modes, referenceHeight, motionPixels, displacementLimit, stressLimit, step: 0,
      nodes, triangles, field, pose,
      boundaries: regions.flatMap(region => region.boundaries) };
    shearScenes.set(mask, state);
    return state;
  }

  function sampleShear(state, env) {
    // Both display quantities use the original seismic phase for this clock minute.
    const minute = Core.bucketFor(env.nowMs, "minute");
    const seed = Core.hashString(`seismic:${minute}:${env.mask.text}`);
    const duration = (env.durationMs ?? 60_000) / 1000;
    const seconds = Core.clamp(env.progress) * duration;
    const position = seconds / shearStep;
    const step = Math.floor(position + 1e-8);
    const fraction = env.interpolate === false ? 0 : Math.max(0, position - step);
    if (state.seed !== seed || state.duration !== duration || step < state.step) {
      state.seed = seed;
      state.duration = duration;
      state.phase = Core.random01(Core.hashString(`${seed}:0:ground-motion-phase`)) * 2 * Math.PI;
      state.step = 0;
      for (const mode of state.modes) {
        mode.displacement = 0;
        mode.velocity = 0;
      }
    }
    const drive = (time) => shearDriveAmplitude * Math.sin(shearDriveOmega * time + state.phase)
      * Core.smoothstep(0, 4, time) * (1 - Core.smoothstep(duration * 53 / 60, duration, time));
    const driveAcceleration = time => (drive(time + shearStep) - 2 * drive(time) + drive(time - shearStep))
      / (shearStep * shearStep);
    const advanceVelocity = (mode, acceleration) => mode.velocity + shearStep * (
      -mode.participation * acceleration - 2 * shearDamping * mode.omega * mode.velocity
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

  function signedDisplacementPalette(state, colors, colorAt) {
    const key = [colors.rampLow, colors.rampNeutral, colors.rampHigh].join();
    if (state.signedPalette?.key === key) return state.signedPalette.table;
    const canvas = document.createElement("canvas");
    canvas.width = 256;
    canvas.height = 1;
    const ctx = canvas.getContext("2d");
    for (let i = 0; i < 256; i++) {
      ctx.fillStyle = colorAt((i - 128) / (i < 128 ? 128 : 127));
      ctx.fillRect(i, 0, 1, 1);
    }
    const table = ctx.getImageData(0, 0, 256, 1).data;
    state.signedPalette = { key, table };
    return table;
  }

  function drawShear(env, colors, displacementColor) {
    const { ctx, fg, geometry, w, h } = env;
    const state = shearScene(env);
    const response = sampleShear(state, env);
    const baseDisplacement = response.base;
    const motionPixels = fitShearMotion(state.modes, response.modes.map(mode => mode.displacement), state.motionPixels);
    const motionScale = motionPixels / state.referenceHeight;
    const baseShift = baseDisplacement * motionPixels;
    const modes = new Map(response.modes.map(mode => [mode.region.index, mode]));
    const offsetAt = (slot, x, y) => {
      const { shape, displacement } = modes.get(slot);
      const { ux, uy } = shape(x, y);
      return { dx: baseShift + motionPixels * displacement * ux, dy: motionPixels * displacement * uy };
    };
    const palette = displacementColor ? null : stressPalette(state, colors);
    const table = displacementColor ? signedDisplacementPalette(state, colors, displacementColor) : palette.table;
    const panels = response.modes.map(({ region, frequency, participation, displacement, peakShear }) => ({
      slot: region.index, height: region.height, frequency, participation, displacement,
      peakShear: Math.abs(displacement) * peakShear
    }));
    let minimum = 0, maximum = 0;
    const { nodes, pose, field } = state;
    for (let i = 0; i < nodes.length; i++) {
      const { x, y, index, ux, uy, gamma } = nodes[i];
      const { displacement } = response.modes[index];
      const relative = displacement * ux;
      minimum = Math.min(minimum, relative);
      maximum = Math.max(maximum, relative);
      pose.x[i] = x + baseShift + motionPixels * relative;
      pose.y[i] = y + motionPixels * displacement * uy;
      field[i] = displacementColor ? relative : Math.abs(displacement * gamma);
    }
    const normalize = displacementColor
      ? value => (128 + (value < 0 ? 128 : 127) * value / state.displacementLimit) / 255
      : value => value / state.stressLimit;
    const texture = materialTexture(state, pose, field, normalize, table, w, h);
    ctx.save();
    ctx.beginPath();
    for (const { skin, displacement } of response.modes) {
      for (const loop of skin) {
        loop.forEach(({ x, y, ux, uy }, i) => {
          const dx = baseShift + motionPixels * displacement * ux;
          const dy = motionPixels * displacement * uy;
          if (i === 0) ctx.moveTo(x + dx, y + dy);
          else ctx.lineTo(x + dx, y + dy);
        });
        ctx.closePath();
      }
    }
    ctx.save();
    ctx.clip("evenodd");
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(texture, 0, 0, w, h);
    ctx.restore();
    ctx.strokeStyle = colors.outline;
    ctx.lineWidth = 0.9;
    ctx.lineJoin = "round";
    ctx.globalAlpha = 0.68;
    ctx.stroke();
    ctx.restore();

    const plate = fg || ctx;
    plate.save();
    plate.lineWidth = 0.8;
    for (const { region: { left, right, bottom } } of state.modes) {
      fixturePlate(plate, left + baseShift, right + baseShift, bottom + 2.5, colors);
    }
    plate.restore();

    if (geometry) Object.assign(geometry, {
      continuum: true,
      contourLoops: state.boundaries,
      plateDisplacement: offsetAt
    });
    const stressMax = Math.max(0, ...panels.map(panel => panel.peakShear));
    const drive = `BASE DRIVE ${shearDriveHz.toFixed(3)} Hz`;
    return {
      values: { baseShift, baseDisplacement, driveFrequencyHz: shearDriveHz,
        sampledSeconds: response.seconds, referenceHeight: state.referenceHeight, motionScale,
        panels, signedColorQuantity: displacementColor ? "relativeDisplacement" : undefined,
        signedColorRange: state.displacementLimit, signedColorNeutral: 0,
        signedRelativeMin: minimum, signedRelativeMax: maximum,
        stressQuantity: displacementColor ? undefined : "absoluteShearOverG", stressMax, stressLimit: state.stressLimit },
      legend: palette && stressLegend(palette, "Shear stress |τ| / G", state.stressLimit),
      readout: `NUMERAL PLANE-STRESS MODES · DEFORMED MATERIAL SURFACE · MOTION ×${motionScale.toFixed(1)}\n`
        + (displacementColor
          ? `${drive} · MODAL ${panels.map(panel => panel.frequency.toFixed(2)).join(" / ")} Hz · RELATIVE ${(100 * minimum).toFixed(3)} TO ${(100 * maximum).toFixed(3)} %H`
          : `${drive} · PEAK |τ| / G ${stressMax.toFixed(4)}`)
    };
  }

  return { create, sampleSurface, sample, positions, measure, drawStatic, drawShear, sampleShear, numeralShearMode };
});
