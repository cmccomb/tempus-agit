(function (root) {
  "use strict";

  const { clamp, smoothstep } = root.ChronoCore;
  const { materialGrid, generator } = root.GlyphMaterials;
  const caches = new WeakMap();
  const coolingStarts = 3.0;
  const frontTravel = 43;
  const scaleKelvinPerSecond = 3;
  const growthAcceleration = 0.63;
  const bulkSiteProbability = 0.033;
  const bulkUndercoolingRange = [6.0, 12.5];
  const edgeMoves = [
    [1, 0],
    [0, 1],
    [-1, 0],
    [0, -1],
    [1, 1],
    [-1, 1],
    [-1, -1],
    [1, -1]
  ].map(([dx, dy]) => ({ distance: Math.hypot(dx, dy), angle: Math.atan2(dy, dx) }));

  class ArrivalQueue {
    constructor() {
      this.events = [];
    }

    push(event) {
      const events = this.events;
      let i = events.length;
      events.push(event);
      while (i > 0) {
        const parent = (i - 1) >> 1;
        if (events[parent].time <= event.time) break;
        events[i] = events[parent];
        i = parent;
      }
      events[i] = event;
    }

    take() {
      const events = this.events;
      const first = events[0];
      const last = events.pop();
      if (events.length === 0) return first;
      let i = 0;
      while (2 * i + 1 < events.length) {
        const left = 2 * i + 1;
        const right = left + 1;
        const child = right < events.length && events[right].time < events[left].time ? right : left;
        if (events[child].time >= last.time) break;
        events[i] = events[child];
        i = child;
      }
      events[i] = last;
      return first;
    }
  }

  function connectedMaterial(grid) {
    const visited = new Uint8Array(grid.cells.length);
    const components = [];
    for (let i = 0; i < grid.cells.length; i++) {
      if (visited[i]) continue;
      const component = [i];
      visited[i] = 1;
      for (let n = 0; n < component.length; n++) {
        for (let edge = 0; edge < 4; edge++) {
          const neighbor = grid.neighbors[component[n] * 8 + edge];
          if (neighbor >= 0 && !visited[neighbor]) {
            visited[neighbor] = 1;
            component.push(neighbor);
          }
        }
      }
      components.push(component);
    }
    return components;
  }

  // Growth speed is linear in undercooling. Integrate over time to get the
  // first arrival across one lattice edge, starting outside the hot liquid.
  function arrivalTime(start, liquidus, distance, acceleration) {
    const lag = Math.max(0, start - liquidus);
    return liquidus + Math.sqrt(lag * lag + (2 * distance) / acceleration);
  }

  function solve(grid, seed) {
    const { cells, neighbors } = grid;
    const random = generator(seed);
    const top = cells.reduce((limit, cell) => Math.min(limit, cell.y), Infinity);
    const bottom = cells.reduce((limit, cell) => Math.max(limit, cell.y), -Infinity);
    const depth = Float64Array.from(cells, (cell) => (cell.y - top) / Math.max(1, bottom - top));
    const liquidus = Float64Array.from(depth, (value) => coolingStarts + frontTravel * value);
    const time = new Float64Array(cells.length).fill(Infinity);
    const labels = new Int32Array(cells.length).fill(-1);
    const parent = new Int32Array(cells.length).fill(-1);
    const queue = new ArrivalQueue();
    const orientations = [];
    const sites = [];
    const initialSites = new Set();

    function nucleus(site, undercooling, family) {
      const grain = orientations.length;
      orientations.push((random() * Math.PI) / 2);
      initialSites.add(site);
      sites.push({ site, undercooling, family, area: 0 });
      queue.push({ site, grain, time: liquidus[site] + undercooling / scaleKelvinPerSecond, parent: -1 });
    }

    for (const component of connectedMaterial(grid)) {
      const minRow = component.reduce((min, i) => Math.min(min, cells[i].row), Infinity);
      const exposed = component.filter((i) => neighbors[i * 8 + 3] < 0 && cells[i].row <= minRow + 10);
      exposed.sort((a, b) => cells[a].col - cells[b].col || cells[a].row - cells[b].row);
      const first = exposed.reduce((a, b) => (cells[a].row <= cells[b].row ? a : b));
      nucleus(first, 1.65 + 2.1 * random(), "chill");
      const surface = [first];
      for (const site of exposed) {
        if (surface.every((i) => Math.abs(cells[i].col - cells[site].col) >= 9)) {
          nucleus(site, 2.1 + 4.5 * random(), "chill");
          surface.push(site);
        }
      }

      // Each bulk inclusion has a fixed heterogeneous nucleation threshold.
      // A competing front can consume its site before that threshold is reached.
      for (const site of component) {
        if (random() >= bulkSiteProbability || initialSites.has(site)) continue;
        const [from, to] = bulkUndercoolingRange;
        const threshold = from + ((to - from) * (random() + random())) / 2;
        nucleus(site, threshold, "bulk");
      }
    }

    while (queue.events.length) {
      const candidate = queue.take();
      const { site, grain } = candidate;
      if (labels[site] >= 0) continue;
      labels[site] = grain;
      sites[grain].area++;
      if (candidate.parent < 0) sites[grain].birth = candidate.time;
      time[site] = candidate.time;
      parent[site] = candidate.parent;
      for (let edge = 0; edge < 8; edge++) {
        const next = neighbors[8 * site + edge];
        if (next < 0 || labels[next] >= 0) continue;
        if (edge >= 4) {
          const first = neighbors[8 * site + edge - 4];
          const second = neighbors[8 * site + ((edge - 3) % 4)];
          if (first < 0 || second < 0) continue;
        }
        const { angle, distance } = edgeMoves[edge];
        const mobility = 1 + 0.32 * Math.cos(4 * (angle - orientations[grain]));
        queue.push({
          site: next,
          grain,
          parent: site,
          time: arrivalTime(time[site], liquidus[next], distance, growthAcceleration * mobility)
        });
      }
    }

    const edges = [];
    for (const [i, cell] of cells.entries()) {
      for (let edge = 0; edge < 2; edge++) {
        const j = neighbors[8 * i + edge];
        if (j < 0) continue;
        const half = grid.cell / 2;
        edges.push({
          a: i,
          b: j,
          grainBoundary: labels[i] !== labels[j],
          x: cell.x + half,
          y: cell.y + half,
          dx: edge === 0 ? 0 : -grid.cell,
          dy: edge === 0 ? -grid.cell : 0
        });
      }
    }
    return { grid, depth, orientations, time, liquidus, labels, parent, edges, sites };
  }

  function channels(hex) {
    return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  }

  function renderer(grid) {
    const cellCanvas = document.createElement("canvas");
    cellCanvas.width = grid.cols;
    cellCanvas.height = grid.rows;
    const cells = cellCanvas.getContext("2d");
    const pixels = cells.createImageData(grid.cols, grid.rows);
    const layerCanvas = document.createElement("canvas");
    layerCanvas.width = Math.ceil(grid.cols * grid.cell);
    layerCanvas.height = Math.ceil(grid.rows * grid.cell);
    return { cells, pixels, layer: layerCanvas.getContext("2d") };
  }

  function draw({ ctx, mask, seed, progress }, colors) {
    const geo = root.CoupledMotion.glyphGeometry(mask);
    let instance = caches.get(mask);
    if (instance?.seed !== seed) {
      const grid = materialGrid(mask, geo.pitch, 66);
      instance = { seed, state: solve(grid, seed), view: renderer(grid) };
      caches.set(mask, instance);
    }
    const { state, view } = instance;
    const { grid, time, liquidus, orientations, labels, parent, edges, sites } = state;
    const t = 60 * progress;
    const frameChanged = t !== view.time || view.palette !== colors.cyan;
    const opacity = root.CoupledMotion.apparatusOpacity(progress);
    if (frameChanged) {
      const { cells, pixels, layer } = view;
      const hot = channels(colors.orange),
        cool = channels(colors.violet);
      const grainTints = orientations.map((angle, i) => {
        const tones = [colors.cyan, colors.violet, colors.blue, colors.sand];
        const base = channels(tones[(i * 37) % tones.length]);
        return base.map((value) => value * (0.72 + 0.2 * Math.sin(1.8 + 6 * angle + i * 2.4)));
      });
      let solid = 0,
        nuclei = 0,
        bulkNuclei = 0,
        deepest = 0;
      for (const [i, { row, col, x, y }] of grid.cells.entries()) {
        const index = 4 * (row * grid.cols + col);
        const frozen = t >= time[i];
        if (frozen) {
          solid++;
          if (parent[i] < 0) {
            nuclei++;
            if (sites[labels[i]].family === "bulk") bulkNuclei++;
          }
          deepest = Math.max(deepest, state.depth[i]);
        }
        const solidMix = smoothstep(0, 0.38, t - time[i]);
        const heat = smoothstep(-5, 60, scaleKelvinPerSecond * (liquidus[i] - t));
        const angle = orientations[labels[i]];
        const striation = 0.92 + 0.08 * Math.sin((x * Math.cos(angle) + y * Math.sin(angle)) * 0.27);
        for (let c = 0; c < 3; c++) {
          const liquid = 0.32 * (cool[c] + heat * (hot[c] - cool[c]));
          pixels.data[index + c] = liquid + solidMix * (grainTints[labels[i]][c] * striation - liquid);
        }
        pixels.data[index + 3] = 255;
      }
      cells.putImageData(pixels, 0, 0);

      const x = grid.left - grid.cell / 2,
        y = grid.top - grid.cell / 2;
      layer.clearRect(0, 0, layer.canvas.width, layer.canvas.height);
      layer.save();
      layer.translate(-x, -y);
      layer.drawImage(cells.canvas, x, y, grid.cols * grid.cell, grid.rows * grid.cell);
      const front = new Path2D(),
        boundaries = new Path2D();
      let boundaryEdges = 0;
      for (const edge of edges) {
        const aSolid = t >= time[edge.a],
          bSolid = t >= time[edge.b];
        const atFront = aSolid !== bSolid;
        const atBoundary = aSolid && bSolid && edge.grainBoundary;
        if (!atFront && !atBoundary) continue;
        const path = atFront ? front : boundaries;
        path.moveTo(edge.x, edge.y);
        path.lineTo(edge.x + edge.dx, edge.y + edge.dy);
        if (atBoundary) boundaryEdges++;
      }
      layer.strokeStyle = colors.ink;
      layer.globalAlpha = 0.9;
      layer.lineWidth = Math.max(1.18, grid.cell * 0.61);
      layer.stroke(boundaries);
      layer.strokeStyle = colors.paper;
      layer.globalAlpha = 0.86;
      layer.lineWidth = Math.max(1.05, grid.cell * 0.55);
      layer.stroke(front);
      layer.globalAlpha = 1;
      layer.globalCompositeOperation = "destination-in";
      layer.drawImage(mask.canvas, 0, 0);
      layer.restore();

      view.time = t;
      view.palette = colors.cyan;
      view.values = {
        cells: grid.cells.length,
        solid,
        nuclei,
        bulkNuclei,
        boundaryEdges,
        coolingFront: clamp((t - coolingStarts) / frontTravel),
        deepestSolid: deepest,
        solidPercent: (100 * solid) / Math.max(1, grid.cells.length)
      };
    }

    ctx.save();
    ctx.globalAlpha = opacity;
    ctx.drawImage(view.layer.canvas, grid.left - grid.cell / 2, grid.top - grid.cell / 2);
    ctx.globalAlpha = 1;
    for (const glyph of geo.glyphs) root.CoupledMotion.plate(ctx, geo, glyph, colors, 0);

    // The cool line at the open top indicates the prescribed chill direction.
    const chillY = geo.bounds.top - geo.pitch * 0.28;
    ctx.globalAlpha = opacity * (1 - smoothstep(49, 59, t));
    ctx.strokeStyle = colors.cyan;
    ctx.lineWidth = Math.max(1.1, geo.pitch * 0.01);
    for (const digit of geo.glyphs) {
      const left = digit.cx - geo.pitch * 0.34,
        right = digit.cx + geo.pitch * 0.34;
      root.CoupledMotion.line(ctx, left, chillY, right, chillY);
      for (let i = 1; i < 5; i++) {
        const x = left + ((right - left) * i) / 5;
        root.CoupledMotion.line(ctx, x, chillY, x, chillY + geo.pitch * 0.065);
      }
    }
    ctx.restore();
    const v = view.values;
    return {
      values: v,
      readout: `DIRECTIONAL SOLIDIFICATION · PRESCRIBED TOP–DOWN TEMPERATURE GRADIENT\n${v.solidPercent.toFixed(1)}% SOLID · ${v.nuclei} GRAINS · ${v.bulkNuclei} NUCLEATED IN UNDERCOOLED LIQUID`
    };
  }

  root.DirectionalSolidification = { solve, arrivalTime, draw };
  if (typeof module === "object" && module.exports) module.exports = root.DirectionalSolidification;
})(globalThis);
