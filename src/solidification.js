(function (root) {
  "use strict";

  const { clamp, smoothstep } = root.ChronoCore;
  const { materialGrid, generator } = root.GlyphMaterials;
  const caches = new WeakMap();
  const bathCaches = new WeakMap();
  const simulationResolution = 160;
  const bathResolution = 50;
  const scaleKelvinPerSecond = 3;
  const growthAcceleration = 0.81;
  const rimEnd = 0.17;
  const columnEnd = 0.65;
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

  // Two chamfer sweeps approximate Euclidean distance to the seed sites.
  function propagateDistance(distance, cols, rows) {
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
  }

  // Every mold-contact contour, including a counter wall, is a cold boundary.
  // Absolute distance on this clock gives wider joins a later liquidus crossing.
  function strokeProfile(grid) {
    const { ids, cells, cols, rows } = grid;
    const distance = Float32Array.from(ids, id => id < 0 ? 0 : Infinity);
    propagateDistance(distance, cols, rows);
    const indices = cells.map(({ row, col }) => row * cols + col);
    const farthest = indices.reduce((limit, i) => Math.max(limit, distance[i]), 1);
    const depth = Float64Array.from(indices, i => clamp((distance[i] - 1) / Math.max(1, farthest - 1)));
    const direction = Float64Array.from(indices, i =>
      Math.atan2(distance[i + cols] - distance[i - cols], distance[i + 1] - distance[i - 1])
    );
    return { depth, direction };
  }

  // The solids in the bath are cold. The viewport walls confine the melt.
  function bathProfile(grid, coldWall, components) {
    const { ids, cells, cols, rows, cell, left, top } = grid;
    const distance = Float32Array.from(ids, (_, i) =>
      coldWall(left + (i % cols) * cell, top + Math.floor(i / cols) * cell) ? 0 : Infinity
    );
    propagateDistance(distance, cols, rows);
    const sites = cells.map(({ row, col }) => row * cols + col);
    const farthest = sites.reduce((limit, k) => Math.max(limit, distance[k]), 1);
    const depth = Float64Array.from(sites, (k) =>
      Number.isFinite(farthest) ? clamp(distance[k] / farthest) : 1
    );
    const direction = Float64Array.from(sites, (k) =>
      Math.atan2(distance[k + cols] - distance[k - cols], distance[k + 1] - distance[k - 1])
    );
    const counters = new Uint8Array(cells.length);
    const limits = cells.reduce(
      ({ north, south, west, east }, { row, col }) => ({
        north: Math.min(north, row),
        south: Math.max(south, row),
        west: Math.min(west, col),
        east: Math.max(east, col)
      }),
      { north: Infinity, south: -Infinity, west: Infinity, east: -Infinity }
    );
    let counterChambers = 0;
    for (const component of components) {
      const reachesBathEdge = component.some((i) => {
        const { row, col } = cells[i];
        return row === limits.north || row === limits.south || col === limits.west || col === limits.east;
      });
      if (reachesBathEdge) continue;
      counterChambers++;
      for (const i of component) counters[i] = 1;
    }
    return { depth, direction, counters, counterChambers };
  }

  // Prescribed molded cooling. All walls cross the liquidus first, and the
  // deepest material crosses last. The clock does not solve heat or latent heat.
  function liquidusTime(depth) {
    // Walls reach liquidus at the same onset. Spread the fall in
    // temperature through the middle thickness before the last core freezes.
    return 3 + 25 * depth + 24 * smoothstep(0.08, 0.70, depth);
  }

  function bathLiquidusTime(depth) {
    return 2.5 + 49 * depth + 2 * smoothstep(0.12, 0.32, depth);
  }

  function coolingExtent(seconds, profile) {
    if (seconds <= profile(0)) return 0;
    if (seconds >= profile(1)) return 1;
    let lower = 0,
      upper = 1;
    for (let step = 0; step < 18; step++) {
      const mid = (lower + upper) / 2;
      if (profile(mid) <= seconds) lower = mid;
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

  function solve(grid, seed, coldWall = null, cellScale = 1, legend = null) {
    const { cells, neighbors } = grid;
    const random = generator(seed);
    const components = connectedMaterial(grid);
    const profile = coldWall ? bathLiquidusTime : liquidusTime;
    const geometry = coldWall ? bathProfile(grid, coldWall, components) : strokeProfile(grid);
    const { depth, direction } = geometry;
    const liquidus = Float64Array.from(depth, profile);
    const bands = coldWall
      ? [
          ["rim", 0, 0.16],
          ["columnar", 0.16, 0.62],
          ["core", 0.62, 1]
        ]
      : [
          ["rim", 0, rimEnd],
          ["columnar", rimEnd, columnEnd],
          ["core", columnEnd, 1]
        ];
    const intervals = Object.fromEntries(bands.map(([family, lo, hi]) => [family, [lo, hi]]));
    const bandOfSite = Array.from(depth, (value) =>
      value < bands[0][2] ? bands[0][0] : value < bands[1][2] ? bands[1][0] : bands[2][0]
    );
    const time = new Float64Array(cells.length).fill(Infinity);
    const labels = new Int32Array(cells.length).fill(-1);
    const parent = new Int32Array(cells.length).fill(-1);
    const queue = new ArrivalQueue();
    const orientations = [];
    const sites = [];
    const initialSites = new Set();

    function nucleus(site, undercooling, family, wall = null) {
      const grain = orientations.length;
      orientations.push(
        family === "columnar" ? direction[site] + (random() - 0.5) * 0.3 : (random() * Math.PI) / 2
      );
      initialSites.add(site);
      sites.push({ site, undercooling, family, wall, area: 0 });
      queue.push({ site, grain, time: liquidus[site] + undercooling / scaleKelvinPerSecond, parent: -1 });
    }

    function seedBand(component, eligible, spacing, family, threshold, spread, wall) {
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
        nucleus(site, undercooling, family, wall);
        chosen.push(site);
      }
      return chosen.length;
    }

    function alongFirstBand(i) {
      for (let edge = 0; edge < 4; edge++) {
        if (bandOfSite[neighbors[8 * i + edge]] === bands[0][0]) return true;
      }
      return false;
    }

    const seedBands = coldWall
      ? {
          rim: [(i) => depth[i] < 0.14, 2.8, 2.4, 3.6],
          columnar: [alongFirstBand, 4.4, 2.5, 3.3],
          core: [() => true, 10, 5.2, 4.6]
        }
      : {
          rim: [(i) => depth[i] < 0.095, 3.3, 1.8, 2.2],
          columnar: [alongFirstBand, 5.3, 2.6, 3.2],
          core: [() => true, 12, 4.9, 4.2]
        };
    if (legend) {
      const cell = grid.cell;
      const facing = [];
      for (const [i, { x, y }] of cells.entries()) {
        if (depth[i] >= 0.14 || x < legend.left - cell || x > legend.right + cell
          || y < legend.top - cell || y > legend.bottom + cell || legend.contains(x, y)) continue;
        if (legend.contains(x - cell, y) || legend.contains(x + cell, y)
          || legend.contains(x, y - cell) || legend.contains(x, y + cell)) facing.push(i);
      }
      const [, spacing, threshold, spread] = seedBands.rim;
      seedBand(facing, () => true, spacing / cellScale, "rim", threshold, spread, "legend");
    }
    for (const region of connectedMaterial(grid, bandOfSite)) {
      const family = bandOfSite[region[0]];
      const [eligible, spacing, threshold, spread] = seedBands[family];
      if (!seedBand(region, eligible, spacing / cellScale, family, threshold, spread)) {
        const coldest = region.reduce((a, b) => (depth[a] <= depth[b] ? a : b));
        nucleus(coldest, threshold, family);
      }
    }

    const backend = root.ChronoGrayScottKernel?.growSolidification?.({ grid, depth, liquidus,
      queue: queue.events, sites, orientations, intervals, edgeMoves, time, labels, parent, cellScale, bath: Boolean(coldWall) })
      ? "rust-wasm" : "javascript";
    if (backend === "rust-wasm") {
      labels.forEach((grain, site) => {
        if (grain < 0) return;
        sites[grain].area++;
        if (parent[site] < 0) sites[grain].birth = time[site];
      });
    } else {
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
          const [lo, hi] = intervals[family];
          const mismatch = Math.max(lo - position, position - hi);
          // A narrow overlap allows differently oriented fronts to impinge.
          // Local nucleation and the favored morphology dominate the rest of each band.
          const bandMobility = 1 - (coldWall ? 0.94 : 0.97) * smoothstep(0, 0.055, mismatch);
          queue.push({
            site: next,
            grain,
            parent: site,
            time: arrivalTime(
              time[site],
              liquidus[next],
              distance * cellScale,
              growthAcceleration * mobility * bandMobility
            )
          });
        }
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
    return { grid, ...geometry, profile, orientations, time, liquidus, labels, parent, edges, sites, backend };
  }

  function channels(hex) {
    return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  }

  function renderer(grid) {
    const cellCanvas = document.createElement("canvas");
    cellCanvas.width = grid.cols;
    cellCanvas.height = grid.rows;
    const cells = cellCanvas.getContext("2d", { willReadFrequently: true });
    const pixels = cells.createImageData(grid.cols, grid.rows);
    const layerCanvas = document.createElement("canvas");
    layerCanvas.width = Math.ceil(grid.cols * grid.cell);
    layerCanvas.height = Math.ceil(grid.rows * grid.cell);
    return { cells, pixels, layer: layerCanvas.getContext("2d") };
  }

  function meltGrid({ mask, w, h }, pitch) {
    // Use square cells throughout the viewport. Center the fractional excess
    // so the outermost cells straddle the canvas edges without any rescaling.
    const resolution = Math.min(bathResolution, pitch / Math.sqrt(w * h / 180000));
    const cell = Math.max(1, pitch / resolution);
    const width = Math.ceil(w / cell) * cell;
    const height = Math.ceil(h / cell) * cell;
    const left = (w - width) / 2;
    const top = (h - height) / 2;
    return materialGrid({
      bounds: { left: left + cell / 2, top: top + cell / 2, width, height },
      contours: mask.contours,
      exterior: true,
      frameContains: (x, y) => x > left && x < left + width && y > top && y < top + height,
      contains: (x, y) => x > left && x < left + width && y > top && y < top + height
        && !mask.contains(x, y)
    }, pitch, resolution);
  }

  function draw(env, colors, bath = false) {
    const { ctx, seed, progress } = env;
    const mask = bath ? env.obstacleMask ?? env.mask : env.mask;
    const geo = root.CoupledMotion.glyphGeometry(mask);
    const cache = bath ? bathCaches : caches;
    let instance = cache.get(mask);
    if (instance?.seed !== seed) {
      const grid = bath
        ? meltGrid({ ...env, mask }, geo.pitch)
        : materialGrid(mask, geo.pitch, simulationResolution);
      const baselineCell = bath ? Math.max(1, geo.pitch / 43, Math.sqrt(env.w * env.h / 140000))
        : Math.max(1, geo.pitch / 112);
      const state = solve(grid, seed, bath ? mask.contains : null, grid.cell / baselineCell,
        bath ? env.legendObstacle : null);
      const sheen = Float32Array.from(grid.cells, ({ x, y }, i) => {
        const angle = state.orientations[state.labels[i]];
        return 0.92 + 0.08 * Math.sin((x * Math.cos(angle) + y * Math.sin(angle)) * 0.27);
      });
      instance = { seed, state, view: renderer(grid), sheen };
      cache.set(mask, instance);
    }
    const { state, view, sheen } = instance;
    const { grid, time, liquidus, orientations, labels, parent, edges, sites, counters } = state;
    if (env.geometry) {
      env.geometry.domainMesh = grid.mesh;
      env.geometry.wall = null;
    }
    const t = 60 * progress;
    const palette = [colors.liquidHot, colors.liquidCool, colors.grainAccent,
      colors.grainBoundary, colors.phaseFront].join(":");
    const frameChanged = t !== view.time || view.palette !== palette;
    const opacity = bath ? 1 : root.CoupledMotion.apparatusOpacity(progress);
    if (frameChanged) {
      const { cells, pixels, layer } = view;
      if (view.palette !== palette) {
        view.hot = channels(colors.liquidHot);
        view.cool = channels(colors.liquidCool);
        const grain = channels(colors.grainAccent);
        view.grainTints = orientations.map((angle, i) => {
          const facet = 0.66 + 0.29 * Math.cos(2 * angle - 0.8) ** 2;
          const identity = 0.77 + 0.23 * (0.5 + 0.5 * Math.sin(1.8 + i * 2.4));
          return grain.map(value => value * facet * identity);
        });
      }
      const { hot, cool, grainTints } = view;
      let solid = 0,
        nuclei = 0,
        rimNuclei = 0,
        legendNuclei = 0,
        counterCells = 0,
        counterSolid = 0,
        deepest = 0,
        wallCells = 0,
        wallSolid = 0,
        coreCells = 0,
        coreSolid = 0;
      for (const [i, { row, col }] of grid.cells.entries()) {
        const index = 4 * (row * grid.cols + col);
        const frozen = t >= time[i];
        if (counters?.[i]) {
          counterCells++;
          if (frozen) counterSolid++;
        }
        if (!bath && state.depth[i] <= 0.10) {
          wallCells++;
          if (frozen) wallSolid++;
        }
        if (!bath && state.depth[i] >= 0.68) {
          coreCells++;
          if (frozen) coreSolid++;
        }
        if (frozen) {
          solid++;
          if (parent[i] < 0) {
            nuclei++;
            const grain = sites[labels[i]];
            if (grain.family === "rim") rimNuclei++;
            if (grain.wall === "legend") legendNuclei++;
          }
          deepest = Math.max(deepest, state.depth[i]);
        }
        const solidMix = smoothstep(0, 0.38, t - time[i]);
        const heat = smoothstep(-5, 60, scaleKelvinPerSecond * (liquidus[i] - t));
        for (let c = 0; c < 3; c++) {
          const liquid = (bath ? 0.2 : 0.32) * (cool[c] + heat * (hot[c] - cool[c]));
          pixels.data[index + c] =
            liquid + solidMix * (grainTints[labels[i]][c] * sheen[i] * (bath ? 0.76 : 1) - liquid);
        }
        pixels.data[index + 3] = 255;
      }
      root.NumeralGeometry.extendFieldToWall(grid.mesh, pixels);
      cells.putImageData(pixels, 0, 0);

      const x = grid.left - grid.cell / 2,
        y = grid.top - grid.cell / 2;
      layer.clearRect(0, 0, layer.canvas.width, layer.canvas.height);
      layer.save();
      layer.translate(-x, -y);
      root.NumeralGeometry.paintConformingRaster(
        layer, cells.canvas, grid.mesh, grid.cols * grid.cell, grid.rows * grid.cell, x, y
      );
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
      layer.save();
      root.NumeralGeometry.trace(layer, mask.contours, env.w, env.h, bath);
      layer.clip("evenodd");
      layer.lineCap = "round";
      layer.strokeStyle = colors.grainBoundary;
      layer.globalAlpha = 0.9;
      layer.lineWidth = Math.max(1.18, grid.cell * 0.61);
      layer.stroke(boundaries);
      layer.strokeStyle = colors.phaseFront;
      layer.globalAlpha = 0.86;
      layer.lineWidth = Math.max(1.05, grid.cell * 0.55);
      layer.stroke(front);
      layer.globalAlpha = 1;
      layer.restore();
      layer.restore();

      view.time = t;
      view.palette = palette;
      view.values = {
        solverBackend: state.backend,
        cells: grid.cells.length,
        cellSpacingPx: grid.cell,
        solid,
        nuclei,
        rimNuclei,
        legendNuclei,
        boundaryEdges,
        coolingFront: coolingExtent(t, state.profile),
        counterChambers: state.counterChambers ?? 0,
        counterCells,
        counterSolid,
        deepestSolid: deepest,
        wallSolidFraction: wallSolid / Math.max(1, wallCells),
        coreSolidFraction: coreSolid / Math.max(1, coreCells),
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
      readout: bath
        ? `EXTERNAL SOLIDIFICATION · ${env.legendObstacle ? "NUMERALS AND LEGEND" : "NUMERALS"} CHILL THE MELT\n${v.solidPercent.toFixed(1)}% SOLID · ${v.nuclei} GRAINS · ${v.counterChambers} ENCLOSED MELT CHAMBERS`
        : `DIRECTIONAL SOLIDIFICATION · PRESCRIBED MOLD-WALL COOLING\n${v.solidPercent.toFixed(1)}% SOLID · ${v.nuclei} GRAINS · ${v.rimNuclei} NUCLEATED NEAR THE WALLS`
    };
  }

  root.DirectionalSolidification = {
    solve,
    arrivalTime,
    draw,
    drawExternal: (env, colors) => draw(env, colors, true)
  };
  if (typeof module === "object" && module.exports) module.exports = root.DirectionalSolidification;
})(globalThis);
