(function (root) {
  "use strict";
  const { materialGrid, generator } = root.GlyphMaterials;
  const { clamp, presentationSample, smoothstep } = root.ChronoCore;
  const caches = new WeakMap();
  const ambient = 2.2;
  const filmEnergy = 0.85;
  const ring = [0, 4, 1, 5, 2, 6, 3, 7];
  const diagonal = 1 / Math.SQRT2;
  const sweepsPerSecond = 12;
  const stepsPerMinute = 60 * sweepsPerSecond;
  const timeWeights = [1, 2, 3, 4, 3, 2, 1];
  const cellsPerBubble = 72;
  const resolution = 38;

  // Each connected chamber gets its own bubbles. A seeded flood follows its walls.
  function initialPartition(grid, random) {
    const count = grid.cells.length,
      labels = new Int32Array(count).fill(-1);
    const visited = new Uint8Array(count),
      seeds = [];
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
      seeds.push(...local);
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
    return { labels, area };
  }

  function newFoam(grid, seed) {
    const random = generator(seed),
      { labels, area } = initialPartition(grid, random);
    // Amounts are nRT in lattice units. Laplace overpressure seeds gas exchange.
    const gas = area.map((a) => ambient * a + filmEnergy * Math.sqrt(Math.PI * a));
    return {
      grid,
      seed,
      random,
      labels,
      area,
      startingAreas: [...area],
      gas,
      step: 0,
      initial: area.length,
      initialGas: gas.reduce((sum, n) => sum + n, 0),
      gasFlux: new Float64Array(area.length)
    };
  }

  function sweep(foam) {
    const { grid, random, labels, gas, area, gasFlux } = foam;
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
        const flow = 0.185 * (gas[a] / area[a] - gas[b] / area[b]);
        gasFlux[a] -= flow;
        gasFlux[b] += flow;
      }
    for (let a = 0; a < gas.length; a++) gas[a] += gasFlux[a];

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
      if (energy > 0 && random() > Math.exp(-energy / 0.41)) continue;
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
        connect(vertex(2 * quad.col + 1, 2 * quad.row + 1, quad.col + 0.5, quad.row + 0.5), crossing[0]);
      } else if (crossing.length > 2) {
        const x = crossing.reduce((sum, v) => sum + v.x, 0) / crossing.length;
        const y = crossing.reduce((sum, v) => sum + v.y, 0) / crossing.length;
        const center = vertex(2 * quad.col + 1, 2 * quad.row + 1, x, y);
        for (const v of crossing) connect(center, v);
      }
    }
    for (let pass = 0; pass < 2; pass++) {
      for (const v of vertices.values()) {
        if (v.links.length !== 2) continue;
        v.nextX = 0.5 * v.x + 0.25 * (v.links[0].x + v.links[1].x);
        v.nextY = 0.5 * v.y + 0.25 * (v.links[0].y + v.links[1].y);
      }
      for (const v of vertices.values())
        if (v.links.length === 2) {
          v.x = v.nextX;
          v.y = v.nextY;
        }
    }
    for (const v of vertices.values())
      if (v.links.length === 3) {
        Object.assign(v, balanceJunction(v, v.links));
      }
    const path = new Path2D();
    const x = (col) => grid.left + col * grid.cell;
    const y = (row) => grid.top + row * grid.cell;
    for (const vertex of vertices.values()) {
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
        if (edges.length) quads.push({ row, col, edges });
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
      runners: new Int32Array(labels.length)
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
      for (let j = 0; j < timeWeights.length; j++) {
        const index = clamp(tick - radius + j, 0, stepsPerMinute);
        const { labels } = view.samples.get(index);
        const weight = timeWeights[j] / sum;
        for (let i = 0; i < labels.length; i++) {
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

  function interpolateFilms(view, bubbles, lower, upper, fraction) {
    const left = view.fields.find((field) => field.tick === lower).weights;
    const right = view.fields.find((field) => field.tick === upper).weights;
    for (let i = 0; i < view.labels.length; i++) {
      let best = -1,
        next = -1,
        bestWeight = -1,
        nextWeight = -1;
      const offset = i * bubbles;
      for (let bubble = 0; bubble < bubbles; bubble++) {
        const k = offset + bubble;
        const weight = left[k] + fraction * (right[k] - left[k]);
        view.weights[k] = weight;
        if (weight > bestWeight) {
          next = best;
          nextWeight = bestWeight;
          best = bubble;
          bestWeight = weight;
        } else if (weight > nextWeight) {
          next = bubble;
          nextWeight = weight;
        }
      }
      view.labels[i] = best;
      view.runners[i] = next;
    }
  }

  function colorChannels(hex) {
    return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  }

  function paintLayer(foam, view, mask, colors, lower, upper, fraction) {
    const { grid, startingAreas } = foam;
    const { cellsContext, pixels, layer, light, lightRanges } = view;
    const [cyan, violet, blue, orange] = [colors.cyan, colors.violet, colors.blue, colors.orange].map(
      colorChannels
    );
    const before = view.samples.get(lower).area,
      after = view.samples.get(upper).area;
    const faces = before.map((area, bubble) => {
      const proportion = (area + fraction * (after[bubble] - area)) / startingAreas[bubble];
      const warmth = 1 - smoothstep(0.18, 0.72, proportion);
      const cool = [cyan, violet, blue][bubble % 3];
      return { warmth, tint: cool.map((channel, i) => channel + 0.84 * warmth * (orange[i] - channel)) };
    });
    function faceOpacity(bubble, site) {
      const { min, max } = lightRanges[bubble];
      const relativeLight = clamp((light[site] - min) / Math.max(1, max - min));
      const sheen = Math.sin(Math.PI * (0.08 + 0.89 * relativeLight));
      return 23 + 89 * sheen + 64 * faces[bubble].warmth;
    }
    for (const [i, { row, col }] of grid.cells.entries()) {
      const offset = 4 * (row * grid.cols + col);
      const phase = view.labels[i],
        runner = view.runners[i];
      const { tint } = faces[phase];
      const opacity = faceOpacity(phase, i);
      const weight = i * foam.initial;
      const margin = view.weights[weight + phase] - view.weights[weight + runner];
      const mix = runner < 0 ? 0 : 0.5 * (1 - smoothstep(0, 0.4, margin));
      for (let j = 0; j < 3; j++) {
        pixels.data[offset + j] = tint[j] + mix * ((faces[runner]?.tint[j] ?? tint[j]) - tint[j]);
      }
      pixels.data[offset + 3] = mix ? opacity + mix * (faceOpacity(runner, i) - opacity) : opacity;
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
    layer.strokeStyle = colors.paper;
    layer.globalAlpha = 0.16;
    layer.lineWidth = Math.max(2.6, grid.cell * 0.94);
    layer.stroke(path);
    layer.globalAlpha = 0.83;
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
    if (lower !== view.lower || fraction !== view.fraction || view.palette !== colors.cyan) {
      sampleView(foam, view, lower, upper);
      interpolateFilms(view, foam.initial, lower, upper, fraction);
      paintLayer(foam, view, mask, colors, lower, upper, fraction);
      view.lower = lower;
      view.fraction = fraction;
      view.palette = colors.cyan;
    }
    const { grid } = foam;
    ctx.save();
    ctx.globalAlpha = root.CoupledMotion.apparatusOpacity(progress);
    ctx.drawImage(view.layer.canvas, grid.left - grid.cell / 2, grid.top - grid.cell / 2);
    ctx.globalAlpha = 1;
    for (const g of geo.glyphs) root.CoupledMotion.plate(ctx, geo, g, colors, 0);
    ctx.restore();
    const { count, gas } = view.samples.get(lower);
    return {
      values: {
        bubbles: count,
        initial: foam.initial,
        area: grid.cells.length,
        gas,
        initialGas: foam.initialGas
      },
      readout: `2D LATTICE FOAM · LINE TENSION AND GAS EXCHANGE\n${count} OF ${foam.initial} BUBBLES · WARM TINT SHOWS LOSS OF BUBBLE AREA`
    };
  }
  root.NumeralFoam = { newFoam, advanceFoam, balanceJunction, draw };
  if (typeof module === "object" && module.exports) module.exports = root.NumeralFoam;
})(globalThis);
