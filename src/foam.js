(function (root) {
  "use strict";
  const { materialGrid, generator } = root.GlyphMaterials;
  const { clamp, presentationSample, random01, smoothstep } = root.ChronoCore;
  const caches = new WeakMap();
  const exteriorCaches = new WeakMap();
  const solverFinalizer = typeof FinalizationRegistry === "function"
    ? new FinalizationRegistry(solver => solver.dispose()) : null;
  const ambient = 2.2;
  const filmEnergy = 0.85;
  const ring = [0, 4, 1, 5, 2, 6, 3, 7];
  const diagonal = 1 / Math.SQRT2;
  const sweepsPerSecond = 12;
  const stepsPerMinute = 60 * sweepsPerSecond;
  const timeWeights = [1, 2, 3, 4, 5, 4, 3, 2, 1];
  const cellsPerBubble = 12;
  const resolution = 46;
  const exteriorSites = 5600;
  const timeRadius = Math.floor(timeWeights.length / 2);
  const timeWeightSum = timeWeights.reduce((sum, weight) => sum + weight, 0);
  const localPhaseCapacity = timeWeights.length * 9;

  function exteriorGrid(mask, w, h) {
    const size = Math.sqrt(w * h);
    const cellSize = Math.max(1, size / Math.sqrt(exteriorSites));
    const domain = {
      bounds: { left: cellSize / 2, top: cellSize / 2, width: w, height: h },
      contours: mask.contours,
      exterior: true,
      frameContains: (x, y) => x >= 0 && x < w && y >= 0 && y < h,
      contains: (x, y) => x >= 0 && x < w && y >= 0 && y < h && !mask.contains(x, y)
    };
    const grid = materialGrid(domain, size, Math.sqrt(exteriorSites));
    const { ids, cells, neighbors, cols, cell } = grid;

    // Probe links inside the glyph envelope so a coarse edge cannot hop
    // across a thin stroke even when both endpoints are in the exterior.
    const { left, right, top, bottom } = mask.bounds;
    for (const [i, point] of cells.entries()) {
      if (point.x < left - cell || point.x > right + cell || point.y < top - cell || point.y > bottom + cell) continue;
      for (let side = 0; side < 8; side++) {
        const j = neighbors[i * 8 + side];
        if (j <= i) continue;
        const dx = cells[j].x - point.x, dy = cells[j].y - point.y;
        const length = Math.ceil(Math.hypot(dx, dy));
        for (let sample = 1; sample < length; sample++) {
          if (!mask.contains(point.x + dx * sample / length, point.y + dy * sample / length)) continue;
          neighbors[i * 8 + side] = -1;
          neighbors[j * 8 + (side < 4 ? (side + 2) % 4 : 4 + (side - 2) % 4)] = -1;
          break;
        }
      }
    }

    // Only the frame-connected chamber is fed. Enclosed counters do not
    // exchange gas with it, while the actual open counters are part of it.
    const open = cells.length ? [0] : [];
    const compact = new Int32Array(cells.length).fill(-1);
    if (open.length) compact[0] = 0;
    for (let n = 0; n < open.length; n++) {
      for (let side = 0; side < 4; side++) {
        const j = neighbors[open[n] * 8 + side];
        if (j < 0 || compact[j] >= 0) continue;
        compact[j] = open.length;
        open.push(j);
      }
    }
    if (open.length === cells.length) return { ...grid, excludedPocketSites: 0 };
    const exterior = open.map(i => cells[i]);
    ids.fill(-1);
    exterior.forEach(({ row, col }, i) => { ids[row * cols + col] = i; });
    const exteriorNeighbors = new Int32Array(exterior.length * 8).fill(-1);
    for (const [i, old] of open.entries()) {
      for (let side = 0; side < 8; side++) {
        const j = neighbors[old * 8 + side];
        if (j >= 0) exteriorNeighbors[i * 8 + side] = compact[j];
      }
    }
    return { ...grid, cells: exterior, neighbors: exteriorNeighbors, excludedPocketSites: cells.length - exterior.length };
  }

  // Each connected chamber gets its own bubbles. A seeded flood follows its walls.
  function initialPartition(grid, random) {
    const count = grid.cells.length,
      labels = new Int32Array(count).fill(-1);
    const visited = new Uint8Array(count);
    const chamberOfSite = new Int32Array(count);
    const chamberOfBubble = [];
    const seeds = [];
    let chambers = 0;
    for (let i = 0; i < count; i++) {
      if (visited[i]) continue;
      const component = [i];
      visited[i] = 1;
      for (let k = 0; k < component.length; k++) {
        const cell = component[k];
        for (let s = 0; s < 4; s++) {
          const j = grid.neighbors[cell * 8 + s];
          if (j >= 0 && !visited[j]) {
            visited[j] = 1;
            component.push(j);
          }
        }
      }
      const local = [];
      const desired = Math.max(1, Math.round(component.length / cellsPerBubble));
      for (let k = 0; k < desired * 15 && local.length < desired; k++) {
        const j = component[Math.floor(random() * component.length)],
          p = grid.cells[j];
        if (
          local.every((id) => {
            const q = grid.cells[id];
            return (p.col - q.col) ** 2 + (p.row - q.row) ** 2 >= 9;
          })
        )
          local.push(j);
      }
      for (const site of component) chamberOfSite[site] = chambers;
      for (const site of local) {
        seeds.push(site);
        chamberOfBubble.push(chambers);
      }
      chambers++;
    }
    const queue = [...seeds],
      area = seeds.map(() => 0);
    seeds.forEach((id, label) => {
      labels[id] = label;
    });
    for (let k = 0; k < queue.length; k++) {
      const i = queue[k],
        label = labels[i];
      area[label]++;
      for (let s = 0; s < 4; s++) {
        const j = grid.neighbors[i * 8 + s];
        if (j >= 0 && labels[j] < 0) {
          labels[j] = label;
          queue.push(j);
        }
      }
    }
    return { labels, area, chamberOfSite, chamberOfBubble, chambers };
  }

  function newFoam(grid, seed) {
    const random = generator(seed),
      partition = initialPartition(grid, random);
    const { area, chambers } = partition;
    // Amounts are nRT in lattice units. Laplace overpressure seeds gas exchange.
    const gas = area.map((a) => ambient * a + filmEnergy * Math.sqrt(Math.PI * a));
    return {
      grid,
      seed,
      random,
      ...partition,
      ruptureEpochs: new Uint32Array(chambers),
      contacts: new Map(),
      ruptures: [],
      gas,
      step: 0,
      initial: area.length,
      initialGas: gas.reduce((sum, n) => sum + n, 0),
      gasFlux: new Float64Array(area.length)
    };
  }

  function ruptureFilms(foam) {
    const { area, labels, gas, initial, contacts, chamberOfBubble, ruptureEpochs } = foam;
    for (const [key, contact] of contacts) {
      if (contact.length === 0) {
        contacts.delete(key);
        continue;
      }
      const a = Math.floor(key / initial),
        b = key % initial;
      if (area[a] < 10 || area[b] < 10 || contact.length < 3) continue;
      // Reduced drainage model. For lubrication flow in a thin film,
      // inverse thickness squared grows with capillary pressure / length².
      const capillaryPressure =
        0.5 * (Math.sqrt(cellsPerBubble / area[a]) + Math.sqrt(cellsPerBubble / area[b]));
      contact.drained +=
        (0.044 / sweepsPerSecond) *
        capillaryPressure *
        clamp(cellsPerBubble / (contact.length * contact.length), 0.52, 1.7);
      if (contact.drained < contact.threshold) continue;

      const survivor = area[a] >= area[b] ? a : b;
      const removed = survivor === a ? b : a;
      const mergedArea = area[a] + area[b];
      const mergedGas = gas[a] + gas[b];
      for (let i = 0; i < labels.length; i++) {
        if (labels[i] === removed) labels[i] = survivor;
      }
      area[survivor] = mergedArea;
      gas[survivor] = mergedGas;
      area[removed] = 0;
      gas[removed] = 0;
      ruptureEpochs[chamberOfBubble[survivor]]++;
      foam.ruptures.push({
        step: foam.step + 1,
        survivor,
        removed,
        filmLength: contact.length,
        x: contact.x / contact.length,
        y: contact.y / contact.length,
        mergedArea,
        mergedGas
      });
      // Interfaces newly made by the merged bubble start with fresh liquid films.
      for (const id of [a, b]) {
        for (let neighbor = 0; neighbor < initial; neighbor++) {
          contacts.delete(Math.min(id, neighbor) * initial + Math.max(id, neighbor));
        }
      }
    }
  }

  function sweep(foam) {
    const { grid, random, labels, gas, area, gasFlux, contacts, initial } = foam;
    for (const contact of contacts.values()) {
      contact.length = 0;
      contact.x = 0;
      contact.y = 0;
    }
    const { neighbors, cells } = grid;
    function addContact(key, i, j, susceptibility) {
      let contact = contacts.get(key);
      if (!contact) {
        contact = { drained: 0, threshold: 0.47 + (1.55 * susceptibility) / 0.17, length: 0, x: 0, y: 0 };
        contacts.set(key, contact);
      }
      contact.length++;
      contact.x += (cells[i].x + cells[j].x) * 0.5;
      contact.y += (cells[i].y + cells[j].y) * 0.5;
    }
    if (foam.solver === undefined || foam.solver === null) {
      foam.solver = root.ChronoGrayScottKernel?.createFoamSolver?.(foam, random.state()) ?? false;
      if (foam.solver) solverFinalizer?.register(foam, foam.solver, foam);
    }
    if (foam.solver) {
      foam.solver.exchange((key, i, j) =>
        addContact(key, i, j, random01(foam.seed ^ Math.imul(key + 1, 11373493))));
      ruptureFilms(foam);
      foam.solver.relax();
      return;
    }
    // Gas transport across shared film segments, equal and opposite on both sides.
    gasFlux.fill(0);
    for (let i = 0; i < cells.length; i++)
      for (let k = 0; k < 2; k++) {
        const j = neighbors[8 * i + k];
        if (j < 0) continue;
        const a = labels[i],
          b = labels[j];
        if (a === b) continue;
        const key = Math.min(a, b) * initial + Math.max(a, b);
        // A fraction of the films start thin enough to fail during the minute.
        const susceptibility = random01(foam.seed ^ Math.imul(key + 1, 11373493));
        if (susceptibility < 0.17) addContact(key, i, j, susceptibility);
        const flow = 0.185 * (gas[a] / area[a] - gas[b] / area[b]);
        gasFlux[a] -= flow;
        gasFlux[b] += flow;
      }
    for (let a = 0; a < gas.length; a++) gas[a] += gasFlux[a];
    ruptureFilms(foam);

    // Relax interfaces using lattice surface energy and isothermal gas compression.
    for (let k = 0; k < cells.length; k++) {
      const i = Math.floor(random() * cells.length);
      const j = neighbors[8 * i + Math.floor(random() * 4)];
      if (j < 0) continue;
      const a = labels[i],
        b = labels[j];
      if (a === b) continue;
      const vanishes = area[a] === 1;
      if (vanishes && gas[a] > 1.7 * ambient) continue;
      // Preserve a bubble's connectivity when moving one of its boundary sites.
      // Opposite runs around the removed site could otherwise pinch off an island.
      let runs = 0,
        previous = labels[neighbors[8 * i + 7]] === a;
      for (const d of ring) {
        const same = labels[neighbors[8 * i + d]] === a;
        if (same && !previous) runs++;
        previous = same;
      }
      if (runs > 1) continue;
      let change = 0;
      for (let d = 0; d < 8; d++) {
        const near = neighbors[8 * i + d];
        if (near < 0) continue;
        const phase = labels[near];
        change += ((phase === a ? 1 : 0) - (phase === b ? 1 : 0)) * (d < 4 ? 1 : diagonal);
      }
      const gasCost = vanishes ? 0 : -gas[a] * Math.log1p(-1 / area[a]) - gas[b] * Math.log1p(1 / area[b]);
      const energy = filmEnergy * change + gasCost;
      if (energy > 0 && random() > Math.exp(-energy / 0.34)) continue;
      labels[i] = b;
      area[a]--;
      area[b]++;
      // Removing the last lattice cell transfers its unresolved gas to its neighbor.
      if (vanishes) {
        gas[b] += gas[a];
        gas[a] = 0;
      }
    }
  }

  function advanceFoam(foam, target) {
    if (target < foam.step) {
      if (foam.solver) {
        solverFinalizer?.unregister(foam);
        foam.solver.dispose();
      }
      Object.assign(foam, newFoam(foam.grid, foam.seed), { solver: null });
    }
    while (foam.step < target) {
      sweep(foam);
      foam.step++;
    }
    return foam;
  }

  // Subcell equilibrium for an equal-tension three-film junction. Minimizing
  // summed film lengths gives 120-degree angles at an unconstrained interior vertex.
  function balanceJunction(point, neighbors) {
    let x = point.x,
      y = point.y;
    for (let step = 0; step < 12; step++) {
      let sx = 0,
        sy = 0,
        weights = 0;
      for (const neighbor of neighbors) {
        const weight = 1 / Math.max(1e-5, Math.hypot(x - neighbor.x, y - neighbor.y));
        sx += weight * neighbor.x;
        sy += weight * neighbor.y;
        weights += weight;
      }
      x = sx / weights;
      y = sy / weights;
    }
    return { x, y };
  }

  // Position each edge crossing where the two reconstructed phases have
  // equal weight. The intersection moves continuously as their weights change.
  function filmFraction(a, b) {
    return a === b ? 0.5 : a / (a - b);
  }

  function filmNetwork(grid, view) {
    const { quads, labels } = view;
    const vertices = new Map();
    const extraJunctions = [];
    const stride = grid.cols * 2 + 1;
    function vertex(c, r, x, y) {
      const key = r * stride + c;
      if (!vertices.has(key)) vertices.set(key, { x, y, links: [] });
      return vertices.get(key);
    }
    function connect(a, b) {
      a.links.push(b);
      b.links.push(a);
    }
    const crossing = [];
    for (const quad of quads) {
      crossing.length = 0;
      for (const [a, b] of quad.edges) {
        const phaseA = labels[a],
          phaseB = labels[b];
        if (phaseA === phaseB) continue;
        const start = grid.cells[a],
          end = grid.cells[b];
        const differenceA = phaseWeight(view, a, phaseA) - phaseWeight(view, a, phaseB);
        const differenceB = phaseWeight(view, b, phaseA) - phaseWeight(view, b, phaseB);
        const fraction = filmFraction(differenceA, differenceB);
        crossing.push(
          vertex(
            start.col + end.col,
            start.row + end.row,
            start.col + fraction * (end.col - start.col),
            start.row + fraction * (end.row - start.row)
          )
        );
      }
      if (crossing.length === 2) connect(crossing[0], crossing[1]);
      else if (crossing.length === 1) {
        const end = quad.wall ?? { x: quad.col + 0.5, y: quad.row + 0.5 };
        connect(vertex(2 * quad.col + 1, 2 * quad.row + 1, end.x, end.y), crossing[0]);
      } else if (crossing.length === 4) {
        const [a, b, c, d] = quad.corners.map((site) => labels[site]);
        if (a === c && b === d) {
          // Pick a connection using the interpolated phase at the square center.
          const margin = quad.corners.reduce(
            (sum, site) => sum + phaseWeight(view, site, a) - phaseWeight(view, site, b),
            0
          );
          const k = margin >= 0 ? 0 : 1;
          connect(crossing[k], crossing[k + 1]);
          connect(crossing[k + 2], crossing[(k + 3) % 4]);
        } else {
          // Two nearby three-film junctions resolve the four edge crossings.
          const distance = (p, q) => Math.hypot(q.x - p.x, q.y - p.y);
          const [p, q, r, s] = crossing;
          const k = distance(p, q) + distance(r, s) <= distance(q, r) + distance(s, p) ? 0 : 1;
          const mid = (index) => {
            const a = crossing[index],
              b = crossing[(index + 1) % 4];
            return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, links: [] };
          };
          const left = mid(k),
            right = mid(k + 2);
          extraJunctions.push(left, right);
          connect(left, crossing[k]);
          connect(left, crossing[k + 1]);
          connect(right, crossing[k + 2]);
          connect(right, crossing[(k + 3) % 4]);
          connect(left, right);
        }
      } else if (crossing.length === 3) {
        const x = crossing.reduce((sum, v) => sum + v.x, 0) / crossing.length;
        const y = crossing.reduce((sum, v) => sum + v.y, 0) / crossing.length;
        const center = vertex(2 * quad.col + 1, 2 * quad.row + 1, x, y);
        for (const v of crossing) connect(center, v);
      }
    }
    const nodes = [...vertices.values(), ...extraJunctions];
    for (let pass = 0; pass < 2; pass++) {
      for (const v of nodes) {
        if (v.links.length !== 2) continue;
        v.nextX = 0.5 * v.x + 0.25 * (v.links[0].x + v.links[1].x);
        v.nextY = 0.5 * v.y + 0.25 * (v.links[0].y + v.links[1].y);
      }
      for (const v of nodes)
        if (v.links.length === 2) {
          v.x = v.nextX;
          v.y = v.nextY;
        }
    }
    for (const v of nodes)
      if (v.links.length === 3) {
        Object.assign(v, balanceJunction(v, v.links));
      }
    const path = new Path2D();
    const x = (col) => grid.left + col * grid.cell;
    const y = (row) => grid.top + row * grid.cell;
    for (const vertex of nodes) {
      const { links } = vertex;
      if (links.length === 2) {
        const [a, b] = links;
        path.moveTo(x((vertex.x + a.x) / 2), y((vertex.y + a.y) / 2));
        path.quadraticCurveTo(x(vertex.x), y(vertex.y), x((vertex.x + b.x) / 2), y((vertex.y + b.y) / 2));
      } else {
        for (const other of links) {
          path.moveTo(x(vertex.x), y(vertex.y));
          path.lineTo(x((vertex.x + other.x) / 2), y((vertex.y + other.y) / 2));
        }
      }
    }
    return path;
  }

  function makeView(foam, env, exterior) {
    const { grid, labels, initial } = foam;
    const quads = [];
    for (let row = 0; row < grid.rows - 1; row++) {
      for (let col = 0; col < grid.cols - 1; col++) {
        const i = row * grid.cols + col;
        const corners = [grid.ids[i], grid.ids[i + 1], grid.ids[i + grid.cols + 1], grid.ids[i + grid.cols]];
        const edges = [];
        for (let side = 0; side < 4; side++) {
          const a = corners[side], b = corners[(side + 1) % 4];
          if (a >= 0 && b >= 0 && grid.neighbors[a * 8 + side] === b) edges.push([a, b]);
        }
        if (!edges.length) continue;
        const voidCorner = corners.indexOf(-1);
        const wall = voidCorner < 0 ? null : {
          x: col + (voidCorner === 1 || voidCorner === 2 ? 1 : 0),
          y: row + (voidCorner >= 2 ? 1 : 0)
        };
        quads.push({ row, col, edges, wall, corners });
      }
    }

    // Smooth the sampled phase across adjacent cells of the same chamber.
    const stencil = grid.cells.map((_, i) => {
      const nearby = [[i, 4]];
      for (let d = 0; d < 8; d++) {
        const j = grid.neighbors[8 * i + d];
        if (j < 0) continue;
        if (d >= 4 && grid.neighbors[8 * i + (d - 4)] < 0 && grid.neighbors[8 * i + ((d - 3) % 4)] < 0)
          continue;
        nearby.push([j, d < 4 ? 2 : 1]);
      }
      const sum = nearby.reduce((total, [, weight]) => total + weight, 0);
      return nearby.map(([j, weight]) => [j, weight / sum]);
    });

    const wall = new Path2D();
    const { loops } = root.ChronoTransitions.capture({ ...env, geometry: {} });
    for (const loop of loops) {
      if (exterior && loop.hole) continue;
      const [first, ...rest] = loop.points;
      wall.moveTo(first.x, first.y);
      for (const p of rest) wall.lineTo(p.x, p.y);
      wall.closePath();
    }
    const domain = new Path2D(wall);
    if (exterior) domain.rect(0, 0, env.w, env.h);

    // Only the phases in the local space-time stencil contribute to a site.
    // Bound storage by that stencil instead of multiplying sites by bubbles.
    const size = labels.length * localPhaseCapacity;
    return {
      wall, domain, quads, stencil, samples: new Map(),
      fields: [-1, -1].map((tick) => ({
        tick, counts: new Uint8Array(labels.length), phases: new Int32Array(size), weights: new Float32Array(size)
      })),
      labels: new Int32Array(labels.length),
      slotByPhase: new Int32Array(initial).fill(-1),
      blendWeights: new Float32Array(initial),
      candidates: new Int32Array(2 * localPhaseCapacity),
      anchors: new Int32Array(initial),
      anchorWeights: new Float32Array(initial),
      forcedWeights: new Float32Array(labels.length)
    };
  }

  function recordSample(foam, view, tick) {
    advanceFoam(foam, tick);
    view.samples.set(tick, {
      labels: foam.labels.slice(),
      ruptureEpochs: foam.ruptureEpochs.slice(),
      ruptures: foam.ruptures.length,
      eventHistory: foam.ruptures,
      area: foam.area.slice(),
      count: foam.area.filter((a) => a > 0).length,
      gas: foam.gas.reduce((acc, n) => acc + n, 0)
    });
  }

  function sampleView(foam, view, lower, upper) {
    const first = Math.max(0, lower - timeRadius);
    const last = Math.min(stepsPerMinute, upper + timeRadius);
    for (const key of view.samples.keys()) {
      if (key < first || key > last) view.samples.delete(key);
    }
    function field(tick, entry) {
      const { counts, phases, weights } = entry;
      const { slotByPhase } = view;
      // An actual film rupture is abrupt. Ordinary extinction by shrinkage
      // leaves the neighboring films on the same interpolation timeline.
      const epoch = view.samples.get(tick).ruptureEpochs;
      const sources = Array.from(epoch, (generation, chamber) => {
        let low = tick, high = tick;
        while (low > first && view.samples.get(low - 1).ruptureEpochs[chamber] === generation) low--;
        while (high < last && view.samples.get(high + 1).ruptureEpochs[chamber] === generation) high++;
        const result = new Map();
        for (let j = 0; j < timeWeights.length; j++) {
          const labels = view.samples.get(clamp(tick - timeRadius + j, low, high)).labels;
          result.set(labels, (result.get(labels) || 0) + timeWeights[j] / timeWeightSum);
        }
        return [...result];
      });
      for (let i = 0; i < counts.length; i++) {
        const offset = i * localPhaseCapacity;
        let count = 0;
        for (const [labels, weight] of sources[foam.chamberOfSite[i]]) {
          for (const [site, scale] of view.stencil[i]) {
            const phase = labels[site];
            let slot = slotByPhase[phase];
            if (slot < 0) {
              slot = offset + count++;
              slotByPhase[phase] = slot;
              phases[slot] = phase;
              weights[slot] = 0;
            }
            weights[slot] += weight * scale;
          }
        }
        counts[i] = count;
        for (let j = 0; j < count; j++) slotByPhase[phases[offset + j]] = -1;
      }
    }
    for (let tick = first; tick <= last; tick++) {
      if (!view.samples.has(tick)) recordSample(foam, view, tick);
    }
    for (const tick of [lower, upper]) {
      if (view.fields.some((entry) => entry.tick === tick)) continue;
      const entry = view.fields.find((entry) => entry.tick !== lower && entry.tick !== upper);
      field(tick, entry);
      entry.tick = tick;
    }
  }

  function localWeight(field, site, phase) {
    const offset = site * localPhaseCapacity;
    const end = offset + field.counts[site];
    for (let k = offset; k < end; k++) if (field.phases[k] === phase) return field.weights[k];
    return 0;
  }

  function phaseWeight(view, site, phase) {
    const forced = view.forcedWeights[site];
    if (forced && view.labels[site] === phase) return forced;
    const blend = view.mix[view.chamberOfSite[site]];
    return localWeight(view.left, site, phase) * (1 - blend)
      + blend * localWeight(view.right, site, phase);
  }

  function interpolateFilms(foam, view, lower, upper, fraction) {
    const before = view.samples.get(lower), after = view.samples.get(upper);
    const left = view.fields.find(field => field.tick === lower);
    const right = view.fields.find(field => field.tick === upper);
    const mix = Array.from(before.ruptureEpochs, (epoch, chamber) =>
      epoch === after.ruptureEpochs[chamber] ? fraction : 0
    );
    Object.assign(view, { left, right, mix, chamberOfSite: foam.chamberOfSite });
    const { candidates, blendWeights, anchors, anchorWeights, forcedWeights } = view;
    anchors.fill(-1);
    anchorWeights.fill(-1);
    forcedWeights.fill(0);
    for (let i = 0; i < view.labels.length; i++) {
      let best = -1, bestWeight = -1, count = 0;
      const offset = i * localPhaseCapacity;
      const blend = mix[foam.chamberOfSite[i]];
      for (let k = offset; k < offset + left.counts[i]; k++) {
        const phase = left.phases[k];
        candidates[count++] = phase;
        blendWeights[phase] = left.weights[k] * (1 - blend);
      }
      if (blend) for (let k = offset; k < offset + right.counts[i]; k++) {
        const phase = right.phases[k];
        if (blendWeights[phase] === 0) candidates[count++] = phase;
        blendWeights[phase] += right.weights[k] * blend;
      }
      const active = before.labels[i], activeWeight = blendWeights[active];
      if (activeWeight > anchorWeights[active]) {
        anchorWeights[active] = activeWeight;
        anchors[active] = i;
      }
      for (let j = 0; j < count; j++) {
        const phase = candidates[j], weight = blendWeights[phase];
        if (before.area[phase] > 0 && (weight > bestWeight || (weight === bestWeight && phase < best))) {
          best = phase;
          bestWeight = weight;
        }
        blendWeights[phase] = 0;
      }
      view.labels[i] = best;
    }
    // Hold a shrinking bubble's strongest actual site until its real extinction.
    for (let bubble = 0; bubble < anchors.length; bubble++) {
      const anchor = anchors[bubble];
      if (anchor < 0 || view.labels[anchor] === bubble) continue;
      forcedWeights[anchor] = phaseWeight(view, anchor, view.labels[anchor]) + 0.06;
      view.labels[anchor] = bubble;
    }
  }

  function draw(env, colors, exterior = false) {
    const { ctx, seed, progress, interpolate, seek } = env;
    const mask = exterior ? env.obstacleMask ?? env.mask : env.mask;
    const domains = exterior ? exteriorCaches : caches;
    let instance = domains.get(mask);
    if (!instance || instance.foam.seed !== seed) {
      const grid = exterior ? exteriorGrid(mask, env.w, env.h) : materialGrid(mask, mask.pitch, resolution);
      const foam = newFoam(grid, seed);
      instance = { foam, view: makeView(foam, { ...env, mask }, exterior) };
      domains.set(mask, instance);
    }
    const { foam, view } = instance;
    if (env.geometry) {
      env.geometry.domainMesh = foam.grid.mesh;
      env.geometry.wall = null;
    }
    let { lower, upper, fraction } = presentationSample(progress, stepsPerMinute, interpolate);
    const first = Math.max(0, lower - timeRadius);
    // During live catch-up, show newly solved films as soon as they have the
    // samples needed for temporal smoothing. A seek solves the exact instant.
    if (seek === false && foam.step < first) {
      const last = Math.min(stepsPerMinute, upper + timeRadius);
      const deadline = performance.now() + 4;
      if (!view.samples.has(foam.step)) recordSample(foam, view, foam.step);
      while (foam.step < last && performance.now() < deadline) {
        recordSample(foam, view, foam.step + 1);
        view.samples.delete(foam.step - timeWeights.length - 1);
      }
      if (foam.step < last) {
        lower = upper = Math.max(0, foam.step - timeRadius);
        fraction = 0;
      }
    }
    if (lower !== view.lower || upper !== view.upper || fraction !== view.fraction) {
      sampleView(foam, view, lower, upper);
      interpolateFilms(foam, view, lower, upper, fraction);
      view.films = filmNetwork(foam.grid, view);
      Object.assign(view, { lower, upper, fraction, visibleBubbles: new Set(view.labels).size });
    }

    ctx.save();
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.globalAlpha = 0.09;
    root.NumeralGeometry.paintConformingCells(
      ctx, foam.grid.mesh, () => colors.foamCell, foam.grid.originX, foam.grid.originY
    );
    ctx.save();
    ctx.clip(view.domain, "evenodd");
    ctx.globalAlpha = 0.78;
    ctx.lineWidth = Math.max(0.9, Math.min(1.2, foam.grid.cell * 0.24));
    ctx.strokeStyle = colors.foamFilm;
    ctx.stroke(view.films);
    ctx.restore();
    ctx.globalAlpha = 0.46;
    ctx.lineWidth = 0.85;
    ctx.strokeStyle = colors.outline;
    ctx.stroke(view.wall);
    ctx.restore();

    const { grid } = foam;
    const { count, gas, ruptures, eventHistory, area: sampledArea } = view.samples.get(lower);
    const initialByChamber = Array.from({ length: foam.chambers }, () => 0);
    const bubblesByChamber = Array.from({ length: foam.chambers }, () => 0);
    const areaByChamber = Array.from({ length: foam.chambers }, () => 0);
    for (let bubble = 0; bubble < foam.initial; bubble++) {
      const chamber = foam.chamberOfBubble[bubble];
      initialByChamber[chamber] += 1;
      if (sampledArea[bubble] > 0) bubblesByChamber[chamber] += 1;
      areaByChamber[chamber] += sampledArea[bubble];
    }
    return {
      values: {
        solverBackend: foam.solver?.backend ?? "javascript",
        bubbles: count,
        visibleBubbles: view.visibleBubbles,
        ruptures,
        ruptureEvents: eventHistory.slice(0, ruptures),
        initial: foam.initial,
        area: grid.cells.length,
        gas,
        initialGas: foam.initialGas,
        chambers: foam.chambers,
        initialByChamber,
        bubblesByChamber,
        areaByChamber,
        sampledSeconds: lower / sweepsPerSecond,
        catchingUp: lower < Math.max(0, Math.floor(progress * stepsPerMinute) - 1),
        excludedPocketSites: grid.excludedPocketSites ?? 0
      },
      legend: {
        title: "Bubble count",
        keys: [["line", colors.foamFilm, "Shared film"], ["line", colors.outline, "Rigid wall"]],
        note: `${count} of ${foam.initial} bubbles`
      },
      readout: `2D LATTICE FOAM · ${exterior ? "CONNECTED EXTERIOR" : "SEALED NUMERAL CHAMBERS"}`
        + `\nLINE TENSION AND GAS EXCHANGE · ${ruptures} FILM RUPTURES`
    };
  }
  root.NumeralFoam = {
    newFoam, advanceFoam, balanceJunction, exteriorGrid, draw,
    drawExternal: (env, colors) => draw(env, colors, true)
  };
  if (typeof module === "object" && module.exports) module.exports = root.NumeralFoam;
})(globalThis);
