(function (root) {
  "use strict";
  const { materialGrid, generator } = root.GlyphMaterials;
  const { clamp, presentationSample, random01, smoothstep } = root.ChronoCore;
  const caches = new WeakMap();
  const ambient = 2.2;
  const filmEnergy = 0.85;
  const ring = [0, 4, 1, 5, 2, 6, 3, 7];
  const diagonal = 1 / Math.SQRT2;
  const sweepsPerSecond = 12;
  const stepsPerMinute = 60 * sweepsPerSecond;
  const timeWeights = [1, 2, 3, 4, 3, 2, 1];
  const cellsPerBubble = 12;
  const resolution = 46;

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
      epochs: new Uint32Array(chambers),
      contacts: new Map(),
      ruptures: [],
      startingAreas: [...area],
      gas,
      step: 0,
      initial: area.length,
      initialGas: gas.reduce((sum, n) => sum + n, 0),
      gasFlux: new Float64Array(area.length)
    };
  }

  function ruptureFilms(foam) {
    const { area, labels, gas, initial, contacts, chamberOfBubble, epochs } = foam;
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
      epochs[chamberOfBubble[survivor]]++;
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
        if (susceptibility < 0.17) {
          let contact = contacts.get(key);
          if (!contact) {
            contact = { drained: 0, threshold: 0.47 + (1.55 * susceptibility) / 0.17, length: 0, x: 0, y: 0 };
            contacts.set(key, contact);
          }
          contact.length++;
          contact.x += (cells[i].x + cells[j].x) * 0.5;
          contact.y += (cells[i].y + cells[j].y) * 0.5;
        }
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
        foam.epochs[foam.chamberOfBubble[a]]++;
      }
    }
  }

  function advanceFoam(foam, target) {
    if (target < foam.step) Object.assign(foam, newFoam(foam.grid, foam.seed));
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

  function filmNetwork(grid, quads, labels, weights, bubbles) {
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
        const differenceA = weights[a * bubbles + phaseA] - weights[a * bubbles + phaseB];
        const differenceB = weights[b * bubbles + phaseA] - weights[b * bubbles + phaseB];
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
            (sum, site) => sum + weights[site * bubbles + a] - weights[site * bubbles + b],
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

  function makeView(foam) {
    const { grid, labels, initial } = foam;
    const cells = document.createElement("canvas");
    cells.width = grid.cols;
    cells.height = grid.rows;
    const cellsContext = cells.getContext("2d");
    const layer = document.createElement("canvas");
    layer.width = Math.ceil(grid.cols * grid.cell);
    layer.height = Math.ceil(grid.rows * grid.cell);
    const quads = [];
    for (let row = 0; row < grid.rows - 1; row++) {
      for (let col = 0; col < grid.cols - 1; col++) {
        const i = row * grid.cols + col;
        const corners = [grid.ids[i], grid.ids[i + 1], grid.ids[i + grid.cols + 1], grid.ids[i + grid.cols]];
        const edges = [];
        for (let side = 0; side < 4; side++) {
          const a = corners[side],
            b = corners[(side + 1) % 4];
          if (a >= 0 && b >= 0) edges.push([a, b]);
        }
        if (edges.length) {
          const voidCorner = corners.indexOf(-1);
          const wall =
            voidCorner < 0
              ? null
              : {
                  x: col + (voidCorner === 1 || voidCorner === 2 ? 1 : 0),
                  y: row + (voidCorner >= 2 ? 1 : 0)
                };
          quads.push({ row, col, edges, wall, corners });
        }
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
    const light = new Float32Array(grid.cells.map(({ row, col }) => col - row * 0.68));
    const lightRanges = labels.reduce(
      (ranges, bubble, i) => {
        const range = ranges[bubble];
        range.min = Math.min(range.min, light[i]);
        range.max = Math.max(range.max, light[i]);
        return ranges;
      },
      Array.from({ length: initial }, () => ({ min: Infinity, max: -Infinity }))
    );
    const size = labels.length * initial;
    return {
      cellsContext,
      pixels: cellsContext.createImageData(cells.width, cells.height),
      layer: layer.getContext("2d"),
      quads,
      stencil,
      light,
      lightRanges,
      samples: new Map(),
      fields: [-1, -1].map((tick) => ({ tick, weights: new Float32Array(size) })),
      weights: new Float32Array(size),
      labels: new Int32Array(labels.length),
      anchors: new Int32Array(initial),
      anchorWeights: new Float32Array(initial)
    };
  }

  function sampleView(foam, view, lower, upper) {
    const radius = Math.floor(timeWeights.length / 2);
    const first = Math.max(0, lower - radius);
    const last = Math.min(stepsPerMinute, upper + radius);
    for (const key of view.samples.keys()) {
      if (key < first || key > last) view.samples.delete(key);
    }
    const sum = timeWeights.reduce((total, weight) => total + weight, 0);
    function field(tick, weights) {
      weights.fill(0);
      // Clamp the time filter independently in each chamber at an extinction
      // or rupture. The new topology enters on the solver step of the event.
      const epoch = view.samples.get(tick).epochs;
      const limits = Array.from(epoch, (generation, chamber) => {
        let low = tick,
          high = tick;
        while (low > first && view.samples.get(low - 1).epochs[chamber] === generation) low--;
        while (high < last && view.samples.get(high + 1).epochs[chamber] === generation) high++;
        return [low, high];
      });
      for (let j = 0; j < timeWeights.length; j++) {
        const sources = limits.map(
          ([low, high]) => view.samples.get(clamp(tick - radius + j, low, high)).labels
        );
        const weight = timeWeights[j] / sum;
        for (let i = 0; i < foam.labels.length; i++) {
          const labels = sources[foam.chamberOfSite[i]];
          const offset = i * foam.initial;
          for (const [site, scale] of view.stencil[i]) weights[offset + labels[site]] += weight * scale;
        }
      }
    }
    for (let tick = first; tick <= last; tick++) {
      if (view.samples.has(tick)) continue;
      advanceFoam(foam, tick);
      view.samples.set(tick, {
        labels: foam.labels.slice(),
        epochs: foam.epochs.slice(),
        ruptures: foam.ruptures.length,
        eventHistory: foam.ruptures,
        area: foam.area.slice(),
        count: foam.area.filter((a) => a > 0).length,
        gas: foam.gas.reduce((acc, n) => acc + n, 0)
      });
    }
    for (const tick of [lower, upper]) {
      if (view.fields.some((entry) => entry.tick === tick)) continue;
      const entry = view.fields.find((entry) => entry.tick !== lower && entry.tick !== upper);
      field(tick, entry.weights);
      entry.tick = tick;
    }
  }

  function interpolateFilms(foam, view, lower, upper, fraction) {
    const bubbles = foam.initial;
    const before = view.samples.get(lower),
      after = view.samples.get(upper);
    const mix = Array.from(before.epochs, (epoch, chamber) =>
      epoch === after.epochs[chamber] ? fraction : 0
    );
    view.anchors.fill(-1);
    view.anchorWeights.fill(-1);
    const left = view.fields.find((field) => field.tick === lower).weights;
    const right = view.fields.find((field) => field.tick === upper).weights;
    for (let i = 0; i < view.labels.length; i++) {
      let best = -1,
        bestWeight = -1;
      const offset = i * bubbles;
      const blend = mix[foam.chamberOfSite[i]];
      for (let bubble = 0; bubble < bubbles; bubble++) {
        const k = offset + bubble;
        const weight = left[k] + blend * (right[k] - left[k]);
        view.weights[k] = weight;
        if (weight > bestWeight) {
          best = bubble;
          bestWeight = weight;
        }
      }
      view.labels[i] = best;
      const active = before.labels[i];
      const activeWeight = view.weights[offset + active];
      if (activeWeight > view.anchorWeights[active]) {
        view.anchorWeights[active] = activeWeight;
        view.anchors[active] = i;
      }
    }
    // The filter can otherwise erase a narrow bubble before it is gone.
    // Keep its strongest actual site to close the last surrounding films.
    for (let bubble = 0; bubble < bubbles; bubble++) {
      const anchor = view.anchors[bubble];
      if (anchor < 0 || view.labels[anchor] === bubble) continue;
      const offset = anchor * bubbles;
      const previous = view.labels[anchor];
      view.weights[offset + bubble] = view.weights[offset + previous] + 0.06;
      view.labels[anchor] = bubble;
    }
  }

  function colorChannels(hex) {
    return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  }

  function paintLayer(foam, view, mask, colors, lower, upper, fraction) {
    const { grid, startingAreas } = foam;
    const { cellsContext, pixels, layer, light, lightRanges } = view;
    const cellTint = colorChannels(colors.foamCell);
    const shrinkingTint = colorChannels(colors.orange);
    const before = view.samples.get(lower),
      after = view.samples.get(upper);
    const faces = before.area.map((area, bubble) => {
      const chamber = foam.chamberOfBubble[bubble];
      const blend = before.epochs[chamber] === after.epochs[chamber] ? fraction : 0;
      const proportion = (area + blend * (after.area[bubble] - area)) / startingAreas[bubble];
      const warmth = 1 - smoothstep(0.18, 0.72, proportion);
      const shade = [1, 0.84, 0.69][bubble % 3];
      return { warmth, tint: cellTint.map((channel, i) =>
        shade * channel + 0.84 * warmth * (shrinkingTint[i] - shade * channel)) };
    });
    function faceOpacity(bubble, site) {
      const { min, max } = lightRanges[bubble];
      const relativeLight = clamp((light[site] - min) / Math.max(1, max - min));
      const sheen = Math.sin(Math.PI * (0.08 + 0.89 * relativeLight));
      return 23 + 89 * sheen + 64 * faces[bubble].warmth;
    }
    for (const [i, { row, col }] of grid.cells.entries()) {
      const offset = 4 * (row * grid.cols + col);
      const phase = view.labels[i];
      pixels.data.set(faces[phase].tint, offset);
      pixels.data[offset + 3] = faceOpacity(phase, i);
    }
    cellsContext.putImageData(pixels, 0, 0);

    const x = grid.left - grid.cell / 2,
      y = grid.top - grid.cell / 2;
    layer.clearRect(0, 0, layer.canvas.width, layer.canvas.height);
    layer.save();
    layer.translate(-x, -y);
    layer.drawImage(cellsContext.canvas, x, y, grid.cols * grid.cell, grid.rows * grid.cell);
    const path = filmNetwork(grid, view.quads, view.labels, view.weights, foam.initial);
    layer.lineCap = "round";
    layer.lineJoin = "round";
    layer.strokeStyle = colors.foamFilm;
    layer.globalAlpha = 0.16;
    layer.lineWidth = Math.max(2.6, grid.cell * 0.94);
    layer.stroke(path);
    layer.globalAlpha = 0.94;
    layer.lineWidth = Math.max(1.15, grid.cell * 0.41);
    layer.stroke(path);
    layer.globalAlpha = 1;
    layer.globalCompositeOperation = "destination-in";
    layer.drawImage(mask.canvas, 0, 0);
    layer.restore();
  }

  function draw({ ctx, mask, seed, progress, interpolate }, colors) {
    const geo = root.CoupledMotion.glyphGeometry(mask);
    let instance = caches.get(mask);
    if (!instance || instance.foam.seed !== seed) {
      const grid = materialGrid(mask, geo.pitch, resolution);
      const foam = newFoam(grid, seed);
      instance = { foam, view: makeView(foam) };
      caches.set(mask, instance);
    }
    const { foam, view } = instance;
    const { lower, upper, fraction } = presentationSample(progress, stepsPerMinute, interpolate);
    const palette = [colors.foamFilm, colors.foamCell, colors.orange].join(":");
    if (lower !== view.lower || fraction !== view.fraction || view.palette !== palette) {
      sampleView(foam, view, lower, upper);
      interpolateFilms(foam, view, lower, upper, fraction);
      paintLayer(foam, view, mask, colors, lower, upper, fraction);
      view.lower = lower;
      view.fraction = fraction;
      view.palette = palette;
    }
    const { grid } = foam;
    ctx.save();
    ctx.globalAlpha = root.CoupledMotion.apparatusOpacity(progress);
    ctx.drawImage(view.layer.canvas, grid.left - grid.cell / 2, grid.top - grid.cell / 2);
    ctx.globalAlpha = 1;
    for (const g of geo.glyphs) root.CoupledMotion.plate(ctx, geo, g, colors, 0);
    ctx.restore();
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
        bubbles: count,
        visibleBubbles: new Set(view.labels).size,
        ruptures,
        ruptureEvents: eventHistory.slice(0, ruptures),
        initial: foam.initial,
        area: grid.cells.length,
        gas,
        initialGas: foam.initialGas,
        chambers: foam.chambers,
        initialByChamber,
        bubblesByChamber,
        areaByChamber
      },
      readout: `2D LATTICE FOAM · LINE TENSION AND GAS EXCHANGE\n${count} OF ${foam.initial} BUBBLES · ${ruptures} FILM RUPTURES`
    };
  }
  root.NumeralFoam = { newFoam, advanceFoam, balanceJunction, draw };
  if (typeof module === "object" && module.exports) module.exports = root.NumeralFoam;
})(globalThis);
