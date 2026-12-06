(function (root) {
  "use strict";

  const { clamp, smoothstep } = root.ChronoCore;
  const { materialGrid, generator } = root.GlyphMaterials;
  const caches = new WeakMap();
  const simulationResolution = 112;
  const scaleKelvinPerSecond = 3;
  const growthAcceleration = 0.81;
  const columnStart = 0.3;
  const rimStart = 0.82;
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

  function connectedMaterial(grid, bandOfSite = null) {
    const visited = new Uint8Array(grid.cells.length);
    const components = [];
    for (let i = 0; i < grid.cells.length; i++) {
      if (visited[i]) continue;
      const component = [i];
      visited[i] = 1;
      for (let n = 0; n < component.length; n++) {
        for (let edge = 0; edge < 4; edge++) {
          const neighbor = grid.neighbors[component[n] * 8 + edge];
          if (
            neighbor >= 0 &&
            !visited[neighbor] &&
            (!bandOfSite || bandOfSite[neighbor] === bandOfSite[i])
          ) {
            visited[neighbor] = 1;
            component.push(neighbor);
          }
        }
      }
      components.push(component);
    }
    return components;
  }

  // Approximate Euclidean distance to both outside walls and counters.
  // Each cell inherits the radius of its largest covering interior disk,
  // so thin branches and wide joins both have a local stroke core.
  function strokeProfile(grid, components) {
    const { ids, cells, cols, rows } = grid;
    const distance = Float32Array.from(ids, (id) => (id < 0 ? 0 : Infinity));
    for (let y = 1; y < rows - 1; y++) {
      for (let x = 1; x < cols - 1; x++) {
        const k = y * cols + x;
        distance[k] = Math.min(
          distance[k],
          1 + distance[k - 1],
          1 + distance[k - cols],
          Math.SQRT2 + Math.min(distance[k - cols - 1], distance[k - cols + 1])
        );
      }
    }
    for (let y = rows - 2; y > 0; y--) {
      for (let x = cols - 2; x > 0; x--) {
        const k = y * cols + x;
        distance[k] = Math.min(
          distance[k],
          1 + distance[k + 1],
          1 + distance[k + cols],
          Math.SQRT2 + Math.min(distance[k + cols - 1], distance[k + cols + 1])
        );
      }
    }
    const radius = Float32Array.from(cells, ({ row, col }) => distance[row * cols + col]);
    const coverage = new Int32Array(cells.length).fill(-1);
    const chamber = new Int32Array(cells.length);
    components.forEach((component, i) =>
      component.forEach((site) => {
        chamber[site] = i;
      })
    );
    for (const component of components) {
      const sorted = [...component].sort((a, b) => radius[b] - radius[a] || a - b);
      for (const site of sorted) {
        const { row, col } = cells[site],
          reach = radius[site];
        const larger = coverage[site];
        if (larger >= 0) {
          const { row: y, col: x } = cells[larger];
          if (Math.hypot(col - x, row - y) + reach <= radius[larger] + 0.08) continue;
        }
        for (
          let y = Math.max(1, Math.floor(row - reach));
          y <= Math.min(rows - 2, Math.ceil(row + reach));
          y++
        ) {
          for (
            let x = Math.max(1, Math.floor(col - reach));
            x <= Math.min(cols - 2, Math.ceil(col + reach));
            x++
          ) {
            const next = ids[y * cols + x];
            if (
              next >= 0 &&
              chamber[next] === chamber[site] &&
              coverage[next] < 0 &&
              (x - col) ** 2 + (y - row) ** 2 <= (reach + 0.22) ** 2
            )
              coverage[next] = site;
          }
        }
      }
    }
    const depth = Float64Array.from(radius, (local, i) => {
      const halfWidth = Math.max(local, radius[coverage[i]] ?? 0);
      return clamp(1 - (local - 1) / Math.max(0.25, halfWidth - 1));
    });
    const direction = Float64Array.from(cells, ({ row, col }) => {
      const k = row * cols + col;
      const dx = distance[k - 1] - distance[k + 1];
      const dy = distance[k - cols] - distance[k + cols];
      return Math.atan2(dy, dx);
    });
    return { depth, direction };
  }

  // A prescribed center-first cycle gives the core, middle, and rim time
  // to develop as separate populations. Position is normalized by local stroke width.
  function liquidusTime(depth) {
    return 3 + 13 * depth + 13 * smoothstep(0.18, 0.34, depth) + 15 * smoothstep(0.7, 0.86, depth);
  }

  function coolingExtent(seconds) {
    if (seconds <= liquidusTime(0)) return 0;
    if (seconds >= liquidusTime(1)) return 1;
    let lower = 0,
      upper = 1;
    for (let step = 0; step < 18; step++) {
      const mid = (lower + upper) / 2;
      if (liquidusTime(mid) <= seconds) lower = mid;
      else upper = mid;
    }
    return upper;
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
    const components = connectedMaterial(grid);
    const { depth, direction } = strokeProfile(grid, components);
    const liquidus = Float64Array.from(depth, liquidusTime);
    const bandOfSite = Array.from(depth, (value) =>
      value < columnStart ? "core" : value < rimStart ? "columnar" : "rim"
    );
    const time = new Float64Array(cells.length).fill(Infinity);
    const labels = new Int32Array(cells.length).fill(-1);
    const parent = new Int32Array(cells.length).fill(-1);
    const queue = new ArrivalQueue();
    const orientations = [];
    const sites = [];
    const initialSites = new Set();

    function nucleus(site, undercooling, family) {
      const grain = orientations.length;
      orientations.push(
        family === "columnar" ? direction[site] + (random() - 0.5) * 0.3 : (random() * Math.PI) / 2
      );
      initialSites.add(site);
      sites.push({ site, undercooling, family, area: 0 });
      queue.push({ site, grain, time: liquidus[site] + undercooling / scaleKelvinPerSecond, parent: -1 });
    }

    function seedBand(component, eligible, spacing, family, threshold, spread) {
      const candidates = component
        .filter(eligible)
        .map((site) => ({ site, order: random() }))
        .sort((a, b) => a.order - b.order);
      const chosen = [];
      for (const { site } of candidates) {
        if (initialSites.has(site)) continue;
        const { row, col } = cells[site];
        if (chosen.some((i) => (cells[i].row - row) ** 2 + (cells[i].col - col) ** 2 < spacing ** 2))
          continue;
        const undercooling = threshold + (spread * (random() + random())) / 2;
        nucleus(site, undercooling, family);
        chosen.push(site);
      }
      return chosen.length;
    }

    const seedBands = {
      core: [(i) => depth[i] <= 0.17, 15, 0.65, 1.65],
      columnar: [
        (i) => {
          for (let edge = 0; edge < 4; edge++) {
            if (bandOfSite[neighbors[8 * i + edge]] === "core") return true;
          }
          return false;
        },
        2.35,
        1.5,
        2.0
      ],
      rim: [() => true, 3.4, 1.8, 2.2]
    };
    for (const region of connectedMaterial(grid, bandOfSite)) {
      const family = bandOfSite[region[0]];
      const [eligible, spacing, threshold, spread] = seedBands[family];
      if (!seedBand(region, eligible, spacing, family, threshold, spread)) {
        const coldest = region.reduce((a, b) => (depth[a] <= depth[b] ? a : b));
        nucleus(coldest, threshold, family);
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
        const alignment = angle - orientations[grain];
        const { family } = sites[grain];
        const mobility =
          family === "columnar" ? 0.036 + 3.2 * Math.cos(alignment) ** 8 : 1 + 0.13 * Math.cos(4 * alignment);
        const position = depth[next];
        const mismatch =
          family === "core"
            ? position - columnStart
            : family === "rim"
              ? rimStart - position
              : Math.max(columnStart - position, position - rimStart);
        // A narrow overlap lets neighboring fronts impinge. Deep in the next
        // band, oriented growth and local nucleation dominate the crossing front.
        const bandMobility = 1 - 0.998 * smoothstep(0, 0.055, mismatch);
        queue.push({
          site: next,
          grain,
          parent: site,
          time: arrivalTime(
            time[site],
            liquidus[next],
            distance,
            growthAcceleration * mobility * bandMobility
          )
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
      const grid = materialGrid(mask, geo.pitch, simulationResolution);
      const state = solve(grid, seed);
      const sheen = Float32Array.from(grid.cells, ({ x, y }, i) => {
        const angle = state.orientations[state.labels[i]];
        return 0.92 + 0.08 * Math.sin((x * Math.cos(angle) + y * Math.sin(angle)) * 0.27);
      });
      instance = { seed, state, view: renderer(grid), sheen };
      caches.set(mask, instance);
    }
    const { state, view, sheen } = instance;
    const { grid, time, liquidus, orientations, labels, parent, edges, sites } = state;
    const t = 60 * progress;
    const frameChanged = t !== view.time || view.palette !== colors.cyan;
    const opacity = root.CoupledMotion.apparatusOpacity(progress);
    if (frameChanged) {
      const { cells, pixels, layer } = view;
      if (view.palette !== colors.cyan) {
        const palettes = {
          core: [colors.sand, colors.violet, colors.sand, colors.cyan],
          columnar: [colors.cyan, colors.blue, colors.paper, colors.cyan],
          rim: [colors.violet, colors.sand, colors.blue, colors.paper]
        };
        view.hot = channels(colors.orange);
        view.cool = channels(colors.violet);
        view.grainTints = orientations.map((angle, i) => {
          const tones = palettes[sites[i].family];
          return channels(tones[i % tones.length]).map(
            (value) => value * (0.72 + 0.2 * Math.sin(1.8 + 6 * angle + i * 2.4))
          );
        });
      }
      const { hot, cool, grainTints } = view;
      let solid = 0,
        nuclei = 0,
        rimNuclei = 0,
        deepest = 0;
      for (const [i, { row, col }] of grid.cells.entries()) {
        const index = 4 * (row * grid.cols + col);
        const frozen = t >= time[i];
        if (frozen) {
          solid++;
          if (parent[i] < 0) {
            nuclei++;
            if (sites[labels[i]].family === "rim") rimNuclei++;
          }
          deepest = Math.max(deepest, state.depth[i]);
        }
        const solidMix = smoothstep(0, 0.38, t - time[i]);
        const heat = smoothstep(-5, 60, scaleKelvinPerSecond * (liquidus[i] - t));
        for (let c = 0; c < 3; c++) {
          const liquid = 0.32 * (cool[c] + heat * (hot[c] - cool[c]));
          pixels.data[index + c] = liquid + solidMix * (grainTints[labels[i]][c] * sheen[i] - liquid);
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
      layer.lineCap = "round";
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
        rimNuclei,
        boundaryEdges,
        coolingFront: coolingExtent(t),
        deepestSolid: deepest,
        solidPercent: (100 * solid) / Math.max(1, grid.cells.length)
      };
    }

    ctx.save();
    ctx.globalAlpha = opacity;
    ctx.drawImage(view.layer.canvas, grid.left - grid.cell / 2, grid.top - grid.cell / 2);
    ctx.globalAlpha = 1;
    for (const glyph of geo.glyphs) root.CoupledMotion.plate(ctx, geo, glyph, colors, 0);

    ctx.restore();
    const v = view.values;
    return {
      values: v,
      readout: `DIRECTIONAL SOLIDIFICATION · PRESCRIBED CORE–TO–WALL COOLING\n${v.solidPercent.toFixed(1)}% SOLID · ${v.nuclei} GRAINS · ${v.rimNuclei} NUCLEATED NEAR THE WALLS`
    };
  }

  root.DirectionalSolidification = { solve, arrivalTime, draw };
  if (typeof module === "object" && module.exports) module.exports = root.DirectionalSolidification;
})(globalThis);
