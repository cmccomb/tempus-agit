(function (root) {
  "use strict";
  const { materialGrid, generator } = root.GlyphMaterials;
  const { clamp, smoothstep } = root.ChronoCore;
  const caches = new WeakMap();
  const ambient = 2.2;
  const filmEnergy = 0.85;
  const ring = [0, 4, 1, 5, 2, 6, 3, 7];
  const diagonal = 1 / Math.SQRT2;
  const sweepsPerSecond = 12;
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

  // Form a shared film network across unlike sites. Relax degree-two render vertices
  // along each film while retaining free ends and observed three-film junctions.
  function films(foam) {
    const { grid, labels } = foam;
    const vertices = new Map();
    const stride = grid.cols * 2 + 1;
    function vertex(c, r) {
      const key = r * stride + c;
      if (!vertices.has(key)) vertices.set(key, { x: c / 2, y: r / 2, links: [] });
      return vertices.get(key);
    }
    function edge(a, b) {
      a.links.push(b);
      b.links.push(a);
    }
    for (let row = 0; row < grid.rows - 1; row++)
      for (let col = 0; col < grid.cols - 1; col++) {
        const idx = row * grid.cols + col;
        const ids = [
          grid.ids[idx],
          grid.ids[idx + 1],
          grid.ids[idx + grid.cols + 1],
          grid.ids[idx + grid.cols]
        ];
        const coords = [
          [2 * col + 1, 2 * row],
          [2 * col + 2, 2 * row + 1],
          [2 * col + 1, 2 * row + 2],
          [2 * col, 2 * row + 1]
        ];
        const crossing = [];
        for (let k = 0; k < 4; k++) {
          const a = ids[k],
            b = ids[(k + 1) % 4];
          if (a >= 0 && b >= 0 && labels[a] !== labels[b]) crossing.push(vertex(...coords[k]));
        }
        if (crossing.length === 2) edge(crossing[0], crossing[1]);
        else if (crossing.length) {
          const center = vertex(2 * col + 1, 2 * row + 1);
          for (const v of crossing) edge(center, v);
        }
      }
    for (let pass = 0; pass < 4; pass++) {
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

  function makeLayers(grid) {
    const cells = document.createElement("canvas");
    cells.width = grid.cols;
    cells.height = grid.rows;
    const cellsContext = cells.getContext("2d");
    const pixels = cellsContext.createImageData(cells.width, cells.height);
    const makeLayer = () => {
      const layer = document.createElement("canvas");
      layer.width = Math.ceil(grid.cols * grid.cell);
      layer.height = Math.ceil(grid.rows * grid.cell);
      return layer.getContext("2d");
    };
    return {
      cellsContext,
      pixels,
      layers: [makeLayer(), makeLayer()],
      mix: makeLayer(),
      tick: -1,
      canBlend: false
    };
  }

  function colorChannels(hex) {
    return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  }

  function paintLayer(foam, view, mask, colors) {
    const { grid, labels, area, startingAreas } = foam;
    const { cellsContext, pixels } = view;
    const [cyan, violet, blue, orange] = [colors.cyan, colors.violet, colors.blue, colors.orange].map(
      colorChannels
    );
    const faces = area.map((current, bubble) => {
      const proportion = current / startingAreas[bubble];
      const warmth = 1 - smoothstep(0.18, 0.72, proportion);
      const cool = [cyan, violet, blue][bubble % 3];
      const tint = cool.map((channel, i) => channel + 0.84 * warmth * (orange[i] - channel));
      return { tint, warmth, lightMin: Infinity, lightMax: -Infinity };
    });
    for (const [i, { row, col }] of grid.cells.entries()) {
      const phase = faces[labels[i]],
        light = col - row * 0.68;
      phase.lightMin = Math.min(phase.lightMin, light);
      phase.lightMax = Math.max(phase.lightMax, light);
    }
    for (const [i, { row, col }] of grid.cells.entries()) {
      const offset = 4 * (row * grid.cols + col);
      const { tint, warmth, lightMin, lightMax } = faces[labels[i]];
      const light = (col - row * 0.68 - lightMin) / Math.max(1, lightMax - lightMin);
      const sheen = Math.sin(Math.PI * (0.08 + 0.89 * light));
      pixels.data.set(tint, offset);
      pixels.data[offset + 3] = Math.round(23 + 89 * sheen + 64 * warmth);
    }
    cellsContext.putImageData(pixels, 0, 0);

    const layer = view.layers[0];
    const x = grid.left - grid.cell / 2,
      y = grid.top - grid.cell / 2;
    layer.clearRect(0, 0, layer.canvas.width, layer.canvas.height);
    layer.save();
    layer.translate(-x, -y);
    layer.drawImage(cellsContext.canvas, x, y, grid.cols * grid.cell, grid.rows * grid.cell);
    const path = films(foam);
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

  function draw({ ctx, mask, seed, progress }, colors) {
    const geo = root.CoupledMotion.glyphGeometry(mask);
    let instance = caches.get(mask);
    if (!instance || instance.foam.seed !== seed) {
      const grid = materialGrid(mask, geo.pitch, resolution);
      instance = { foam: newFoam(grid, seed), view: makeLayers(grid) };
      caches.set(mask, instance);
    }
    const { foam, view } = instance;
    const sample = progress * 60 * sweepsPerSecond;
    const tick = Math.floor(sample);
    if (tick !== view.tick || view.palette !== colors.cyan) {
      view.canBlend = tick === view.tick + 1 && view.palette === colors.cyan;
      view.layers.reverse();
      advanceFoam(foam, tick);
      paintLayer(foam, view, mask, colors);
      view.tick = tick;
      view.palette = colors.cyan;
    }
    const { grid } = foam;
    const x = grid.left - grid.cell / 2,
      y = grid.top - grid.cell / 2;
    const opacity = root.CoupledMotion.apparatusOpacity(progress);
    const blend = view.canBlend ? clamp((sample - tick) * 1.4) : 1;
    // Blend premultiplied snapshots so unchanged films keep the same brightness.
    let surface = view.layers[0].canvas;
    if (blend < 1) {
      const mix = view.mix;
      mix.clearRect(0, 0, mix.canvas.width, mix.canvas.height);
      mix.save();
      mix.globalCompositeOperation = "lighter";
      mix.globalAlpha = 1 - blend;
      mix.drawImage(view.layers[1].canvas, 0, 0);
      mix.globalAlpha = blend;
      mix.drawImage(surface, 0, 0);
      mix.restore();
      surface = mix.canvas;
    }
    ctx.save();
    ctx.globalAlpha = opacity;
    ctx.drawImage(surface, x, y);
    ctx.globalAlpha = 1;
    for (const g of geo.glyphs) root.CoupledMotion.plate(ctx, geo, g, colors, 0);
    ctx.restore();
    const count = foam.area.filter((a) => a > 0).length;
    return {
      values: {
        bubbles: count,
        initial: foam.initial,
        area: grid.cells.length,
        gas: foam.gas.reduce((sum, n) => sum + n, 0),
        initialGas: foam.initialGas
      },
      readout: `2D LATTICE FOAM · LINE TENSION AND GAS EXCHANGE\n${count} OF ${foam.initial} BUBBLES · WARM TINT SHOWS LOSS OF BUBBLE AREA`
    };
  }
  root.NumeralFoam = { newFoam, advanceFoam, balanceJunction, draw };
  if (typeof module === "object" && module.exports) module.exports = root.NumeralFoam;
})(globalThis);
