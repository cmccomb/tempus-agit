(function (root) {
  "use strict";
  const { materialGrid, generator } = root.GlyphMaterials;
  const caches = new WeakMap();
  const ambient = 2.2;
  const filmEnergy = 0.85;
  const ring = [0, 4, 1, 5, 2, 6, 3, 7];
  const diagonal = 1 / Math.SQRT2;
  const sweepsPerSecond = 4;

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
      const desired = Math.max(1, Math.round(component.length / 46));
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
        const flow = 0.14 * (gas[a] / area[a] - gas[b] / area[b]);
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
      if (energy > 0 && random() > Math.exp(-energy / 0.53)) continue;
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
    const vertices = new Map(),
      edges = [];
    const stride = grid.cols * 2 + 1;
    function vertex(c, r) {
      const key = r * stride + c;
      if (!vertices.has(key)) vertices.set(key, { x: c / 2, y: r / 2, links: [] });
      return vertices.get(key);
    }
    function edge(a, b) {
      a.links.push(b);
      b.links.push(a);
      edges.push([a, b]);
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
    for (const [a, b] of edges) {
      path.moveTo(grid.left + a.x * grid.cell, grid.top + a.y * grid.cell);
      path.lineTo(grid.left + b.x * grid.cell, grid.top + b.y * grid.cell);
    }
    return path;
  }

  function draw({ ctx, mask, seed, progress }, colors) {
    const geo = root.CoupledMotion.glyphGeometry(mask);
    let foam = caches.get(mask);
    if (!foam || foam.seed !== seed) {
      foam = newFoam(materialGrid(mask, geo.pitch, 33), seed);
      caches.set(mask, foam);
    }
    const tick = Math.floor(progress * 60 * sweepsPerSecond);
    if (tick !== foam.renderedStep) {
      advanceFoam(foam, tick);
      foam.path = films(foam);
      foam.renderedStep = tick;
    }
    ctx.save();
    const opacity = root.CoupledMotion.apparatusOpacity(progress);
    for (const g of geo.glyphs) root.CoupledMotion.plate(ctx, geo, g, colors, opacity * 0.43);
    ctx.globalAlpha = opacity;
    ctx.strokeStyle = colors.paper;
    ctx.lineCap = "round";
    ctx.lineWidth = Math.max(1.65, geo.pitch * 0.013);
    ctx.stroke(foam.path);
    ctx.restore();
    const count = foam.area.filter((a) => a > 0).length;
    return {
      values: {
        bubbles: count,
        initial: foam.initial,
        area: foam.grid.cells.length,
        gas: foam.gas.reduce((s, n) => s + n, 0),
        initialGas: foam.initialGas
      },
      readout: `2D LATTICE FOAM · LINE TENSION AND GAS EXCHANGE\n${count} OF ${foam.initial} BUBBLES · SEALED NUMERAL CHAMBERS · ISOTHERMAL GAS`
    };
  }
  root.NumeralFoam = { newFoam, advanceFoam, balanceJunction, draw };
  if (typeof module === "object" && module.exports) module.exports = root.NumeralFoam;
})(globalThis);
