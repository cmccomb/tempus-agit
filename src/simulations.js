(function (root, factory) {
  root.ChronoSimulations = factory(root.ChronoCore, root.ChronoModes, root.ChronoGrayScottKernel);
})(typeof globalThis !== "undefined" ? globalThis : this, function (Core, Catalog, Kernels) {
  "use strict";

  const TAU = Math.PI * 2;
  const wallLineWidth = 0.75;
  const liveStepBudgetMs = 8;
  const COLOR_SCHEMES = Object.freeze(Object.fromEntries(
    Object.entries(Core.PALETTES).map(([name, palette]) => [name, palette.colors])
  ));
  const COLORS = { ...COLOR_SCHEMES.mineral };
  function setColorScheme(name, overrides = {}) {
    const key = Object.prototype.hasOwnProperty.call(COLOR_SCHEMES, name) ? name : "mineral";
    Object.assign(COLORS, COLOR_SCHEMES[key], overrides, { outlineCustomized: Object.hasOwn(overrides, "outline") });
    return key;
  }

  const { MODES, META, GEOMETRY } = Catalog;
  const Forces = globalThis.ChronoForces;
  const NumeralGeometry = globalThis.NumeralGeometry;

  const RENDER_PROFILES = Object.freeze({
    [GEOMETRY.INTERNAL_DOMAIN]: Object.freeze({ transitionAxis: "horizontal", displacement: 22 }),
    [GEOMETRY.EXTERNAL_FIELD]: Object.freeze({ transitionAxis: "vertical", displacement: 32 }),
    [GEOMETRY.PROXY_OBJECT]: Object.freeze({ transitionAxis: "vertical", displacement: 18 })
  });

  function rgba(hex, alpha) {
    const normalized = hex.replace("#", "");
    const value = parseInt(normalized, 16);
    const r = (value >> 16) & 255;
    const g = (value >> 8) & 255;
    const b = value & 255;
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
  }

  function lerp(a, b, t) {
    return a + (b - a) * t;
  }

  function mixRgb(a, b, t) {
    const av = parseInt(a.slice(1), 16);
    const bv = parseInt(b.slice(1), 16);
    const ar = (av >> 16) & 255;
    const ag = (av >> 8) & 255;
    const ab = av & 255;
    const br = (bv >> 16) & 255;
    const bg = (bv >> 8) & 255;
    const bb = bv & 255;
    return [Math.round(lerp(ar, br, t)), Math.round(lerp(ag, bg, t)), Math.round(lerp(ab, bb, t))];
  }

  function mixColor(a, b, t, alpha = 1) {
    return `rgba(${mixRgb(a, b, t).join(", ")}, ${alpha})`;
  }

  function signedFieldColor(value, magnitude, alpha) {
    const endpoint = value < 0 ? COLORS.rampLow : COLORS.rampHigh;
    return mixColor(COLORS.rampNeutral, endpoint, magnitude, alpha);
  }

  function legendNumber(value) {
    if (value === 0) return "0";
    return Math.abs(value) < 0.001 ? value.toExponential(1) : String(Number(value.toPrecision(3)));
  }

  function signedLegend(title, limit, stops, note) {
    const end = legendNumber(limit);
    return { title, stops, ticks: [`≤ −${end}`, "0", `≥ +${end}`], note };
  }

  function seeded(seed, index, salt = "") {
    return Core.random01(Core.hashString(`${seed}:${index}:${salt}`));
  }

  const EDGE_NORMALS = { top: [0, 1], right: [-1, 0], bottom: [0, -1], left: [1, 0] };

  function upstreamEdges({ x, y }) {
    return Object.keys(EDGE_NORMALS).filter(edge => {
      const [nx, ny] = EDGE_NORMALS[edge];
      return x * nx + y * ny > 1e-12;
    });
  }

  function latticeOrientation(seed, salt, columns, rows, width, height) {
    const { angle, vector, selectionSeed } = Core.seededOrientation(seed, salt);
    const x = vector.x * (columns / width), y = vector.y * (rows / height);
    const length = Math.hypot(x, y);
    return { directionSelectionSeed: selectionSeed, propagationVector: vector,
      headingDegrees: angle * 180 / Math.PI, latticeVector: { x: x / length, y: y / length } };
  }

  function line(ctx, x1, y1, x2, y2) {
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
  }

  function prepareScene(env, mode, overrides = {}) {
    return { ...profileFor(mode), ...overrides };
  }

  function fieldLayer(state, name) {
    state.fieldLayers ??= new Map();
    if (!state.fieldLayers.has(name)) {
      const canvas = document.createElement("canvas");
      canvas.width = state.columns;
      canvas.height = state.rows;
      state.fieldLayers.set(name, { canvas, context: canvas.getContext("2d", { willReadFrequently: true }) });
    }
    const layer = state.fieldLayers.get(name);
    layer.context.clearRect(0, 0, state.columns, state.rows);
    return layer;
  }

  function paintFieldLayer(ctx, layer, width, height, mesh = null, smoothInterior = true) {
    if (mesh && NumeralGeometry.paintConformingRaster(
      ctx, layer.canvas, mesh, width, height, 0, 0, smoothInterior
    )) return;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(layer.canvas, 0, 0, width, height);
  }

  function paintThermalLayer(ctx, layer, width, height, mesh) {
    const image = layer.context.getImageData(0, 0, mesh.columns, mesh.rows);
    NumeralGeometry.extendFieldToWall(mesh, image);
    layer.context.putImageData(image, 0, 0);
    paintFieldLayer(ctx, layer, width, height, mesh);
  }

  function clipNumeralGrid(ctx, mask, width, height, exterior = false) {
    return NumeralGeometry?.clip(ctx, mask, width, height, exterior) || false;
  }

  function strokeNumeralBoundary(ctx, mask, width, height, style, lineWidth = wallLineWidth) {
    ctx.save();
    ctx.strokeStyle = style;
    ctx.lineWidth = lineWidth;
    NumeralGeometry.trace(ctx, mask.contours, width, height);
    ctx.stroke();
    ctx.restore();
  }

  function buildMaskGrid(mask, w, h, columns = 96, rows = 54) {
    if (!mask.contours) throw new Error("Canonical numeral contours are required for simulation meshes");
    const mesh = NumeralGeometry.conformingGrid(mask.contours, w, h, columns, rows);
    return { columns, rows, active: mesh.active, mesh };
  }

  function buildExteriorGrid(mask, w, h, columns, rows) {
    if (!mask.contours) throw new Error("Canonical numeral contours are required for simulation meshes");
    const mesh = NumeralGeometry.conformingGrid(mask.contours, w, h, columns, rows, true);
    const solid = Uint8Array.from(mesh.active, value => Number(!value));
    return { columns, rows, active: mesh.active, solid, mesh };
  }

  function connectedGridComponents(active, columns, rows) {
    const visited = new Uint8Array(active.length);
    const components = [];
    for (let start = 0; start < active.length; start += 1) {
      if (!active[start] || visited[start]) continue;
      const component = [];
      const queue = [start];
      visited[start] = 1;
      for (let cursor = 0; cursor < queue.length; cursor += 1) {
        const current = queue[cursor];
        component.push(current);
        const x = current % columns;
        const y = Math.floor(current / columns);
        for (const [nx, ny] of [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]]) {
          if (nx < 0 || nx >= columns || ny < 0 || ny >= rows) continue;
          const neighbor = ny * columns + nx;
          if (!active[neighbor] || visited[neighbor]) continue;
          visited[neighbor] = 1;
          queue.push(neighbor);
        }
      }
      components.push(component);
    }
    return components;
  }

  function intrinsicDistances(componentForCell, componentIndex, startCell, columns, rows) {
    const distance = new Int32Array(componentForCell.length);
    const previous = new Int32Array(componentForCell.length);
    distance.fill(-1);
    previous.fill(-1);
    const queue = [startCell];
    distance[startCell] = 0;
    for (let cursor = 0; cursor < queue.length; cursor += 1) {
      const cell = queue[cursor];
      const x = cell % columns;
      const y = Math.floor(cell / columns);
      for (const [nx, ny] of [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]]) {
        if (nx < 0 || nx >= columns || ny < 0 || ny >= rows) continue;
        const neighbor = ny * columns + nx;
        if (componentForCell[neighbor] !== componentIndex || distance[neighbor] >= 0) continue;
        distance[neighbor] = distance[cell] + 1;
        previous[neighbor] = cell;
        queue.push(neighbor);
      }
    }
    return { distance, previous };
  }

  function intrinsicNeighborhood(componentForCell, componentIndex, anchor, columns, rows, radius) {
    const { distance } = intrinsicDistances(componentForCell, componentIndex, anchor, columns, rows);
    const cells = [];
    for (let cell = 0; cell < distance.length; cell += 1) {
      if (distance[cell] >= 0 && distance[cell] <= radius) cells.push(cell);
    }
    return cells;
  }

  function intrinsicDistalSites(active, columns, rows) {
    const components = connectedGridComponents(active, columns, rows)
      .filter((component) => component.length >= 8)
      .sort((left, right) => Math.min(...left.map((cell) => cell % columns))
        - Math.min(...right.map((cell) => cell % columns)));
    const componentForCell = new Int16Array(active.length);
    componentForCell.fill(-1);
    components.forEach((component, componentIndex) => {
      component.forEach((cell) => { componentForCell[cell] = componentIndex; });
    });

    const sites = components.map((component, componentIndex) => {
      let minimumX = columns;
      let maximumX = 0;
      let minimumY = rows;
      let maximumY = 0;
      let sumX = 0;
      let sumY = 0;
      const boundary = [];
      for (const cell of component) {
        const x = cell % columns;
        const y = Math.floor(cell / columns);
        minimumX = Math.min(minimumX, x);
        maximumX = Math.max(maximumX, x);
        minimumY = Math.min(minimumY, y);
        maximumY = Math.max(maximumY, y);
        sumX += x;
        sumY += y;
        if ([[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]].some(([nx, ny]) => (
          nx < 0 || nx >= columns || ny < 0 || ny >= rows || !active[ny * columns + nx]
        ))) boundary.push(cell);
      }
      const centerX = sumX / component.length;
      const centerY = sumY / component.length;
      const leftOfClockCenter = centerX < columns * 0.5;
      const spanX = Math.max(1, maximumX - minimumX);
      const spanY = Math.max(1, maximumY - minimumY);
      const proximalScore = (cell) => {
        const x = cell % columns;
        const y = Math.floor(cell / columns);
        const inboard = leftOfClockCenter
          ? (x - minimumX) / spanX
          : (maximumX - x) / spanX;
        const equatorial = 1 - Math.min(1, Math.abs(y - centerY) / (spanY * 0.5));
        return inboard * 1.7 + equatorial * 1.2;
      };
      let proximal = boundary[0];
      for (const cell of boundary) {
        const score = proximalScore(cell);
        const best = proximalScore(proximal);
        if (score > best + 1e-9 || (Math.abs(score - best) < 1e-9 && cell > proximal)) proximal = cell;
      }

      const distances = intrinsicDistances(componentForCell, componentIndex, proximal, columns, rows);
      const topExclusion = minimumY + Math.max(2, Math.round(spanY * 0.12));
      const distalCandidates = boundary.filter((cell) => Math.floor(cell / columns) > topExclusion);
      let distal = (distalCandidates.length ? distalCandidates : boundary)[0];
      const distalTieScore = (cell) => {
        const x = cell % columns;
        const y = Math.floor(cell / columns);
        const outward = leftOfClockCenter
          ? (maximumX - x) / spanX
          : (x - minimumX) / spanX;
        const lowerHalfPreference = y >= centerY ? 0.35 : 0;
        const equatorial = 1 - Math.min(1, Math.abs(y - centerY) / (spanY * 0.5));
        return outward * 1.4 + equatorial * 0.35 + lowerHalfPreference;
      };
      for (const cell of (distalCandidates.length ? distalCandidates : boundary)) {
        const distance = distances.distance[cell];
        const bestDistance = distances.distance[distal];
        const score = distalTieScore(cell);
        const bestScore = distalTieScore(distal);
        if (distance > bestDistance
          || (distance === bestDistance && (score > bestScore + 1e-9
            || (Math.abs(score - bestScore) < 1e-9 && cell > distal)))) distal = cell;
      }

      const path = [distal];
      while (path.at(-1) !== proximal && distances.previous[path.at(-1)] >= 0) {
        path.push(distances.previous[path.at(-1)]);
      }
      const pathCell = (fraction) => path[Math.min(path.length - 1, Math.round((path.length - 1) * fraction))];
      return {
        componentIndex,
        cellCount: component.length,
        bounds: { minimumX, maximumX, minimumY, maximumY },
        centerX,
        centerY,
        proximal,
        distal,
        geodesicDistance: distances.distance[distal],
        path,
        probeCells: [pathCell(0), pathCell(0.25), pathCell(0.5), pathCell(0.75), pathCell(1)]
      };
    });
    return { componentForCell, components, sites };
  }

  function domainNeighbor(field, active, columns, rows, x, y, center, fixedBoundary = false) {
    if (x < 0 || x >= columns || y < 0 || y >= rows) return fixedBoundary ? 0 : center;
    const index = y * columns + x;
    return active[index] ? field[index] : (fixedBoundary ? 0 : center);
  }

  function traceIntegralCurve(seed, sampleVector, options = {}) {
    const stepSize = options.stepSize ?? 3;
    const minimumMagnitude = options.minimumMagnitude ?? 1e-6;
    const { contains } = options;
    if (contains && !contains(seed.x, seed.y)) return [];
    const points = [{ x: seed.x, y: seed.y }];
    let x = seed.x;
    let y = seed.y;
    for (let step = 0; step < (options.maximumSteps ?? 300); step += 1) {
      const first = sampleVector(x, y);
      if (!first) break;
      const firstMagnitude = Math.hypot(first.x, first.y);
      if (firstMagnitude < minimumMagnitude) break;
      let accepted = false;
      for (let distance = stepSize; distance >= stepSize / 16; distance *= 0.5) {
        const midpointX = x + first.x / firstMagnitude * distance * 0.5;
        const midpointY = y + first.y / firstMagnitude * distance * 0.5;
        if (contains && !contains(midpointX, midpointY)) continue;
        const second = sampleVector(midpointX, midpointY) || first;
        const secondMagnitude = Math.hypot(second.x, second.y);
        if (secondMagnitude < minimumMagnitude) break;
        const nextX = x + second.x / secondMagnitude * distance;
        const nextY = y + second.y / secondMagnitude * distance;
        if (nextX < 0 || nextX > options.width || nextY < 0 || nextY > options.height) break;
        if (contains && !(contains(nextX, nextY)
          && contains(lerp(x, nextX, 0.25), lerp(y, nextY, 0.25))
          && contains(lerp(x, nextX, 0.5), lerp(y, nextY, 0.5))
          && contains(lerp(x, nextX, 0.75), lerp(y, nextY, 0.75)))) continue;
        x = nextX;
        y = nextY;
        points.push({ x, y });
        accepted = true;
        break;
      }
      if (!accepted) break;
    }
    return points;
  }

  function drawIntegralCurves(ctx, seeds, sampleVector, options = {}) {
    ctx.save();
    ctx.lineWidth = options.lineWidth ?? 0.8;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    for (let curve = 0; curve < seeds.length; curve += 1) {
      const points = options.trace
        ? options.trace(seeds[curve], curve)
        : traceIntegralCurve(seeds[curve], sampleVector, options);
      if (points.length < (options.minimumPoints ?? 3)) continue;
      ctx.strokeStyle = typeof options.strokeStyle === "function"
        ? options.strokeStyle(curve, points) : options.strokeStyle;
      ctx.beginPath();
      ctx.moveTo(points[0].x, points[0].y);
      if (options.contains) {
        // The integrator checked these segments against the wall. A smoothing
        // curve could leave the fluid at a concave numeral corner.
        for (let index = 1; index < points.length; index += 1) {
          ctx.lineTo(points[index].x, points[index].y);
        }
      } else {
        for (let index = 1; index < points.length - 1; index += 1) {
          const midpointX = (points[index].x + points[index + 1].x) * 0.5;
          const midpointY = (points[index].y + points[index + 1].y) * 0.5;
          ctx.quadraticCurveTo(points[index].x, points[index].y, midpointX, midpointY);
        }
        const last = points[points.length - 1];
        ctx.lineTo(last.x, last.y);
      }
      ctx.stroke();
    }
    ctx.restore();
  }

  function thermalTipPairs(grid) {
    const { active, columns, rows } = grid;
    const { componentForCell, components, sites } = intrinsicDistalSites(active, columns, rows);
    const reservoirs = new Uint8Array(active.length);
    const pairs = sites.map((site) => {
      const { componentIndex } = site;
      const cells = components[componentIndex];
      const { minimumX, maximumX, minimumY, maximumY } = site.bounds;
      const span = Math.max(maximumX - minimumX, maximumY - minimumY);
      const screenDistance = (a, b) => (a % columns - b % columns) ** 2
        + (Math.floor(a / columns) - Math.floor(b / columns)) ** 2;
      const distanceFrom = cell => intrinsicDistances(componentForCell, componentIndex, cell, columns, rows);
      const farthest = (start, { distance }) => {
        let best = start;
        for (const cell of cells) {
          // Opposite sides of the same narrow stencil opening can be far
          // along the stroke yet appear to be one heated region.
          if (screenDistance(start, cell) < (0.55 * span) ** 2) continue;
          if (distance[cell] > distance[best]
              || (distance[cell] === distance[best] && screenDistance(start, cell) > screenDistance(start, best))) best = cell;
        }
        return best;
      };
      // Double sweep through material. On a loop use separated rim regions
      // instead of relying on terminal nodes.
      const first = farthest(site.distal, distanceFrom(site.distal));
      const fromFirst = distanceFrom(first);
      const second = farthest(first, fromFirst);
      const path = [second];
      while (path.at(-1) !== first) path.push(fromFirst.previous[path.at(-1)]);
      path.reverse();
      const radius = Math.min(3, Math.floor((path.length - 2) / 2));
      for (const [index, tip] of [first, second].entries()) {
        for (const cell of intrinsicNeighborhood(componentForCell, componentIndex, tip, columns, rows, radius)) {
          reservoirs[cell] = index + 1;
        }
      }
      const offset = Math.min(radius + 3, Math.floor((path.length - 1) / 2));
      return { first, second, distance: path.length - 1, separation: Math.sqrt(screenDistance(first, second)) / span,
        nearFirst: path[offset], nearSecond: path[path.length - 1 - offset] };
    });
    return { reservoirs, pairs };
  }

  let thermalCache = null;

  function thermalState(mask, w, h, seed, progress) {
    const key = `${seed}:${w}:${h}`;
    if (!thermalCache || thermalCache.key !== key || progress < thermalCache.progress) {
      thermalCache?.solver?.dispose();
      const columns = 192;
      const rows = Math.max(72, Math.round(columns * h / w));
      const grid = buildMaskGrid(mask, w, h, columns, rows);
      const temperature = new Float32Array(grid.active.length);
      const { reservoirs, pairs } = thermalTipPairs(grid);
      const { east, south } = NumeralGeometry.sharedFaceFractions(grid.mesh);
      const cellRate = Float32Array.from(grid.mesh.area, (area, cell) => {
        if (!area) return 0;
        const totalArea = east[cell] + (east[cell - 1] ?? 0) + south[cell] + (south[cell - columns] ?? 0);
        // Stabilize cells cut to slivers without allowing flux across a wall.
        return 0.22 / Math.max(area, 0.22 * totalArea);
      });
      for (let index = 0; index < grid.active.length; index += 1) {
        if (grid.active[index]) temperature[index] = 0.08;
      }
      const diffusivityM2S = 1.1e-5;
      const dxM = 0.24 / grid.columns;
      const dtS = 0.22 * dxM * dxM / diffusivityM2S;
      const totalSteps = Math.ceil(60 / dtS);
      thermalCache = {
        key,
        ...grid,
        temperature,
        east, south, cellRate,
        reservoirs,
        pairs,
        diffusivityM2S,
        dtS,
        totalSteps,
        step: 0,
        progress: 0,
        boundaryTemperatures: [0.08, 0.08]
      };
      thermalCache.solver = Kernels?.createHeatSolver?.({ ...thermalCache, tags: reservoirs });
    }

    const targetStep = Math.floor(Core.clamp(progress) * thermalCache.totalSteps);
    if (thermalCache.solver && thermalCache.step < targetStep) {
      thermalCache.solver.advance(thermalCache.step, targetStep - thermalCache.step);
      const drive = Math.sin(2 * TAU * (targetStep / thermalCache.totalSteps));
      thermalCache.boundaryTemperatures = [0.08 + 0.92 * Math.max(0, drive) ** 2, 0.08 + 0.92 * Math.max(0, -drive) ** 2];
      thermalCache.step = targetStep;
    }
    while (thermalCache.step < targetStep) {
      const next = new Float32Array(thermalCache.temperature.length);
      const phase = (thermalCache.step + 1) / thermalCache.totalSteps;
      const drive = Math.sin(2 * TAU * phase);
      // Opposite half-waves, squared for smoothly matched slopes when a
      // reservoir returns to baseline. Each warm pulse repeats at 30 s.
      const boundaryTemperatures = [0.08 + 0.92 * Math.max(0, drive) ** 2, 0.08 + 0.92 * Math.max(0, -drive) ** 2];
      const { temperature, east, south, cellRate, columns, rows } = thermalCache;
      for (let y = 0; y < rows; y += 1) {
        for (let x = 0; x < columns; x += 1) {
          const index = y * columns + x;
          if (!thermalCache.active[index]) continue;
          const reservoir = thermalCache.reservoirs[index];
          if (reservoir) {
            next[index] = boundaryTemperatures[reservoir - 1];
            continue;
          }
          const center = temperature[index];
          const flow = (x > 0 ? east[index - 1] * (temperature[index - 1] - center) : 0)
            + (x + 1 < columns ? east[index] * (temperature[index + 1] - center) : 0)
            + (y > 0 ? south[index - columns] * (temperature[index - columns] - center) : 0)
            + (y + 1 < rows ? south[index] * (temperature[index + columns] - center) : 0);
          next[index] = Core.clamp(center + cellRate[index] * flow);
        }
      }
      thermalCache.temperature = next;
      thermalCache.boundaryTemperatures = boundaryTemperatures;
      thermalCache.step += 1;
    }
    thermalCache.progress = progress;
    return thermalCache;
  }

  function temperatureColor(level, exterior) {
    const split = exterior ? 0.46 : 0.48;
    const middleAlpha = exterior ? 0.24 : 0.58;
    if (level < split) {
      const blend = level / split;
      return mixColor(COLORS.rampLow, COLORS.rampNeutral, blend, lerp(exterior ? 0 : 0.28, middleAlpha, blend));
    }
    const blend = (level - split) / (1 - split);
    return mixColor(COLORS.rampNeutral, COLORS.rampHigh, blend, lerp(middleAlpha, exterior ? 0.86 : 0.96, blend));
  }

  function temperatureLegend(exterior) {
    const split = exterior ? 0.46 : 0.48;
    return {
      title: "Temperature (model)",
      stops: [0, split, 1].map(level => [level, temperatureColor(level, exterior)]),
      ticks: ["≤ 0.08", "≥ 1"]
    };
  }

  function drawThermal(env) {
    const { ctx, w, h, progress, mask, seed } = env;
    prepareScene(env, "thermal");
    const state = thermalState(mask, w, h, seed, progress);
    env.legend = temperatureLegend(false);
    if (env.geometry) Object.assign(env.geometry, {
      domainMesh: state.mesh, steadyEdge: true,
      rim: env.sharedRim ? COLORS.outline : null
    });
    const cellWidth = w / state.columns;
    const cellHeight = h / state.rows;
    let meanTemperature = 0;
    let maximumTemperature = 0;
    let activeCells = 0;
    const thermalLayer = fieldLayer(state, "thermal");
    for (let y = 0; y < state.rows; y += 1) {
      for (let x = 0; x < state.columns; x += 1) {
        const index = y * state.columns + x;
        if (!state.active[index]) continue;
        const temperature = state.temperature[index];
        meanTemperature += temperature;
        maximumTemperature = Math.max(maximumTemperature, temperature);
        activeCells += 1;
        const normalized = Core.clamp((temperature - 0.08) / 0.92);
        thermalLayer.context.fillStyle = temperatureColor(normalized, false);
        thermalLayer.context.fillRect(x, y, 1, 1);
      }
    }
    paintThermalLayer(ctx, thermalLayer, w, h, state.mesh);
    const coordinates = (cell) => ({ x: cell % state.columns, y: Math.floor(cell / state.columns) });
    simulationTelemetry.thermal = {
      siteRule: "geodesic-double-sweep-tip-pairs",
      componentCount: state.pairs.length,
      patchCellCounts: [1, 2].map(id => state.reservoirs.reduce((sum, value) => sum + Number(value === id), 0)),
      boundaryTemperatures: state.boundaryTemperatures,
      solverBackend: state.solver?.backend ?? "javascript",
      periodSeconds: 30,
      sites: state.pairs.map(({ first, second, distance, separation, nearFirst, nearSecond }) => ({
        tips: [coordinates(first), coordinates(second)],
        geodesicDistance: distance,
        separationToSpan: separation,
        tipTemperatures: [state.temperature[first], state.temperature[second]],
        inboardTemperatures: [state.temperature[nearFirst], state.temperature[nearSecond]]
      }))
    };
    return `TRANSIENT HEAT EQUATION · ALTERNATING NUMERAL TIPS\nt ${(state.step * state.dtS).toFixed(1)} s · TIP T ${state.boundaryTemperatures.map(t => t.toFixed(2)).join(" / ")} · ⟨T⟩ ${(meanTemperature / Math.max(1, activeCells)).toFixed(3)} · TMAX ${maximumTemperature.toFixed(2)}`;
  }

  let thermalFieldCache = null;

  function thermalFieldState(mask, obstacleMask, w, h, seed, progress) {
    const columns = 128;
    const rows = Math.max(64, Math.round(columns * h / w));
    const key = `${seed}:${w}:${h}:${columns}:${rows}`;
    if (!thermalFieldCache || thermalFieldCache.key !== key || progress < thermalFieldCache.progress) {
      thermalFieldCache?.solver?.dispose();
      const numeralExterior = buildExteriorGrid(mask, w, h, columns, rows);
      const exterior = mask === obstacleMask ? numeralExterior
        : buildExteriorGrid(obstacleMask, w, h, columns, rows);
      const temperature = new Float32Array(columns * rows);
      const heater = numeralExterior.solid;
      const boundarySource = numeralExterior.mesh.boundary;
      const insulation = Uint8Array.from(exterior.solid, (solid, cell) => Number(solid && !heater[cell]));
      temperature.fill(0.08);
      const diffusivityM2S = 1.8e-5;
      const dxM = 0.32 / columns;
      const totalSteps = 900;
      const dtS = 60 / totalSteps;
      const coefficient = diffusivityM2S * dtS / (dxM * dxM);
      thermalFieldCache = {
        key, columns, rows, temperature, heater, boundarySource, insulation, mesh: exterior.mesh,
        diffusivityM2S, dxM, dtS, coefficient,
        totalSteps, step: 0, progress: 0, sourceTemperature: 0.08
      };
      const active = Uint8Array.from(insulation, value => Number(!value));
      const tags = Uint8Array.from(heater, (solid, cell) => {
        if (solid || boundarySource[cell]) return 1;
        const x = cell % columns, y = Math.floor(cell / columns);
        return x === 0 || x === columns - 1 || y === 0 || y === rows - 1 ? 2 : 0;
      });
      thermalFieldCache.solver = Kernels?.createHeatSolver?.({ ...thermalFieldCache, active, tags });
    }
    const targetStep = Math.floor(Core.clamp(progress) * thermalFieldCache.totalSteps);
    if (thermalFieldCache.solver && thermalFieldCache.step < targetStep) {
      thermalFieldCache.solver.advance(thermalFieldCache.step, targetStep - thermalFieldCache.step);
      thermalFieldCache.sourceTemperature = 0.14 + 0.86 * Math.sin(TAU * targetStep / thermalFieldCache.totalSteps) ** 2;
      thermalFieldCache.step = targetStep;
    }
    while (thermalFieldCache.step < targetStep) {
      const { temperature, insulation } = thermalFieldCache;
      const next = new Float32Array(temperature.length);
      const phase = (thermalFieldCache.step + 1) / thermalFieldCache.totalSteps;
      const sourceTemperature = 0.14 + 0.86 * Math.pow(Math.sin(TAU * phase), 2);
      for (let y = 0; y < thermalFieldCache.rows; y += 1) {
        for (let x = 0; x < thermalFieldCache.columns; x += 1) {
          const index = y * thermalFieldCache.columns + x;
          if (thermalFieldCache.heater[index] || thermalFieldCache.boundarySource[index]) {
            next[index] = sourceTemperature;
            continue;
          }
          if (thermalFieldCache.insulation[index] || x === 0 || y === 0
            || x === thermalFieldCache.columns - 1 || y === thermalFieldCache.rows - 1) {
            next[index] = 0.08;
            continue;
          }
          const center = temperature[index];
          const north = index - columns, south = index + columns;
          const laplacian = (insulation[index - 1] ? center : temperature[index - 1])
            + (insulation[index + 1] ? center : temperature[index + 1])
            + (insulation[north] ? center : temperature[north])
            + (insulation[south] ? center : temperature[south]) - 4 * center;
          next[index] = Core.clamp(center + thermalFieldCache.coefficient * laplacian);
        }
      }
      thermalFieldCache.temperature = next;
      thermalFieldCache.sourceTemperature = sourceTemperature;
      thermalFieldCache.step += 1;
    }
    thermalFieldCache.progress = progress;
    return thermalFieldCache;
  }

  function drawThermalField(env) {
    const { ctx, w, h, progress, mask, seed } = env;
    prepareScene(env, "thermalfield");
    const state = thermalFieldState(mask, env.obstacleMask, w, h, seed, progress);
    env.legend = temperatureLegend(true);
    if (env.geometry) Object.assign(env.geometry, {
      domainMesh: state.mesh, edgeWidth: wallLineWidth,
      rim: env.sharedRim ? COLORS.outline : null
    });
    const cellWidth = w / state.columns;
    const cellHeight = h / state.rows;
    let maximumTemperature = 0;
    let meanTemperature = 0;
    const thermalFieldLayer = fieldLayer(state, "thermalfield");
    for (let y = 0; y < state.rows; y += 1) {
      for (let x = 0; x < state.columns; x += 1) {
        const index = y * state.columns + x;
        if (!state.mesh.active[index]) continue;
        const temperature = state.temperature[index];
        maximumTemperature = Math.max(maximumTemperature, temperature);
        meanTemperature += temperature;
        if (state.heater[index]) {
          thermalFieldLayer.context.fillStyle = COLORS.ink;
          thermalFieldLayer.context.fillRect(x, y, 1, 1);
          continue;
        }
        const normalized = Core.clamp((temperature - 0.08) / 0.92);
        if (normalized < 0.008) continue;
        thermalFieldLayer.context.fillStyle = temperatureColor(normalized, true);
        thermalFieldLayer.context.fillRect(x, y, 1, 1);
      }
    }
    paintThermalLayer(ctx, thermalFieldLayer, w, h, state.mesh);
    if (!env.sharedRim) strokeNumeralBoundary(ctx, mask, w, h, rgba(COLORS.outline, 0.56));
    simulationTelemetry.thermalfield = { solverBackend: state.solver?.backend ?? "javascript" };
    return `EXPLICIT HEAT EQUATION · NUMERAL-SHAPED DIRICHLET HEATERS\nα ${state.diffusivityM2S.toExponential(1)} m²/s · t ${(progress * 60).toFixed(1)} s · THEATER ${state.sourceTemperature.toFixed(2)} · ⟨T⟩ ${(meanTemperature / state.temperature.length).toFixed(3)} · TMAX ${maximumTemperature.toFixed(2)}`;
  }

  let waveCache = null;

  function waveState(mask, w, h, seed, progress, interpolate) {
    const key = `${seed}:${w}:${h}`;
    if (!waveCache || waveCache.key !== key || progress < waveCache.progress) {
      waveCache?.solver?.dispose();
      const columns = mask.voxels ? 360 : 320;
      const rows = Math.max(Math.round(columns * 120 / 320), Math.round(columns * h / w));
      const grid = buildMaskGrid(mask, w, h, columns, rows);
      // The timestep and forcing schedule are unchanged. The finer spacing
      // scales the discrete Laplacian coefficient and source radius.
      const refinement = columns / 320;
      const current = new Float32Array(grid.active.length);
      const previous = new Float32Array(grid.active.length);
      const source = new Float32Array(grid.active.length);
      const intrinsicSites = intrinsicDistalSites(grid.active, grid.columns, grid.rows);
      for (const site of intrinsicSites.sites) {
        const sourceCells = intrinsicNeighborhood(
          intrinsicSites.componentForCell,
          site.componentIndex,
          site.distal,
          grid.columns,
          grid.rows,
          Math.round(4 * refinement)
        );
        const distances = intrinsicDistances(
          intrinsicSites.componentForCell,
          site.componentIndex,
          site.distal,
          grid.columns,
          grid.rows
        ).distance;
        for (const cell of sourceCells) source[cell] = 1 - 0.12 / refinement * distances[cell];
      }
      waveCache = {
        key, ...grid, current, previous, source, intrinsicSites, waveCoefficient: 0.115 * refinement ** 2, totalSteps: 600, step: 0, progress: 0,
        interpolated: new Float32Array(current.length)
      };
      waveCache.solver = Kernels?.createWaveSolver?.({
        ...waveCache, coefficient: waveCache.waveCoefficient, damping: 0.0012, fixedZero: true
      });
    }

    const sample = Core.presentationSample(progress, waveCache.totalSteps, interpolate);
    while (waveCache.step < sample.upper) {
      const nextStep = waveCache.step + 1;
      const firstTime = (nextStep - 55) / 13;
      const secondTime = (nextStep - 355) / 16;
      const forcing = 0.21 * (
        (1 - 2 * firstTime * firstTime) * Math.exp(-firstTime * firstTime)
        + 0.82 * (1 - 2 * secondTime * secondTime) * Math.exp(-secondTime * secondTime)
      );
      if (waveCache.solver) {
        waveCache.solver.advance(forcing);
        waveCache.step++;
        continue;
      }
      const next = new Float32Array(waveCache.current.length);
      for (let y = 0; y < waveCache.rows; y += 1) {
        for (let x = 0; x < waveCache.columns; x += 1) {
          const index = y * waveCache.columns + x;
          if (!waveCache.active[index]) continue;
          const center = waveCache.current[index];
          const laplacian = domainNeighbor(waveCache.current, waveCache.active, waveCache.columns, waveCache.rows, x - 1, y, center, true)
            + domainNeighbor(waveCache.current, waveCache.active, waveCache.columns, waveCache.rows, x + 1, y, center, true)
            + domainNeighbor(waveCache.current, waveCache.active, waveCache.columns, waveCache.rows, x, y - 1, center, true)
            + domainNeighbor(waveCache.current, waveCache.active, waveCache.columns, waveCache.rows, x, y + 1, center, true)
            - 4 * center;
          const velocity = center - waveCache.previous[index];
          next[index] = (2 * center - waveCache.previous[index] + waveCache.waveCoefficient * laplacian)
            - velocity * 0.0012 + waveCache.source[index] * forcing;
        }
      }
      waveCache.previous = waveCache.current;
      waveCache.current = next;
      waveCache.step += 1;
    }
    waveCache.solver?.snapshot(waveCache);
    waveCache.display = waveCache.current;
    if (sample.fraction > 0) {
      const { previous, current, interpolated } = waveCache;
      for (let cell = 0; cell < current.length; cell++) {
        interpolated[cell] = lerp(previous[cell], current[cell], sample.fraction);
      }
      waveCache.display = interpolated;
    }
    waveCache.progress = progress;
    return waveCache;
  }

  function drawWave(env) {
    const { ctx, w, h, progress, mask, seed } = env;
    prepareScene(env, "wave");
    const state = waveState(mask, w, h, seed, progress, env.interpolate);
    if (env.geometry) Object.assign(env.geometry, {
      domainMesh: state.mesh,
      rim: env.sharedRim ? COLORS.outline : null
    });
    const cellWidth = w / state.columns;
    const cellHeight = h / state.rows;
    let energy = 0;
    let maximumDisplacement = 0;
    for (let index = 0; index < state.display.length; index += 1) {
      if (!state.active[index]) continue;
      energy += state.display[index] * state.display[index];
      maximumDisplacement = Math.max(maximumDisplacement, Math.abs(state.display[index]));
    }
    const scale = Math.max(0.018, maximumDisplacement * 0.72);
    env.legend = signedLegend("Wave displacement (model)", scale,
      [[0, rgba(COLORS.rampLow, 0.73)], [0.5, rgba(COLORS.rampNeutral, 0.06)], [1, rgba(COLORS.rampHigh, 0.73)]],
      "Distal launch · steep fronts brighten");
    const waveLayer = fieldLayer(state, "wave");
    for (let y = 0; y < state.rows; y += 1) {
      for (let x = 0; x < state.columns; x += 1) {
        const index = y * state.columns + x;
        if (!state.active[index]) continue;
        const displacement = state.display[index];
        const east = domainNeighbor(state.display, state.active, state.columns, state.rows, x + 1, y, displacement, true);
        const south = domainNeighbor(state.display, state.active, state.columns, state.rows, x, y + 1, displacement, true);
        const gradient = Math.hypot(east - displacement, south - displacement);
        const normalized = Core.clamp(Math.abs(displacement) / scale);
        const front = Core.clamp(gradient / scale);
        waveLayer.context.fillStyle = signedFieldColor(displacement, normalized, 0.06 + normalized * 0.67 + front * 0.18);
        waveLayer.context.fillRect(x, y, 1, 1);
      }
    }
    paintFieldLayer(ctx, waveLayer, w, h, state.mesh);
    const siteTelemetry = state.intrinsicSites.sites.map((site) => {
      let componentEnergy = 0;
      let activeCellCount = 0;
      let sourceCellCount = 0;
      for (const cell of state.intrinsicSites.components[site.componentIndex]) {
        componentEnergy += state.display[cell] * state.display[cell];
        activeCellCount += 1;
        if (state.source[cell] > 0) sourceCellCount += 1;
      }
      return {
        componentIndex: site.componentIndex,
        cellCount: site.cellCount,
        proximal: { x: site.proximal % state.columns, y: Math.floor(site.proximal / state.columns) },
        distal: { x: site.distal % state.columns, y: Math.floor(site.distal / state.columns) },
        bounds: site.bounds,
        geodesicDistance: site.geodesicDistance,
        distanceToHeightRatio: site.geodesicDistance / Math.max(1, site.bounds.maximumY - site.bounds.minimumY),
        distalOnTopRow: Math.floor(site.distal / state.columns) <= site.bounds.minimumY + 1,
        sourceCellCount,
        meanEnergy: componentEnergy / Math.max(1, activeCellCount)
      };
    });
    simulationTelemetry.wave = {
      solverBackend: state.solver?.backend ?? "javascript",
      sourceKind: "distal-point-interior-ricker",
      sourceDomain: "numeral-interior-only",
      exteriorActiveCellCount: 0,
      exteriorEnergy: 0,
      siteRule: "farthest-material-path-from-inboard-mid-stroke",
      componentCount: siteTelemetry.length,
      sourceCellCount: state.source.reduce((sum, value) => sum + (value > 0 ? 1 : 0), 0),
      sourcePulseSteps: [55, 355],
      sites: siteTelemetry,
      energy,
      maximumDisplacement
    };
    return `HIGH-RESOLUTION 2D WAVE EQUATION · DISTAL-POINT RICKER PULSES\nCONFORMING MESH ${state.active.reduce((sum, value) => sum + value, 0)} CONTROL VOLUMES · t ${(progress * 60).toFixed(1)} s · |u|max ${maximumDisplacement.toExponential(2)} · NORM ${energy.toExponential(2)}`;
  }

  let waveScatteringCache = null;

  function createExternalWaveState(mask, w, h, key, legend) {
    const columns = 224;
    const rows = Math.max(112, Math.round(columns * h / w));
    const { solid, mesh } = buildExteriorGrid(mask, w, h, columns, rows);
    const { east, south } = NumeralGeometry.sharedFaceFractions(mesh);

    const solidComponentForCell = new Int16Array(solid.length);
    solidComponentForCell.fill(-1);
    const solidComponents = [];
    for (let start = 0; start < solid.length; start += 1) {
      if (!solid[start] || solidComponentForCell[start] >= 0) continue;
      const component = solidComponents.length;
      const queue = [start];
      solidComponentForCell[start] = component;
      let count = 0;
      let minimumX = columns;
      let maximumX = 0;
      let minimumY = rows;
      let maximumY = 0;
      for (let cursor = 0; cursor < queue.length; cursor += 1) {
        const cell = queue[cursor];
        count += 1;
        const x = cell % columns;
        const y = Math.floor(cell / columns);
        minimumX = Math.min(minimumX, x);
        maximumX = Math.max(maximumX, x);
        minimumY = Math.min(minimumY, y);
        maximumY = Math.max(maximumY, y);
        for (const [nx, ny] of [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]]) {
          if (nx < 0 || nx >= columns || ny < 0 || ny >= rows) continue;
          const neighbor = ny * columns + nx;
          if (!solid[neighbor] || solidComponentForCell[neighbor] >= 0) continue;
          solidComponentForCell[neighbor] = component;
          queue.push(neighbor);
        }
      }
      const passive = legend?.contains((minimumX + maximumX + 1) * w / (2 * columns),
        (minimumY + maximumY + 1) * h / (2 * rows));
      solidComponents.push({ count, minimumX, maximumX, minimumY, maximumY, passive });
    }

    const outside = new Uint8Array(solid.length);
    const outsideQueue = [];
    const addOutside = (x, y) => {
      const cell = y * columns + x;
      if (solid[cell] || outside[cell]) return;
      outside[cell] = 1;
      outsideQueue.push(cell);
    };
    for (let x = 0; x < columns; x += 1) {
      addOutside(x, 0);
      addOutside(x, rows - 1);
    }
    for (let y = 1; y < rows - 1; y += 1) {
      addOutside(0, y);
      addOutside(columns - 1, y);
    }
    for (let cursor = 0; cursor < outsideQueue.length; cursor += 1) {
      const cell = outsideQueue[cursor];
      const x = cell % columns;
      const y = Math.floor(cell / columns);
      for (const [nx, ny] of [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]]) {
        if (nx < 0 || nx >= columns || ny < 0 || ny >= rows) continue;
        addOutside(nx, ny);
      }
    }

    const boundaryFaces = new Uint8Array(solid.length);
    const boundarySourceCells = [];
    const drivenComponentSourceCounts = new Array(solidComponents.length).fill(0);
    let boundaryEdgeCount = 0;
    for (let y = 1; y < rows - 1; y += 1) {
      for (let x = 1; x < columns - 1; x += 1) {
        const cell = y * columns + x;
        if (solid[cell]) continue;
        const adjacentComponents = new Set();
        for (const neighbor of [cell - 1, cell + 1, cell - columns, cell + columns]) {
          if (!solid[neighbor]) continue;
          boundaryFaces[cell] += 1;
          boundaryEdgeCount += 1;
          const component = solidComponentForCell[neighbor];
          if (!solidComponents[component].passive) adjacentComponents.add(component);
        }
        if (mesh?.boundary[cell] && !boundaryFaces[cell]) {
          boundaryFaces[cell] = 1;
          boundaryEdgeCount += 1;
        }
        if (!boundaryFaces[cell]) continue;
        if (!adjacentComponents.size && boundaryFaces[cell] && legend
          && (x + 1.5) * w / columns >= legend.left && (x - 0.5) * w / columns <= legend.right
          && (y + 1.5) * h / rows >= legend.top && (y - 0.5) * h / rows <= legend.bottom) {
          boundaryFaces[cell] = 0;
          continue;
        }
        boundarySourceCells.push(cell);
        if (!adjacentComponents.size && mesh?.boundary[cell]) {
          const slot = mask.slotAt((x + 0.5) / columns * w);
          if (slot != null && slot < solidComponents.length) adjacentComponents.add(slot);
        }
        for (const component of adjacentComponents) drivenComponentSourceCounts[component] += 1;
      }
    }

    const distanceFromBoundary = new Int16Array(solid.length);
    distanceFromBoundary.fill(-1);
    const distanceQueue = [...boundarySourceCells];
    for (const cell of distanceQueue) distanceFromBoundary[cell] = 0;
    for (let cursor = 0; cursor < distanceQueue.length; cursor += 1) {
      const cell = distanceQueue[cursor];
      const x = cell % columns;
      const y = Math.floor(cell / columns);
      for (const [nx, ny] of [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]]) {
        if (nx < 0 || nx >= columns || ny < 0 || ny >= rows) continue;
        const neighbor = ny * columns + nx;
        if (solid[neighbor] || distanceFromBoundary[neighbor] >= 0) continue;
        distanceFromBoundary[neighbor] = distanceFromBoundary[cell] + 1;
        distanceQueue.push(neighbor);
      }
    }

    const nearProbeCells = [];
    const farProbeCells = [];
    const openingProbeCells = [];
    const openingProbeMask = new Uint8Array(solid.length);
    for (let cell = 0; cell < solid.length; cell += 1) {
      if (solid[cell]) continue;
      if (outside[cell] && distanceFromBoundary[cell] <= 2) nearProbeCells.push(cell);
      if (outside[cell] && distanceFromBoundary[cell] >= 18 && distanceFromBoundary[cell] <= 22) farProbeCells.push(cell);
    }
    for (const component of solidComponents) {
      if (component.passive) continue;
      const insetX = Math.max(2, Math.floor((component.maximumX - component.minimumX) * 0.18));
      const insetY = Math.max(2, Math.floor((component.maximumY - component.minimumY) * 0.12));
      for (let y = component.minimumY + insetY; y <= component.maximumY - insetY; y += 1) {
        for (let x = component.minimumX + insetX; x <= component.maximumX - insetX; x += 1) {
          const cell = y * columns + x;
          if (solid[cell] || openingProbeMask[cell]) continue;
          openingProbeMask[cell] = 1;
          openingProbeCells.push(cell);
        }
      }
    }
    let openingBoundarySourceCellCount = 0;
    for (const cell of boundarySourceCells) {
      if (openingProbeMask[cell]) openingBoundarySourceCellCount += 1;
    }

    return {
      key,
      columns,
      rows,
      solid,
      mesh,
      east,
      south,
      outside,
      boundaryFaces,
      boundarySourceCells,
      openingBoundarySourceCellCount,
      drivenComponentSourceCounts: drivenComponentSourceCounts.filter((_, i) => !solidComponents[i].passive),
      solidComponentCount: solidComponents.filter(component => !component.passive).length,
      boundaryEdgeCount,
      nearProbeCells,
      farProbeCells,
      openingProbeCells,
      openingProbeMask,
      current: new Float32Array(solid.length),
      previous: new Float32Array(solid.length),
      next: new Float32Array(solid.length),
      totalSteps: 900,
      step: 0,
      progress: 0
    };
  }

  function maximumOnCells(field, cells) {
    let maximum = 0;
    for (const cell of cells) maximum = Math.max(maximum, Math.abs(field[cell]));
    return maximum;
  }

  function configureIncidentWave(state, seed, w, h) {
    const { columns, rows } = state;
    const orientation = latticeOrientation(seed, "external-wave-direction", columns, rows, w, h);
    const { x: dx, y: dy } = orientation.latticeVector;
    const firstX = dx < 0 ? columns - 1 : 0, firstY = dy < 0 ? rows - 1 : 0;
    const along = (x, y) => (x - firstX) * dx + (y - firstY) * dy;
    const propagationSpan = Math.abs(dx) * (columns - 1) + Math.abs(dy) * (rows - 1);
    const entryProbeDistanceCells = 16;
    const exitProbeDistanceCells = propagationSpan - 16;
    const sourceEdges = upstreamEdges(orientation.latticeVector);
    const sourceBoundaryCellCounts = { top: 0, right: 0, bottom: 0, left: 0 };
    const sourceCells = new Map();
    const waveSpeed = Math.sqrt(0.17);
    for (const edge of sourceEdges) {
      const span = EDGE_NORMALS[edge][1] ? columns : rows;
      for (let offset = 0; offset < span; offset++) {
        const cell = edgeCell(edge, offset, 0, columns, rows);
        if (state.solid[cell] || sourceCells.has(cell)) continue;
        sourceCells.set(cell, along(cell % columns, Math.floor(cell / columns)) / waveSpeed);
        sourceBoundaryCellCounts[edge]++;
      }
    }
    const entryProbeCells = [];
    const exitProbeCells = [];
    for (let y = 1; y < rows - 1; y += 1) {
      for (let x = 1; x < columns - 1; x += 1) {
        const cell = y * columns + x;
        if (state.solid[cell] || !state.outside[cell]) continue;
        const distance = along(x, y);
        if (Math.abs(distance - entryProbeDistanceCells) < 0.75) entryProbeCells.push(cell);
        if (Math.abs(distance - exitProbeDistanceCells) < 0.75) exitProbeCells.push(cell);
      }
    }

    return {
      ...orientation, propagationSpan, sourceEdges, sourceBoundaryCellCounts, sourceCells,
      entryProbeCells, exitProbeCells, entryProbeDistanceCells, exitProbeDistanceCells,
      totalSteps: Math.max(state.totalSteps, Math.ceil(propagationSpan / waveSpeed) + 150)
    };
  }

  function externalWaveSolver(state, driven) {
    const active = Uint8Array.from(state.solid, value => Number(!value));
    const source = driven ? Float64Array.from(state.boundaryFaces, value => Math.sqrt(value)) : undefined;
    const damping = Float64Array.from(active, (_, index) => {
      const x = index % state.columns, y = Math.floor(index / state.columns);
      const edge = Math.min(x, y, state.columns - 1 - x, state.rows - 1 - y);
      return 0.0018 + Core.clamp((10 - edge) / 10) ** 2 * 0.035;
    });
    return Kernels?.createWaveSolver?.({ ...state, active, source, damping, coefficient: 0.17, interior: true });
  }

  function stepExternalWave(state, sourceAtCell) {
    const next = state.next;
    const nextStep = state.step + 1;
    for (let y = 1; y < state.rows - 1; y += 1) {
      for (let x = 1; x < state.columns - 1; x += 1) {
        const index = y * state.columns + x;
        if (state.solid[index]) continue;
        const center = state.current[index];
        const north = index - state.columns;
        const flux = (neighbor, aperture) => state.solid[neighbor] ? 0 : aperture * (state.current[neighbor] - center);
        const laplacian = flux(index - 1, state.east[index - 1]) + flux(index + 1, state.east[index])
          + flux(north, state.south[north]) + flux(index + state.columns, state.south[index]);
        const edge = Math.min(x, y, state.columns - 1 - x, state.rows - 1 - y);
        const damping = 0.0018 + Math.pow(Core.clamp((10 - edge) / 10), 2) * 0.035;
        const velocity = center - state.previous[index];
        next[index] = 2 * center - state.previous[index] + 0.17 * laplacian
          - velocity * damping + (sourceAtCell?.(state, index, x, y, nextStep) ?? 0);
      }
    }
    state.next = state.previous;
    state.previous = state.current;
    state.current = next;
    state.step = nextStep;
  }

  function externalWaveFieldMetrics(state) {
    let maximum = 0;
    let energy = 0;
    let outsideEnergy = 0;
    let openingEnergy = 0;
    for (let index = 0; index < state.current.length; index += 1) {
      if (state.solid[index]) continue;
      const squared = state.current[index] * state.current[index];
      maximum = Math.max(maximum, Math.abs(state.current[index]));
      energy += squared;
      if (state.outside[index]) outsideEnergy += squared;
      if (state.openingProbeMask[index]) openingEnergy += squared;
    }
    return { maximum, energy, outsideEnergy, openingEnergy };
  }

  function drawExternalWaveField(env, state, source, outlineAlpha = 0.34) {
    const { ctx, w, h, mask } = env;
    const cellWidth = w / state.columns;
    const cellHeight = h / state.rows;
    const metrics = externalWaveFieldMetrics(state);
    const scale = Math.max(0.006, metrics.maximum * 0.7);
    env.legend = signedLegend("Acoustic pressure (model)", scale,
      [[0, rgba(COLORS.rampLow, 0.54)], [0.5, rgba(COLORS.rampNeutral, 0.04)], [1, rgba(COLORS.rampHigh, 0.54)]], source);
    const waveFieldLayer = fieldLayer(state, "external-wave");
    for (let y = 0; y < state.rows; y += 1) {
      for (let x = 0; x < state.columns; x += 1) {
        const index = y * state.columns + x;
        if (state.solid[index]) continue;
        const normalized = Core.clamp(Math.abs(state.current[index]) / scale);
        if (normalized < 0.012) continue;
        waveFieldLayer.context.fillStyle = signedFieldColor(state.current[index], normalized, 0.04 + normalized * 0.50);
        waveFieldLayer.context.fillRect(x, y, 1, 1);
      }
    }
    paintFieldLayer(ctx, waveFieldLayer, w, h, state.mesh);
    if (!env.geometry?.rim) {
      strokeNumeralBoundary(ctx, mask, w, h, rgba(COLORS.outline, outlineAlpha));
    }
    return metrics;
  }

  function legendWaveProbe(state, legend, w, h) {
    if (!legend) return { cells: [], solidCount: 0 };
    const { columns, rows, solid, propagationVector } = state;
    const dx = w / columns, dy = h / rows;
    const horizontal = Math.abs(propagationVector.x) > Math.abs(propagationVector.y);
    const plane = horizontal
      ? propagationVector.x > 0 ? legend.left : legend.right
      : propagationVector.y > 0 ? legend.top : legend.bottom;
    const direction = Math.sign(horizontal ? propagationVector.x : propagationVector.y);
    const spacing = horizontal ? dx : dy;
    const cells = [];
    let solidCount = 0;
    for (let i = 0; i < solid.length; i++) {
      const x = (i % columns + 0.5) * dx, y = (Math.floor(i / columns) + 0.5) * dy;
      if (solid[i] && legend.contains(x, y)) solidCount++;
      const along = horizontal ? y : x;
      const minimum = (horizontal ? legend.top : legend.left) + legend.radius;
      const maximum = (horizontal ? legend.bottom : legend.right) - legend.radius;
      const distance = direction * (plane - (horizontal ? x : y));
      if (!solid[i] && along >= minimum && along <= maximum
        && distance >= spacing && distance <= 5 * spacing) cells.push(i);
    }
    return { cells, solidCount };
  }

  function waveScatteringState(mask, w, h, seed, progress, legend, legendLayout) {
    const key = `${seed}:${w}:${h}`;
    if (!waveScatteringCache || waveScatteringCache.key !== key || waveScatteringCache.mask !== mask
      || progress < waveScatteringCache.progress) {
      waveScatteringCache?.solver?.dispose();
      waveScatteringCache = {
        ...createExternalWaveState(mask, w, h, key, legend),
        mask,
        entryProbeFirstStep: null,
        exitProbeFirstStep: null
      };
      Object.assign(waveScatteringCache, configureIncidentWave(waveScatteringCache, seed, w, h));
      waveScatteringCache.legendProbe = legendWaveProbe(waveScatteringCache, legendLayout, w, h);
      waveScatteringCache.solver = externalWaveSolver(waveScatteringCache, false);
    }
    const targetStep = Math.floor(Core.clamp(progress) * waveScatteringCache.totalSteps);
    while (waveScatteringCache.step < targetStep) {
      if (waveScatteringCache.solver) {
        waveScatteringCache.solver.advance(0);
        waveScatteringCache.step++;
      } else stepExternalWave(waveScatteringCache);
      const current = waveScatteringCache.solver?.current() ?? waveScatteringCache.current;
      // Phase the pressure along both upstream edges to launch one oblique
      // front across their shared corner.
      for (const [cell, delay] of waveScatteringCache.sourceCells) {
        const time = waveScatteringCache.step - delay;
        const first = (time - 24) / 9;
        const second = (time - 450) / 22;
        current[cell] = 0.16 * ((1 - 2 * first * first) * Math.exp(-first * first)
          + 0.8 * (1 - 2 * second * second) * Math.exp(-second * second));
      }
      if (waveScatteringCache.entryProbeFirstStep == null
        && maximumOnCells(current, waveScatteringCache.entryProbeCells) > 0.0005) {
        waveScatteringCache.entryProbeFirstStep = waveScatteringCache.step;
      }
      if (waveScatteringCache.exitProbeFirstStep == null
        && maximumOnCells(current, waveScatteringCache.exitProbeCells) > 0.0005) {
        waveScatteringCache.exitProbeFirstStep = waveScatteringCache.step;
      }
    }
    waveScatteringCache.solver?.snapshot(waveScatteringCache);
    waveScatteringCache.progress = progress;
    return waveScatteringCache;
  }

  function drawWaveScattering(env) {
    const { ctx, w, h, progress, mask, seed } = env;
    prepareScene(env, "wavescattering");
    const state = waveScatteringState(env.obstacleMask, w, h, seed, progress, env.legendObstacle, env.legendLayout);
    if (env.geometry) Object.assign(env.geometry, {
      domainMesh: state.mesh, edgeWidth: wallLineWidth,
      rim: env.sharedRim ? COLORS.outline : null
    });
    const heading = state.headingDegrees.toFixed(0);
    const metrics = drawExternalWaveField(
      env,
      state,
      env.legendObstacle ? `Incident ${heading}° · legend reflects` : `Incident heading ${heading}°`,
      0.49
    );
    const secondsPerStep = 60 / state.totalSteps;
    simulationTelemetry.wavescattering = {
      solverBackend: state.solver?.backend ?? "javascript",
      sourceKind: "edge-incident-ricker",
      sourceLocalization: "upstream-viewport-edges",
      directionPolicy: "seeded-azimuth-per-minute",
      directionSelectionSeed: state.directionSelectionSeed,
      headingDegrees: state.headingDegrees,
      sourceEdges: state.sourceEdges,
      propagationVector: state.propagationVector,
      propagationSpanCells: state.propagationSpan,
      sourceDepthCells: 1,
      sourceCellCount: state.sourceCells.size,
      sourceBoundaryCellCounts: state.sourceBoundaryCellCounts,
      topBoundarySourceCellCount: state.sourceBoundaryCellCounts.top,
      drivenDigitBoundaryCellCount: 0,
      entryProbeDistanceCells: state.entryProbeDistanceCells,
      exitProbeDistanceCells: state.exitProbeDistanceCells,
      entryProbeCellCount: state.entryProbeCells.length,
      exitProbeCellCount: state.exitProbeCells.length,
      entryProbeFirstArrivalSeconds: state.entryProbeFirstStep == null ? null : state.entryProbeFirstStep * secondsPerStep,
      exitProbeFirstArrivalSeconds: state.exitProbeFirstStep == null ? null : state.exitProbeFirstStep * secondsPerStep,
      sourcePulseSteps: [24, 450],
      solidCellCount: state.solid.reduce((sum, value) => sum + value, 0),
      legendSolidCellCount: state.legendProbe.solidCount,
      legendUpstreamEnergy: state.legendProbe.cells.reduce((sum, i) => sum + state.current[i] ** 2, 0),
      boundaryEdgeCount: state.boundaryEdgeCount,
      filledFontOverlay: false,
      maximumPressure: metrics.maximum,
      energy: metrics.energy
    };
    return `FDTD ACOUSTIC WAVE SCATTERING · RICKER FRONTS AT ${heading}° · PASSIVE RIGID NUMERALS\nCONFORMING EXTERIOR MESH ${state.mesh.active.reduce((sum, value) => sum + value, 0)} CONTROL VOLUMES · t ${(progress * 60).toFixed(1)} s · |p|max ${metrics.maximum.toExponential(2)}`;
  }

  let drivenWaveCache = null;

  function drivenWaveState(mask, w, h, seed, progress, legend) {
    const key = `${seed}:${w}:${h}`;
    if (!drivenWaveCache || drivenWaveCache.key !== key || drivenWaveCache.mask !== mask
      || progress < drivenWaveCache.progress) {
      drivenWaveCache?.solver?.dispose();
      drivenWaveCache = {
        ...createExternalWaveState(mask, w, h, key, legend),
        mask,
        periodSteps: 36,
        nearProbeFirstStep: null,
        farProbeFirstStep: null
      };
      drivenWaveCache.solver = externalWaveSolver(drivenWaveCache, true);
    }
    const targetStep = Math.floor(Core.clamp(progress) * drivenWaveCache.totalSteps);
    while (drivenWaveCache.step < targetStep) {
      const rampPosition = Core.clamp((drivenWaveCache.step + 1) / 54);
      const amplitude = 0.018 * rampPosition ** 2 * (3 - 2 * rampPosition)
        * Math.sin(TAU * drivenWaveCache.step / drivenWaveCache.periodSteps);
      if (drivenWaveCache.solver) {
        drivenWaveCache.solver.advance(amplitude);
        drivenWaveCache.step++;
      } else {
        stepExternalWave(drivenWaveCache, (state, index) => Math.sqrt(state.boundaryFaces[index]) * amplitude);
      }
      const current = drivenWaveCache.solver?.current() ?? drivenWaveCache.current;
      if (drivenWaveCache.nearProbeFirstStep == null
        && maximumOnCells(current, drivenWaveCache.nearProbeCells) > 0.0002) {
        drivenWaveCache.nearProbeFirstStep = drivenWaveCache.step;
      }
      if (drivenWaveCache.farProbeFirstStep == null
        && maximumOnCells(current, drivenWaveCache.farProbeCells) > 0.0002) {
        drivenWaveCache.farProbeFirstStep = drivenWaveCache.step;
      }
    }
    drivenWaveCache.solver?.snapshot(drivenWaveCache);
    drivenWaveCache.progress = progress;
    return drivenWaveCache;
  }

  function drawDrivenWave(env) {
    const { ctx, w, h, progress, mask, seed } = env;
    prepareScene(env, "drivenwave");
    const state = drivenWaveState(env.obstacleMask, w, h, seed, progress, env.legendObstacle);
    if (env.geometry) Object.assign(env.geometry, {
      domainMesh: state.mesh, edgeWidth: wallLineWidth,
      rim: env.sharedRim ? COLORS.outline : null
    });
    const metrics = drawExternalWaveField(env, state, "Vibrating numeral boundaries", 0.38);
    const secondsPerStep = 60 / state.totalSteps;
    simulationTelemetry.drivenwave = {
      solverBackend: state.solver?.backend ?? "javascript",
      sourceKind: "vibrating-numeral-boundary",
      sourceLocalization: "numeral-boundaries-only",
      topBoundarySourceCellCount: 0,
      boundarySourceCellCount: state.boundarySourceCells.length,
      openingBoundarySourceCellCount: state.openingBoundarySourceCellCount,
      openingProbeCellCount: state.openingProbeCells.length,
      drivenComponentSourceCounts: state.drivenComponentSourceCounts,
      drivenComponentCount: state.drivenComponentSourceCounts.filter((count) => count > 0).length,
      solidComponentCount: state.solidComponentCount,
      periodSeconds: state.periodSteps * secondsPerStep,
      nearProbeFirstArrivalSeconds: state.nearProbeFirstStep == null ? null : state.nearProbeFirstStep * secondsPerStep,
      farProbeFirstArrivalSeconds: state.farProbeFirstStep == null ? null : state.farProbeFirstStep * secondsPerStep,
      maximumPressure: metrics.maximum,
      energy: metrics.energy,
      outsideEnergy: metrics.outsideEnergy,
      openingEnergy: metrics.openingEnergy,
      solidCellCount: state.solid.reduce((sum, value) => sum + value, 0),
      boundaryEdgeCount: state.boundaryEdgeCount,
      filledFontOverlay: false
    };
    return `FDTD ACOUSTIC WAVE FIELD · VIBRATING NUMERAL BOUNDARIES · NO INCIDENT FRONT\nCONFORMING EXTERIOR MESH ${state.mesh.active.reduce((sum, value) => sum + value, 0)} CONTROL VOLUMES · PERIOD ${(state.periodSteps * secondsPerStep).toFixed(1)} s · t ${(progress * 60).toFixed(1)} s · |p|max ${metrics.maximum.toExponential(2)}`;
  }

  let reactionCache = null;

  function farthestCellAlongComponent(componentIndex, startCell, componentForCell, columns, rows) {
    const distance = new Int32Array(componentForCell.length);
    distance.fill(-1);
    const queue = [startCell];
    distance[startCell] = 0;
    let farthest = startCell;
    for (let cursor = 0; cursor < queue.length; cursor += 1) {
      const cell = queue[cursor];
      if (distance[cell] > distance[farthest]) farthest = cell;
      const x = cell % columns;
      const y = Math.floor(cell / columns);
      for (const [nx, ny] of [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]]) {
        if (nx < 0 || nx >= columns || ny < 0 || ny >= rows) continue;
        const neighbor = ny * columns + nx;
        if (componentForCell[neighbor] !== componentIndex || distance[neighbor] >= 0) continue;
        distance[neighbor] = distance[cell] + 1;
        queue.push(neighbor);
      }
    }
    return { cell: farthest, distance: distance[farthest] };
  }

  function reactionStimulusCells(center, radius, componentIndex, componentForCell, columns, rows) {
    const cx = center % columns;
    const cy = Math.floor(center / columns);
    const cells = new Set();
    for (let y = cy - Math.floor(radius); y <= cy + radius; y += 1) {
      for (let x = cx - Math.floor(radius); x <= cx + radius; x += 1) {
        if (x < 0 || x >= columns || y < 0 || y >= rows) continue;
        const cell = y * columns + x;
        if (componentForCell[cell] !== componentIndex || Math.hypot(x - cx, y - cy) > radius) continue;
        cells.add(cell);
      }
    }
    return cells;
  }

  function reactionState(mask, w, h, seed, targetProgress) {
    const key = `${seed}:${w}:${h}`;
    if (!reactionCache || reactionCache.key !== key || targetProgress < reactionCache.progress) {
      reactionCache?.solver?.dispose();
      const columns = mask.voxels ? 288 : 256;
      const rows = Math.max(Math.round(columns * 96 / 256), Math.round(columns * h / w));
      const grid = buildMaskGrid(mask, w, h, columns, rows);
      // Keep the FitzHugh–Nagumo integration timestep and spatial diffusion
      // in the same units after reducing the lattice spacing.
      const refinement = columns / 256;
      const u = new Float32Array(grid.active.length);
      const v = new Float32Array(grid.active.length);
      for (let index = 0; index < grid.active.length; index += 1) {
        if (!grid.active[index]) continue;
        const noise = (seeded(seed, index, "fhn-background") - 0.5) * 0.012;
        u[index] = -1.2 + noise;
        v[index] = -0.625 + noise * 0.4;
      }
      const components = connectedGridComponents(grid.active, grid.columns, grid.rows);
      const componentForCell = new Int16Array(grid.active.length);
      componentForCell.fill(-1);
      const componentStates = components.map((component, componentIndex) => {
        for (const cell of component) componentForCell[cell] = componentIndex;
        const initialCell = component[Math.floor(
          seeded(seed, componentIndex, "fhn-initial-source") * component.length
        )] || component[0];
        const radius = (component.length > 180 * refinement ** 2 ? 3 : 2) * refinement;
        const stimulusStart = 20 + componentIndex * 37;
        return {
          cells: component,
          radius,
          stimulusCell: initialCell,
          stimulusCells: reactionStimulusCells(
            initialCell,
            radius,
            componentIndex,
            componentForCell,
            grid.columns,
            grid.rows
          ),
          stimulusStart,
          stimulusUntil: stimulusStart + 25,
          wasActive: false,
          hasReacted: false,
          activeCount: 0,
          lastFrontCell: initialCell,
          lastEndpoint: initialCell,
          restartCount: 0
        };
      });
      reactionCache = {
        key,
        ...grid,
        u,
        v,
        components,
        componentForCell,
        componentStates,
        diffusionU: 0.55 * refinement ** 2,
        restartEvents: [],
        step: 0,
        progress: 0,
        totalSteps: 1800
      };
      reactionCache.solver = Kernels?.createReactionSolver?.({ ...reactionCache, diffusion: reactionCache.diffusionU });
    }

    const targetStep = Math.floor(Core.clamp(targetProgress) * reactionCache.totalSteps);
    const cacheColumns = reactionCache.columns;
    const cacheRows = reactionCache.rows;
    const diffusionU = reactionCache.diffusionU;
    const epsilon = 0.08;
    const parameterA = 0.7;
    const parameterB = 0.8;
    const dt = 0.12;
    while (reactionCache.step < targetStep) {
      const nextStep = reactionCache.step + 1;
      let nextU, nextV;
      if (reactionCache.solver) {
        const sites = [];
        for (const component of reactionCache.componentStates) {
          if (nextStep >= component.stimulusStart && nextStep <= component.stimulusUntil) {
            sites.push(...component.stimulusCells);
          }
        }
        reactionCache.solver.setStimulus(sites);
        nextU = reactionCache.solver.advance(2.25);
      } else {
        nextU = new Float32Array(reactionCache.u.length);
        nextV = new Float32Array(reactionCache.v.length);
        for (let y = 0; y < cacheRows; y += 1) {
          const north = y - 1;
          const south = y + 1;
          for (let x = 0; x < cacheColumns; x += 1) {
            const west = x - 1;
            const east = x + 1;
            const index = y * cacheColumns + x;
            if (!reactionCache.active[index]) continue;
            const u = reactionCache.u[index];
            const v = reactionCache.v[index];
            const laplacianU = domainNeighbor(reactionCache.u, reactionCache.active, cacheColumns, cacheRows, west, y, u)
              + domainNeighbor(reactionCache.u, reactionCache.active, cacheColumns, cacheRows, east, y, u)
              + domainNeighbor(reactionCache.u, reactionCache.active, cacheColumns, cacheRows, x, north, u)
              + domainNeighbor(reactionCache.u, reactionCache.active, cacheColumns, cacheRows, x, south, u)
              - 4 * u;
            const componentIndex = reactionCache.componentForCell[index];
            const componentState = reactionCache.componentStates[componentIndex];
            const stimulating = nextStep >= componentState.stimulusStart
              && nextStep <= componentState.stimulusUntil;
            const externalCurrent = stimulating && componentState.stimulusCells.has(index) ? 2.25 : 0;
            const du = diffusionU * laplacianU + u - (u * u * u) / 3 - v + externalCurrent;
            const dv = epsilon * (u + parameterA - parameterB * v);
            nextU[index] = Core.clamp(u + dt * du, -2.1, 2.1);
            nextV[index] = Core.clamp(v + dt * dv, -1.5, 1.5);
          }
        }
      }
      const activity = reactionCache.componentStates.map((componentState) => {
        let activeCount = 0;
        let peakCell = componentState.lastFrontCell;
        let peakValue = -Infinity;
        for (const cell of componentState.cells) {
          const excitation = nextU[cell];
          if (excitation > 0.12) activeCount += 1;
          if (excitation > peakValue) {
            peakValue = excitation;
            peakCell = cell;
          }
        }
        return { activeCount, peakCell };
      });
      for (let componentIndex = 0; componentIndex < reactionCache.componentStates.length; componentIndex += 1) {
        const componentState = reactionCache.componentStates[componentIndex];
        const result = activity[componentIndex];
        componentState.activeCount = result.activeCount;
        if (result.activeCount > 0) {
          componentState.wasActive = true;
          componentState.hasReacted = true;
          componentState.lastFrontCell = result.peakCell;
          continue;
        }
        if (!componentState.wasActive) continue;
        componentState.wasActive = false;
        componentState.lastEndpoint = componentState.lastFrontCell;
        const farthest = farthestCellAlongComponent(
          componentIndex,
          componentState.lastEndpoint,
          reactionCache.componentForCell,
          cacheColumns,
          cacheRows
        );
        componentState.stimulusCell = farthest.cell;
        componentState.stimulusCells = reactionStimulusCells(
          farthest.cell,
          componentState.radius,
          componentIndex,
          reactionCache.componentForCell,
          cacheColumns,
          cacheRows
        );
        componentState.stimulusStart = nextStep + 1;
        componentState.stimulusUntil = nextStep + 26;
        componentState.restartCount += 1;
        reactionCache.restartEvents.push({
          component: componentIndex,
          step: nextStep,
          from: componentState.lastEndpoint,
          to: farthest.cell,
          geodesicDistance: farthest.distance,
          otherActive: activity.some((entry, index) => index !== componentIndex && entry.activeCount > 0)
        });
      }
      if (!reactionCache.solver) {
        reactionCache.u = nextU;
        reactionCache.v = nextV;
      }
      reactionCache.step += 1;
    }
    reactionCache.solver?.snapshot();
    reactionCache.progress = targetProgress;
    return reactionCache;
  }

  function drawReaction(env) {
    const { ctx, w, h, progress, mask, seed } = env;
    prepareScene(env, "reaction");
    const state = reactionState(mask, w, h, seed, progress);
    if (env.geometry) Object.assign(env.geometry, {
      domainMesh: state.mesh,
      rim: env.sharedRim ? COLORS.outline : null
    });
    const cellWidth = w / state.columns;
    const cellHeight = h / state.rows;
    const reactionLayer = fieldLayer(state, "reaction");
    let excitationSum = 0;
    let recoverySum = 0;
    let activeCells = 0;
    for (let gy = 0; gy < state.rows; gy += 1) {
      for (let gx = 0; gx < state.columns; gx += 1) {
        const cellIndex = gy * state.columns + gx;
        if (!state.active[cellIndex]) continue;
        activeCells += 1;
        const excitation = Core.clamp((state.u[cellIndex] + 1.2) / 2.55);
        const recovery = Core.clamp((state.v[cellIndex] + 0.75) / 1.55);
        excitationSum += excitation;
        recoverySum += recovery;
        const color = excitation > 0.48
          ? mixColor(COLORS.rampNeutral, COLORS.rampHigh, Core.smoothstep(0.48, 0.9, excitation), 0.4 + excitation * 0.56)
          : mixColor(COLORS.rampLow, COLORS.rampNeutral, recovery, 0.16 + recovery * 0.34);
        reactionLayer.context.fillStyle = color;
        reactionLayer.context.fillRect(gx, gy, 1, 1);
      }
    }
    paintFieldLayer(ctx, reactionLayer, w, h, state.mesh);
    simulationTelemetry.reaction = {
      solverBackend: state.solver?.backend ?? "javascript",
      componentActiveCounts: state.componentStates.map((component) => component.activeCount),
      restartCounts: state.componentStates.map((component) => component.restartCount),
      restartEvents: state.restartEvents.slice()
    };
    const restartCount = state.componentStates.reduce((sum, component) => sum + component.restartCount, 0);
    return `FITZHUGH–NAGUMO EXCITABLE MEDIUM · INDEPENDENT CHARACTER RESTARTS · GEODESIC FAR-POINT SEEDS\na 0.70 · b 0.80 · ε 0.08 · RESTARTS ${restartCount} · t ${(progress * 60).toFixed(1)} s · ⟨EXCITATION⟩ ${(excitationSum / Math.max(1, activeCells)).toFixed(3)} · ⟨RECOVERY⟩ ${(recoverySum / Math.max(1, activeCells)).toFixed(3)}`;
  }

  let turingCache = null;
  let turingFieldCache = null;

  const turingRegimes = Object.freeze([
    Object.freeze({ name: "LABYRINTH", feed: 0.0220, kill: 0.0510, seedSpacing: 210 }),
    Object.freeze({ name: "CORAL", feed: 0.0300, kill: 0.0570, seedSpacing: 235 })
  ]);
  const exteriorTuringRegimes = turingRegimes;

  function turingLaplacian(field, active, columns, rows, x, y, center) {
    // The isotropic nine-point stencil avoids a visible Cartesian bias while
    // retaining a no-flux condition at the exact conforming numeral boundary.
    const cardinal = domainNeighbor(field, active, columns, rows, x - 1, y, center)
      + domainNeighbor(field, active, columns, rows, x + 1, y, center)
      + domainNeighbor(field, active, columns, rows, x, y - 1, center)
      + domainNeighbor(field, active, columns, rows, x, y + 1, center);
    const diagonal = domainNeighbor(field, active, columns, rows, x - 1, y - 1, center)
      + domainNeighbor(field, active, columns, rows, x + 1, y - 1, center)
      + domainNeighbor(field, active, columns, rows, x - 1, y + 1, center)
      + domainNeighbor(field, active, columns, rows, x + 1, y + 1, center);
    return cardinal * 0.2 + diagonal * 0.05 - center;
  }

  function turingState(mask, w, h, seed, progress, exterior = false) {
    const columns = exterior ? (mask.voxels ? 176 : 160) : (mask.voxels ? 288 : 256);
    const rows = Math.max(exterior ? 80 : 88, Math.round(columns * h / w));
    const regimes = exterior ? exteriorTuringRegimes : turingRegimes;
    const regimeIndex = Math.floor(seeded(
      seed, 0, exterior ? "external-turing-regime" : "turing-regime"
    ) * regimes.length) % regimes.length;
    const regime = regimes[regimeIndex];
    const key = `${exterior ? "exterior" : "interior"}:${seed}:${w}:${h}:${columns}:${rows}:${regimeIndex}`;
    let state = exterior ? turingFieldCache : turingCache;
    if (!state || state.key !== key || progress < state.progress) {
      state?.kernelState?.dispose?.();
      const grid = exterior
        ? buildExteriorGrid(mask, w, h, columns, rows)
        : buildMaskGrid(mask, w, h, columns, rows);
      const u = new Float32Array(grid.active.length);
      const v = new Float32Array(grid.active.length);
      const components = connectedGridComponents(grid.active, columns, rows)
        .filter((component) => component.length >= 4);
      const seedCells = [];
      const boundarySeedCandidates = new Set();
      for (let index = 0; index < grid.active.length; index += 1) {
        if (!grid.active[index]) continue;
        const noise = seeded(seed, index, exterior ? "external-turing-background" : "turing-background") - 0.5;
        u[index] = Core.clamp(1 - Math.abs(noise) * 0.018, 0, 1);
        v[index] = Core.clamp(0.006 + noise * 0.006, 0, 1);
      }
      components.forEach((component, componentIndex) => {
        const boundaryPool = exterior ? component.filter((cell) => {
          if (grid.mesh.boundary[cell]) return true;
          const x = cell % columns;
          const y = Math.floor(cell / columns);
          return [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]].some(([nx, ny]) => (
            nx >= 0 && nx < columns && ny >= 0 && ny < rows && !grid.active[ny * columns + nx]
          ));
        }) : component;
        const sourcePool = boundaryPool.length ? boundaryPool : component;
        for (const cell of boundaryPool) boundarySeedCandidates.add(cell);
        const spacing = regime.seedSpacing * (exterior ? 3.4 : 1);
        const desiredSeeds = Math.max(1, Math.round(component.length / spacing));
        const chosen = [];
        for (let sourceIndex = 0; sourceIndex < desiredSeeds; sourceIndex += 1) {
          const sourceSalt = exterior ? "external-turing-source" : "turing-source";
          const phase = seeded(seed, componentIndex * 97 + sourceIndex, sourceSalt);
          let candidate = sourcePool[Math.floor(phase * sourcePool.length)] || sourcePool[0];
          let bestDistance = -1;
          for (let attempt = 0; attempt < Math.min(64, sourcePool.length); attempt += 1) {
            const test = sourcePool[Math.floor(seeded(
              seed,
              componentIndex * 1301 + sourceIndex * 53 + attempt,
              exterior ? "external-turing-source-candidate" : "turing-source-candidate"
            ) * sourcePool.length)] || candidate;
            const tx = test % columns;
            const ty = Math.floor(test / columns);
            const distance = chosen.length
              ? Math.min(...chosen.map(cell => Math.hypot(tx - cell % columns, ty - Math.floor(cell / columns))))
              : Infinity;
            if (distance > bestDistance) {
              candidate = test;
              bestDistance = distance;
            }
          }
          chosen.push(candidate);
          seedCells.push(candidate);
        }
      });
      const radius = exterior ? 3.0 : 3.4;
      for (const center of seedCells) {
        const cx = center % columns;
        const cy = Math.floor(center / columns);
        for (let y = Math.floor(cy - radius); y <= Math.ceil(cy + radius); y += 1) {
          for (let x = Math.floor(cx - radius); x <= Math.ceil(cx + radius); x += 1) {
            if (x < 0 || x >= columns || y < 0 || y >= rows) continue;
            const cell = y * columns + x;
            if (!grid.active[cell] || Math.hypot(x - cx, y - cy) > radius) continue;
            const perturbation = 0.92 + seeded(
              seed, cell, exterior ? "external-turing-source-profile" : "turing-source-profile"
            ) * 0.16;
            u[cell] = Core.clamp(0.48 / perturbation, 0, 1);
            v[cell] = Core.clamp(0.27 * perturbation, 0, 1);
          }
        }
      }
      const kernelState = globalThis.ChronoGrayScottKernel?.create?.(grid.active, u, v) || null;
      state = {
        key,
        ...grid,
        u,
        v,
        components,
        seedCells,
        boundarySeedCount: exterior
          ? seedCells.reduce((sum, cell) => sum + Number(boundarySeedCandidates.has(cell)), 0)
          : 0,
        regime,
        exterior,
        kernelState,
        solverBackend: kernelState?.backend || "javascript",
        kernelError: globalThis.ChronoGrayScottKernel?.initializationError || null,
        diffusionU: 0.16,
        diffusionV: 0.08,
        totalSteps: exterior ? 1800 : 3200,
        step: 0,
        progress: 0
      };
      if (exterior) turingFieldCache = state;
      else turingCache = state;
    }

    const targetStep = Math.floor(Core.clamp(progress) * state.totalSteps);
    const remainingSteps = targetStep - state.step;
    if (remainingSteps > 0 && state.kernelState) {
      try {
        const fields = state.kernelState.advance(remainingSteps, {
          columns: state.columns,
          rows: state.rows,
          diffusionU: state.diffusionU,
          diffusionV: state.diffusionV,
          feed: state.regime.feed,
          kill: state.regime.kill
        });
        state.u = fields.u;
        state.v = fields.v;
        state.step = targetStep;
      } catch (error) {
        state.kernelError = error instanceof Error ? error.message : String(error);
        state.kernelState.dispose();
        state.kernelState = null;
        state.solverBackend = "javascript";
      }
    }
    while (state.step < targetStep) {
      const nextU = new Float32Array(state.u.length);
      const nextV = new Float32Array(state.v.length);
      for (let y = 0; y < state.rows; y += 1) {
        for (let x = 0; x < state.columns; x += 1) {
          const index = y * state.columns + x;
          if (!state.active[index]) continue;
          const u = state.u[index];
          const v = state.v[index];
          const laplacianU = turingLaplacian(
            state.u, state.active, state.columns, state.rows, x, y, u
          );
          const laplacianV = turingLaplacian(
            state.v, state.active, state.columns, state.rows, x, y, v
          );
          const reaction = u * v * v;
          nextU[index] = Core.clamp(
            u + state.diffusionU * laplacianU - reaction + state.regime.feed * (1 - u),
            0,
            1.25
          );
          nextV[index] = Core.clamp(
            v + state.diffusionV * laplacianV + reaction
              - (state.regime.feed + state.regime.kill) * v,
            0,
            1.25
          );
        }
      }
      state.u = nextU;
      state.v = nextV;
      state.step += 1;
    }
    state.progress = progress;
    return state;
  }

  function drawTuring(env) {
    const { ctx, w, h, progress, mask, seed } = env;
    prepareScene(env, "turing");
    const state = turingState(mask, w, h, seed, progress);
    if (env.geometry) Object.assign(env.geometry, {
      domainMesh: state.mesh,
      rim: env.sharedRim ? COLORS.outline : null
    });
    const layer = fieldLayer(state, "turing");
    let activatorSum = 0;
    let activatorSquareSum = 0;
    let activeCellCount = 0;
    let patternCellCount = 0;
    for (let y = 0; y < state.rows; y += 1) {
      for (let x = 0; x < state.columns; x += 1) {
        const index = y * state.columns + x;
        if (!state.active[index]) continue;
        const activator = Core.clamp(state.v[index] / 0.38);
        const depletion = Core.clamp((1 - state.u[index]) / 0.72);
        const structure = Core.clamp(Math.max(activator, depletion * 0.82));
        activatorSum += state.v[index];
        activatorSquareSum += state.v[index] * state.v[index];
        activeCellCount += 1;
        if (state.v[index] > 0.075) patternCellCount += 1;
        layer.context.fillStyle = structure > 0.42
          ? mixColor(COLORS.rampNeutral, COLORS.rampHigh, Core.smoothstep(0.42, 0.94, structure), 0.72 + structure * 0.26)
          : mixColor(COLORS.rampLow, COLORS.rampNeutral, Core.smoothstep(0.04, 0.46, structure), 0.48 + structure * 0.34);
        layer.context.fillRect(x, y, 1, 1);
      }
    }
    paintFieldLayer(ctx, layer, w, h, state.mesh);
    const activatorMean = activatorSum / Math.max(1, activeCellCount);
    const activatorVariance = Math.max(0,
      activatorSquareSum / Math.max(1, activeCellCount) - activatorMean * activatorMean);
    simulationTelemetry.turing = {
      model: "gray-scott",
      solverBackend: state.solverBackend,
      kernelError: state.kernelError,
      regime: state.regime.name.toLowerCase(),
      feedRate: state.regime.feed,
      killRate: state.regime.kill,
      activatorDiffusivity: state.diffusionV,
      substrateDiffusivity: state.diffusionU,
      diffusivityRatio: state.diffusionU / state.diffusionV,
      componentCount: state.components.length,
      seedCount: state.seedCells.length,
      activeCellCount,
      patternCellCount,
      activatorMean,
      activatorVariance,
      conformingMesh: true,
      noFluxBoundary: true,
      filledFontOverlay: false
    };
    return `GRAY–SCOTT TURING PATTERN · ${state.regime.name} REGIME · TWO DIFFUSING MORPHOGENS · NO-FLUX CURVED BOUNDARY\nDᵤ ${state.diffusionU.toFixed(2)} · Dᵥ ${state.diffusionV.toFixed(2)} · F ${state.regime.feed.toFixed(4)} · k ${state.regime.kill.toFixed(4)} · t ${(progress * 60).toFixed(1)} s · PATTERNED ${(patternCellCount / Math.max(1, activeCellCount) * 100).toFixed(1)} %`;
  }

  function drawTuringField(env) {
    const { ctx, w, h, progress, mask, seed } = env;
    prepareScene(env, "turingfield");
    const state = turingState(env.obstacleMask, w, h, seed, progress, true);
    if (env.geometry) Object.assign(env.geometry, {
      domainMesh: state.mesh,
      edgeWidth: wallLineWidth,
      rim: env.sharedRim ? COLORS.outline : null
    });
    const layer = fieldLayer(state, "turingfield");
    let activatorSum = 0;
    let activatorSquareSum = 0;
    let activeCellCount = 0;
    let patternCellCount = 0;
    let boundaryPatternCellCount = 0;
    for (let y = 0; y < state.rows; y += 1) {
      for (let x = 0; x < state.columns; x += 1) {
        const index = y * state.columns + x;
        if (!state.active[index]) continue;
        const activator = Core.clamp(state.v[index] / 0.38);
        const depletion = Core.clamp((1 - state.u[index]) / 0.72);
        const structure = Core.clamp(Math.max(activator, depletion * 0.82));
        activatorSum += state.v[index];
        activatorSquareSum += state.v[index] * state.v[index];
        activeCellCount += 1;
        if (state.v[index] > 0.075) {
          patternCellCount += 1;
          if (state.mesh.boundary[index]) boundaryPatternCellCount += 1;
        }
        if (structure < 0.025) continue;
        layer.context.fillStyle = structure > 0.42
          ? mixColor(COLORS.rampNeutral, COLORS.rampHigh,
            Core.smoothstep(0.42, 0.94, structure), 0.14 + structure * 0.72)
          : mixColor(COLORS.rampLow, COLORS.rampNeutral,
            Core.smoothstep(0.025, 0.46, structure), 0.035 + structure * 0.36);
        layer.context.fillRect(x, y, 1, 1);
      }
    }
    paintFieldLayer(ctx, layer, w, h, state.mesh, true);
    if (!env.sharedRim) strokeNumeralBoundary(ctx, mask, w, h, rgba(COLORS.outline, 0.78), 0.9);
    const activatorMean = activatorSum / Math.max(1, activeCellCount);
    const activatorVariance = Math.max(0,
      activatorSquareSum / Math.max(1, activeCellCount) - activatorMean * activatorMean);
    const numeralObstacleCellCount = state.solid.reduce((sum, value) => sum + value, 0);
    simulationTelemetry.turingfield = {
      model: "gray-scott",
      solverBackend: state.solverBackend,
      kernelError: state.kernelError,
      regime: state.regime.name.toLowerCase(),
      exterior: true,
      feedRate: state.regime.feed,
      killRate: state.regime.kill,
      activatorDiffusivity: state.diffusionV,
      substrateDiffusivity: state.diffusionU,
      diffusivityRatio: state.diffusionU / state.diffusionV,
      componentCount: state.components.length,
      seedCount: state.seedCells.length,
      boundarySeedCount: state.boundarySeedCount,
      activeCellCount,
      exteriorCellCount: activeCellCount,
      numeralObstacleCellCount,
      patternCellCount,
      boundaryPatternCellCount,
      activatorMean,
      activatorVariance,
      conformingMesh: true,
      noFluxBoundary: true,
      boundarySeeded: true,
      filledFontOverlay: false
    };
    return `EXTERIOR GRAY–SCOTT TURING FIELD · ${state.regime.name} REGIME · PASSIVE NO-FLUX NUMERAL OBSTACLES\nBOUNDARY SEEDS ${state.boundarySeedCount} · Dᵤ ${state.diffusionU.toFixed(2)} · Dᵥ ${state.diffusionV.toFixed(2)} · F ${state.regime.feed.toFixed(4)} · k ${state.regime.kill.toFixed(4)} · t ${(progress * 60).toFixed(1)} s · PATTERNED ${(patternCellCount / Math.max(1, activeCellCount) * 100).toFixed(1)} %`;
  }

  let reactionFieldCache = null;

  function reactionFieldState(mask, w, h, seed, progress, legend) {
    const columns = 160;
    const rows = Math.max(80, Math.round(columns * h / w));
    const dx = w / columns, dy = h / rows;
    const legendCell = (cell, margin = 0) => {
      if (!legend) return false;
      const x = (cell % columns + 0.5) * dx, y = (Math.floor(cell / columns) + 0.5) * dy;
      if (!margin) return legend.contains(x, y);
      return x + dx >= legend.left && x - dx <= legend.right
        && y + dy >= legend.top && y - dy <= legend.bottom;
    };
    const key = `${seed}:${w}:${h}:${columns}:${rows}`;
    if (!reactionFieldCache || reactionFieldCache.key !== key || progress < reactionFieldCache.progress) {
      reactionFieldCache?.solver?.dispose();
      const mesh = NumeralGeometry.conformingGrid(mask.contours, w, h, columns, rows, true);
      const active = mesh.active.slice();
      const solid = Uint8Array.from(active, value => Number(!value));
      const u = new Float32Array(columns * rows);
      const v = new Float32Array(columns * rows);
      for (let y = 0; y < rows; y += 1) {
        for (let x = 0; x < columns; x += 1) {
          const index = y * columns + x;
          if (!active[index]) continue;
          const noise = (seeded(seed, index, "external-fhn-background") - 0.5) * 0.009;
          u[index] = -1.2 + noise;
          v[index] = -0.625 + noise * 0.4;
        }
      }
      const solidComponents = connectedGridComponents(solid, columns, rows);
      const punctuation = new Uint8Array(solid.length);
      for (const cells of solidComponents) {
        const ys = cells.map((cell) => Math.floor(cell / columns));
        const height = Math.max(...ys) - Math.min(...ys) + 1;
        if (height >= rows * 0.08) continue;
        for (const cell of cells) punctuation[cell] = 1;
      }
      const numeralSolid = new Uint8Array(solid.length);
      for (let cell = 0; cell < solid.length; cell += 1) {
        if (punctuation[cell]) {
          solid[cell] = 0;
          active[cell] = 1;
          const noise = (seeded(seed, cell, "external-fhn-background") - 0.5) * 0.009;
          u[cell] = -1.2 + noise;
          v[cell] = -0.625 + noise * 0.4;
        }
        numeralSolid[cell] = solid[cell] && !legendCell(cell) ? 1 : 0;
      }
      const exteriorComponents = connectedGridComponents(active, columns, rows)
        .filter((cells) => cells.some((cell) => {
          const x = cell % columns;
          const y = Math.floor(cell / columns);
          return x === 0 || y === 0 || x === columns - 1 || y === rows - 1;
        }))
        .sort((a, b) => b.length - a.length);
      const exterior = new Uint8Array(active.length);
      for (const cell of exteriorComponents[0] || []) exterior[cell] = 1;

      const distanceToNumeral = new Int16Array(active.length);
      distanceToNumeral.fill(-1);
      const distanceQueue = [];
      for (let cell = 0; cell < mesh.boundary.length; cell++) {
        if (!mesh.boundary[cell] || !exterior[cell] || legendCell(cell, 1)) continue;
        distanceToNumeral[cell] = 1;
        distanceQueue.push(cell);
      }
      for (let cell = 0; cell < numeralSolid.length; cell += 1) {
        if (!numeralSolid[cell]) continue;
        const x = cell % columns;
        const y = Math.floor(cell / columns);
        for (const [nx, ny] of [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]]) {
          if (nx < 0 || nx >= columns || ny < 0 || ny >= rows) continue;
          const neighbor = ny * columns + nx;
          if (!exterior[neighbor] || distanceToNumeral[neighbor] >= 0) continue;
          distanceToNumeral[neighbor] = 1;
          distanceQueue.push(neighbor);
        }
      }
      for (let cursor = 0; cursor < distanceQueue.length; cursor += 1) {
        const cell = distanceQueue[cursor];
        const x = cell % columns;
        const y = Math.floor(cell / columns);
        for (const [nx, ny] of [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]]) {
          if (nx < 0 || nx >= columns || ny < 0 || ny >= rows) continue;
          const neighbor = ny * columns + nx;
          if (!exterior[neighbor] || distanceToNumeral[neighbor] >= 0) continue;
          distanceToNumeral[neighbor] = distanceToNumeral[cell] + 1;
          distanceQueue.push(neighbor);
        }
      }

      const seedOffsets = [];
      for (let y = -2; y <= 2; y += 1) {
        for (let x = -2; x <= 2; x += 1) {
          if (Math.hypot(x, y) <= 2.2) seedOffsets.push(y * columns + x);
        }
      }
      const seedCandidates = [];
      const edgeClearance = 4;
      // Select a complete source disk, even when the nearby wall is the
      // legend rather than one of the numerals used to measure distance.
      for (let y = edgeClearance; y < rows - edgeClearance; y += 1) {
        for (let x = edgeClearance; x < columns - edgeClearance; x += 1) {
          const cell = y * columns + x;
          const distance = distanceToNumeral[cell];
          if (distance >= 3 && distance <= 7 && seedOffsets.every(offset => exterior[cell + offset])) {
            seedCandidates.push(cell);
          }
        }
      }
      const selection = Math.floor(seeded(seed, 0, "external-fhn-source-position") * seedCandidates.length);
      const seedCell = seedCandidates[selection] ?? -1;
      const source = new Uint8Array(active.length);
      if (seedCell >= 0) {
        for (const offset of seedOffsets) source[seedCell + offset] = 1;
      }
      const interactionCells = [];
      for (let cell = 0; cell < exterior.length; cell += 1) {
        if (exterior[cell] && distanceToNumeral[cell] === 1) interactionCells.push(cell);
      }
      reactionFieldCache = {
        key, columns, rows, active, solid, mesh, punctuation, u, v, source, exterior, numeralSolid,
        seedCell, seedCandidateCount: seedCandidates.length,
        seedDistanceCells: seedCell >= 0 ? distanceToNumeral[seedCell] : -1,
        interactionCells, firstInteractionStep: null,
        totalSteps: 1200, step: 0, progress: 0
      };
      reactionFieldCache.solver = Kernels?.createReactionSolver?.({ ...reactionFieldCache, diffusion: 0.55 });
      reactionFieldCache.solver?.setStimulus(seedCell < 0 ? [] : seedOffsets.map(offset => seedCell + offset));
    }
    const targetStep = Math.floor(Core.clamp(progress) * reactionFieldCache.totalSteps);
    while (reactionFieldCache.step < targetStep) {
      const nextStep = reactionFieldCache.step + 1;
      let nextU;
      if (reactionFieldCache.solver) nextU = reactionFieldCache.solver.advance(nextStep <= 28 ? 2.2 : 0);
      else {
        nextU = new Float32Array(reactionFieldCache.u.length);
        const nextV = new Float32Array(reactionFieldCache.v.length);
        for (let y = 0; y < reactionFieldCache.rows; y += 1) {
          for (let x = 0; x < reactionFieldCache.columns; x += 1) {
            const index = y * reactionFieldCache.columns + x;
            if (!reactionFieldCache.active[index]) continue;
            const u = reactionFieldCache.u[index];
            const v = reactionFieldCache.v[index];
            const laplacian = domainNeighbor(reactionFieldCache.u, reactionFieldCache.active, reactionFieldCache.columns, reactionFieldCache.rows, x - 1, y, u)
              + domainNeighbor(reactionFieldCache.u, reactionFieldCache.active, reactionFieldCache.columns, reactionFieldCache.rows, x + 1, y, u)
              + domainNeighbor(reactionFieldCache.u, reactionFieldCache.active, reactionFieldCache.columns, reactionFieldCache.rows, x, y - 1, u)
              + domainNeighbor(reactionFieldCache.u, reactionFieldCache.active, reactionFieldCache.columns, reactionFieldCache.rows, x, y + 1, u)
              - 4 * u;
            const externalCurrent = nextStep <= 28 && reactionFieldCache.source[index] ? 2.2 : 0;
            const du = 0.55 * laplacian + u - u * u * u / 3 - v + externalCurrent;
            const dv = 0.08 * (u + 0.7 - 0.8 * v);
            nextU[index] = Core.clamp(u + 0.12 * du, -2.1, 2.1);
            nextV[index] = Core.clamp(v + 0.12 * dv, -1.5, 1.5);
          }
        }
        reactionFieldCache.u = nextU;
        reactionFieldCache.v = nextV;
      }
      if (reactionFieldCache.firstInteractionStep == null
        && reactionFieldCache.interactionCells.some((cell) => nextU[cell] > -0.35)) {
        reactionFieldCache.firstInteractionStep = nextStep;
      }
      reactionFieldCache.step += 1;
    }
    reactionFieldCache.solver?.snapshot();
    reactionFieldCache.progress = progress;
    return reactionFieldCache;
  }

  function drawReactionField(env) {
    const { ctx, w, h, progress, mask, seed } = env;
    prepareScene(env, "reactionfield");
    const state = reactionFieldState(env.obstacleMask, w, h, seed, progress, env.legendObstacle);
    if (env.geometry) Object.assign(env.geometry, {
      domainMesh: state.mesh, edgeWidth: wallLineWidth,
      rim: env.sharedRim ? COLORS.outline : null
    });
    const cellWidth = w / state.columns;
    const cellHeight = h / state.rows;
    let excitationSum = 0;
    let activeCells = 0;
    let excitedCells = 0;
    const reactionFieldLayer = fieldLayer(state, "reactionfield");
    for (let y = 0; y < state.rows; y += 1) {
      for (let x = 0; x < state.columns; x += 1) {
        const index = y * state.columns + x;
        if (!state.active[index]) continue;
        const excitation = Core.clamp((state.u[index] + 1.2) / 2.55);
        const recovery = Core.clamp((state.v[index] + 0.75) / 1.55);
        excitationSum += excitation;
        activeCells += 1;
        if (state.u[index] > -0.35) excitedCells += 1;
        if (excitation < 0.04 && recovery < 0.12) continue;
        reactionFieldLayer.context.fillStyle = excitation > 0.48
          ? mixColor(COLORS.rampNeutral, COLORS.rampHigh, Core.smoothstep(0.48, 0.9, excitation), 0.12 + excitation * 0.38)
          : mixColor(COLORS.rampLow, COLORS.rampNeutral, recovery, recovery * 0.24);
        reactionFieldLayer.context.fillRect(x, y, 1, 1);
      }
    }
    for (let y = 0; y < state.rows; y += 1) {
      for (let x = 0; x < state.columns; x += 1) {
        const index = y * state.columns + x;
        if (!state.solid[index]) continue;
        reactionFieldLayer.context.fillStyle = COLORS.ink;
        reactionFieldLayer.context.fillRect(x, y, 1, 1);
      }
    }
    paintFieldLayer(ctx, reactionFieldLayer, w, h, state.mesh);
    if (!env.sharedRim) strokeNumeralBoundary(ctx, mask, w, h, rgba(COLORS.outline, 0.54));
    const seedX = state.seedCell >= 0 ? state.seedCell % state.columns : -1;
    const seedY = state.seedCell >= 0 ? Math.floor(state.seedCell / state.columns) : -1;
    simulationTelemetry.reactionfield = {
      solverBackend: state.solver?.backend ?? "javascript",
      seedCell: state.seedCell,
      seedXNormalized: seedX >= 0 ? (seedX + 0.5) / state.columns : null,
      seedYNormalized: seedY >= 0 ? (seedY + 0.5) / state.rows : null,
      seedDistanceCells: state.seedDistanceCells,
      seedCandidateCount: state.seedCandidateCount,
      seedBoundaryClearanceCells: seedX < 0 ? -1
        : Math.min(seedX, seedY, state.columns - 1 - seedX, state.rows - 1 - seedY),
      seedInConnectedExterior: state.seedCell >= 0 && Boolean(state.exterior[state.seedCell]),
      localizedSeedCellCount: state.source.reduce((sum, value) => sum + value, 0),
      firstInteractionSeconds: state.firstInteractionStep == null
        ? null : state.firstInteractionStep / state.totalSteps * 60,
      excitedCellCount: excitedCells,
      exteriorCellCount: state.exterior.reduce((sum, value) => sum + value, 0),
      numeralObstacleCellCount: state.numeralSolid.reduce((sum, value) => sum + value, 0),
      boundaryStimulusCount: 0,
      separatorObstacleCellCount: 0,
      filledFontOverlay: false
    };
    return `FITZHUGH–NAGUMO EXCITABLE FIELD · LOCALIZED EXTERIOR SEED · NO-FLUX NUMERAL OBSTACLES\nSEED ${state.seedDistanceCells} CELLS FROM NUMERAL · a 0.70 · b 0.80 · ε 0.08 · t ${(progress * 60).toFixed(1)} s · ⟨EXCITATION⟩ ${(excitationSum / Math.max(1, activeCells)).toFixed(3)}`;
  }

  const LBM_EX = [0, 1, 0, -1, 0, 1, -1, -1, 1];
  const LBM_EY = [0, 0, 1, 0, -1, 1, 1, -1, -1];
  const LBM_WEIGHT = [4 / 9, 1 / 9, 1 / 9, 1 / 9, 1 / 9, 1 / 36, 1 / 36, 1 / 36, 1 / 36];
  const LBM_OPPOSITE = [0, 3, 4, 1, 2, 7, 8, 5, 6];
  const rgbChannels = hex => [1, 3, 5].map(offset => Number.parseInt(hex.slice(offset, offset + 2), 16));

  function lbmRaster(state) {
    if (!state.field) {
      const canvas = document.createElement("canvas");
      canvas.width = state.columns;
      canvas.height = state.rows;
      const context = canvas.getContext("2d");
      state.field = { canvas, context, image: context.createImageData(state.columns, state.rows) };
    }
    return state.field;
  }

  function traceAerodynamicStreamline(seed, state, sampleVector, viewport, visits, visitId) {
    const { w, h, cellWidth, cellHeight } = viewport;
    const stepSize = Math.min(3, cellWidth * 0.5, cellHeight * 0.5);
    const maxSteps = Math.ceil(2.5 * Math.hypot(w, h) / stepSize);
    const minimumMagnitude = 0.002;
    const cellAt = (x, y) => Math.min(state.rows - 1, Math.floor(y / cellHeight)) * state.columns
      + Math.min(state.columns - 1, Math.floor(x / cellWidth));
    const points = [seed];
    let { x, y } = seed;
    let previousCell = -1;
    for (let step = 0; step < maxSteps; step += 1) {
      const first = sampleVector(x, y);
      if (!first) return { points, outlet: "unavailable" };
      const magnitude = Math.hypot(first.x, first.y);
      if (magnitude < minimumMagnitude) return { points, outlet: "slow" };
      const cell = cellAt(x, y);
      if (cell !== previousCell) {
        const direction = Math.abs(first.x) > Math.abs(first.y) ? Number(first.x > 0) : 2 + Number(first.y > 0);
        const index = cell * 4 + direction;
        if (visits[index] === visitId) return { points, outlet: "recirculation" };
        visits[index] = visitId;
        previousCell = cell;
      }

      let next;
      for (let length = stepSize; length >= stepSize / 16; length *= 0.5) {
        const midX = Math.max(0, Math.min(w, x + 0.5 * length * first.x / magnitude));
        const midY = Math.max(0, Math.min(h, y + 0.5 * length * first.y / magnitude));
        if (state.solid[cellAt(midX, midY)]) continue;
        const velocity = sampleVector(midX, midY) || first;
        const speed = Math.hypot(velocity.x, velocity.y);
        if (speed < minimumMagnitude) return { points, outlet: "slow" };
        const dx = length * velocity.x / speed;
        const dy = length * velocity.y / speed;
        const xExit = dx > 0 ? (w - x) / dx : dx < 0 ? -x / dx : Infinity;
        const yExit = dy > 0 ? (h - y) / dy : dy < 0 ? -y / dy : Infinity;
        const scale = Math.min(xExit, yExit, 1);
        const toX = Math.max(0, Math.min(w, x + dx * scale));
        const toY = Math.max(0, Math.min(h, y + dy * scale));
        // At most half a lattice cell per step. Check the two cells
        // sharing any crossed grid corner as well as the endpoint.
        const nextCell = cellAt(toX, toY);
        if (state.solid[nextCell]) continue;
        const column = cell % state.columns;
        const row = Math.floor(cell / state.columns);
        const nextColumn = nextCell % state.columns;
        const nextRow = Math.floor(nextCell / state.columns);
        if (column !== nextColumn && row !== nextRow) {
          const cornerX = Math.max(column, nextColumn) * cellWidth;
          const cornerY = Math.max(row, nextRow) * cellHeight;
          const acrossXFirst = (cornerX - x) / dx < (cornerY - y) / dy;
          if (state.solid[acrossXFirst ? row * state.columns + nextColumn : nextRow * state.columns + column]) continue;
        }
        const edge = scale === 1 ? null
          : xExit < yExit ? (dx > 0 ? "right" : "left") : (dy > 0 ? "bottom" : "top");
        next = { x: toX, y: toY, outlet: edge };
        break;
      }
      if (!next) return { points, outlet: "wall" };
      ({ x, y } = next);
      points.push({ x, y });
      if (next.outlet) return { points, outlet: next.outlet };
    }
    return { points, outlet: "budget" };
  }

  let aeroCache = null;

  function lbmEquilibrium(direction, density, velocityX, velocityY) {
    const eu = LBM_EX[direction] * velocityX + LBM_EY[direction] * velocityY;
    const velocity2 = velocityX * velocityX + velocityY * velocityY;
    return LBM_WEIGHT[direction] * density * (1 + 3 * eu + 4.5 * eu * eu - 1.5 * velocity2);
  }

  function advanceLbm(state, options) {
    const { postCollision, nextPopulations: next } = state;
    // Streaming accumulates populations, so the recycled destination must be zero.
    next.fill(0);
    for (let y = 0; y < state.rows; y += 1) {
      for (let x = 0; x < state.columns; x += 1) {
        const cell = y * state.columns + x;
        if (!options.isFluid(cell)) continue;
        let density = 0;
        let momentumX = 0;
        let momentumY = 0;
        for (let direction = 0; direction < 9; direction += 1) {
          const population = state.populations[cell * 9 + direction];
          density += population;
          momentumX += population * LBM_EX[direction];
          momentumY += population * LBM_EY[direction];
        }
        density = Math.max(0.25, density);
        let velocityX = momentumX / density;
        let velocityY = momentumY / density;
        const imposed = options.velocityOverride?.(x, y, cell, density, velocityX, velocityY);
        if (imposed) {
          velocityX = imposed.x;
          velocityY = imposed.y;
          density = imposed.density ?? density;
        }
        state.density[cell] = density;
        state.velocityX[cell] = velocityX;
        state.velocityY[cell] = velocityY;
        for (let direction = 0; direction < 9; direction += 1) {
          const index = cell * 9 + direction;
          const equilibrium = lbmEquilibrium(direction, density, velocityX, velocityY);
          postCollision[index] = state.populations[index]
            - (state.populations[index] - equilibrium) / options.relaxationTime;
        }
      }
    }

    for (let y = 0; y < state.rows; y += 1) {
      for (let x = 0; x < state.columns; x += 1) {
        const cell = y * state.columns + x;
        if (!options.isFluid(cell)) continue;
        for (let direction = 0; direction < 9; direction += 1) {
          const nextX = x + LBM_EX[direction];
          const nextY = y + LBM_EY[direction];
          const outside = nextX < 0 || nextX >= state.columns || nextY < 0 || nextY >= state.rows;
          if (outside && options.openBoundary?.(x, y, direction)) continue;
          if (outside) {
            next[cell * 9 + LBM_OPPOSITE[direction]] += postCollision[cell * 9 + direction];
            continue;
          }
          const neighbor = nextY * state.columns + nextX;
          if (!options.isFluid(neighbor)) {
            next[cell * 9 + LBM_OPPOSITE[direction]] += postCollision[cell * 9 + direction];
          } else {
            next[neighbor * 9 + direction] += postCollision[cell * 9 + direction];
          }
        }
      }
    }
    options.applyBoundaries?.(next);
    state.nextPopulations = state.populations;
    state.populations = next;
  }

  function sampleLbmVelocity(state, x, y, w, h, isFluid) {
    const gx = x / w * state.columns - 0.5;
    const gy = y / h * state.rows - 0.5;
    const x0 = Math.floor(gx);
    const y0 = Math.floor(gy);
    const tx = gx - x0;
    const ty = gy - y0;
    let velocityX = 0;
    let velocityY = 0;
    let weightSum = 0;
    for (let oy = 0; oy <= 1; oy += 1) {
      for (let ox = 0; ox <= 1; ox += 1) {
        const sx = x0 + ox;
        const sy = y0 + oy;
        if (sx < 0 || sx >= state.columns || sy < 0 || sy >= state.rows) continue;
        const cell = sy * state.columns + sx;
        if (!isFluid(cell)) continue;
        const weight = (ox ? tx : 1 - tx) * (oy ? ty : 1 - ty);
        velocityX += state.velocityX[cell] * weight;
        velocityY += state.velocityY[cell] * weight;
        weightSum += weight;
      }
    }
    if (weightSum < 1e-6) return null;
    return { x: velocityX / weightSum, y: velocityY / weightSum };
  }

  function drawGridBoundary(ctx, region, columns, rows, cellWidth, cellHeight, strokeForCell) {
    ctx.lineWidth = wallLineWidth;
    for (let y = 1; y < rows - 1; y += 1) {
      for (let x = 1; x < columns - 1; x += 1) {
        const cell = y * columns + x;
        if (!region[cell]) continue;
        ctx.strokeStyle = strokeForCell(cell);
        if (!region[cell - columns]) line(ctx, x * cellWidth, y * cellHeight, (x + 1) * cellWidth, y * cellHeight);
        if (!region[cell + columns]) line(ctx, x * cellWidth, (y + 1) * cellHeight, (x + 1) * cellWidth, (y + 1) * cellHeight);
        if (!region[cell - 1]) line(ctx, x * cellWidth, y * cellHeight, x * cellWidth, (y + 1) * cellHeight);
        if (!region[cell + 1]) line(ctx, (x + 1) * cellWidth, y * cellHeight, (x + 1) * cellWidth, (y + 1) * cellHeight);
      }
    }
  }

  function edgeCell(edge, offset, inset, columns, rows) {
    if (edge === "top") return inset * columns + offset;
    if (edge === "bottom") return (rows - 1 - inset) * columns + offset;
    if (edge === "left") return offset * columns + inset;
    return offset * columns + columns - 1 - inset;
  }

  function aerodynamicBoundaries(columns, rows, vector) {
    const inletEdges = upstreamEdges(vector);
    const outletEdges = upstreamEdges({ x: -vector.x, y: -vector.y });
    const inlet = new Uint8Array(columns * rows);
    const open = new Uint8Array(inlet.length);
    const outletSources = new Int32Array(inlet.length).fill(-1);
    const inletCells = [], outletCells = [];
    for (const edge of [...inletEdges, ...Object.keys(EDGE_NORMALS).filter(edge => !inletEdges.includes(edge))]) {
      const span = EDGE_NORMALS[edge][1] ? columns : rows;
      for (let offset = 0; offset < span; offset++) {
        const cell = edgeCell(edge, offset, 0, columns, rows);
        if (open[cell]) continue;
        open[cell] = 1;
        if (inletEdges.includes(edge)) {
          inlet[cell] = 1;
          inletCells.push(cell);
        } else {
          const x = Core.clamp(cell % columns, 1, columns - 2);
          const y = Core.clamp(Math.floor(cell / columns), 1, rows - 2);
          outletSources[cell] = y * columns + x;
          outletCells.push(cell);
        }
      }
    }
    return { inletEdges, outletEdges, inlet, open, outletSources, inletCells, outletCells };
  }

  function aerodynamicInletVelocity(state, x, y, ramp, speed) {
    const { x: dx, y: dy } = state.latticeVector;
    const transverse = (dy * x - dx * y) / Math.hypot(state.columns, state.rows);
    const perturbation = ramp * (
      0.0045 * Math.sin(transverse * TAU * 3 + state.step * 0.035)
        + 0.002 * Math.sin(transverse * TAU * 7 - state.step * 0.019)
    );
    return { x: dx * speed + dy * perturbation, y: dy * speed - dx * perturbation };
  }

  function aerodynamicsState(mask, w, h, seed, progress) {
    const columns = 128;
    const rows = Math.max(54, Math.round(columns * h / w));
    const key = `${seed}:${w}:${h}:${columns}:${rows}`;
    if (!aeroCache || aeroCache.key !== key || progress < aeroCache.progress) {
      aeroCache?.rustLbm?.dispose?.();
      const cellCount = columns * rows;
      const { solid, mesh } = buildExteriorGrid(mask, w, h, columns, rows);
      const orientation = latticeOrientation(seed, "external-flow-direction", columns, rows, w, h);
      const boundaries = aerodynamicBoundaries(columns, rows, orientation.latticeVector);
      const populations = new Float32Array(cellCount * 9);
      for (let y = 0; y < rows; y += 1) {
        for (let x = 0; x < columns; x += 1) {
          const cell = y * columns + x;
          for (let direction = 0; direction < 9; direction += 1) {
            populations[cell * 9 + direction] = lbmEquilibrium(direction, 1, 0, 0);
          }
        }
      }
      aeroCache = {
        key,
        columns,
        rows,
        solid,
        mesh,
        ...orientation,
        ...boundaries,
        streamlineVisits: new Uint8Array(4 * cellCount),
        populations,
        nextPopulations: new Float32Array(populations.length),
        postCollision: new Float32Array(populations.length),
        velocityX: new Float32Array(cellCount),
        velocityY: new Float32Array(cellCount),
        density: new Float32Array(cellCount),
        step: 0,
        progress: 0,
        inletVelocity: 0
      };
      aeroCache.rustLbm = Kernels?.createExternalLbm?.(populations, solid, boundaries) ?? null;
    }

    const targetStep = Math.floor(Core.clamp(progress) * 900);
    const relaxationTime = 0.518;
    if (aeroCache.rustLbm && aeroCache.step < targetStep) {
      const steps = targetStep - aeroCache.step;
      aeroCache.rustLbm.advance({
        columns, rows, startStep: aeroCache.step, steps, relaxationTime,
        maximumInletVelocity: 0.07,
        propagationX: aeroCache.latticeVector.x, propagationY: aeroCache.latticeVector.y
      });
      aeroCache.velocityX = aeroCache.rustLbm.velocityX;
      aeroCache.velocityY = aeroCache.rustLbm.velocityY;
      aeroCache.density = aeroCache.rustLbm.density;
      aeroCache.step = targetStep;
      aeroCache.inletVelocity = 0.07 * Core.smoothstep(0, 650, Math.max(0, targetStep - 1));
    }
    while (!aeroCache.rustLbm && aeroCache.step < targetStep) {
      const ramp = Core.smoothstep(0, 650, aeroCache.step);
      const inletVelocity = 0.07 * ramp;
      aeroCache.inletVelocity = inletVelocity;
      advanceLbm(aeroCache, {
        relaxationTime,
        isFluid: (cell) => !aeroCache.solid[cell],
        openBoundary: (x, y) => aeroCache.open[y * columns + x],
        velocityOverride: (x, y, cell) => {
          if (!aeroCache.inlet[cell]) return null;
          return { ...aerodynamicInletVelocity(aeroCache, x, y, ramp, inletVelocity), density: 1 };
        },
        applyBoundaries: (next) => {
          for (const inletCell of aeroCache.inletCells) {
            const inletX = inletCell % aeroCache.columns;
            const inletY = Math.floor(inletCell / aeroCache.columns);
            const velocity = aerodynamicInletVelocity(aeroCache, inletX, inletY, ramp, inletVelocity);
            for (let direction = 0; direction < 9; direction += 1) {
              next[inletCell * 9 + direction] = lbmEquilibrium(direction, 1, velocity.x, velocity.y);
            }
          }
          for (const outletCell of aeroCache.outletCells) {
            const source = aeroCache.outletSources[outletCell] * 9;
            next.copyWithin(outletCell * 9, source, source + 9);
          }
        }
      });
      aeroCache.step += 1;
    }
    aeroCache.progress = progress;
    return aeroCache;
  }

  function drawAerodynamics(env) {
    const { ctx, w, h, progress, mask, seed } = env;
    const state = aerodynamicsState(env.obstacleMask, w, h, seed, progress);
    if (env.geometry) Object.assign(env.geometry, {
      domainMesh: state.mesh, edgeWidth: wallLineWidth, steadyEdge: true,
      rim: env.sharedRim ? COLORS.outline : null
    });
    const cellWidth = w / state.columns;
    const cellHeight = h / state.rows;
    const kinematicViscosity = (0.518 - 0.5) / 3;
    const characteristicCells = Math.max(8, mask.bounds.width / w * state.columns * 0.18);
    const reynolds = state.inletVelocity * characteristicCells / kinematicViscosity;
    let maximumVorticity = 0;
    const swirlLimit = 0.035;
    env.legend = signedLegend("Vorticity (lattice)", swirlLimit,
      [[0, rgba(COLORS.rampLow, 0.5)], [0.5, rgba(COLORS.rampNeutral, 0.05)], [1, rgba(COLORS.rampHigh, 0.54)]],
      `Heading ${state.headingDegrees.toFixed(0)}° · brightness shows speed`);
    prepareScene(env, "aerodynamics");

    const neutral = rgbChannels(COLORS.rampNeutral);
    const positive = rgbChannels(COLORS.rampHigh);
    const negative = rgbChannels(COLORS.rampLow);
    const { canvas: fieldCanvas, context: fieldContext, image } = lbmRaster(state);
    ctx.save();
    for (let y = 1; y < state.rows - 1; y += 1) {
      for (let x = 1; x < state.columns - 1; x += 1) {
        const cell = y * state.columns + x;
        if (state.solid[cell]) continue;
        const west = cell - 1;
        const east = cell + 1;
        const north = cell - state.columns;
        const south = cell + state.columns;
        const vorticity = 0.5 * ((state.velocityY[east] - state.velocityY[west])
          - (state.velocityX[south] - state.velocityX[north]));
        maximumVorticity = Math.max(maximumVorticity, Math.abs(vorticity));
        const speed = Math.hypot(state.velocityX[cell], state.velocityY[cell]);
        const intensity = Core.clamp(Math.abs(vorticity) / swirlLimit);
        const endpoint = vorticity >= 0 ? positive : negative;
        const offset = cell * 4;
        for (let channel = 0; channel < 3; channel += 1) {
          image.data[offset + channel] = lerp(neutral[channel], endpoint[channel], intensity);
        }
        image.data[offset + 3] = (intensity * (vorticity >= 0 ? 0.54 : 0.5) + speed * 0.65) * 255;
      }
    }
    NumeralGeometry.extendFieldToWall(state.mesh, image);
    fieldContext.putImageData(image, 0, 0);
    NumeralGeometry.paintConformingRaster(ctx, fieldCanvas, state.mesh, w, h);
    if (!env.sharedRim && !env.edgeContinuity) {
      strokeNumeralBoundary(ctx, mask, w, h, rgba(COLORS.outline, 0.38));
    }
    const { x: dx, y: dy } = state.propagationVector;
    const verticalFlux = Math.abs(dy) * w, horizontalFlux = Math.abs(dx) * h;
    const streamlineSeeds = Array.from({ length: 27 }, (_, index) => {
      const flux = (index + 0.5) / 27 * (verticalFlux + horizontalFlux);
      return flux < verticalFlux ? { x: w * flux / verticalFlux, y: dy > 0 ? 2 : h - 2 }
        : { x: dx > 0 ? 2 : w - 2, y: h * (flux - verticalFlux) / horizontalFlux };
    });
    const sampleVelocity = (x, y) => {
      const velocity = sampleLbmVelocity(state, x, y, w, h, cell => !state.solid[cell]);
      return velocity && { x: velocity.x * cellWidth, y: velocity.y * cellHeight };
    };
    const endings = { bottom: 0, top: 0, left: 0, right: 0, wall: 0, slow: 0, recirculation: 0, unavailable: 0, budget: 0 };
    state.streamlineVisits.fill(0);
    NumeralGeometry.trace(ctx, env.obstacleMask.contours, w, h, true);
    ctx.clip("evenodd");
    ctx.lineWidth = 0.8;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    for (let index = 0; index < streamlineSeeds.length; index += 1) {
      const result = traceAerodynamicStreamline(streamlineSeeds[index], state, sampleVelocity,
        { w, h, cellWidth, cellHeight }, state.streamlineVisits, index + 1);
      endings[result.outlet] += 1;
      ctx.strokeStyle = index % 6 === 0 ? rgba(COLORS.rampNeutral, 0.42) : rgba(COLORS.paper, 0.16);
      const { points } = result;
      if (points.length < 3) continue;
      ctx.beginPath();
      ctx.moveTo(points[0].x, points[0].y);
      for (let point = 1; point < points.length - 1; point += 1) {
        const midpointX = (points[point].x + points[point + 1].x) * 0.5;
        const midpointY = (points[point].y + points[point + 1].y) * 0.5;
        ctx.quadraticCurveTo(points[point].x, points[point].y, midpointX, midpointY);
      }
      const last = points.at(-1);
      ctx.lineTo(last.x, last.y);
      ctx.stroke();
    }
    const meanNormalVelocity = (cells) => cells.reduce((sum, cell) => sum
      + state.velocityX[cell] * state.latticeVector.x
      + state.velocityY[cell] * state.latticeVector.y, 0) / Math.max(1, cells.length);
    simulationTelemetry.aerodynamics = {
      directionPolicy: "seeded-azimuth-per-minute",
      directionSelectionSeed: state.directionSelectionSeed,
      headingDegrees: state.headingDegrees,
      inletEdges: state.inletEdges,
      outletEdges: state.outletEdges,
      propagationVector: state.propagationVector,
      inletProbeCellCount: state.inletCells.length,
      outletProbeCellCount: state.outletCells.length,
      inletMeanNormalVelocity: meanNormalVelocity(state.inletCells),
      outletMeanNormalVelocity: meanNormalVelocity(state.outletCells),
      streamlineSeedCount: streamlineSeeds.length,
      streamlineEndings: endings,
      maximumVorticity,
      solverBackend: state.rustLbm?.backend ?? "javascript"
    };
    ctx.restore();
    return `D2Q9 LATTICE–BOLTZMANN · FLOW HEADING ${state.headingDegrees.toFixed(0)}° · NO-SLIP NUMERALS\nRe ${reynolds.toFixed(0)} · UIN ${(state.inletVelocity * 28).toFixed(2)} m/s · |ω|max ${maximumVorticity.toFixed(3)}`;
  }

  function manifoldWalls(active, columns, rows, cellWidth, cellHeight) {
    // Rectilinear apparatus cells supply their own walls. The numeral portion
    // is cut and stroked from the canonical solver contour below.
    const fluidPath = new Path2D();
    const horizontal = [];
    const vertical = [];
    for (let y = 0; y < rows; y += 1) {
      let run = -1;
      for (let x = 0; x <= columns; x += 1) {
        const cell = y * columns + x;
        if (x === columns || !active[cell]) {
          if (run >= 0) fluidPath.rect(run * cellWidth, y * cellHeight, (x - run) * cellWidth, cellHeight);
          run = -1;
          continue;
        }
        if (run < 0) run = x;
        if (y > 0 && !active[cell - columns]) horizontal.push({ start: x, axis: y });
        if (y + 1 < rows && !active[cell + columns]) horizontal.push({ start: x, axis: y + 1 });
        if (x > 0 && !active[cell - 1]) vertical.push({ start: y, axis: x });
        if (x + 1 < columns && !active[cell + 1]) vertical.push({ start: y, axis: x + 1 });
      }
    }
    return { fluidPath, horizontal, vertical };
  }

  function pointInContourLoop(x, y, loop) {
    let inside = false;
    for (let index = 0; index < loop.length; index += 1) {
      const a = loop[index];
      const b = loop[(index + 1) % loop.length];
      if ((a.y > y) !== (b.y > y)
        && x < a.x + (y - a.y) / (b.y - a.y) * (b.x - a.x)) inside = !inside;
    }
    return inside;
  }

  function contourPath(loops, normalizeWinding = false) {
    const path = new Path2D();
    for (const loop of loops || []) {
      if (!loop.length) continue;
      let points = loop;
      if (normalizeWinding) {
        const area = loop.reduce((sum, point, index) => {
          const next = loop[(index + 1) % loop.length];
          return sum + point.x * next.y - next.x * point.y;
        }, 0);
        const depth = loops.reduce((count, other) => count
          + Number(other !== loop && pointInContourLoop(loop[0].x, loop[0].y, other)), 0);
        const wantsPositiveArea = depth % 2 === 0;
        if ((area > 0) !== wantsPositiveArea) points = [...loop].reverse();
      }
      path.moveTo(points[0].x, points[0].y);
      for (let index = 1; index < points.length; index += 1) path.lineTo(points[index].x, points[index].y);
      path.closePath();
    }
    return path;
  }

  let internalFlowCache = null;

  function internalFlowState(mask, w, h, seed, progress) {
    const columns = 160;
    const rows = Math.max(72, Math.round(columns * h / w));
    const key = `${seed}:${w}:${h}:${columns}:${rows}`;
    if (!internalFlowCache || internalFlowCache.key !== key || progress < internalFlowCache.progress) {
      internalFlowCache?.rustLbm?.dispose?.();
      const grid = buildMaskGrid(mask, w, h, columns, rows);
      grid.active = grid.active.slice();
      const numeralCells = grid.active.slice();
      const rawComponents = connectedGridComponents(grid.active, columns, rows)
        .sort((left, right) => Math.min(...left.map((cell) => cell % columns))
          - Math.min(...right.map((cell) => cell % columns)));
      const componentStats = rawComponents.map((cells, index) => {
        const xs = cells.map((cell) => cell % columns);
        const ys = cells.map((cell) => Math.floor(cell / columns));
        const left = Math.min(...xs);
        const right = Math.max(...xs);
        const top = Math.min(...ys);
        const bottom = Math.max(...ys);
        return {
          index,
          cells,
          left,
          right,
          top,
          bottom,
          cx: (left + right + 1) * 0.5,
          cy: (top + bottom + 1) * 0.5,
          rx: Math.max(1.5, (right - left + 1) * 0.5),
          ry: Math.max(1.5, (bottom - top + 1) * 0.5)
        };
      });
      const pipeId = new Int16Array(grid.active.length);
      pipeId.fill(-1);
      const manifoldCells = new Uint8Array(grid.active.length);
      const inlet = new Uint8Array(grid.active.length);
      const outlet = new Uint8Array(grid.active.length);
      const numeralComponents = componentStats;
      const componentForCell = new Int16Array(grid.active.length);
      componentForCell.fill(-1);
      for (const component of numeralComponents) {
        for (const cell of component.cells) componentForCell[cell] = component.index;
      }
      const chooseConnectionPair = (component) => {
        const topCandidates = component.cells.filter((cell) => {
          const y = Math.floor(cell / columns);
          return y <= component.top + 2
            && (y === 0 || componentForCell[cell - columns] !== component.index);
        });
        const bottomCandidates = component.cells.filter((cell) => {
          const y = Math.floor(cell / columns);
          return y >= component.bottom - 2
            && (y === rows - 1 || componentForCell[cell + columns] !== component.index);
        });
        let best = null;
        for (const topCell of topCandidates) {
          const distances = intrinsicDistances(
            componentForCell,
            component.index,
            topCell,
            columns,
            rows
          ).distance;
          for (const bottomCell of bottomCandidates) {
            const distance = distances[bottomCell];
            if (distance < 0) continue;
            if (!best || distance > best.distance
              || (distance === best.distance
                && (topCell < best.topCell
                  || (topCell === best.topCell && bottomCell < best.bottomCell)))) {
              best = { topCell, bottomCell, distance };
            }
          }
        }
        return best || {
          topCell: component.cells[0],
          bottomCell: component.cells.at(-1),
          distance: 0
        };
      };
      const connectionPairs = numeralComponents.map(chooseConnectionPair);
      const minimumDigitTop = Math.min(...numeralComponents.map((component) => component.top));
      const maximumDigitBottom = Math.max(...numeralComponents.map((component) => component.bottom));
      const supplyRow = Math.max(7, minimumDigitTop - 9);
      const returnRow = Math.min(rows - 8, maximumDigitBottom + 9);
      const trunkCenter = Math.round(mask.bounds.cx / w * columns);
      const trunkHalfWidth = 3;
      const markRectangle = (left, right, top, bottom, id = -2) => {
        for (let y = Math.max(0, top); y <= Math.min(rows - 1, bottom); y += 1) {
          for (let x = Math.max(0, left); x <= Math.min(columns - 1, right); x += 1) {
            const cell = y * columns + x;
            grid.active[cell] = 1;
            manifoldCells[cell] = 1;
            if (pipeId[cell] < 0) pipeId[cell] = id;
          }
        }
      };
      const channelForEndpoint = (cell, manifoldRow, pipeIndex, inletSide) => {
        const x = cell % columns;
        const y = Math.floor(cell / columns);
        const inward = inletSide ? 1 : -1;
        // Fit a local inscribed circle within one small neighborhood of the
        // endpoint. Measuring inward avoids sizing a bore from the single
        // raster cell at a rounded tip or from the whole glyph width.
        let radiusSquared = 0;
        let centerX = x;
        let centerY = y;
        for (let depth = 2; depth <= 8; depth += 1) {
          const cy = y + depth * inward;
          for (let dx = -5; dx <= 5; dx += 1) {
            if (dx * dx + depth * depth > 36) continue;
            const cx = x + dx;
            if (cx < 0 || cx >= columns || cy < 0 || cy >= rows
                || componentForCell[cy * columns + cx] !== pipeIndex) continue;
            const fullCap = [-1, 0, 1].every(offset => {
              const capX = cx + offset;
              const capCell = cy * columns + capX;
              return capX >= 0 && capX < columns
                && componentForCell[capCell] === pipeIndex
                && (!grid.mesh?.full || grid.mesh.full[capCell]);
            });
            if (!fullCap) continue;
            let clearance = 6 ** 2;
            for (let sy = cy - 6; sy <= cy + 6; sy += 1) {
              for (let sx = cx - 6; sx <= cx + 6; sx += 1) {
                if (sx >= 0 && sx < columns && sy >= 0 && sy < rows
                    && componentForCell[sy * columns + sx] === pipeIndex) continue;
                const a = Math.max(0, Math.abs(sx - cx) - 0.5);
                const b = Math.max(0, Math.abs(sy - cy) - 0.5);
                clearance = Math.min(clearance, a * a + b * b);
              }
            }
            if (clearance > radiusSquared
              || (clearance === radiusSquared && Math.abs(cy - y) > Math.abs(centerY - y))) {
              radiusSquared = clearance;
              centerX = cx;
              centerY = cy;
            }
          }
        }
        if (centerY === y) centerY = y + 2 * inward;
        const localStrokeWidth = 2 * Math.sqrt(radiusSquared);
        // Keep at least two fluid cells across a branch. A single cell
        // offers no independent interior and wall-adjacent flow samples.
        const bore = Math.max(2, Math.min(3, Math.floor(0.72 * localStrokeWidth)));
        const left = centerX - Math.floor(bore / 2);
        const right = left + bore - 1;
        markRectangle(left, right, Math.min(centerY, manifoldRow), Math.max(centerY, manifoldRow), pipeIndex);
        const terminalCapInsideNumeral = Array.from({ length: bore }, (_, offset) => {
          const capCell = centerY * columns + left + offset;
          return Boolean(numeralCells[capCell] && (!grid.mesh?.full || grid.mesh.full[capCell]));
        }).every(Boolean);
        return {
          left,
          right,
          localStrokeWidth,
          joinRow: y,
          terminalRow: centerY,
          terminalDepthCells: Math.abs(centerY - y),
          terminalCapInsideNumeral,
          manifoldRow,
          sectionRow: inletSide
            ? Math.min(rows - 1, manifoldRow + 3)
            : Math.max(0, manifoldRow - 3)
        };
      };
      for (const [index, component] of numeralComponents.entries()) {
        for (const cell of component.cells) pipeId[cell] = index;
      }
      const pipes = numeralComponents.map((component, index) => {
        const pair = connectionPairs[index];
        return {
          index,
          component,
          geodesicConnectionDistanceCells: pair.distance,
          inletCell: pair.topCell,
          outletCell: pair.bottomCell,
          inletExtension: channelForEndpoint(pair.topCell, supplyRow, index, true),
          outletExtension: channelForEndpoint(pair.bottomCell, returnRow, index, false)
        };
      });
      const headerBounds = extension => ({
        left: Math.min(trunkCenter - trunkHalfWidth, ...pipes.map(pipe => pipe[extension].left)),
        right: Math.max(trunkCenter + trunkHalfWidth, ...pipes.map(pipe => pipe[extension].right))
      });
      // Each header turns at its own outer branch walls. A shared width
      // would carry a blind stub wherever the opposite header reaches farther.
      const supplyHeader = headerBounds("inletExtension");
      const returnHeader = headerBounds("outletExtension");
      markRectangle(supplyHeader.left, supplyHeader.right, supplyRow - 2, supplyRow + 2);
      markRectangle(returnHeader.left, returnHeader.right, returnRow - 2, returnRow + 2);
      markRectangle(trunkCenter - trunkHalfWidth, trunkCenter + trunkHalfWidth, 0, supplyRow + 2);
      markRectangle(trunkCenter - trunkHalfWidth, trunkCenter + trunkHalfWidth, returnRow - 2, rows - 1);
      for (let x = trunkCenter - trunkHalfWidth; x <= trunkCenter + trunkHalfWidth; x += 1) {
        inlet[x] = 1;
        outlet[(rows - 1) * columns + x] = 1;
      }
      const wall = manifoldWalls(manifoldCells, columns, rows, w / columns, h / rows);
      wall.numeralPath = contourPath(mask.contours);
      const flowMesh = NumeralGeometry.withGridRegion(grid.mesh, manifoldCells);
      wall.domainPath = NumeralGeometry.meshPath(flowMesh);
      const insideNumeral = NumeralGeometry.prepareContains(mask.contours);
      const insideFluid = (x, y) => {
        const column = Math.floor(x / flowMesh.cellWidth);
        const row = Math.floor(Math.min(h - 1e-7, Math.max(0, y)) / flowMesh.cellHeight);
        return column >= 0 && column < columns
          && (flowMesh.full[row * columns + column] || insideNumeral(x, y));
      };
      const lineClearance = 0.85;
      wall.containsStreamline = (x, y) => insideFluid(x, y)
        && insideFluid(x + lineClearance, y) && insideFluid(x - lineClearance, y)
        && insideFluid(x, y + lineClearance) && insideFluid(x, y - lineClearance);

      wall.outsideManifoldPath = new Path2D();
      wall.outsideManifoldPath.rect(-1, -1, w + 2, h + 2);
      wall.outsideManifoldPath.addPath(wall.fluidPath);
      const headerProtrusionCells = [[supplyRow, supplyHeader], [returnRow, returnHeader]].map(([row, bounds]) => {
        let count = 0;
        for (let y = row - 2; y <= row + 2; y++) {
          for (let x = 0; x < columns; x++) {
            if ((x < bounds.left || x > bounds.right) && grid.active[y * columns + x]) count++;
          }
        }
        return count;
      });
      const fluidComponents = connectedGridComponents(grid.active, columns, rows);
      const edgeConnectedPipeCount = fluidComponents.filter((cells) => {
        let touchesTop = false;
        let touchesBottom = false;
        for (const cell of cells) {
          const y = Math.floor(cell / columns);
          touchesTop ||= y === 0;
          touchesBottom ||= y === rows - 1;
        }
        return touchesTop && touchesBottom;
      }).length;
      const populations = new Float32Array(grid.active.length * 9);
      for (let cell = 0; cell < grid.active.length; cell += 1) {
        if (!grid.active[cell]) continue;
        for (let direction = 0; direction < 9; direction += 1) {
          populations[cell * 9 + direction] = lbmEquilibrium(direction, 1, 0, 0);
        }
      }
      internalFlowCache = {
        key,
        ...grid,
        populations,
        nextPopulations: new Float32Array(populations.length),
        postCollision: new Float32Array(populations.length),
        inlet,
        outlet,
        punctuation: new Uint8Array(grid.active.length),
        numeralCells,
        manifoldCells,
        flowMesh,
        pipeId,
        pipes,
        manifold: {
          supplyRow,
          returnRow,
          trunkLeft: trunkCenter - trunkHalfWidth,
          trunkRight: trunkCenter + trunkHalfWidth,
          supplyHeader,
          returnHeader,
          headerProtrusionCells,
          wall
        },
        networkComponentCount: fluidComponents.length,
        edgeConnectedPipeCount,
        velocityX: new Float32Array(grid.active.length),
        velocityY: new Float32Array(grid.active.length),
        density: new Float32Array(grid.active.length),
        step: 0,
        progress: 0,
        inletVelocity: 0
      };
      internalFlowCache.rustLbm = Kernels?.createInternalLbm?.(
        populations, grid.active, inlet, outlet
      ) ?? null;
    }

    const targetStep = Math.floor(Core.clamp(progress) * 900);
    const relaxationTime = 0.535;
    if (internalFlowCache.rustLbm && internalFlowCache.step < targetStep) {
      const steps = targetStep - internalFlowCache.step;
      internalFlowCache.rustLbm.advance({
        columns, rows, startStep: internalFlowCache.step, steps, relaxationTime,
        maximumInletVelocity: 0.064
      });
      internalFlowCache.velocityX = internalFlowCache.rustLbm.velocityX;
      internalFlowCache.velocityY = internalFlowCache.rustLbm.velocityY;
      internalFlowCache.density = internalFlowCache.rustLbm.density;
      internalFlowCache.step = targetStep;
      internalFlowCache.inletVelocity = 0.064 * Core.smoothstep(0, 600, Math.max(0, targetStep - 1));
    }
    while (!internalFlowCache.rustLbm && internalFlowCache.step < targetStep) {
      const ramp = Core.smoothstep(0, 600, internalFlowCache.step);
      const inletVelocity = 0.064 * ramp;
      internalFlowCache.inletVelocity = inletVelocity;
      advanceLbm(internalFlowCache, {
        relaxationTime,
        isFluid: (cell) => Boolean(internalFlowCache.active[cell]),
        openBoundary: (x, y) => (y === 0 && internalFlowCache.inlet[x])
          || (y === rows - 1 && internalFlowCache.outlet[y * columns + x]),
        velocityOverride: (_x, _y, cell) => {
          if (internalFlowCache.inlet[cell]) return { x: 0, y: inletVelocity, density: 1 };
          return null;
        },
        applyBoundaries: (next) => {
          for (let cell = 0; cell < internalFlowCache.active.length; cell += 1) {
            if (internalFlowCache.inlet[cell]) {
              for (let direction = 0; direction < 9; direction += 1) {
                next[cell * 9 + direction] = lbmEquilibrium(direction, 1, 0, inletVelocity);
              }
            } else if (internalFlowCache.outlet[cell]) {
              const source = cell - columns;
              for (let direction = 0; direction < 9; direction += 1) {
                next[cell * 9 + direction] = next[source * 9 + direction];
              }
            }
          }
        }
      });
      internalFlowCache.step += 1;
    }
    internalFlowCache.progress = progress;
    return internalFlowCache;
  }

  function drawInternalFlow(env) {
    const { ctx, w, h, progress, mask, seed } = env;
    prepareScene(env, "internalflow");
    const state = internalFlowState(mask, w, h, seed, progress);
    if (env.geometry) Object.assign(env.geometry, {
      domainMesh: state.flowMesh, edgeWidth: wallLineWidth
    });
    const cellWidth = w / state.columns;
    const cellHeight = h / state.rows;
    const kinematicViscosity = (0.535 - 0.5) / 3;
    const hydraulicDiameter = Math.max(5, mask.bounds.height / h * state.rows * 0.08);
    const reynolds = state.inletVelocity * hydraulicDiameter / kinematicViscosity;
    let maximumVorticity = 0;
    const swirlLimit = 0.026;
    const slow = rgbChannels(COLORS.rampNeutral);
    const clockwise = rgbChannels(COLORS.rampHigh);
    const counterclockwise = rgbChannels(COLORS.rampLow);
    const speedHighlight = rgbChannels(COLORS.paper);
    env.legend = signedLegend("Vorticity (lattice)", swirlLimit,
      [[0, COLORS.rampLow], [0.5, COLORS.rampNeutral], [1, COLORS.rampHigh]],
      "Speed also brightens the field");
    const { canvas: fieldCanvas, context: fieldContext, image } = lbmRaster(state);
    ctx.save();
    for (let y = 0; y < state.rows; y += 1) {
      for (let x = 0; x < state.columns; x += 1) {
        const cell = y * state.columns + x;
        if (!state.active[cell]) continue;
        const interior = x > 0 && x < state.columns - 1 && y > 0 && y < state.rows - 1;
        const west = cell - 1;
        const east = cell + 1;
        const north = cell - state.columns;
        const south = cell + state.columns;
        const vorticity = interior && state.active[west] && state.active[east]
          && state.active[north] && state.active[south]
          ? 0.5 * ((state.velocityY[east] - state.velocityY[west])
            - (state.velocityX[south] - state.velocityX[north]))
          : 0;
        maximumVorticity = Math.max(maximumVorticity, Math.abs(vorticity));
        const speed = Math.hypot(state.velocityX[cell], state.velocityY[cell]);
        const speedLevel = Core.clamp(speed / 0.065);
        const swirl = Core.clamp(Math.abs(vorticity) / swirlLimit);
        const endpoint = vorticity >= 0 ? clockwise : counterclockwise;
        const color = slow.map((channel, i) => lerp(channel, endpoint[i], swirl));
        const offset = cell * 4;
        image.data[offset] = Math.round(lerp(color[0], speedHighlight[0], speedLevel * 0.3));
        image.data[offset + 1] = Math.round(lerp(color[1], speedHighlight[1], speedLevel * 0.3));
        image.data[offset + 2] = Math.round(lerp(color[2], speedHighlight[2], speedLevel * 0.3));
        image.data[offset + 3] = Math.round(10 + speedLevel * 82 + swirl * 22);
      }
    }
    NumeralGeometry.extendFieldToWall(state.flowMesh, image);
    fieldContext.putImageData(image, 0, 0);
    const { wall } = state.manifold;
    NumeralGeometry.paintConformingRaster(ctx, fieldCanvas, state.flowMesh, w, h);

    ctx.strokeStyle = rgba(COLORS.outline, 0.58);
    ctx.lineWidth = wallLineWidth;
    ctx.save();
    NumeralGeometry.trace(ctx, mask.contours, w, h, true);
    ctx.clip("evenodd");
    ctx.beginPath();
    for (const { start, axis } of wall.horizontal) {
      ctx.moveTo(start * cellWidth, axis * cellHeight);
      ctx.lineTo((start + 1) * cellWidth, axis * cellHeight);
    }
    for (const { start, axis } of wall.vertical) {
      ctx.moveTo(axis * cellWidth, start * cellHeight);
      ctx.lineTo(axis * cellWidth, (start + 1) * cellHeight);
    }
    ctx.stroke();
    ctx.restore();
    ctx.save();
    ctx.clip(wall.outsideManifoldPath, "evenodd");
    ctx.stroke(wall.numeralPath);
    ctx.restore();

    ctx.fillStyle = rgba(COLORS.paper, 0.13);
    for (let cell = 0; cell < state.punctuation.length; cell += 1) {
      if (!state.punctuation[cell]) continue;
      const x = cell % state.columns;
      const y = Math.floor(cell / state.columns);
      ctx.fillRect(x * cellWidth, y * cellHeight, cellWidth + 0.4, cellHeight + 0.4);
    }
    drawGridBoundary(
      ctx,
      state.punctuation,
      state.columns,
      state.rows,
      cellWidth,
      cellHeight,
      () => rgba(COLORS.paper, 0.42)
    );

    ctx.lineWidth = wallLineWidth;
    for (let cell = 0; cell < state.active.length; cell += 1) {
      const x = cell % state.columns;
      const y = Math.floor(cell / state.columns);
      if (state.inlet[cell] && !state.active[cell - state.columns]) {
        ctx.strokeStyle = rgba(COLORS.rampLow, 0.78);
        line(ctx, x * cellWidth, y * cellHeight, (x + 1) * cellWidth, y * cellHeight);
      }
      if (state.outlet[cell] && !state.active[cell + state.columns]) {
        ctx.strokeStyle = rgba(COLORS.rampHigh, 0.78);
        line(ctx, x * cellWidth, (y + 1) * cellHeight, (x + 1) * cellWidth, (y + 1) * cellHeight);
      }
    }

    const inletCells = [];
    for (let cell = 0; cell < state.inlet.length; cell += 1) if (state.inlet[cell]) inletCells.push(cell);
    const stride = Math.max(1, Math.ceil(inletCells.length / 32));
    const streamlineSeeds = inletCells
      .filter((_, index) => index % stride === 0)
      .map((cell) => ({
        x: ((cell % state.columns) + 0.5) * cellWidth,
        y: 0.5 * cellHeight
      }));
    const trunkSeedCount = streamlineSeeds.length;
    const branchInletSeeds = [];
    for (const pipe of state.pipes) {
      const extension = pipe.inletExtension;
      for (let index = 0; index < 3; index += 1) {
        branchInletSeeds.push({
          x: lerp(
            extension.left + 0.65,
            extension.right + 0.35,
            (index + 0.5) / 3
          ) * cellWidth,
          y: extension.sectionRow * cellHeight
        });
      }
    }
    const lowerReturnSeeds = [];
    for (const pipe of state.pipes) {
      const extension = pipe.outletExtension;
      const seedCount = 2;
      for (let index = 0; index < seedCount; index += 1) {
        lowerReturnSeeds.push({
          x: lerp(
            extension.left + 0.7,
            extension.right + 0.3,
            (index + 0.5) / seedCount
          ) * cellWidth,
          y: Math.min(state.rows - 2, extension.joinRow + 1.5) * cellHeight
        });
      }
    }
    streamlineSeeds.push(...branchInletSeeds, ...lowerReturnSeeds);
    ctx.save();
    ctx.clip(wall.domainPath);
    drawIntegralCurves(
      ctx,
      streamlineSeeds,
      (x, y) => sampleLbmVelocity(state, x, y, w, h, (cell) => Boolean(state.active[cell])),
      {
        width: w,
        height: h,
        stepSize: 2.1,
        contains: wall.containsStreamline,
        maximumSteps: Math.ceil(3 * (w + h) / 2.1),
        minimumMagnitude: 0.00035,
        lineWidth: 1.15,
        strokeStyle: (index) => {
          if (index >= trunkSeedCount && index < trunkSeedCount + branchInletSeeds.length) {
            return rgba(COLORS.rampHigh, 0.62);
          }
          if (index >= trunkSeedCount + branchInletSeeds.length) return rgba(COLORS.rampLow, 0.5);
          return index % 4 === 0 ? rgba(COLORS.rampNeutral, 0.68) : rgba(COLORS.paper, 0.42);
        }
      }
    );
    ctx.restore();
    ctx.restore();
    const meanBoundarySpeed = (boundary) => {
      let speedSum = 0;
      let count = 0;
      for (let cell = 0; cell < boundary.length; cell += 1) {
        if (!boundary[cell]) continue;
        speedSum += Math.hypot(state.velocityX[cell], state.velocityY[cell]);
        count += 1;
      }
      return count ? speedSum / count : 0;
    };
    const sectionFlux = (left, right, row) => {
      let velocityFlux = 0;
      let massFlux = 0;
      let cellCount = 0;
      for (let x = left; x <= right; x += 1) {
        const cell = row * state.columns + x;
        if (!state.active[cell]) continue;
        velocityFlux += state.velocityY[cell];
        massFlux += state.density[cell] * state.velocityY[cell];
        cellCount += 1;
      }
      return { row, cellCount, velocityFlux, massFlux };
    };
    const branchInletSections = state.pipes.map((pipe) => sectionFlux(
      pipe.inletExtension.left,
      pipe.inletExtension.right,
      pipe.inletExtension.sectionRow
    ));
    const branchOutletSections = state.pipes.map((pipe) => sectionFlux(
      pipe.outletExtension.left,
      pipe.outletExtension.right,
      pipe.outletExtension.sectionRow
    ));
    const supplySection = sectionFlux(
      state.manifold.trunkLeft,
      state.manifold.trunkRight,
      Math.max(1, state.manifold.supplyRow - 3)
    );
    const returnSection = sectionFlux(
      state.manifold.trunkLeft,
      state.manifold.trunkRight,
      Math.min(state.rows - 2, state.manifold.returnRow + 3)
    );
    const branchInletMassFluxSum = branchInletSections
      .reduce((sum, section) => sum + section.massFlux, 0);
    const branchOutletMassFluxSum = branchOutletSections
      .reduce((sum, section) => sum + section.massFlux, 0);
    let returnTrunkSpeedSum = 0;
    let returnTrunkCellCount = 0;
    for (let y = state.manifold.returnRow + 3; y < state.rows; y += 1) {
      for (let x = state.manifold.trunkLeft; x <= state.manifold.trunkRight; x += 1) {
        const cell = y * state.columns + x;
        if (!state.active[cell]) continue;
        returnTrunkSpeedSum += Math.hypot(state.velocityX[cell], state.velocityY[cell]);
        returnTrunkCellCount += 1;
      }
    }
    let punctuationCellCount = 0;
    let punctuationFluidOverlap = 0;
    for (let cell = 0; cell < state.punctuation.length; cell += 1) {
      punctuationCellCount += state.punctuation[cell];
      if (state.punctuation[cell] && state.active[cell]) punctuationFluidOverlap += 1;
    }
    simulationTelemetry.internalflow = {
      pipeCount: state.pipes.length,
      edgeConnectedPipeCount: state.edgeConnectedPipeCount,
      networkComponentCount: state.networkComponentCount,
      manifoldTopology: "one-supply-four-distal-digit-branches-one-return",
      inletEdgeCellCount: inletCells.length,
      outletEdgeCellCount: state.outlet.reduce((sum, value) => sum + value, 0),
      inletMeanSpeed: meanBoundarySpeed(state.inlet),
      outletMeanSpeed: meanBoundarySpeed(state.outlet),
      returnTrunkMeanSpeed: returnTrunkCellCount
        ? returnTrunkSpeedSum / returnTrunkCellCount : 0,
      branchInletVisibleSeedCount: branchInletSeeds.length,
      lowerReturnVisibleSeedCount: lowerReturnSeeds.length,
      geodesicConnectionDistancesCells: state.pipes
        .map((pipe) => pipe.geodesicConnectionDistanceCells),
      portFluxBasis: "single-state density-weighted section flux rho*u_y",
      branchInletWidthsCells: state.pipes.map(({ inletExtension }) => inletExtension.right - inletExtension.left + 1),
      branchOutletWidthsCells: state.pipes.map(({ outletExtension }) => outletExtension.right - outletExtension.left + 1),
      branchInletTerminalDepthCells: state.pipes.map(({ inletExtension }) => inletExtension.terminalDepthCells),
      branchOutletTerminalDepthCells: state.pipes.map(({ outletExtension }) => outletExtension.terminalDepthCells),
      terminalCapsInsideNumerals: state.pipes.flatMap(({ inletExtension, outletExtension }) => [
        inletExtension.terminalCapInsideNumeral,
        outletExtension.terminalCapInsideNumeral
      ]),
      inletLocalStrokeWidthsCells: state.pipes.map(({ inletExtension }) => inletExtension.localStrokeWidth),
      outletLocalStrokeWidthsCells: state.pipes.map(({ outletExtension }) => outletExtension.localStrokeWidth),
      branchInletMassFluxes: branchInletSections.map((section) => section.massFlux),
      branchOutletMassFluxes: branchOutletSections.map((section) => section.massFlux),
      trunkSupplyMassFlux: supplySection.massFlux,
      trunkReturnMassFlux: returnSection.massFlux,
      branchInletMassFluxSum,
      branchOutletMassFluxSum,
      upperPortResidual: supplySection.massFlux - branchInletMassFluxSum,
      lowerPortResidual: branchOutletMassFluxSum - returnSection.massFlux,
      overallPortResidual: supplySection.massFlux - returnSection.massFlux,
      globalMassConservationVerified: false,
      manifoldHeaderExtents: [state.manifold.supplyHeader, state.manifold.returnHeader],
      manifoldHeaderProtrusionCells: state.manifold.headerProtrusionCells,
      manifoldCornerStyle: "rectilinear-apparatus-conforming-numeral-ports",
      numeralWallGeometry: "canonical-conforming-contour",
      domainClipGeometry: "solver-cut-cells-plus-manifold",
      boundaryScheme: "halfway-bounce-back",
      punctuationCellCount,
      punctuationFluidOverlap,
      separatorRendered: false,
      solverBackend: state.rustLbm?.backend ?? "javascript"
    };
    return `D2Q9 LATTICE–BOLTZMANN · SINGLE SUPPLY → FOUR DISTAL NUMERAL PATHS → SINGLE RETURN · BLANK SEPARATOR\nRe ${reynolds.toFixed(0)} · UIN ${(state.inletVelocity * 28).toFixed(2)} m/s · ΣṁBRANCH ${branchInletMassFluxSum.toFixed(3)} · ṁTRUNK ${supplySection.massFlux.toFixed(3)} · |ω|max ${maximumVorticity.toFixed(3)}`;
  }

  function lattice(mask, step, points = mask.points(step)) {
    const byKey = new Map();
    for (const point of points) byKey.set(`${point.gx}:${point.gy}`, point);
    const components = [];
    const visited = new Set();
    const connectivity = [
      [-1, -1], [0, -1], [1, -1],
      [-1, 0], [1, 0],
      [-1, 1], [0, 1], [1, 1]
    ];
    for (const origin of points) {
      const originKey = `${origin.gx}:${origin.gy}`;
      if (visited.has(originKey)) continue;
      const componentPoints = [];
      const queue = [origin];
      visited.add(originKey);
      while (queue.length) {
        const point = queue.pop();
        componentPoints.push(point);
        for (const [dx, dy] of connectivity) {
          const key = `${point.gx + dx}:${point.gy + dy}`;
          const neighbor = byKey.get(key);
          if (!neighbor || visited.has(key)) continue;
          visited.add(key);
          queue.push(neighbor);
        }
      }
      const left = Math.min(...componentPoints.map((point) => point.x));
      const right = Math.max(...componentPoints.map((point) => point.x));
      const top = Math.min(...componentPoints.map((point) => point.y));
      const bottom = Math.max(...componentPoints.map((point) => point.y));
      const component = {
        index: components.length,
        points: componentPoints,
        left,
        right,
        top,
        bottom,
        width: Math.max(step, right - left),
        height: Math.max(step, bottom - top),
        cx: (left + right) * 0.5,
        cy: (top + bottom) * 0.5
      };
      for (const point of componentPoints) point.component = component;
      components.push(component);
    }
    const bonds = [];
    const offsets = [[1, 0], [0, 1], [1, 1], [1, -1]];
    for (const point of points) {
      for (const [dx, dy] of offsets) {
        const neighbor = byKey.get(`${point.gx + dx}:${point.gy + dy}`);
        if (neighbor) bonds.push([point, neighbor]);
      }
    }
    const faces = [];
    for (const point of points) {
      const right = byKey.get(`${point.gx + 1}:${point.gy}`);
      const down = byKey.get(`${point.gx}:${point.gy + 1}`);
      const diagonal = byKey.get(`${point.gx + 1}:${point.gy + 1}`);
      if (right && down && diagonal) faces.push([point, right, diagonal, down]);
    }
    return { points, bonds, faces, components };
  }

  let structuralSolverCache = null;
  let fractureSolverCache = null;

  function createMechanicalSolver(mask, bounds, seed, w, h, kind) {
    const curvedStructuralSkin = kind === "structural" && !mask.negativeSpace;
    const viewportStep = curvedStructuralSkin
      ? Math.max(9, Math.round(Math.min(w, h) / 76))
      : Math.max(12, Math.round(Math.min(w, h) / 56));
    // Keep at least three samples across the font's 0.16 em cutter stroke.
    const fontSize = (mask.voidMask ?? mask).fontSize;
    const fontStep = fontSize
      ? Math.max(curvedStructuralSkin ? 2 : 3, Math.round(fontSize / (curvedStructuralSkin ? 30 : 23)))
      : viewportStep;
    const step = Math.min(viewportStep, fontStep);
    const mesh = lattice(mask, step);
    const pointIndex = new Map();
    const primaryComponent = mesh.components.reduce((largest, component) => (
      !largest || component.points.length > largest.points.length ? component : largest
    ), null);
    const islandComponents = mask.negativeSpace && primaryComponent
      ? mesh.components.filter((component) => component !== primaryComponent)
      : [];
    const loadedComponents = mask.negativeSpace && primaryComponent
      ? [primaryComponent]
      : mesh.components.filter((component) => component.height >= bounds.height * 0.34);
    const loaded = new Set((mask.negativeSpace ? mesh.components : loadedComponents).map((component) => component.index));
    const count = mesh.points.length;
    const restX = new Float64Array(count);
    const restY = new Float64Array(count);
    const x = new Float64Array(count);
    const y = new Float64Array(count);
    const fixedX = new Uint8Array(count);
    const fixedY = new Uint8Array(count);
    const targetX = new Float64Array(count);
    const targetY = new Float64Array(count);

    for (let index = 0; index < count; index += 1) {
      const point = mesh.points[index];
      pointIndex.set(point, index);
      const component = point.component;
      let px = point.x;
      if (kind === "structural" && loaded.has(component.index)) {
        const yn = Core.clamp((point.y - component.top) / Math.max(1, component.height));
        const direction = seeded(seed, component.index, "lattice-imperfection") < 0.5 ? -1 : 1;
        px += direction * component.height * 0.006 * Math.sin(Math.PI * yn);
      }
      restX[index] = px;
      restY[index] = point.y;
    }
    const contourFit = globalThis.NumeralGeometry?.fitLattice(mesh.points, restX, restY, mask, step);
    const structuralBoundaryIndices = [];
    if (!mask.negativeSpace) {
      const byGrid = new Map(mesh.points.map((point, index) => [`${point.gx}:${point.gy}`, index]));
      for (let index = 0; index < mesh.points.length; index += 1) {
        const { gx, gy } = mesh.points[index];
        if ([[gx - 1, gy], [gx + 1, gy], [gx, gy - 1], [gx, gy + 1]]
          .some(([x, y]) => !byGrid.has(`${x}:${y}`))) structuralBoundaryIndices.push(index);
      }
    }
    x.set(restX);
    y.set(restY);
    targetX.set(restX);
    targetY.set(restY);

    const strutPairs = [];
    if (mask.negativeSpace && primaryComponent) {
      const directions = [0, TAU / 3, TAU * 2 / 3];
      for (const island of islandComponents) {
        const used = new Set();
        for (const angle of directions) {
          const directionX = Math.cos(angle);
          const directionY = Math.sin(angle);
          let best = null;
          for (const islandPoint of island.points) {
            for (const outerPoint of primaryComponent.points) {
              const dx = outerPoint.x - islandPoint.x;
              const dy = outerPoint.y - islandPoint.y;
              const distance = Math.hypot(dx, dy);
              if (distance < step * 1.2) continue;
              const alignment = (dx * directionX + dy * directionY) / distance;
              if (alignment < 0.58) continue;
              const score = distance * (1 + (1 - alignment) * 0.8);
              if (!best || score < best.score) best = { islandPoint, outerPoint, score };
            }
          }
          if (!best) continue;
          const key = `${best.islandPoint.gx}:${best.islandPoint.gy}-${best.outerPoint.gx}:${best.outerPoint.gy}`;
          if (used.has(key)) continue;
          used.add(key);
          strutPairs.push([best.islandPoint, best.outerPoint]);
        }
      }
    }

    const constraints = [];
    for (const component of loadedComponents) {
      const top = [];
      const bottom = [];
      for (const point of component.points) {
        const index = pointIndex.get(point);
        if (point.y <= component.top + step * 0.8) top.push(index);
        if (point.y >= component.bottom - step * 0.8) bottom.push(index);
      }
      constraints.push({ component, top, bottom });
    }

    const bondPairs = [
      ...mesh.bonds.map((pair) => ({ pair, strut: false })),
      ...strutPairs.map((pair) => ({ pair, strut: true }))
    ];
    const fracturePathFor = (component, negativeSpace = false) => {
      const index = negativeSpace ? 0 : component.index;
      const reference = negativeSpace ? bounds : component;
      const base = reference.top + reference.height
        * (0.34 + 0.32 * seeded(seed, index, negativeSpace ? "void-path-height" : "cohesive-plane"));
      return {
        component: index,
        base,
        slope: (seeded(seed, index, negativeSpace ? "void-path-slope" : "cohesive-slope") - 0.5)
          * reference.height * (negativeSpace ? 0.18 : 0.22),
        amplitude: reference.height * (negativeSpace ? 0.025 : 0.035)
          * (0.45 + seeded(seed, index, negativeSpace ? "void-path-amplitude" : "cohesive-amplitude")),
        frequency: 0.72 + 1.25 * seeded(seed, index, negativeSpace ? "void-path-frequency" : "cohesive-frequency"),
        phase: TAU * seeded(seed, index, negativeSpace ? "void-path-phase" : "cohesive-phase"),
        initiationX: reference.left + reference.width
          * (0.07 + 0.86 * seeded(seed, index, negativeSpace ? "void-notch-x" : "notch-x")),
        secondary: seeded(seed, index, negativeSpace ? "void-secondary-notch" : "secondary-notch") > 0.57,
        secondaryX: reference.left + reference.width
          * (0.07 + 0.86 * seeded(seed, index, negativeSpace ? "void-secondary-x" : "secondary-notch-x")),
        toughness: 0.72 + 0.58 * seeded(seed, index, negativeSpace ? "void-toughness" : "specimen-toughness"),
        left: reference.left,
        width: reference.width
      };
    };
    const fracturePaths = new Map();
    if (kind === "fracture") {
      if (mask.negativeSpace) fracturePaths.set(0, fracturePathFor(primaryComponent, true));
      else for (const component of loadedComponents) fracturePaths.set(component.index, fracturePathFor(component));
    }
    const pathY = (path, px) => {
      const xn = Core.clamp((px - path.left) / Math.max(step, path.width));
      return path.base + path.slope * (xn - 0.5)
        + path.amplitude * Math.sin(TAU * path.frequency * xn + path.phase);
    };
    const bonds = bondPairs.map(({ pair: [a, b], strut }, index) => {
      const ia = pointIndex.get(a);
      const ib = pointIndex.get(b);
      const dx = restX[ib] - restX[ia];
      const dy = restY[ib] - restY[ia];
      const rest = Math.max(1e-6, Math.hypot(dx, dy));
      const component = strut && primaryComponent ? primaryComponent : a.component;
      const midpointX = (a.x + b.x) * 0.5;
      const midpointY = (a.y + b.y) * 0.5;
      let damage = 0;
      let weakSeed = false;
      let crackPath = false;
      let onset = 1;
      let failure = 2;
      if (kind === "fracture" && loaded.has(component.index)) {
        const path = fracturePaths.get(mask.negativeSpace ? 0 : component.index);
        const localNoise = seeded(seed, index, "cohesive-threshold");
        const xn = Core.clamp((midpointX - path.left) / Math.max(step, path.width));
        const correlatedNoise = 0.5 + 0.5 * Math.sin(
          TAU * (1.4 + 0.8 * path.frequency) * xn + path.phase * 0.73
        );
        const heterogeneity = 0.68 + localNoise * 0.42 + correlatedNoise * 0.26;
        const localPathY = pathY(path, midpointX);
        if (strut) {
          const crossesNotch = (a.y - pathY(path, a.x)) * (b.y - pathY(path, b.x)) <= 0;
          crackPath = crossesNotch;
          onset = (crossesNotch ? 0.0095 : 0.030) * heterogeneity * path.toughness;
          failure = onset + (crossesNotch ? 0.006 : 0.019) * heterogeneity * path.toughness;
        } else if (mask.negativeSpace && mask.voidMask) {
          let nearVoid = false;
          for (let sample = 0; sample < 12; sample += 1) {
            const angle = sample / 12 * TAU;
            if (mask.voidMask.contains(
              midpointX + Math.cos(angle) * step * 1.25,
              midpointY + Math.sin(angle) * step * 1.25
            )) {
              nearVoid = true;
              break;
            }
          }
          const crossesPlane = Math.abs(a.y - b.y) > step * 0.3
            && (a.y - pathY(path, a.x)) * (b.y - pathY(path, b.x)) <= 0;
          crackPath = crossesPlane;
          const crackBand = Math.exp(-Math.abs(midpointY - localPathY) / Math.max(1, step * 0.82));
          const pathFactor = Math.max(crackBand, crossesPlane ? 1 : 0);
          // A single, seeded cohesive band starts at numeral-void stress
          // concentrations and advances through the remaining ligaments. The
          // rest of every void boundary retains a substantially higher
          // strength, avoiding the nonphysical all-edge perforation pattern.
          onset = lerp(0.054, 0.0095, pathFactor) * heterogeneity * path.toughness * (nearVoid ? 0.86 : 1);
          failure = onset + lerp(0.025, 0.006, pathFactor) * heterogeneity * path.toughness;
          const notchRadius = Math.max(step * 1.6, path.width * 0.09);
          const primaryNotch = Math.abs(midpointX - path.initiationX) <= notchRadius;
          const secondaryNotch = path.secondary
            && Math.abs(midpointX - path.secondaryX) <= notchRadius * 0.72;
          if (nearVoid && pathFactor > 0.54
            && (primaryNotch || secondaryNotch)
            && seeded(seed, index, "void-notch") > (secondaryNotch ? 0.57 : 0.42)) {
            // The notch is a local strength imperfection, not an existing crack.
            // It remains fully bonded at zero load and can only open after the
            // cohesive law reaches its actual failure threshold.
            weakSeed = true;
            onset *= primaryNotch ? 0.46 : 0.62;
            failure = onset + 0.006 * heterogeneity;
          }
        } else {
          const crossesPlane = (a.y - pathY(path, a.x)) * (b.y - pathY(path, b.x)) < 0;
          const notchRadius = Math.max(step * 1.25, component.width * 0.11);
          const primaryNotch = Math.abs(midpointX - path.initiationX) <= notchRadius;
          const secondaryNotch = path.secondary
            && Math.abs(midpointX - path.secondaryX) <= notchRadius * 0.72;
          // A finite-strength seam localizes the cohesive test. The weaker
          // edge still starts with all links intact and opens under load.
          crackPath = crossesPlane;
          weakSeed = crossesPlane && (primaryNotch || secondaryNotch);
          const notchStrength = primaryNotch ? 0.0041 : 0.0061;
          onset = (weakSeed ? notchStrength : crossesPlane ? 0.0105 : 0.044) * heterogeneity * path.toughness;
          failure = onset + (weakSeed ? notchStrength : crossesPlane ? 0.0072 : 0.025) * heterogeneity * path.toughness;
        }
      }
      return {
        ia, ib, rest, component: component.index, damage, weakSeed, onset, failure,
        strain: 0, drivingStrain: 0, strut, crackPath, failureStep: null
      };
    });

    const bondByPair = new Map();
    const pairKey = (a, b) => a < b ? `${a}:${b}` : `${b}:${a}`;
    for (const bond of bonds) bondByPair.set(pairKey(bond.ia, bond.ib), bond);
    const faces = mesh.faces.map((face) => {
      const indices = face.map((point) => pointIndex.get(point));
      const edges = [
        bondByPair.get(pairKey(indices[0], indices[1])),
        bondByPair.get(pairKey(indices[1], indices[2])),
        bondByPair.get(pairKey(indices[2], indices[3])),
        bondByPair.get(pairKey(indices[3], indices[0]))
      ];
      return { indices, edges, bonds: edges.filter(Boolean) };
    });
    const facesByBond = new Map();
    for (const face of faces) {
      for (const bond of face.bonds) {
        let adjacent = facesByBond.get(bond);
        if (!adjacent) {
          adjacent = [];
          facesByBond.set(bond, adjacent);
        }
        adjacent.push(face);
      }
    }
    const voidBoundaryIndices = [];
    if (mask.negativeSpace && mask.voidMask) {
      for (let index = 0; index < mesh.points.length; index += 1) {
        const point = mesh.points[index];
        let nearVoid = false;
        for (let sample = 0; sample < 12; sample += 1) {
          const angle = sample / 12 * TAU;
          if (mask.voidMask.contains(
            point.x + Math.cos(angle) * step * 1.15,
            point.y + Math.sin(angle) * step * 1.15
          )) {
            nearVoid = true;
            break;
          }
        }
        if (nearVoid) voidBoundaryIndices.push(index);
      }
    }

    return {
      kind,
      mesh,
      gridStep: step,
      contourFit,
      structuralBoundaryIndices,
      loaded,
      loadedComponents,
      primaryComponent,
      islandComponents,
      constraints,
      restX,
      restY,
      x,
      y,
      fixedX,
      fixedY,
      targetX,
      targetY,
      bonds,
      faces,
      facesByBond,
      voidBoundaryIndices,
      strutCount: strutPairs.length,
      seededWeakBondCount: bonds.reduce((count, bond) => count + Number(bond.weakSeed), 0),
      fractureVariant: kind === "fracture" ? {
        seed,
        model: "seeded-meandering-cohesive-band-v2",
        negativeSpace: mask.negativeSpace,
        paths: [...fracturePaths.values()].map(path => ({
          component: path.component,
          base: path.base,
          slope: path.slope,
          amplitude: path.amplitude,
          frequency: path.frequency,
          initiationX: path.initiationX,
          secondary: path.secondary,
          secondaryX: path.secondaryX,
          toughness: path.toughness
        }))
      } : null,
      previousEquilibriumX: Float64Array.from(x),
      previousEquilibriumY: Float64Array.from(y),
      renderFraction: 1,
      failureEvents: [],
      firstGripDisconnectStep: null,
      disconnectStepByComponent: new Map(),
      detachedFragments: [],
      fragmentOfNode: new Int32Array(count).fill(-1),
      equilibriumVelocityX: new Float64Array(count),
      equilibriumVelocityY: new Float64Array(count),
      step: 0,
      progress: 0,
      reactionN: 0,
      topReactionN: 0,
      bottomReactionN: 0,
      reactionBalanceResidual: 0,
      forceEquilibriumResidual: 0,
      maximumStrain: 0,
      failedFraction: 0,
      endStrain: 0,
      key: `${kind}:${seed}:${w}:${h}`
    };
  }

  function applyMechanicalConstraints(state, endStrain) {
    state.fixedX.fill(0);
    state.fixedY.fill(0);
    state.targetX.set(state.restX);
    state.targetY.set(state.restY);
    for (const constraint of state.constraints) {
      const displacement = constraint.component.height * endStrain;
      for (const index of constraint.bottom) {
        state.fixedX[index] = 1;
        state.fixedY[index] = 1;
        state.targetX[index] = state.restX[index];
        state.targetY[index] = state.restY[index] + (state.kind === "fracture" ? displacement * 0.5 : 0);
      }
      for (const index of constraint.top) {
        state.fixedY[index] = 1;
        if (state.kind === "fracture") state.fixedX[index] = 1;
        state.targetX[index] = state.restX[index];
        state.targetY[index] = state.restY[index] + (state.kind === "fracture" ? -displacement * 0.5 : displacement);
      }
    }
  }

  function enforceMechanicalConstraints(state) {
    for (let index = 0; index < state.x.length; index += 1) {
      if (state.fixedX[index]) state.x[index] = state.targetX[index];
      if (state.fixedY[index]) state.y[index] = state.targetY[index];
    }
  }

  function relaxMechanicalState(state, iterations) {
    if (state.relaxationSolver) {
      state.relaxationSolver.relax(iterations);
      state.solverBackend = state.relaxationSolver.backend;
      return;
    }
    for (let iteration = 0; iteration < iterations; iteration += 1) {
      for (const bond of state.bonds) {
        if (!state.loaded.has(bond.component) || bond.damage >= 0.999) continue;
        const dx = state.x[bond.ib] - state.x[bond.ia];
        const dy = state.y[bond.ib] - state.y[bond.ia];
        const length = Math.max(1e-8, Math.hypot(dx, dy));
        const strain = (length - bond.rest) / bond.rest;
        bond.strain = strain;
        const stiffness = (1 - bond.damage) * (Math.abs(dx) > 0 && Math.abs(dy) > 0 ? 0.56 : 0.72);
        const correction = stiffness * (length - bond.rest) / length;
        const freeAX = state.fixedX[bond.ia] ? 0 : 1;
        const freeBX = state.fixedX[bond.ib] ? 0 : 1;
        const freeAY = state.fixedY[bond.ia] ? 0 : 1;
        const freeBY = state.fixedY[bond.ib] ? 0 : 1;
        const weightX = freeAX + freeBX;
        const weightY = freeAY + freeBY;
        if (weightX) {
          if (freeAX) state.x[bond.ia] += dx * correction / weightX;
          if (freeBX) state.x[bond.ib] -= dx * correction / weightX;
        }
        if (weightY) {
          if (freeAY) state.y[bond.ia] += dy * correction / weightY;
          if (freeBY) state.y[bond.ib] -= dy * correction / weightY;
        }
      }
      enforceMechanicalConstraints(state);

    }
  }

  function solveFractureEquilibrium(state) {
    const size = state.x.length * 2;
    const displacement = state.fractureDisplacement ??= new Float64Array(size);
    const product = state.fractureProduct ??= new Float64Array(size);
    const residual = state.fractureResidual ??= new Float64Array(size);
    const direction = state.fractureDirection ??= new Float64Array(size);
    const preconditioned = state.fracturePreconditioned ??= new Float64Array(size);
    const fixedDof = state.fractureFixedDof ??= new Uint8Array(size);
    const reference = state.fractureReference ??= new Float64Array(size);

    const applyDisplacement = () => {
      for (let index = 0; index < state.x.length; index += 1) {
        state.x[index] = state.restX[index] + displacement[index * 2];
        state.y[index] = state.restY[index] + displacement[index * 2 + 1];
      }
      enforceMechanicalConstraints(state);
    };

    const finish = (stoppingNorm2, residualNorm2) => {
      applyDisplacement();
      reference.set(displacement);
      state.fractureReferenceStrain = state.endStrain;
      state.fractureWarmStartStrain = state.endStrain;
      state.fractureLoadNorm2 = stoppingNorm2;
      state.linearEquilibriumResidual = Math.sqrt(residualNorm2 / Math.max(1e-22, stoppingNorm2));
    };
    const solve = () => {
      // The grip displacement scales with end strain. The equilibrium is
      // linear until a bond changes stiffness, when a new solve is required.
      if (state.fractureReferenceStrain) {
        const scale = state.endStrain / state.fractureReferenceStrain;
        for (let dof = 0; dof < size; dof += 1) displacement[dof] = scale * reference[dof];
        applyDisplacement();
        return;
      }
      const elements = [];
      const diagonal = new Float64Array(size);
      for (const bond of state.bonds) {
        if (!state.loaded.has(bond.component) || bond.damage >= 0.985) continue;
        const nx = (state.restX[bond.ib] - state.restX[bond.ia]) / bond.rest;
        const ny = (state.restY[bond.ib] - state.restY[bond.ia]) / bond.rest;
        const stiffness = (1 - bond.damage) / bond.rest;
        const xx = stiffness * nx * nx;
        const xy = stiffness * nx * ny;
        const yy = stiffness * ny * ny;
        const a = bond.ia * 2;
        const b = bond.ib * 2;
        diagonal[a] += xx;
        diagonal[a + 1] += yy;
        diagonal[b] += xx;
        diagonal[b + 1] += yy;
        elements.push({ a, b, xx, xy, yy });
      }
      const multiply = (vector, output) => {
        output.fill(0);
        for (const { a, b, xx, xy, yy } of elements) {
          const ux = vector[a] - vector[b];
          const uy = vector[a + 1] - vector[b + 1];
          const fx = xx * ux + xy * uy;
          const fy = xy * ux + yy * uy;
          output[a] += fx;
          output[a + 1] += fy;
          output[b] -= fx;
          output[b + 1] -= fy;
        }
      };
      const warmScale = state.fractureWarmStartStrain ? state.endStrain / state.fractureWarmStartStrain : 0;
      for (let dof = 0; dof < size; dof += 1) displacement[dof] = reference[dof] * warmScale;
      fixedDof.fill(0);
      for (let index = 0; index < state.x.length; index += 1) {
        if (state.fixedX[index]) {
          fixedDof[index * 2] = 1;
          displacement[index * 2] = state.targetX[index] - state.restX[index];
        }
        if (state.fixedY[index]) {
          fixedDof[index * 2 + 1] = 1;
          displacement[index * 2 + 1] = state.targetY[index] - state.restY[index];
        }
      }
      const estimatedLoadNorm2 = state.fractureLoadNorm2 * warmScale ** 2 || 0;
      const native = Kernels?.solveTruss?.({ elements, diagonal, fixed: fixedDof, displacement,
        product, limit: 800, tolerance: 1e-8, loadNorm: estimatedLoadNorm2 });
      if (native) {
        state.solverBackend = "rust-wasm";
        finish(native.stoppingNorm2, native.residualNorm2);
        return;
      }
      multiply(displacement, product);
      let sourceNorm2 = 0;
      let inner = 0;
      for (let dof = 0; dof < size; dof += 1) {
        residual[dof] = fixedDof[dof] ? 0 : -product[dof];
        preconditioned[dof] = residual[dof] / Math.max(1e-12, diagonal[dof]);
        direction[dof] = preconditioned[dof];
        sourceNorm2 += residual[dof] ** 2;
        inner += residual[dof] * preconditioned[dof];
      }
      const stoppingNorm2 = Math.max(sourceNorm2, estimatedLoadNorm2);
      let residualNorm2 = sourceNorm2;
      for (let iteration = 0; iteration < 800 && inner > 1e-22; iteration += 1) {
        multiply(direction, product);
        for (let dof = 0; dof < size; dof += 1) {
          if (fixedDof[dof]) product[dof] = 0;
        }
        let curvature = 0;
        for (let dof = 0; dof < size; dof += 1) curvature += direction[dof] * product[dof];
        if (!(curvature > 1e-22)) break;
        const alpha = inner / curvature;
        residualNorm2 = 0;
        let nextInner = 0;
        for (let dof = 0; dof < size; dof += 1) {
          if (fixedDof[dof]) {
            residual[dof] = 0;
            preconditioned[dof] = 0;
            continue;
          }
          displacement[dof] += alpha * direction[dof];
          residual[dof] -= alpha * product[dof];
          preconditioned[dof] = residual[dof] / Math.max(1e-12, diagonal[dof]);
          residualNorm2 += residual[dof] ** 2;
          nextInner += residual[dof] * preconditioned[dof];
        }
        if (residualNorm2 <= stoppingNorm2 * 1e-8) {
          inner = nextInner;
          break;
        }
        const beta = nextInner / inner;
        for (let dof = 0; dof < size; dof += 1) {
          direction[dof] = preconditioned[dof] + beta * direction[dof];
        }
        inner = nextInner;
      }
      finish(stoppingNorm2, residualNorm2);
    };

    // Resolve nucleation at the most overdriven member. Later passes can
    // release several overloaded neighbors before the next equilibrium.
    const firstEvent = !state.failureEvents.length;
    let firstFailureUsed = false;
    for (let pass = 0; pass < 18; pass += 1) {
      solve();
      let changed = false;
      let tip = null;
      let tipOverdrive = 0;
      for (const bond of state.bonds) {
        if (!state.loaded.has(bond.component) || bond.damage >= 0.985) continue;
        const duX = displacement[bond.ib * 2] - displacement[bond.ia * 2];
        const duY = displacement[bond.ib * 2 + 1] - displacement[bond.ia * 2 + 1];
        const restX = state.restX[bond.ib] - state.restX[bond.ia];
        const restY = state.restY[bond.ib] - state.restY[bond.ia];
        bond.strain = (duX * restX + duY * restY) / (bond.rest * bond.rest);
        // The equilibrium tangent is linear elastic. Cohesive opening uses
        // the current chord length, which also detects an opened staggered
        // link whose displacement is largely transverse to its rest axis.
        bond.drivingStrain = Math.hypot(restX + duX, restY + duY) / bond.rest - 1;
        const overdrive = bond.drivingStrain / bond.failure;
        if (overdrive > tipOverdrive) {
          tip = bond;
          tipOverdrive = overdrive;
        }
      }
      for (const bond of state.bonds) {
        if (!state.loaded.has(bond.component) || bond.damage >= 0.985 || bond.drivingStrain <= bond.onset) continue;
        const previous = bond.damage;
        let damage = Math.max(previous, Core.cohesiveDamage(bond.drivingStrain, bond.onset, bond.failure));
        if (firstEvent && damage >= 0.985 && (firstFailureUsed || bond !== tip)) damage = 0.984;
        if (damage - previous <= 1e-6) continue;
        changed = true;
        state.fractureReferenceStrain = 0;
        bond.damage = damage;
        if (damage >= 0.985) {
          bond.damage = 1;
          bond.failureStep = state.step;
          firstFailureUsed = true;
          state.failureEvents.push({
            step: state.step, ia: bond.ia, ib: bond.ib,
            openingStrain: bond.drivingStrain, failureStrain: bond.failure
          });
        }
      }
      if (!changed) break;
    }
    solve();
  }

  // Consistent nodal load for constant nominal traction on a straight face.
  // Each adjacent edge contributes half of its reference length to each end.
  function compressionFace(state, indices) {
    const ordered = [...indices].sort((a, b) => state.restX[a] - state.restX[b]);
    return ordered.map((index, i) => {
      const left = ordered[Math.max(0, i - 1)];
      const right = ordered[Math.min(ordered.length - 1, i + 1)];
      return { index, length: (state.restX[right] - state.restX[left]) * 0.5 };
    });
  }

  function solveFaceCompression(state) {
    const constraint = state.constraints[0];
    const top = compressionFace(state, constraint?.top || []);
    const bottom = compressionFace(state, constraint?.bottom || []);
    const topLength = top.reduce((sum, point) => sum + point.length, 0);
    const bottomLength = bottom.reduce((sum, point) => sum + point.length, 0);
    const EA = 69e9 * 2.8e-5;
    // The displayed geometry has units of reference pixels. The chosen
    // nominal line load keeps the lattice in a small-strain elastic regime.
    const traction = EA * 0.012 / state.gridStep;
    const resultant = traction * Math.min(topLength, bottomLength);
    const size = 2 * state.x.length;
    const displacement = new Float64Array(size);
    if (!resultant) return { top, bottom, topLength, bottomLength, displacement, resultant, residual: 0, pinReactionN: 0, netMoment: 0 };
    const force = new Float64Array(size);
    for (const { index, length } of top) force[2 * index + 1] = resultant * length / topLength;
    for (const { index, length } of bottom) force[2 * index + 1] = -resultant * length / bottomLength;

    // Two pins remove only the three planar rigid-body degrees of freedom.
    // With balanced loading their residual reaction tends to zero.
    const leftPin = bottom[0].index, rightPin = bottom.at(-1).index;
    const pins = [2 * leftPin, 2 * leftPin + 1, 2 * rightPin + 1];
    const diagonal = new Float64Array(size);
    const elements = state.bonds.map(bond => {
      const { ia, ib, rest } = bond;
      const a = 2 * ia, b = 2 * ib;
      const nx = (state.restX[ib] - state.restX[ia]) / rest;
      const ny = (state.restY[ib] - state.restY[ia]) / rest;
      const k = EA / rest;
      const xx = k * nx * nx, xy = k * nx * ny, yy = k * ny * ny;
      diagonal[a] += xx;
      diagonal[a + 1] += yy;
      diagonal[b] += xx;
      diagonal[b + 1] += yy;
      return { a, b, xx, xy, yy };
    });
    function multiply(vector, product) {
      product.fill(0);
      for (const { a, b, xx, xy, yy } of elements) {
        const x = vector[a] - vector[b], y = vector[a + 1] - vector[b + 1];
        const fx = xx * x + xy * y, fy = xy * x + yy * y;
        product[a] += fx;
        product[a + 1] += fy;
        product[b] -= fx;
        product[b + 1] -= fy;
      }
    }
    const product = new Float64Array(size);
    const fixed = new Uint8Array(size);
    for (const pin of pins) fixed[pin] = 1;
    const native = Kernels?.solveTruss?.({ elements, diagonal, force, fixed, displacement, product,
      limit: 2500, tolerance: 1e-12 });
    let sourceNorm2 = native?.stoppingNorm2 ?? 0;
    if (native) state.solverBackend = "rust-wasm";
    else {
      const residual = force.slice();
      for (const index of pins) residual[index] = 0;
      const direction = new Float64Array(size);
      const next = new Float64Array(size);
      let inner = 0;
      for (let i = 0; i < size; i++) {
        const r = residual[i];
        direction[i] = r / (diagonal[i] || 1);
        inner += r * direction[i];
        sourceNorm2 += r * r;
      }
      // Jacobi-preconditioned conjugate gradients on the free degrees of
      // freedom. A single solve suffices for the full ramp by superposition.
      for (let iteration = 0; iteration < 2500 && inner > 0; iteration++) {
        multiply(direction, product);
        for (const i of pins) product[i] = 0;
        let curvature = 0;
        for (let i = 0; i < size; i++) curvature += direction[i] * product[i];
        if (!(curvature > 0)) break;
        const alpha = inner / curvature;
        let norm2 = 0, nextInner = 0;
        for (let i = 0; i < size; i++) {
          displacement[i] += alpha * direction[i];
          residual[i] -= alpha * product[i];
          next[i] = residual[i] / (diagonal[i] || 1);
          norm2 += residual[i] * residual[i];
          nextInner += residual[i] * next[i];
        }
        if (norm2 <= sourceNorm2 * 1e-12) break;
        const beta = nextInner / inner;
        for (let i = 0; i < size; i++) direction[i] = next[i] + beta * direction[i];
        inner = nextInner;
      }
      multiply(displacement, product);
    }
    let residualNorm2 = 0, netMoment = 0;
    for (let i = 0; i < size; i++) residualNorm2 += (product[i] - force[i]) ** 2;
    for (let i = 0; i < state.x.length; i++) netMoment += state.restX[i] * force[2 * i + 1];
    const pinReactionN = Math.hypot(...pins.map(index => product[index] - force[index]));
    const strains = Float64Array.from(state.bonds, ({ ia, ib, rest }) => (
      ((displacement[2 * ib] - displacement[2 * ia]) * (state.restX[ib] - state.restX[ia])
       + (displacement[2 * ib + 1] - displacement[2 * ia + 1]) * (state.restY[ib] - state.restY[ia]))
      / (rest * rest)
    ));
    return { top, bottom, topLength, bottomLength, displacement, resultant, strains,
      residual: Math.sqrt(residualNorm2 / sourceNorm2), pinReactionN, netMoment };
  }

  function applyFaceCompression(state, progress) {
    const faceLoad = state.faceLoad ??= solveFaceCompression(state);
    const scale = Core.smoothstep(0, 1, progress);
    for (let i = 0; i < state.x.length; i++) {
      state.x[i] = state.restX[i] + faceLoad.displacement[2 * i] * scale;
      state.y[i] = state.restY[i] + faceLoad.displacement[2 * i + 1] * scale;
    }
    let maximumStrain = 0;
    for (let i = 0; i < state.bonds.length; i++) {
      const strain = (faceLoad.strains?.[i] || 0) * scale;
      state.bonds[i].strain = strain;
      maximumStrain = Math.max(maximumStrain, Math.abs(strain));
    }
    const meanDisplacement = (face, length) => length
      ? face.reduce((sum, { index, length: weight }) =>
        sum + faceLoad.displacement[2 * index + 1] * weight, 0) / length : 0;
    state.endStrain = scale * (meanDisplacement(faceLoad.top, faceLoad.topLength)
      - meanDisplacement(faceLoad.bottom, faceLoad.bottomLength)) / Math.max(1, state.primaryComponent?.height || 0);
    state.maximumStrain = maximumStrain;
    state.reactionN = faceLoad.resultant * scale;
    state.progress = progress;
    return state;
  }

  function advancePlaybackSteps(state, targetStep, live, reset, step) {
    // A late entry can show its initial scene before catch-up. After that
    // always complete at least one step, and yield only between whole states.
    const catchingUp = live && targetStep > state.step + 1;
    const goal = catchingUp && reset ? state.step : targetStep;
    const deadline = catchingUp ? performance.now() + liveStepBudgetMs : Infinity;
    const firstStep = state.step;
    while (state.step < goal && (state.step === firstStep || performance.now() < deadline)) step();
    state.catchingUp = state.step < targetStep;
  }

  function mechanicalState(mask, bounds, seed, w, h, progress, kind, live = false) {
    const fracture = kind === "fracture";
    const key = `${kind}:${seed}:${w}:${h}`;
    let state = fracture ? fractureSolverCache : structuralSolverCache;
    const reset = !state || state.key !== key || (progress < state.progress && !state.faceLoad);
    if (reset) {
      state?.relaxationSolver?.dispose();
      state = createMechanicalSolver(mask, bounds, seed, w, h, kind);
      if (!fracture && !mask.negativeSpace) state.relaxationSolver = Kernels?.createTrussRelaxation?.(state);
      if (kind === "fracture") fractureSolverCache = state;
      else structuralSolverCache = state;
    }
    if (kind === "structural" && mask.negativeSpace) return applyFaceCompression(state, progress);
    const negativeFracture = kind === "fracture" && mask.negativeSpace;
    const totalSteps = kind === "fracture" ? 72 : 64;
    const targetStep = Math.floor(Core.clamp(progress) * totalSteps);
    const maximumEndStrain = fracture ? (negativeFracture ? 0.075 : 0.13) : 0.042;
    state.maximumEndStrain = maximumEndStrain;
    advancePlaybackSteps(state, targetStep, live, reset, () => {
      state.previousEquilibriumX.set(state.x);
      state.previousEquilibriumY.set(state.y);
      state.step += 1;
      const load = Core.smoothstep(0, 1, state.step / totalSteps);
      state.endStrain = (fracture ? load ** (negativeFracture ? 1.45 : 1.30) : load) * maximumEndStrain;
      applyMechanicalConstraints(state, state.endStrain);
      if (fracture) {
        if (state.firstGripDisconnectStep == null) solveFractureEquilibrium(state);
        updateFractureConnectivity(state, totalSteps);
      } else {
        relaxMechanicalState(state, 72);
      }

    });
    state.shownProgress = state.catchingUp ? state.step / totalSteps : progress;
    state.renderFraction = state.catchingUp || targetStep >= totalSteps
      ? 1 : Core.clamp(progress * totalSteps - targetStep);

    if (fracture) measureFractureReactions(state);
    else measureMechanicalState(state);
    state.progress = progress;
    return state;
  }

  function measureMechanicalState(state) {
    const elasticModulusPa = 69e9;
    const barAreaM2 = 2.8e-5;
    let reactionN = 0;
    let maximumStrain = 0;
    let failed = 0;
    let loadedBonds = 0;
    const topNodes = new Set(state.constraints.flatMap((constraint) => constraint.top));
    for (const bond of state.bonds) {
      if (!state.loaded.has(bond.component)) continue;
      loadedBonds += 1;
      const dx = state.x[bond.ib] - state.x[bond.ia];
      const dy = state.y[bond.ib] - state.y[bond.ia];
      const length = Math.max(1e-8, Math.hypot(dx, dy));
      bond.strain = (length - bond.rest) / bond.rest;
      maximumStrain = Math.max(maximumStrain, Math.abs(bond.strain));
      if (bond.damage >= 0.985) failed += 1;
      const forceN = elasticModulusPa * barAreaM2 * bond.strain * (1 - bond.damage);
      if (topNodes.has(bond.ia)) reactionN += Math.abs(forceN * dy / length);
      if (topNodes.has(bond.ib)) reactionN += Math.abs(forceN * dy / length);
    }
    state.reactionN = reactionN;
    state.maximumStrain = maximumStrain;
    state.failedFraction = loadedBonds ? failed / loadedBonds : 0;
  }

  function measureFractureReactions(state) {
    const elasticModulusPa = 3e9;
    const barAreaM2 = 1.2e-5;
    let topInternalForceN = 0;
    let bottomInternalForceN = 0;
    let maximumStrain = 0;
    let failed = 0;
    let loadedBonds = 0;
    const nodeForceX = state.telemetryForceX ??= new Float64Array(state.x.length);
    const nodeForceY = state.telemetryForceY ??= new Float64Array(state.x.length);
    nodeForceX.fill(0);
    nodeForceY.fill(0);
    const topNodes = new Set(state.constraints.flatMap((constraint) => constraint.top));
    const bottomNodes = new Set(state.constraints.flatMap((constraint) => constraint.bottom));
    for (const bond of state.bonds) {
      if (!state.loaded.has(bond.component)) continue;
      loadedBonds += 1;
      const restNX = (state.restX[bond.ib] - state.restX[bond.ia]) / bond.rest;
      const restNY = (state.restY[bond.ib] - state.restY[bond.ia]) / bond.rest;
      const displacementDifferenceX = (state.x[bond.ib] - state.restX[bond.ib])
        - (state.x[bond.ia] - state.restX[bond.ia]);
      const displacementDifferenceY = (state.y[bond.ib] - state.restY[bond.ib])
        - (state.y[bond.ia] - state.restY[bond.ia]);
      bond.strain = (displacementDifferenceX * restNX + displacementDifferenceY * restNY) / bond.rest;
      if (bond.damage < 0.985) maximumStrain = Math.max(maximumStrain, Math.abs(bond.strain));
      if (bond.damage >= 0.985) failed += 1;
      const forceN = elasticModulusPa * barAreaM2 * bond.strain * (1 - bond.damage);
      const forceOnAX = forceN * restNX;
      const forceOnAN = forceN * restNY;
      const forceOnBX = -forceOnAX;
      const forceOnBN = -forceOnAN;
      nodeForceX[bond.ia] += forceOnAX;
      nodeForceY[bond.ia] += forceOnAN;
      nodeForceX[bond.ib] += forceOnBX;
      nodeForceY[bond.ib] += forceOnBN;
      if (topNodes.has(bond.ia)) topInternalForceN += forceOnAN;
      if (topNodes.has(bond.ib)) topInternalForceN += forceOnBN;
      if (bottomNodes.has(bond.ia)) bottomInternalForceN += forceOnAN;
      if (bottomNodes.has(bond.ib)) bottomInternalForceN += forceOnBN;
    }
    state.topReactionN = -topInternalForceN;
    state.bottomReactionN = -bottomInternalForceN;
    state.reactionN = (Math.abs(state.topReactionN) + Math.abs(state.bottomReactionN)) * 0.5;
    state.reactionBalanceResidual = Math.abs(state.topReactionN + state.bottomReactionN)
      / Math.max(1, Math.abs(state.topReactionN), Math.abs(state.bottomReactionN));
    let freeResidual2 = 0;
    let constrainedResidual2 = 0;
    for (let index = 0; index < state.x.length; index += 1) {
      if (state.fixedX[index]) constrainedResidual2 += nodeForceX[index] ** 2;
      else freeResidual2 += nodeForceX[index] ** 2;
      if (state.fixedY[index]) constrainedResidual2 += nodeForceY[index] ** 2;
      else freeResidual2 += nodeForceY[index] ** 2;
    }
    state.forceEquilibriumResidual = Math.sqrt(freeResidual2)
      / Math.max(1, Math.sqrt(constrainedResidual2));
    state.maximumStrain = maximumStrain;
    state.failedFraction = loadedBonds ? failed / loadedBonds : 0;
  }

  const meshStrokeIncrement = 0.22;

  function sampleFixtureJoints(indices, renderX, limit) {
    const ordered = [...indices].sort((a, b) => renderX(a) - renderX(b));
    if (ordered.length <= limit) return ordered;
    return Array.from({ length: limit }, (_, i) =>
      ordered[Math.round(i * (ordered.length - 1) / (limit - 1))]);
  }

  function drawFaceCompression(ctx, state, renderX, renderY, w, h) {
    const { top, bottom, topLength, bottomLength, resultant } = state.faceLoad;
    if (!(state.reactionN > 0)) return;
    const style = { color: COLORS.forceApplied, ink: COLORS.ink };
    const loads = [[top, -1, 1, topLength], [bottom, 1, -1, bottomLength]]
      .flatMap(([face, side, direction, length]) => Forces.nodeLoads(
        face.filter(node => node.length > 0),
        node => renderX(node.index), node => renderY(node.index),
        node => direction * state.reactionN * node.length / length,
        { ...style, side, reference: resultant / face.length }));
    Forces.drawFixtureLoads(ctx, w, h, Forces.verticalExtent(state.x.length, renderY), loads);
  }

  // Signed vertical component of the boundary force divided by EA.
  // The per-node sums cancel contributions internal to a grip.
  function relativeTrussReactions(state) {
    const forces = state.renderFixtureForces ??= new Float64Array(state.x.length);
    forces.fill(0);
    for (const { ia, ib, component, damage, strain } of state.bonds) {
      if (!state.loaded.has(component)) continue;
      const dy = state.y[ib] - state.y[ia];
      const length = Math.max(1e-8, Math.hypot(state.x[ib] - state.x[ia], dy));
      const vertical = strain * (1 - damage) * dy / length;
      forces[ia] -= vertical;
      forces[ib] += vertical;
    }
    return forces;
  }

  function drawStructuralFixtures(ctx, state, renderX, renderY, w, h) {
    const reactions = relativeTrussReactions(state);
    const loads = [];
    ctx.save();
    ctx.lineWidth = 0.9;
    for (const constraint of state.constraints) {
      if (!constraint.top.length || !constraint.bottom.length) continue;
      const topXs = constraint.top.map(renderX);
      const topY = Math.min(...constraint.top.map(renderY));
      ctx.strokeStyle = rgba(COLORS.paper, 0.28);
      line(ctx, Math.min(...topXs) - 4, topY - 4, Math.max(...topXs) + 4, topY - 4);
      const bottomXs = constraint.bottom.map(renderX);
      const bottomYs = constraint.bottom.map(renderY);
      const bearingY = Math.max(...bottomYs) + 6;
      const bearingLeft = Math.min(...bottomXs) - 5;
      const bearingRight = Math.max(...bottomXs) + 5;
      ctx.strokeStyle = rgba(COLORS.paper, 0.36);
      for (const index of sampleFixtureJoints(constraint.bottom, renderX, 18)) {
        const x = renderX(index);
        const y = renderY(index);
        line(ctx, x, y + 1.5, x, bearingY);
        ctx.beginPath();
        ctx.moveTo(x, bearingY);
        ctx.lineTo(x - 4.5, bearingY + 6);
        ctx.lineTo(x + 4.5, bearingY + 6);
        ctx.closePath();
        ctx.stroke();
      }
      line(ctx, bearingLeft, bearingY + 7.5, bearingRight, bearingY + 7.5);
      for (let x = bearingLeft + 2; x < bearingRight; x += 8) {
        line(ctx, x, bearingY + 8, x - 5, bearingY + 13);
      }
      for (const [nodes, side, y] of [[constraint.top, -1, topY - 4],
        [constraint.bottom, 1, bearingY + 13]]) {
        const count = nodes.length;
        loads.push(...Forces.nodeLoads(nodes, renderX, () => y, node => reactions[node], {
          side, reference: 0.12 / count,
          color: COLORS.forceApplied, ink: COLORS.ink
        }));
      }
    }
    Forces.drawFixtureLoads(ctx, w, h, Forces.verticalExtent(state.x.length, renderY), loads);
    ctx.restore();
  }

  function deformedStructuralContours(mask, state, renderX, renderY, boundaryIndices = state.structuralBoundaryIndices) {
    const source = mask.contours;
    if (!source?.length || !boundaryIndices?.length) return null;
    let cache = state.structuralContourSupports;
    if (!cache || cache.source !== source || cache.boundaryIndices !== boundaryIndices) {
      const boundaryBySlot = new Map();
      for (const index of boundaryIndices) {
        const slot = mask.slotAt(state.restX[index]);
        if (slot == null) continue;
        if (!boundaryBySlot.has(slot)) boundaryBySlot.set(slot, []);
        boundaryBySlot.get(slot).push(index);
      }
      const supports = source.map(loop => {
        const centerX = loop.reduce((sum, point) => sum + point.x, 0) / Math.max(1, loop.length);
        const candidates = boundaryBySlot.get(mask.slotAt(centerX)) || boundaryIndices;
        return loop.map(point => {
          const nearest = [];
          for (const index of candidates) {
            const dx = state.restX[index] - point.x;
            const dy = state.restY[index] - point.y;
            const distance2 = dx * dx + dy * dy;
            if (nearest.length < 3) {
              nearest.push({ index, distance2 });
              nearest.sort((a, b) => a.distance2 - b.distance2);
            } else if (distance2 < nearest[2].distance2) {
              nearest[2] = { index, distance2 };
              nearest.sort((a, b) => a.distance2 - b.distance2);
            }
          }
          const softening = (state.gridStep * 0.22) ** 2;
          const total = nearest.reduce((sum, item) => sum + 1 / (item.distance2 + softening), 0);
          return nearest.map(item => ({ index: item.index, weight: (1 / (item.distance2 + softening)) / total }));
        });
      });
      cache = state.structuralContourSupports = { source, boundaryIndices, supports };
    }
    return source.map((loop, loopIndex) => loop.map((point, pointIndex) => {
      let dx = 0;
      let dy = 0;
      for (const { index, weight } of cache.supports[loopIndex][pointIndex]) {
        dx += (renderX(index) - state.restX[index]) * weight;
        dy += (renderY(index) - state.restY[index]) * weight;
      }
      return { x: point.x, y: point.y, dx, dy };
    }));
  }

  function drawStructural(env) {
    const { ctx, fg, w, h, progress, mask, seed } = env;
    const highlightCtx = fg || ctx;
    const bounds = mask.bounds;
    const state = mechanicalState(mask, bounds, seed, w, h, progress, "structural", env.seek === false);
    const deformationScale = 2.4;
    const memberWidth = Math.max(0.82, Math.min(w, h) / 980) + meshStrokeIncrement;
    const renderX = (index) => state.restX[index] + (state.x[index] - state.restX[index]) * deformationScale;
    const renderY = (index) => state.restY[index] + (state.y[index] - state.restY[index]) * deformationScale;
    const contourMask = mask.negativeSpace ? mask.voidMask : mask;
    const curvedContours = mask.negativeSpace
      ? deformedStructuralContours(contourMask, state, renderX, renderY, state.voidBoundaryIndices)
      : deformedStructuralContours(contourMask, state, renderX, renderY);
    if (env.geometry) {
      env.geometry.mesh = {
        state, renderX, renderY, step: state.gridStep, negative: Boolean(mask.negativeSpace), memberWidth
      };
      if (curvedContours) {
        env.geometry.contourLoops = curvedContours;
        env.geometry.roundedStructural = true;
      }
    }
    prepareScene(env, "structural");
    const strainLimit = Math.max(0.006, state.maximumStrain * 0.72);
    const baseAlpha = mask.negativeSpace ? 0.24 : 0.22;
    const stressAlpha = mask.negativeSpace ? 0.54 : 0.58;
    env.legend = signedLegend("Axial member strain (%)", strainLimit * 100, [
      [0, rgba(COLORS.rampLow, baseAlpha + stressAlpha)],
      [0.5, rgba(COLORS.rampNeutral, baseAlpha)],
      [1, rgba(COLORS.rampHigh, baseAlpha + stressAlpha)]
    ], "− compression · + tension");

    ctx.save();
    for (let index = 0; index < state.bonds.length; index += 1) {
      const bond = state.bonds[index];
      const normalized = Core.clamp(Math.abs(bond.strain) / strainLimit);
      const color = bond.strain < 0 ? COLORS.rampLow : COLORS.rampHigh;
      ctx.strokeStyle = bond.strut
        ? mixColor(COLORS.paper, color, normalized, 0.34 + normalized * 0.48)
        : mixColor(COLORS.rampNeutral, color, normalized, baseAlpha + normalized * stressAlpha);
      ctx.lineWidth = bond.strut ? 0.78 + meshStrokeIncrement : memberWidth;
      line(ctx, renderX(bond.ia), renderY(bond.ia), renderX(bond.ib), renderY(bond.ib));
      if (normalized > 0.68 && index % 5 === 0) {
        highlightCtx.save();
        highlightCtx.strokeStyle = rgba(color, 0.2 + normalized * 0.36);
        highlightCtx.lineWidth = 0.8 + normalized * 0.8 + meshStrokeIncrement;
        line(highlightCtx, renderX(bond.ia), renderY(bond.ia), renderX(bond.ib), renderY(bond.ib));
        highlightCtx.restore();
      }
    }
    for (let index = 0; index < state.x.length; index += mask.negativeSpace ? 3 : 4) {
      ctx.fillStyle = rgba(COLORS.ink, mask.negativeSpace ? 0.46 : 0.34);
      const nodeSize = mask.negativeSpace ? 2 : 1.6;
      ctx.fillRect(renderX(index) - nodeSize / 2, renderY(index) - nodeSize / 2, nodeSize, nodeSize);
    }
    ctx.restore();
    if (state.faceLoad) {
      drawFaceCompression(highlightCtx, state, renderX, renderY, w, h);
      env.legend = Forces.legend(env.legend, COLORS, "Face load · N/px");
    } else {
      drawStructuralFixtures(highlightCtx, state, renderX, renderY, w, h);
      env.legend = Forces.legend(env.legend, COLORS, "Applied force / support reaction · relative");
    }
    if (mask.negativeSpace) {
      let islandMovement = 0;
      for (let index = 0; index < state.mesh.points.length; index += 1) {
        if (!state.islandComponents.includes(state.mesh.points[index].component)) continue;
        islandMovement = Math.max(islandMovement, Math.hypot(
          state.x[index] - state.restX[index],
          state.y[index] - state.restY[index]
        ));
      }
      simulationTelemetry.voidcompression = {
        solverBackend: state.solverBackend ?? "javascript",
        strutCount: state.strutCount,
        islandCount: state.islandComponents.length,
        islandMovement,
        boundaryControl: "uniform-nominal-face-traction",
        topJointCount: state.faceLoad.top.length,
        bottomJointCount: state.faceLoad.bottom.length,
        topBoundaryLength: state.faceLoad.topLength,
        bottomBoundaryLength: state.faceLoad.bottomLength,
        topResultantN: state.reactionN,
        bottomResultantN: -state.reactionN,
        nominalTractionNPerPx: state.reactionN / Math.max(1, state.faceLoad.topLength),
        forceResidual: state.faceLoad.residual,
        netMomentNpx: state.faceLoad.netMoment,
        stabilizationReactionN: state.faceLoad.pinReactionN,
        shortening: state.endStrain,
        maximumStrain: state.maximumStrain,
        decorativeBoundingBox: false
      };
      return `ELASTIC PLATE TRUSS · NUMERAL VOIDS · DEFORMATION ×${deformationScale.toFixed(1)}\nUNIFORM FACE LOAD ±${(state.reactionN / 1000).toFixed(1)} kN · Δ/H ${(state.endStrain * 100).toFixed(2)} % · |ε|max ${(state.maximumStrain * 100).toFixed(2)} %`;
    } else {
      const loadJointCount = state.constraints.reduce((sum, constraint) => sum + constraint.top.length, 0);
      const supportJointCount = state.constraints.reduce((sum, constraint) => sum + constraint.bottom.length, 0);
      simulationTelemetry.structural = {
        solverBackend: state.solverBackend ?? "javascript",
        loadedSpanCount: state.constraints.length,
        loadJointCount,
        supportJointCount,
        gridStep: state.gridStep,
        boundaryNodeCount: state.structuralBoundaryIndices.length,
        contourGapAfter: state.contourFit?.gapAfter,
        reactionPerLoadJointN: state.reactionN / Math.max(1, loadJointCount),
        endStrain: state.endStrain,
        catchingUp: state.catchingUp,
        solvedThroughSeconds: state.step * 60 / 64,
        decorativeBoundingBox: false
      };
    }
    return `GEOMETRICALLY NONLINEAR NUMERAL TRUSS · DEFORMATION ×${deformationScale.toFixed(1)} · Δ/H ${(state.endStrain * 100).toFixed(2)} %\nREACTION ${(state.reactionN / 1000).toFixed(1)} kN · |ε|max ${(state.maximumStrain * 100).toFixed(2)} %`;
  }

  function fractureConnectivity(state) {
    const parent = Int32Array.from({ length: state.x.length }, (_, index) => index);
    const find = (index) => {
      let root = index;
      while (parent[root] !== root) root = parent[root];
      while (parent[index] !== index) {
        const next = parent[index];
        parent[index] = root;
        index = next;
      }
      return root;
    };
    const join = (left, right) => {
      const leftRoot = find(left);
      const rightRoot = find(right);
      if (leftRoot !== rightRoot) parent[rightRoot] = leftRoot;
    };
    const failedBonds = [];
    for (const bond of state.bonds) {
      if (!state.loaded.has(bond.component)) continue;
      if (bond.damage >= 0.985) failedBonds.push(bond);
      else join(bond.ia, bond.ib);
    }

    const topNodes = new Set(state.constraints.flatMap((constraint) => constraint.top));
    const bottomNodes = new Set(state.constraints.flatMap((constraint) => constraint.bottom));
    const topRoots = new Set([...topNodes].map(find));
    const bottomRoots = new Set([...bottomNodes].map(find));
    const gripConnectionRoots = [...topRoots].filter((root) => bottomRoots.has(root));

    const failedAtNode = new Map();
    failedBonds.forEach((bond, index) => {
      for (const node of [bond.ia, bond.ib]) {
        const adjacent = failedAtNode.get(node) || [];
        adjacent.push(index);
        failedAtNode.set(node, adjacent);
      }
    });
    let failedBondComponentCount = 0;
    let largestFailedBondComponent = 0;
    const visited = new Uint8Array(failedBonds.length);
    for (let index = 0; index < failedBonds.length; index += 1) {
      if (visited[index]) continue;
      failedBondComponentCount += 1;
      let size = 0;
      const stack = [index];
      visited[index] = 1;
      while (stack.length) {
        const current = stack.pop();
        size += 1;
        const bond = failedBonds[current];
        for (const node of [bond.ia, bond.ib]) {
          for (const neighbor of failedAtNode.get(node) || []) {
            if (visited[neighbor]) continue;
            visited[neighbor] = 1;
            stack.push(neighbor);
          }
        }
      }
      largestFailedBondComponent = Math.max(largestFailedBondComponent, size);
    }
    const isolatedFailedBondCount = failedBonds.reduce((count, bond) => (
      count + Number((failedAtNode.get(bond.ia)?.length || 0) === 1
        && (failedAtNode.get(bond.ib)?.length || 0) === 1)
    ), 0);
    const intactRoots = new Set();
    const nodeRoots = Int32Array.from({ length: state.x.length }, (_, index) => find(index));
    for (const root of nodeRoots) intactRoots.add(root);
    return {
      failedBonds,
      failedBondComponentCount,
      largestFailedBondComponent,
      isolatedFailedBondCount,
      intactComponentCount: intactRoots.size,
      gripConnected: gripConnectionRoots.length > 0,
      throughCrack: gripConnectionRoots.length === 0,
      nodeRoots,
      topComponentRoots: topRoots,
      bottomComponentRoots: bottomRoots
    };
  }

  function updateFractureConnectivity(state, totalSteps) {
    const connectivity = state.fracturePartition?.failedBonds.length === state.failureEvents.length
      ? state.fracturePartition : fractureConnectivity(state);
    state.fracturePartition = connectivity;
    const { nodeRoots, topComponentRoots, bottomComponentRoots } = connectivity;
    for (const { component, top, bottom } of state.constraints) {
      const topRoots = new Set(top.map(node => nodeRoots[node]));
      const connected = bottom.some(node => topRoots.has(nodeRoots[node]));
      if (!connected && !state.disconnectStepByComponent.has(component.index)) {
        state.disconnectStepByComponent.set(component.index, state.step);
      }
    }
    if (connectivity.throughCrack && state.firstGripDisconnectStep == null) {
      state.firstGripDisconnectStep = state.step;
    }
    const detachable = new Map();
    for (let index = 0; index < nodeRoots.length; index += 1) {
      const root = nodeRoots[index];
      if (state.fragmentOfNode[index] >= 0 || !state.loaded.has(state.mesh.points[index].component.index)
          || topComponentRoots.has(root) || bottomComponentRoots.has(root)) continue;
      const nodes = detachable.get(root) ?? [];
      nodes.push(index);
      detachable.set(root, nodes);
    }
    for (const nodes of detachable.values()) {
      const mean = values => nodes.reduce((sum, index) => sum + values[index], 0) / nodes.length;
      // The final attached position and velocity are carried into rigid
      // free flight. A force-free equilibrium solve cannot locate debris.
      const x = mean(state.previousEquilibriumX), y = mean(state.previousEquilibriumY);
      const vx = mean(state.equilibriumVelocityX), vy = mean(state.equilibriumVelocityY);
      let inertia = 0, momentum = 0;
      for (const index of nodes) {
        const dx = state.previousEquilibriumX[index] - x, dy = state.previousEquilibriumY[index] - y;
        inertia += dx ** 2 + dy ** 2;
        momentum += dx * (state.equilibriumVelocityY[index] - vy) - dy * (state.equilibriumVelocityX[index] - vx);
      }
      const duration = 60 / totalSteps;
      const fragmentIndex = state.detachedFragments.length;
      state.detachedFragments.push({
        x, y, vx, vy, restX: mean(state.restX), restY: mean(state.restY),
        spin: inertia ? momentum / inertia : 0, releaseSeconds: state.step * duration,
        nodes: nodes.length
      });
      state.fragmentLocalX ??= new Float64Array(nodeRoots.length);
      state.fragmentLocalY ??= new Float64Array(nodeRoots.length);
      for (const index of nodes) {
        state.fragmentOfNode[index] = fragmentIndex;
        state.fragmentLocalX[index] = state.previousEquilibriumX[index] - x;
        state.fragmentLocalY[index] = state.previousEquilibriumY[index] - y;
      }
    }
    const attachedShift = new Map();
    for (const { top, bottom } of state.constraints) {
      for (const index of top.concat(bottom)) {
        const root = nodeRoots[index];
        if (topComponentRoots.has(root) && bottomComponentRoots.has(root)) continue;
        attachedShift.set(root, state.targetY[index] - state.restY[index]);
      }
    }
    for (let index = 0; index < nodeRoots.length; index += 1) {
      const root = nodeRoots[index];
      if (topComponentRoots.has(root) && bottomComponentRoots.has(root)) continue;
      // With no grip-to-grip load path the elastic equilibrium of the
      // remaining intact links is strain-free in exact rigid translation.
      state.x[index] = state.restX[index];
      state.y[index] = state.restY[index] + (attachedShift.get(root) ?? 0);
    }
    for (let index = 0; index < nodeRoots.length; index += 1) {
      state.equilibriumVelocityX[index] = (state.x[index] - state.previousEquilibriumX[index]) * totalSteps / 60;
      state.equilibriumVelocityY[index] = (state.y[index] - state.previousEquilibriumY[index]) * totalSteps / 60;
    }
  }

  function renderFracturePositions(state, magnification, width, height) {
    const renderX = new Float64Array(state.x.length);
    const renderY = new Float64Array(state.x.length);
    const physicalTime = state.shownProgress * 60;
    const gravity = height * 0.10;
    const fragmentPoses = state.detachedFragments.map(fragment => {
      const elapsed = Math.max(0, physicalTime - fragment.releaseSeconds);
      const angle = fragment.spin * elapsed;
      return {
        x: fragment.restX + (fragment.x - fragment.restX + fragment.vx * elapsed) * magnification,
        y: fragment.restY + (fragment.y - fragment.restY + fragment.vy * elapsed) * magnification
          + 0.5 * gravity * elapsed ** 2,
        restX: fragment.restX, restY: fragment.restY, cos: Math.cos(angle), sin: Math.sin(angle)
      };
    });
    const fragmentBounds = fragmentPoses.map(() => ({
      left: Infinity, right: -Infinity, top: Infinity, bottom: -Infinity
    }));
    const fixtureExtent = { top: Infinity, bottom: -Infinity };
    for (let index = 0; index < renderX.length; index += 1) {
      const fragmentIndex = state.fragmentOfNode[index];
      const fragment = fragmentPoses[fragmentIndex];
      const restX = state.restX[index], restY = state.restY[index];
      if (fragment) {
        const localX = restX - fragment.restX, localY = restY - fragment.restY;
        const dx = localX + (state.fragmentLocalX[index] - localX) * magnification;
        const dy = localY + (state.fragmentLocalY[index] - localY) * magnification;
        renderX[index] = fragment.x + fragment.cos * dx - fragment.sin * dy;
        renderY[index] = fragment.y + fragment.sin * dx + fragment.cos * dy;
        const bounds = fragmentBounds[fragmentIndex];
        bounds.left = Math.min(bounds.left, renderX[index]);
        bounds.right = Math.max(bounds.right, renderX[index]);
        bounds.top = Math.min(bounds.top, renderY[index]);
        bounds.bottom = Math.max(bounds.bottom, renderY[index]);
      } else {
        renderX[index] = restX + (lerp(state.previousEquilibriumX[index], state.x[index], state.renderFraction) - restX) * magnification;
        renderY[index] = restY + (lerp(state.previousEquilibriumY[index], state.y[index], state.renderFraction) - restY) * magnification;
        fixtureExtent.top = Math.min(fixtureExtent.top, renderY[index]);
        fixtureExtent.bottom = Math.max(fixtureExtent.bottom, renderY[index]);
      }
    }
    for (const { left, right, top, bottom } of fragmentBounds) {
      // Debris that has left the canvas should not take away the load-arrow
      // space above or below the still-visible mounted specimens.
      if (right < -2 || left > width + 2 || bottom < -2 || top > height + 2) continue;
      fixtureExtent.top = Math.min(fixtureExtent.top, top);
      fixtureExtent.bottom = Math.max(fixtureExtent.bottom, bottom);
    }
    return { renderX: index => renderX[index], renderY: index => renderY[index], fixtureExtent };
  }

  function fractureLayer(state, key, reference) {
    const canvas = state[key] ??= document.createElement("canvas");
    if (canvas.width !== reference.canvas.width) canvas.width = reference.canvas.width;
    if (canvas.height !== reference.canvas.height) canvas.height = reference.canvas.height;
    const paint = canvas.getContext("2d");
    paint.resetTransform();
    paint.clearRect(0, 0, canvas.width, canvas.height);
    paint.setTransform(reference.getTransform());
    return { canvas, paint };
  }

  function failedBondSeparationProgress(state, bond) {
    if (bond.damage < 0.985) return 0;
    const age = bond.failureStep == null
      ? 6 : state.step - bond.failureStep + (bond.failureStep === state.step ? state.renderFraction : 1);
    return Core.smoothstep(0, 6, age);
  }

  function eraseFailedCohesiveOpenings(ctx, state, connectivity, renderX, renderY) {
    let maximumOpening = 0;
    let maximumDevelopingOpening = 0;
    const renderedBonds = new Set();
    const developingBonds = new Set();
    const samples = [];
    for (const bond of state.bonds) {
      if (!state.loaded.has(bond.component)) continue;
      const failed = bond.damage >= 0.985;
      const development = failed || !bond.crackPath
        ? Number(failed)
        : Math.sqrt(Core.clamp(bond.damage / 0.985));
      if (!failed && development <= 0) continue;
      const restDX = state.restX[bond.ib] - state.restX[bond.ia];
      const restDY = state.restY[bond.ib] - state.restY[bond.ia];
      const restLength = Math.max(1e-8, Math.hypot(restDX, restDY));
      const currentDX = renderX(bond.ib) - renderX(bond.ia);
      const currentDY = renderY(bond.ib) - renderY(bond.ia);
      const solvedOpening = Math.max(0,
        (currentDX - restDX) * restDX / restLength
        + (currentDY - restDY) * restDY / restLength);
      const opening = failed
        ? Math.min(state.gridStep * 1.6, Math.max(
          state.gridStep * 0.34 * failedBondSeparationProgress(state, bond), solvedOpening
        ))
        : Math.min(state.gridStep * 0.32, Math.max(
          state.gridStep * 0.22 * development, solvedOpening * development
        ));
      if (opening <= 0) continue;
      const tangentX = -restDY / restLength;
      const tangentY = restDX / restLength;
      const midpointX = (renderX(bond.ia) + renderX(bond.ib)) * 0.5;
      const midpointY = (renderY(bond.ia) + renderY(bond.ib)) * 0.5;
      samples.push({ bond, x: midpointX, y: midpointY, opening, tangentX, tangentY });
      if (failed) {
        renderedBonds.add(bond);
        maximumOpening = Math.max(maximumOpening, opening);
      } else {
        developingBonds.add(bond);
        maximumDevelopingOpening = Math.max(maximumDevelopingOpening, opening);
      }
    }
    const bucketWidth = state.gridStep * 0.55;
    const buckets = new Map();
    for (const sample of samples) {
      const key = Math.round(sample.x / bucketWidth);
      const bucket = buckets.get(key) || { x: 0, y: 0, opening: 0, samples: [] };
      bucket.samples.push(sample);
      bucket.x += sample.x;
      bucket.y += sample.y;
      bucket.opening = Math.max(bucket.opening, sample.opening);
      buckets.set(key, bucket);
    }
    const path = [...buckets.entries()].map(([key, bucket]) => ({
      ...bucket,
      x: bucket.x / bucket.samples.length,
      y: bucket.y / bucket.samples.length
        + (seeded(state.key, key, "cohesive-surface-roughness") - 0.5) * state.gridStep * 0.16
    })).sort((left, right) => left.x - right.x);
    // The deformed tear can overlap an intact ligament away from the
    // reference crack plane. Exclude the solved grip-connected material
    // from the tear wherever its surviving bonds cross the opening band.
    const top = samples.reduce((min, sample) => Math.min(min, sample.y - sample.opening), Infinity);
    const bottom = samples.reduce((max, sample) => Math.max(max, sample.y + sample.opening), -Infinity);
    const ligaments = connectivity.gripConnected ? state.bonds.filter(bond => {
      if (bond.strut || bond.damage >= 0.985) return false;
      const root = connectivity.nodeRoots[bond.ia];
      if (!connectivity.topComponentRoots.has(root) || !connectivity.bottomComponentRoots.has(root)) return false;
      const a = renderY(bond.ia);
      const b = renderY(bond.ib);
      return Math.max(a, b) >= top && Math.min(a, b) <= bottom;
    }) : [];
    const cut = ligaments.length ? fractureLayer(state, "fractureCutLayer", ctx) : null;
    const paint = cut ? cut.paint : ctx;
    paint.save();
    paint.globalCompositeOperation = cut ? "source-over" : "destination-out";
    paint.strokeStyle = "#000";
    paint.lineCap = "square";
    paint.lineJoin = "round";
    for (let index = 0; index < path.length;) {
      let end = index + 1;
      while (end < path.length && path[end].x - path[end - 1].x <= state.gridStep * 1.55) end += 1;
      if (end - index === 1) {
        const sample = path[index].samples[0];
        const halfLength = state.gridStep * 0.46;
        paint.lineWidth = sample.opening;
        paint.beginPath();
        paint.moveTo(sample.x - sample.tangentX * halfLength, sample.y - sample.tangentY * halfLength);
        paint.lineTo(sample.x + sample.tangentX * halfLength, sample.y + sample.tangentY * halfLength);
        paint.stroke();
      } else {
        for (let point = index + 1; point < end; point += 1) {
          paint.lineWidth = Math.max(path[point - 1].opening, path[point].opening);
          paint.beginPath();
          paint.moveTo(path[point - 1].x, path[point - 1].y);
          paint.lineTo(path[point].x, path[point].y);
          paint.stroke();
        }
      }
      index = end;
    }
    paint.restore();
    if (cut) {
      paint.save();
      paint.globalCompositeOperation = "destination-out";
      paint.strokeStyle = "#000";
      paint.lineCap = "round";
      for (const bond of ligaments) {
        // Stroke width represents the remaining section at this display scale.
        paint.lineWidth = Math.max(1.5, state.gridStep * 0.5 * Math.sqrt(1 - bond.damage));
        line(paint, renderX(bond.ia), renderY(bond.ia), renderX(bond.ib), renderY(bond.ib));
      }
      paint.restore();
      ctx.save();
      ctx.resetTransform();
      ctx.globalCompositeOperation = "destination-out";
      ctx.drawImage(cut.canvas, 0, 0);
      ctx.restore();
    }
    return { maximumOpening, renderedBonds, maximumDevelopingOpening, developingBonds };
  }

  function fillFractureFace(ctx, state, face, roots, renderX, renderY) {
    const indices = face.indices;
    const root = roots[indices[0]];
    if (indices.every(index => roots[index] === root)) {
      ctx.beginPath();
      indices.forEach((index, corner) => {
        if (!corner) ctx.moveTo(renderX(index), renderY(index));
        else ctx.lineTo(renderX(index), renderY(index));
      });
      ctx.closePath();
      ctx.fill();
      return;
    }
    // Split only faces whose vertices belong to mechanically separate
    // pieces. Adjacent surviving vertices share the same warped edge;
    // opposite pieces each carry their side of the original cell.
    const separation = face.bonds.reduce((maximum, bond) =>
      Math.max(maximum, failedBondSeparationProgress(state, bond)), 0);
    const centerX = indices.reduce((sum, index) => sum + state.restX[index], 0) * 0.25;
    const centerY = indices.reduce((sum, index) => sum + state.restY[index], 0) * 0.25;
    const intactCenterX = indices.reduce((sum, index) => sum + renderX(index), 0) * 0.25;
    const intactCenterY = indices.reduce((sum, index) => sum + renderY(index), 0) * 0.25;
    const edge = (index, next) => {
      const intactX = (renderX(index) + renderX(next)) * 0.5;
      const intactY = (renderY(index) + renderY(next)) * 0.5;
      if (roots[next] === roots[index]) return [intactX, intactY];
      const separatedX = renderX(index) + 0.5 * (state.restX[next] - state.restX[index]);
      const separatedY = renderY(index) + 0.5 * (state.restY[next] - state.restY[index]);
      return [lerp(intactX, separatedX, separation), lerp(intactY, separatedY, separation)];
    };
    for (const [corner, index] of indices.entries()) {
      const adjacent = indices.filter(next => roots[next] === roots[index]);
      const dx = adjacent.reduce((sum, next) => sum + renderX(next) - state.restX[next], 0) / adjacent.length;
      const dy = adjacent.reduce((sum, next) => sum + renderY(next) - state.restY[next], 0) / adjacent.length;
      const separatedCenterX = centerX + dx;
      const separatedCenterY = centerY + dy;
      ctx.beginPath();
      ctx.moveTo(renderX(index), renderY(index));
      ctx.lineTo(...edge(index, indices[(corner + 1) % 4]));
      ctx.lineTo(lerp(intactCenterX, separatedCenterX, separation),
        lerp(intactCenterY, separatedCenterY, separation));
      ctx.lineTo(...edge(index, indices[(corner + 3) % 4]));
      ctx.closePath();
      ctx.fill();
    }
  }

  function clipDeformedVoidPlate(ctx, bounds, contours) {
    ctx.beginPath();
    ctx.rect(bounds.left, bounds.top, bounds.width, bounds.height);
    for (const loop of contours || []) {
      if (!loop.length) continue;
      ctx.moveTo(loop[0].x + loop[0].dx, loop[0].y + loop[0].dy);
      for (let index = 1; index < loop.length; index += 1) {
        const point = loop[index];
        ctx.lineTo(point.x + point.dx, point.y + point.dy);
      }
      ctx.closePath();
    }
    ctx.clip("evenodd");
  }

  function paintVoidPlateStrain(ctx, state, bounds, renderX, renderY) {
    if (state.endStrain <= 0) return;
    const spacing = state.gridStep * 0.5;
    const left = bounds.left - spacing, top = bounds.top - spacing;
    const columns = Math.ceil(bounds.width / spacing) + 2;
    const rows = Math.ceil(bounds.height / spacing) + 2;
    if (!state.voidStrainRaster) {
      const canvas = document.createElement("canvas");
      canvas.width = columns;
      canvas.height = rows;
      const paint = canvas.getContext("2d");
      const points = state.mesh.points;
      const bonds = state.bonds.filter(({ ia, ib, strut }) => !strut
        && (points[ia].gx === points[ib].gx || points[ia].gy === points[ib].gy));
      state.voidStrainRaster = {
        canvas, paint, bonds, pixels: paint.createImageData(columns, rows),
        strain: new Float32Array(columns * rows), weight: new Float32Array(columns * rows)
      };
    }
    const { canvas, paint, bonds, pixels, strain, weight } = state.voidStrainRaster;
    strain.fill(0);
    weight.fill(0);
    const radius = 3; // In raster samples, or 1.5 solver cells.
    let tensile = false;
    // Keep the surviving bond samples at partial cells. Normalize their weights
    // so missing material across the aperture cannot create a second edge.
    for (const { ia, ib, damage, strain: bondStrain } of bonds) {
      if (damage >= 0.985 || state.fragmentOfNode[ia] >= 0 || state.fragmentOfNode[ib] >= 0) continue;
      const x = ((renderX(ia) + renderX(ib)) * 0.5 - left) / spacing - 0.5;
      const y = ((renderY(ia) + renderY(ib)) * 0.5 - top) / spacing - 0.5;
      const sample = Math.max(0, bondStrain);
      tensile ||= sample > 0;
      const maxRow = Math.min(rows - 1, Math.floor(y + radius));
      const maxColumn = Math.min(columns - 1, Math.floor(x + radius));
      const minColumn = Math.max(0, Math.ceil(x - radius));
      for (let row = Math.max(0, Math.ceil(y - radius)); row <= maxRow; row++) {
        const rowWeight = 1 - (row - y) ** 2 / (radius * radius);
        for (let column = minColumn; column <= maxColumn; column++) {
          const influence = rowWeight - (column - x) ** 2 / (radius * radius);
          if (influence <= 0) continue;
          const index = row * columns + column;
          strain[index] += influence * sample;
          weight[index] += influence;
        }
      }
    }
    if (!tensile) return;
    const low = mixRgb(COLORS.rampNeutral, COLORS.rampHigh, 0);
    const high = mixRgb(COLORS.rampNeutral, COLORS.rampHigh, 1);
    const { data } = pixels;
    for (let index = 0; index < strain.length; index++) {
      const level = weight[index] > 0 ? Core.clamp(strain[index] / (weight[index] * 0.035)) : 0;
      const pixel = index * 4;
      data[pixel] = lerp(low[0], high[0], level);
      data[pixel + 1] = lerp(low[1], high[1], level);
      data[pixel + 2] = lerp(low[2], high[2], level);
      data[pixel + 3] = 255 * 0.26 * level;
    }
    paint.putImageData(pixels, 0, 0);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "low";
    ctx.drawImage(canvas, left, top, columns * spacing, rows * spacing);
  }

  function drawFracture(env) {
    const { ctx, fg, w, h, progress, mask, seed } = env;
    const fixtureCtx = fg || ctx;
    const bounds = mask.bounds;
    const state = mechanicalState(mask, bounds, seed, w, h, progress, "fracture", env.seek === false);
    const deformationScale = 2;
    const memberWidth = (mask.negativeSpace ? 0.7 : 0.88) + meshStrokeIncrement;
    const { renderX, renderY, fixtureExtent } = renderFracturePositions(state, deformationScale, w, h);
    const contourMask = mask.negativeSpace ? mask.voidMask : mask;
    const curvedContours = mask.negativeSpace
      ? deformedStructuralContours(contourMask, state, renderX, renderY, state.voidBoundaryIndices)
      : deformedStructuralContours(contourMask, state, renderX, renderY);
    if (env.geometry) {
      env.geometry.mesh = {
        state, renderX, renderY, step: state.gridStep, negative: Boolean(mask.negativeSpace), memberWidth
      };
      if (curvedContours) {
        env.geometry.contourLoops = curvedContours;
        env.geometry.roundedStructural = true;
      }
    }
    prepareScene(env, "fracture");

    const connectivity = state.fracturePartition ?? fractureConnectivity(state);
    if (env.geometry) {
      env.geometry.fracturePose = () => ({
        spacing: state.gridStep,
        // In the plate, follow the material around each aperture. Its
        // counter islands are not separate pieces of the numeral.
        sites: state.mesh.points.flatMap(({ component }, index) => {
          if (mask.negativeSpace && component !== state.primaryComponent) return [];
          const x = state.restX[index], y = state.restY[index];
          const attached = state.fragmentOfNode[index] < 0;
          const piece = state.loaded.has(component.index)
            ? connectivity.nodeRoots[index] : state.x.length + component.index;
          return [{ x, y, piece: attached ? piece : null,
            dx: attached ? renderX(index) - x : 0, dy: attached ? renderY(index) - y : 0 }];
        })
      });
    }
    const failedFaces = new Set();
    const failedPerimeterBonds = new Set();
    for (const bond of state.bonds) {
      if (bond.damage < 0.985) continue;
      const adjacent = state.facesByBond.get(bond) || [];
      if (adjacent.length) failedPerimeterBonds.add(bond);
      for (const face of adjacent) failedFaces.add(face);
    }
    let tearComponentCount = 0;
    let largestTearFaceCount = 0;
    const visitedFailedFaces = new Set();
    for (const face of failedFaces) {
      if (visitedFailedFaces.has(face)) continue;
      tearComponentCount += 1;
      let componentSize = 0;
      const stack = [face];
      visitedFailedFaces.add(face);
      while (stack.length) {
        const current = stack.pop();
        componentSize += 1;
        for (const bond of current.bonds) {
          for (const neighbor of state.facesByBond.get(bond) || []) {
            if (!failedFaces.has(neighbor) || visitedFailedFaces.has(neighbor)) continue;
            visitedFailedFaces.add(neighbor);
            stack.push(neighbor);
          }
        }
      }
      largestTearFaceCount = Math.max(largestTearFaceCount, componentSize);
    }

    ctx.save();
    let renderedCrackBonds = new Set();
    let maximumRenderedCrackOpening = 0;
    let developingCohesiveBonds = new Set();
    let maximumDevelopingCohesiveOpening = 0;
    if (mask.negativeSpace) {
      // The scene canvas is opaque. Cut the holes in the plate layer so the
      // actual scene shows through, including where the cuts meet its edges.
      const hasDevelopingOpening = state.bonds.some(bond =>
        state.loaded.has(bond.component) && bond.crackPath && bond.damage > 0);
      const plate = connectivity.failedBonds.length || hasDevelopingOpening
        ? fractureLayer(state, "fracturePlateLayer", ctx) : null;
      const material = plate ? plate.paint : ctx;
      material.save();
      clipDeformedVoidPlate(material, mask.bounds, curvedContours);
      material.fillStyle = rgba(COLORS.rampNeutral, 0.22);
      material.fillRect(mask.bounds.left, mask.bounds.top, mask.bounds.width, mask.bounds.height);
      paintVoidPlateStrain(material, state, mask.bounds, renderX, renderY);
      material.restore();
      if (!connectivity.gripConnected) {
        const fragmentSeparation = connectivity.failedBonds.reduce((maximum, bond) =>
          Math.max(maximum, failedBondSeparationProgress(state, bond)), 0);
        material.save();
        material.globalAlpha *= fragmentSeparation;
        for (const face of state.faces) {
          if (!face.indices.some(index => state.fragmentOfNode[index] >= 0)) continue;
          const intactBonds = face.bonds.filter(bond => bond.damage < 0.985);
          const strain = intactBonds.reduce((sum, bond) => sum + Math.max(0, bond.strain), 0)
            / Math.max(1, intactBonds.length);
          const stress = Core.clamp(strain / 0.035);
          material.fillStyle = mixColor(COLORS.rampNeutral, COLORS.rampHigh, stress, 0.22 + stress * 0.14);
          fillFractureFace(material, state, face, connectivity.nodeRoots, renderX, renderY);
        }
        material.restore();
      }
      if (plate) {
        const erased = eraseFailedCohesiveOpenings(material, state, connectivity, renderX, renderY);
        renderedCrackBonds = erased.renderedBonds;
        maximumRenderedCrackOpening = erased.maximumOpening;
        developingCohesiveBonds = erased.developingBonds;
        maximumDevelopingCohesiveOpening = erased.maximumDevelopingOpening;
        ctx.save();
        ctx.resetTransform();
        ctx.drawImage(plate.canvas, 0, 0);
        ctx.restore();
      }
    }
    let damageSum = 0;
    let loadedBonds = 0;
    for (let index = 0; index < state.bonds.length; index += 1) {
      const bond = state.bonds[index];
      if (!state.loaded.has(bond.component)) {
        ctx.strokeStyle = rgba(COLORS.rampLow, mask.negativeSpace ? 0.045 : 0.19);
        ctx.lineWidth = (mask.negativeSpace ? 0.65 : 0.82) + meshStrokeIncrement;
        line(ctx, renderX(bond.ia), renderY(bond.ia), renderX(bond.ib), renderY(bond.ib));
        continue;
      }
      loadedBonds += 1;
      damageSum += bond.damage;
      if (bond.damage >= 0.985) {
        continue;
      }
      if (mask.negativeSpace && !bond.strut) {
        continue;
      }
      const strainLevel = Core.clamp(Math.max(0, bond.strain) / Math.max(0.01, bond.failure));
      const intensity = Math.max(bond.damage, strainLevel * 0.62);
      if (mask.negativeSpace) {
        // The filled faces carry the plate. Only a real island-support strut
        // remains explicit; ordinary solver bonds never become a crack mark.
        ctx.strokeStyle = rgba(COLORS.rampNeutral, 0.12 + strainLevel * 0.12);
        ctx.lineWidth = memberWidth;
      } else {
        ctx.strokeStyle = bond.strut
          ? mixColor(COLORS.paper, COLORS.rampHigh, intensity, 0.28 + intensity * 0.48)
          : mixColor(COLORS.rampLow, COLORS.rampHigh, intensity, 0.24 + intensity * 0.58);
        ctx.lineWidth = bond.strut
          ? 0.68 + meshStrokeIncrement + bond.damage * 0.5
          : memberWidth + bond.damage * 0.8;
      }
      line(ctx, renderX(bond.ia), renderY(bond.ia), renderX(bond.ib), renderY(bond.ib));
    }
    ctx.restore();

    fixtureCtx.save();
    fixtureCtx.strokeStyle = rgba(COLORS.paper, 0.36);
    fixtureCtx.lineWidth = 1.15;
    const grips = state.constraints.flatMap(({ top, bottom, component }) =>
      [[top, -1], [bottom, 1]]
        .filter(([nodes]) => nodes.length)
        .map(([nodes, side]) => ({
          nodes, ...Forces.midpoint(nodes, renderX, renderY), component, side
        })));
    // 4.32 kN preserves the former numeral scale of 0.12 times axial stiffness.
    const reference = mask.negativeSpace ? 8000 : 4320;
    const loads = [];
    for (const { nodes, y, component, side } of grips) {
      const rail = y + side * 9;
      line(fixtureCtx, component.left - 3, rail, component.right + 3, rail);
      loads.push(...Forces.nodeLoads(nodes, renderX, () => rail,
        node => -state.telemetryForceY[node], {
        side, reference: reference / nodes.length,
        color: COLORS.forceApplied, ink: COLORS.ink
      }));
    }
    Forces.drawFixtureLoads(fixtureCtx, w, h, fixtureExtent, loads);
    fixtureCtx.restore();
    env.legend = Forces.legend(env.legend, COLORS, "Applied force / grip reaction · N");

    const meanDamage = loadedBonds ? damageSum / loadedBonds : 0;
    if (mask.negativeSpace) {
      let maximumApertureDisplacement = 0;
      let restTop = Infinity;
      let restBottom = -Infinity;
      let currentTop = Infinity;
      let currentBottom = -Infinity;
      for (const index of state.voidBoundaryIndices) {
        const currentX = renderX(index);
        const currentY = renderY(index);
        maximumApertureDisplacement = Math.max(
          maximumApertureDisplacement,
          Math.hypot(currentX - state.restX[index], currentY - state.restY[index])
        );
        restTop = Math.min(restTop, state.restY[index]);
        restBottom = Math.max(restBottom, state.restY[index]);
        currentTop = Math.min(currentTop, currentY);
        currentBottom = Math.max(currentBottom, currentY);
      }
      simulationTelemetry.voidfracture = {
        solverBackend: state.solverBackend ?? "javascript",
        maximumApertureDisplacement,
        apertureHeightChange: Number.isFinite(restTop)
          ? (currentBottom - currentTop) - (restBottom - restTop)
          : 0,
        failedFraction: state.failedFraction,
        failedFaceCount: failedFaces.size,
        tearComponentCount,
        largestTearFaceCount,
        failedBondCount: connectivity.failedBonds.length,
        failedBondComponentCount: connectivity.failedBondComponentCount,
        largestFailedBondComponent: connectivity.largestFailedBondComponent,
        isolatedFailedBondCount: connectivity.isolatedFailedBondCount,
        intactComponentCount: connectivity.intactComponentCount,
        freeFragmentCount: state.detachedFragments.length,
        freeFragments: state.detachedFragments.map(({ nodes, releaseSeconds, vx, vy, spin }) => ({
          nodes, releaseSeconds, vx, vy, spin
        })),
        gripConnected: connectivity.gripConnected,
        throughCrack: connectivity.throughCrack,
        firstThroughCrackSeconds: state.firstGripDisconnectStep == null
          ? null : state.firstGripDisconnectStep / 72 * 60,
        failedPerimeterBondCount: failedPerimeterBonds.size,
        renderedCrackBondCount: renderedCrackBonds.size,
        developingCohesiveBondCount: developingCohesiveBonds.size,
        maximumDevelopingCohesiveOpening,
        maximumFaceSeparationProgress: connectivity.failedBonds.reduce((maximum, bond) =>
          Math.max(maximum, failedBondSeparationProgress(state, bond)), 0),
        remainingCohesiveBandBondCount: state.bonds.reduce((count, bond) =>
          count + Number(bond.crackPath && bond.damage < 0.985), 0),
        maximumRemainingCohesiveBandDamage: state.bonds.reduce((maximum, bond) =>
          bond.crackPath && bond.damage < 0.985 ? Math.max(maximum, bond.damage) : maximum, 0),
        maximumRemainingCohesiveBandStrain: state.bonds.reduce((maximum, bond) =>
          bond.crackPath && bond.damage < 0.985 ? Math.max(maximum, bond.strain) : maximum, 0),
        maximumRenderedCrackOpening,
        fullyErodedFaceCount: 0,
        renderingModel: "cohesive opening develops with damage before failed bonds form free surfaces",
        boundaryRendering: "smooth deformed numeral voids with raw faces only on detached fragments",
        reactionN: state.reactionN,
        topReactionN: state.topReactionN,
        bottomReactionN: state.bottomReactionN,
        reactionBalanceResidual: state.reactionBalanceResidual,
        forceEquilibriumResidual: state.forceEquilibriumResidual,
        linearSolverResidual: state.linearEquilibriumResidual,
        maximumStrain: state.maximumStrain,
        endStrain: state.endStrain,
        failureEvents: state.failureEvents.slice(),
        firstSnapSeconds: state.failureEvents.length
          ? state.failureEvents[0].step / 72 * 60
          : null,
        seededWeakBondCount: state.seededWeakBondCount,
        fractureVariant: state.fractureVariant,
        materialFaceCount: state.faces.length,
        strutCount: state.strutCount,
        catchingUp: state.catchingUp,
        solvedThroughSeconds: state.step * 60 / 72
      };
    } else {
      const specimens = state.constraints.map(({ component }) => {
        const disconnected = state.disconnectStepByComponent.get(component.index);
        return {
          x: component.cx,
          gripConnected: disconnected == null,
          firstThroughCrackSeconds: disconnected == null ? null : disconnected / 72 * 60
        };
      }).sort((a, b) => a.x - b.x);
      simulationTelemetry.fracture = {
        solverBackend: state.solverBackend ?? "javascript",
        failedFraction: state.failedFraction,
        failureEvents: state.failureEvents.slice(),
        firstSnapSeconds: state.failureEvents.length
          ? state.failureEvents[0].step / 72 * 60
          : null,
        seededWeakBondCount: state.seededWeakBondCount,
        fractureVariant: state.fractureVariant,
        specimens,
        freeFragmentCount: state.detachedFragments.length,
        freeFragments: state.detachedFragments.map(({ nodes, releaseSeconds, vx, vy, spin }) => ({
          nodes, releaseSeconds, vx, vy, spin
        })),
        reactionN: state.reactionN,
        forceEquilibriumResidual: state.forceEquilibriumResidual,
        renderFraction: state.renderFraction,
        catchingUp: state.catchingUp,
        solvedThroughSeconds: state.step * 60 / 72
      };
    }
    const condition = mask.negativeSpace
      ? `FAILED MEMBERS ${connectivity.failedBonds.length}`
      : `DAMAGE ${(meanDamage * 100).toFixed(1)} %`;
    return `EQUILIBRATED COHESIVE NUMERAL LATTICES · DEFORMATION ×${deformationScale.toFixed(1)} · Δ/H ${(state.endStrain * 100).toFixed(2)} %\nREACTION ${(state.reactionN / 1000).toFixed(1)} kN · ${condition} · FAILED ${(state.failedFraction * 100).toFixed(1)} %`;
  }

  const negativeMaskCache = new WeakMap();

  function negativeSpaceMask(voidMask, w, h) {
    if (negativeMaskCache.has(voidMask)) return negativeMaskCache.get(voidMask);
    const marginX = Math.max(42, voidMask.bounds.width * 0.07);
    const marginY = Math.max(54, voidMask.bounds.height * 0.22);
    const bounds = {
      left: Math.max(12, voidMask.bounds.left - marginX),
      right: Math.min(w - 12, voidMask.bounds.right + marginX),
      top: Math.max(12, voidMask.bounds.top - marginY),
      bottom: Math.min(h - 12, voidMask.bounds.bottom + marginY)
    };
    bounds.width = bounds.right - bounds.left;
    bounds.height = bounds.bottom - bounds.top;
    bounds.cx = (bounds.left + bounds.right) * 0.5;
    bounds.cy = (bounds.top + bounds.bottom) * 0.5;
    const offscreen = document.createElement("canvas");
    offscreen.width = w;
    offscreen.height = h;
    const offscreenCtx = offscreen.getContext("2d");
    offscreenCtx.fillStyle = "#fff";
    offscreenCtx.fillRect(bounds.left, bounds.top, bounds.width, bounds.height);
    offscreenCtx.globalCompositeOperation = "destination-out";
    offscreenCtx.drawImage(voidMask.canvas, 0, 0, w, h);
    const pointCache = new Map();
    const contains = (x, y) => x >= bounds.left && x <= bounds.right && y >= bounds.top && y <= bounds.bottom
      && !voidMask.contains(x, y);
    const points = (step) => {
      const roundedStep = Math.max(3, Math.round(step));
      if (pointCache.has(roundedStep)) return pointCache.get(roundedStep);
      const result = [];
      let gy = 0;
      for (let y = roundedStep * 0.5; y < h; y += roundedStep, gy += 1) {
        let gx = 0;
        for (let x = roundedStep * 0.5; x < w; x += roundedStep, gx += 1) {
          if (contains(x, y)) result.push({ x, y, gx, gy });
        }
      }
      pointCache.set(roundedStep, result);
      return result;
    };
    const result = { canvas: offscreen, bounds, contains, points, negativeSpace: true, voidMask };
    negativeMaskCache.set(voidMask, result);
    return result;
  }

  function drawVoidCompression(env) {
    const plateMask = negativeSpaceMask(env.mask, env.w, env.h);
    const plate = { ...env, mask: plateMask };
    const readout = drawStructural(plate);
    env.legend = plate.legend;
    return readout;
  }

  function drawVoidFracture(env) {
    const plateMask = negativeSpaceMask(env.mask, env.w, env.h);
    const plate = { ...env, mask: plateMask };
    const readout = drawFracture(plate);
    env.legend = plate.legend;
    return readout.replace("EQUILIBRATED COHESIVE NUMERAL LATTICES", "COHESIVE PLATE FRACTURE FROM NUMERAL-VOID STRESS CONCENTRATIONS");
  }

  function seismicDisplacementColor(level) {
    const magnitude = Math.abs(level);
    return mixColor(COLORS.rampNeutral, level < 0 ? COLORS.rampLow : COLORS.rampHigh,
      magnitude, 0.22 + magnitude * 0.48);
  }

  function drawShakeTable(env) {
    prepareScene(env, env.mode);
    const displacementView = env.mode === "seismic";
    const { values, readout, legend } = globalThis.SoftStructures.drawShear(
      env, COLORS, displacementView ? seismicDisplacementColor : null
    );
    env.legend = displacementView
      ? signedLegend("Lateral displacement (%H)", 100 * values.signedColorRange,
        [-1, 0, 1].map(level => [(level + 1) * 0.5, seismicDisplacementColor(level)]),
        "Relative to base · H = tallest digit")
      : legend;
    simulationTelemetry[env.mode] = values;
    return readout;
  }

  let granularSolverCache = null;
  const simulationTelemetry = Object.create(null);
  const maskContourCache = new WeakMap();

  function smoothMaskContour(mask, w, h, spacing = 2.25) {
    let cache = maskContourCache.get(mask);
    if (!cache) {
      cache = new Map();
      maskContourCache.set(mask, cache);
    }
    const key = `${w}:${h}:${spacing}`;
    if (cache.has(key)) return cache.get(key);
    if (mask.contours) {
      const segments = mask.contours.flatMap(loop => loop.flatMap((point, i) => {
        const next = loop[(i + 1) % loop.length];
        const count = Math.max(1, Math.ceil(Math.hypot(next.x - point.x, next.y - point.y) / spacing));
        return Array.from({ length: count }, (_, part) => ({
          x1: lerp(point.x, next.x, part / count), y1: lerp(point.y, next.y, part / count),
          x2: lerp(point.x, next.x, (part + 1) / count), y2: lerp(point.y, next.y, (part + 1) / count)
        }));
      }));
      cache.set(key, segments);
      return segments;
    }
    const columns = Math.ceil(w / spacing) + 1;
    const rows = Math.ceil(h / spacing) + 1;
    const samples = new Uint8Array(columns * rows);
    for (let y = 0; y < rows; y += 1) {
      for (let x = 0; x < columns; x += 1) {
        samples[y * columns + x] = mask.contains(
          Math.min(w - 0.5, x * spacing),
          Math.min(h - 0.5, y * spacing)
        ) ? 1 : 0;
      }
    }
    const segments = [];
    const add = (a, b) => segments.push({ x1: a.x, y1: a.y, x2: b.x, y2: b.y });
    for (let y = 0; y < rows - 1; y += 1) {
      for (let x = 0; x < columns - 1; x += 1) {
        const x0 = x * spacing;
        const x1 = Math.min(w, (x + 1) * spacing);
        const y0 = y * spacing;
        const y1 = Math.min(h, (y + 1) * spacing);
        const topLeft = samples[y * columns + x];
        const topRight = samples[y * columns + x + 1];
        const bottomRight = samples[(y + 1) * columns + x + 1];
        const bottomLeft = samples[(y + 1) * columns + x];
        const state = topLeft | (topRight << 1) | (bottomRight << 2) | (bottomLeft << 3);
        if (state === 0 || state === 15) continue;
        const top = { x: (x0 + x1) * 0.5, y: y0 };
        const right = { x: x1, y: (y0 + y1) * 0.5 };
        const bottom = { x: (x0 + x1) * 0.5, y: y1 };
        const left = { x: x0, y: (y0 + y1) * 0.5 };
        if (state === 1 || state === 14) add(left, top);
        else if (state === 2 || state === 13) add(top, right);
        else if (state === 3 || state === 12) add(left, right);
        else if (state === 4 || state === 11) add(right, bottom);
        else if (state === 6 || state === 9) add(top, bottom);
        else if (state === 7 || state === 8) add(left, bottom);
        else if (state === 5) {
          add(left, top);
          add(right, bottom);
        } else if (state === 10) {
          add(top, right);
          add(bottom, left);
        }
      }
    }
    cache.set(key, segments);
    return segments;
  }

  function drawSmoothMaskContour(ctx, segments, strokeStyle, skipSegment = () => false) {
    ctx.save();
    ctx.strokeStyle = strokeStyle;
    ctx.lineWidth = 0.9;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.beginPath();
    for (const segment of segments) {
      const midpointX = (segment.x1 + segment.x2) * 0.5;
      const midpointY = (segment.y1 + segment.y2) * 0.5;
      if (skipSegment(midpointX, midpointY)) continue;
      ctx.moveTo(segment.x1, segment.y1);
      ctx.lineTo(segment.x2, segment.y2);
    }
    ctx.stroke();
    ctx.restore();
  }

  function circleInsideMask(mask, x, y, radius) {
    if (!mask.contains(x, y)) return false;
    for (let sample = 0; sample < 8; sample += 1) {
      const angle = sample / 8 * TAU;
      if (!mask.contains(x + Math.cos(angle) * radius, y + Math.sin(angle) * radius)) return false;
    }
    return true;
  }

  function compactGranularPoints(mask, step) {
    const points = [];
    const { left, right, top, bottom } = mask.bounds;
    for (let gy = 0, y = top; y <= bottom; gy += 1, y += step) {
      for (let gx = 0, x = left; x <= right; gx += 1, x += step) {
        if (mask.contains(x, y)) points.push({ x, y, gx, gy });
      }
    }
    return points;
  }

  function glyphBottomSurface(mask, component, x, sampleStep) {
    let surface = null;
    for (let y = component.top - sampleStep; y <= component.bottom + sampleStep * 2; y += 0.5) {
      if (mask.contains(x, y)) surface = y;
    }
    return surface;
  }

  function createGlyphOutlet(mask, component, radius, packingStep, particleCount) {
    const downwardBoundary = component.points.filter((point) => (
      point.y >= component.bottom - packingStep * 3
      && mask.contains(point.x, point.y)
      && !mask.contains(point.x, point.y + radius * 1.25)
    ));
    const candidates = downwardBoundary.length ? downwardBoundary : component.points;
    const lowestY = Math.max(...candidates.map((point) => point.y));
    const foot = candidates.filter((point) => point.y >= lowestY - packingStep * 0.8);
    const x = foot.reduce((sum, point) => sum + point.x, 0) / Math.max(1, foot.length);
    const chargeScale = Math.sqrt(Math.max(1, particleCount) / 176);
    const halfWidth = Math.min(
      component.width * 0.16,
      radius * Core.clamp(2.75 + chargeScale * 0.38, 2.9, 3.7)
    );
    const points = [];
    const sampleStep = Math.max(0.45, radius * 0.35);
    for (let sampleX = x - halfWidth; sampleX <= x + halfWidth + 1e-6; sampleX += sampleStep) {
      const y = glyphBottomSurface(mask, component, sampleX, packingStep);
      if (y != null && y >= component.bottom - packingStep * 3.5) points.push({ x: sampleX, y });
    }
    const surfaceY = points.length ? Math.max(...points.map((point) => point.y)) : component.bottom;
    return {
      x,
      topY: surfaceY,
      bottomY: surfaceY,
      halfWidth,
      points,
      horizontalTolerance: Math.max(0.75, radius * 0.62),
      openingInset: radius * 0.14,
      component,
      placement: "lowest-exterior-glyph-contour"
    };
  }

  function createGranularSolver(mask, bounds, seed, w, h) {
    // Very small glyphs need proportionally smaller grains and openings to
    // hold a minute's charge. Higher viewports can still have narrow glyphs.
    const grainScale = Math.min(1, mask.fontSize / 225);
    const grainRadius = Core.clamp(Math.min(w, h) / 410, 1.85, 2.45) * grainScale;
    const chamberHeight = grainScale < 1 ? Math.min(h, 720 * mask.fontSize / 243.2) : h;
    const packingStep = grainRadius * 2.45;
    const points = packingStep < 3 ? compactGranularPoints(mask, packingStep) : undefined;
    const structure = lattice(mask, packingStep, points);
    const components = structure.components.filter((component) => component.height >= bounds.height * 0.34);
    const activeComponents = new Set(components.map((component) => component.index));
    const maximumParticles = Math.round(Core.clamp(Math.min(w, h) / 900, 0.8, 1.25) * 880);
    const usablePoints = structure.points.filter((point) => (
      activeComponents.has(point.component.index)
      && circleInsideMask(mask, point.x, point.y, grainRadius * 1.12)
    ));
    const particleCount = Math.min(usablePoints.length, maximumParticles);
    const stride = usablePoints.length / Math.max(1, particleCount);
    const selected = Array.from({ length: particleCount }, (_, index) => usablePoints[Math.floor(index * stride)]);
    const byComponent = new Map();
    for (const point of selected) {
      const id = point.component.index;
      byComponent.set(id, (byComponent.get(id) || 0) + 1);
    }
    const outlets = new Map(components.map((component) => [
      component.index,
      [createGlyphOutlet(
        mask,
        component,
        grainRadius,
        packingStep,
        byComponent.get(component.index) || 0
      )]
    ]));
    const particles = [];
    for (let index = 0; index < selected.length; index += 1) {
      const point = selected[index];
      const radius = grainRadius * (0.88 + seeded(seed, index, "dem-radius") * 0.18);
      const x = point.x + (seeded(seed, index, "dem-jitter-x") - 0.5) * packingStep * 0.09;
      const y = point.y + (seeded(seed, index, "dem-jitter-y") - 0.5) * packingStep * 0.09;
      particles.push({
        x, y, vx: 0, vy: 0, radius, inverseMass: 1 / (radius * radius),
        oldX: x, oldY: y, component: point.component.index,
        escaped: false, deposited: false, boundaryExit: false,
      });
    }

    const wallSegments = smoothMaskContour(mask, w, h, Math.max(1.8, grainRadius * 0.82));
    const wallCellSize = Math.max(8, grainRadius * 4.2);
    const wallHashColumns = Math.ceil(w / wallCellSize) + 4;
    const wallHashOffset = 2;
    const wallSegmentHash = new Map();
    const wallPadding = grainRadius * 1.35 + 1;
    const wallKey = (cellX, cellY) => cellY * wallHashColumns + cellX;
    for (let index = 0; index < wallSegments.length; index += 1) {
      const segment = wallSegments[index];
      const minimumX = Math.floor((Math.min(segment.x1, segment.x2) - wallPadding) / wallCellSize) + wallHashOffset;
      const maximumX = Math.floor((Math.max(segment.x1, segment.x2) + wallPadding) / wallCellSize) + wallHashOffset;
      const minimumY = Math.floor((Math.min(segment.y1, segment.y2) - wallPadding) / wallCellSize) + wallHashOffset;
      const maximumY = Math.floor((Math.max(segment.y1, segment.y2) + wallPadding) / wallCellSize) + wallHashOffset;
      for (let cellY = minimumY; cellY <= maximumY; cellY += 1) {
        for (let cellX = minimumX; cellX <= maximumX; cellX += 1) {
          const key = wallKey(cellX, cellY);
          if (!wallSegmentHash.has(key)) wallSegmentHash.set(key, []);
          wallSegmentHash.get(key).push(index);
        }
      }
    }
    const contactCellSize = grainScale < 1 ? grainRadius * 3.36 : 6.2;
    const contactHashColumns = Math.ceil(w / contactCellSize) + 4;
    const contactHashRows = Math.ceil(h / contactCellSize) + 4;

    return {
      key: `${seed}:${w}:${h}`,
      mask,
      bounds,
      components,
      outlets,
      w, h,
      particles,
      grainRadius,
      initialMass: particles.reduce((sum, particle) => sum + 1 / particle.inverseMass, 0),
      step: 0,
      progress: 0,
      dt: 1 / 60,
      gravity: 7.45 * chamberHeight / 720,
      groundY: Math.min(h * 0.84, bounds.bottom + chamberHeight * 0.26),
      contactCellSize,
      contactHashColumns,
      contactHashRows,
      contactHashOffset: 2,
      contactHead: new Int32Array(contactHashColumns * contactHashRows),
      contactNext: new Int32Array(particles.length),
      wallSegments,
      wallSegmentHash,
      wallCellSize,
      wallHashColumns,
      wallHashOffset,
      groundLeft: Math.max(0, bounds.left - 24),
      groundRight: Math.min(w, bounds.right + 24),
      maximumSpeed: 0,
      wallContacts: [],
      captureContacts: false,
      firstEscapeSeconds: null,
      lastEscapeSeconds: null,
      firstArrivalSeconds: null,
      lastArrivalSeconds: null
    };
  }

  function outletSurfaceY(outlet, x, y, radius) {
    if (!outlet.points?.length) return outlet.topY;
    let nearest = null;
    let nearestScore = Infinity;
    const minimumSurfaceY = y - radius * 0.35;
    for (const point of outlet.points) {
      const horizontalDistance = Math.abs(point.x - x);
      if (horizontalDistance > outlet.horizontalTolerance || point.y < minimumSurfaceY) continue;
      const score = point.y - minimumSurfaceY + horizontalDistance * 0.35;
      if (score >= nearestScore) continue;
      nearest = point;
      nearestScore = score;
    }
    return nearest?.y ?? null;
  }

  function outletIsOpen(outlet, x, y, radius) {
    const surfaceY = outletSurfaceY(outlet, x, y, radius);
    if (surfaceY == null) return false;
    return Math.abs(x - outlet.x) <= outlet.halfWidth - radius * 0.15
      && y + radius >= surfaceY - outlet.openingInset;
  }

  function outletContourIsOpen(outlet, x, y) {
    const verticalTolerance = Math.max(2.2, outlet.openingInset + 1.2);
    return outlet.points?.some((point) => (
      Math.abs(point.x - x) <= outlet.horizontalTolerance
      && Math.abs(point.y - y) <= verticalTolerance
    )) || false;
  }

  function matchingOutlet(outlets, x, y, radius) {
    return outlets.find((outlet) => outletIsOpen(outlet, x, y, radius)) || null;
  }

  function pointSegmentDistanceSquared(x, y, segment) {
    const dx = segment.x2 - segment.x1;
    const dy = segment.y2 - segment.y1;
    const lengthSquared = dx * dx + dy * dy;
    const fraction = lengthSquared > 1e-12
      ? Core.clamp(((x - segment.x1) * dx + (y - segment.y1) * dy) / lengthSquared)
      : 0;
    const offsetX = x - (segment.x1 + fraction * dx);
    const offsetY = y - (segment.y1 + fraction * dy);
    return offsetX * offsetX + offsetY * offsetY;
  }

  function nearGranularWall(state, particle) {
    const cellX = Math.floor(particle.x / state.wallCellSize) + state.wallHashOffset;
    const cellY = Math.floor(particle.y / state.wallCellSize) + state.wallHashOffset;
    const candidates = state.wallSegmentHash.get(cellY * state.wallHashColumns + cellX);
    if (!candidates) return false;
    const travel = Math.hypot(particle.vx, particle.vy) * state.dt;
    const thresholdSquared = (particle.radius + Math.max(0.65, travel)) ** 2;
    return candidates.some(index => pointSegmentDistanceSquared(
      particle.x, particle.y, state.wallSegments[index]
    ) <= thresholdSquared);
  }

  function resolveGranularWall(state, particle) {
    if (particle.escaped) return;
    if (!nearGranularWall(state, particle)) return;
    const outlets = state.outlets.get(particle.component) || [];
    if (matchingOutlet(outlets, particle.x, particle.y, particle.radius)) {
      particle.escaped = true;
      particle.escapeSeconds = (state.step + 1) * state.dt;
      state.firstEscapeSeconds ??= particle.escapeSeconds;
      state.lastEscapeSeconds = particle.escapeSeconds;
      return;
    }

    for (let iteration = 0; iteration < 3; iteration += 1) {
      let inwardX = 0;
      let inwardY = 0;
      let outside = 0;
      for (let sample = 0; sample < 12; sample += 1) {
        const angle = sample / 12 * TAU;
        const nx = Math.cos(angle);
        const ny = Math.sin(angle);
        const sampleX = particle.x + nx * particle.radius;
        const sampleY = particle.y + ny * particle.radius;
        if (!state.mask.contains(sampleX, sampleY)
          && !matchingOutlet(outlets, sampleX, sampleY, particle.radius * 0.2)) {
          inwardX -= nx;
          inwardY -= ny;
          outside += 1;
        }
      }
      if (!outside) break;
      const magnitude = Math.hypot(inwardX, inwardY);
      if (magnitude < 1e-6) {
        particle.x = particle.oldX;
        particle.y = particle.oldY;
        particle.vx *= -0.12;
        particle.vy *= -0.12;
        return;
      }
      const nx = inwardX / magnitude;
      const ny = inwardY / magnitude;
      if (state.captureContacts) {
        state.wallContacts.push({
          x: particle.x - nx * particle.radius,
          y: particle.y - ny * particle.radius,
          intensity: Core.clamp(outside / 8)
        });
      }
      const correction = Math.min(particle.radius * 0.72, 0.22 + outside * particle.radius * 0.13);
      particle.x += nx * correction;
      particle.y += ny * correction;
      const normalVelocity = particle.vx * nx + particle.vy * ny;
      if (normalVelocity < 0) {
        const tangentX = particle.vx - normalVelocity * nx;
        const tangentY = particle.vy - normalVelocity * ny;
        particle.vx = -normalVelocity * 0.16 * nx + tangentX * 0.58;
        particle.vy = -normalVelocity * 0.16 * ny + tangentY * 0.58;
      }
    }
    if (!state.mask.contains(particle.x, particle.y)
      && !matchingOutlet(outlets, particle.x, particle.y, particle.radius)) {
      particle.x = particle.oldX;
      particle.y = particle.oldY;
      particle.vx *= -0.12;
      particle.vy *= -0.12;
    }
  }

  function markGranularDeposited(state, particle) {
    if (particle.deposited) return;
    particle.deposited = true;
    particle.arrivalSeconds = (state.step + 1) * state.dt;
    state.firstArrivalSeconds ??= particle.arrivalSeconds;
    state.lastArrivalSeconds = particle.arrivalSeconds;
  }

  function resolveGranularGround(state, particle) {
    if (!state.externalFeed && !particle.escaped) return;
    if (particle.y + particle.radius <= state.groundY) return;
    particle.y = state.groundY - particle.radius;
    if (particle.vy > 0) particle.vy *= -0.12;
    markGranularDeposited(state, particle);
    particle.vx *= 0.72;
    if (Math.abs(particle.vy) < 0.28) particle.vy = 0;
  }

  function rebuildGranularHash(state) {
    state.contactHead.fill(-1);
    state.contactNext.fill(-1);
    for (let index = 0; index < state.particles.length; index += 1) {
      const particle = state.particles[index];
      if (particle.active === false) continue;
      const cellX = Math.floor(particle.x / state.contactCellSize) + state.contactHashOffset;
      const cellY = Math.floor(particle.y / state.contactCellSize) + state.contactHashOffset;
      if (cellX < 0 || cellX >= state.contactHashColumns
        || cellY < 0 || cellY >= state.contactHashRows) continue;
      const key = cellY * state.contactHashColumns + cellX;
      state.contactNext[index] = state.contactHead[key];
      state.contactHead[key] = index;
    }
  }

  function resolveGranularContacts(state) {
    rebuildGranularHash(state);
    for (let index = 0; index < state.particles.length; index += 1) {
      const particle = state.particles[index];
      if (particle.active === false) continue;
      const cellX = Math.floor(particle.x / state.contactCellSize) + state.contactHashOffset;
      const cellY = Math.floor(particle.y / state.contactCellSize) + state.contactHashOffset;
      for (let offsetY = -1; offsetY <= 1; offsetY += 1) {
        for (let offsetX = -1; offsetX <= 1; offsetX += 1) {
          const neighborCellX = cellX + offsetX;
          const neighborCellY = cellY + offsetY;
          if (neighborCellX < 0 || neighborCellX >= state.contactHashColumns
            || neighborCellY < 0 || neighborCellY >= state.contactHashRows) continue;
          const key = neighborCellY * state.contactHashColumns + neighborCellX;
          for (let neighborIndex = state.contactHead[key]; neighborIndex >= 0;
            neighborIndex = state.contactNext[neighborIndex]) {
            if (neighborIndex <= index) continue;
            const neighbor = state.particles[neighborIndex];
            if (neighbor.active === false) continue;
            const dx = neighbor.x - particle.x;
            const dy = neighbor.y - particle.y;
            const minimumDistance = particle.radius + neighbor.radius;
            const distanceSquared = dx * dx + dy * dy;
            if (distanceSquared >= minimumDistance * minimumDistance) continue;
            const distance = Math.max(1e-6, Math.sqrt(distanceSquared));
            const nx = dx / distance;
            const ny = dy / distance;
            // A grain is received by the collector when it touches the floor
            // or contacts an already received grain from above.
            if (state.externalFeed || (particle.escaped && neighbor.escaped)) {
              if (ny > 0.35 && neighbor.deposited) markGranularDeposited(state, particle);
              if (ny < -0.35 && particle.deposited) markGranularDeposited(state, neighbor);
            }
            const inverseMassSum = particle.inverseMass + neighbor.inverseMass;
            const overlap = minimumDistance - distance;
            const correction = overlap * 0.72 / inverseMassSum;
            particle.x -= nx * correction * particle.inverseMass;
            particle.y -= ny * correction * particle.inverseMass;
            neighbor.x += nx * correction * neighbor.inverseMass;
            neighbor.y += ny * correction * neighbor.inverseMass;

            const relativeX = neighbor.vx - particle.vx;
            const relativeY = neighbor.vy - particle.vy;
            const normalVelocity = relativeX * nx + relativeY * ny;
            if (normalVelocity >= 0) continue;
            const normalImpulse = -(1 + 0.18) * normalVelocity / inverseMassSum;
            let tangentX = relativeX - normalVelocity * nx;
            let tangentY = relativeY - normalVelocity * ny;
            const tangentMagnitude = Math.hypot(tangentX, tangentY);
            if (tangentMagnitude > 1e-8) {
              tangentX /= tangentMagnitude;
              tangentY /= tangentMagnitude;
            }
            const unconstrainedFriction = -tangentMagnitude / inverseMassSum;
            const frictionImpulse = Core.clamp(unconstrainedFriction, -normalImpulse * 0.44, normalImpulse * 0.44);
            const impulseX = normalImpulse * nx + frictionImpulse * tangentX;
            const impulseY = normalImpulse * ny + frictionImpulse * tangentY;
            particle.vx -= impulseX * particle.inverseMass;
            particle.vy -= impulseY * particle.inverseMass;
            neighbor.vx += impulseX * neighbor.inverseMass;
            neighbor.vy += impulseY * neighbor.inverseMass;
          }
        }
      }
    }
  }

  function stepGranularSolver(state) {
    state.maximumSpeed = 0;
    if (state.captureContacts) state.wallContacts = [];
    for (const particle of state.particles) {
      particle.oldX = particle.x;
      particle.oldY = particle.y;
      particle.vy += state.gravity * state.dt;
      particle.vx *= 0.9992;
      particle.vy *= 0.9992;
      particle.x += particle.vx * state.dt;
      particle.y += particle.vy * state.dt;
    }
    for (let iteration = 0; iteration < 3; iteration += 1) {
      for (const particle of state.particles) {
        resolveGranularWall(state, particle);
        resolveGranularGround(state, particle);
      }
      resolveGranularContacts(state);
    }
    for (const particle of state.particles) {
      resolveGranularWall(state, particle);
      resolveGranularGround(state, particle);
      particle.boundaryExit ||= particle.x < -particle.radius || particle.x > state.w + particle.radius
        || particle.y < -particle.radius || particle.y > state.h + particle.radius;
      state.maximumSpeed = Math.max(state.maximumSpeed, Math.hypot(particle.vx, particle.vy));
    }
    state.step += 1;
  }

  function granularState(mask, bounds, seed, w, h, progress, live) {
    const key = `${seed}:${w}:${h}`;
    const reset = !granularSolverCache || granularSolverCache.key !== key || progress < granularSolverCache.progress;
    if (reset) {
      granularSolverCache?.solver?.dispose();
      granularSolverCache = createGranularSolver(mask, bounds, seed, w, h);
      granularSolverCache.solver = Kernels?.createGrainSolver?.(granularSolverCache);
    }
    const state = granularSolverCache;
    const targetStep = Math.floor(Core.clamp(progress) * 60 / state.dt);
    if (state.solver) {
      const startStep = state.step;
      advancePlaybackSteps(state, targetStep, live, reset, () => {
        state.solver.step(live || state.step === targetStep - 1);
        state.step += 1;
      });
      if (state.step !== startStep) state.solver.snapshot();
    } else {
      advancePlaybackSteps(state, targetStep, live, reset, () => {
        state.captureContacts = live || state.step === targetStep - 1;
        stepGranularSolver(state);
      });
      state.captureContacts = false;
    }
    state.progress = progress;
    return state;
  }

  const grainRoles = { retained: "paper", falling: "cyan", collected: "sand" };

  function paintGrain(ctx, particle, phase, focus, speedScale) {
    const motion = Core.clamp(Math.hypot(particle.vx, particle.vy) / speedScale);
    const emphasis = !focus || focus === phase ? 1 : 0.14;
    ctx.fillStyle = rgba(COLORS[grainRoles[phase]], (0.56 + motion * 0.38) * emphasis);
    ctx.beginPath();
    ctx.arc(particle.x, particle.y, particle.radius, 0, TAU);
    ctx.fill();
  }

  function drawGranular(env) {
    const { ctx, w, h, progress, seed, mask } = env;
    const state = granularState(mask, mask.bounds, seed, w, h, progress, env.seek === false);
    if (env.geometry) Object.assign(env.geometry, {
      wall: mask, edgeWidth: wallLineWidth, particles: state.particles, particleKind: "grains"
    });
    prepareScene(env, "granular");
    const contours = smoothMaskContour(mask, w, h);
    const everyOutlet = Array.from(state.outlets.values()).flat();
    const skipsOutlet = (x, y) => everyOutlet.some((outlet) => outletContourIsOpen(outlet, x, y));
    const openContourSegmentCount = contours.reduce((count, segment) => (
      count + Number(skipsOutlet(
        (segment.x1 + segment.x2) * 0.5,
        (segment.y1 + segment.y2) * 0.5
      ))
    ), 0);
    const counts = { retained: 0, falling: 0, collected: 0, boundaryExit: 0 };
    const mass = { retained: 0, falling: 0, collected: 0, boundaryExit: 0 };
    const byComponent = Object.fromEntries(state.components.map((component) => [
      component.index,
      { retained: 0, falling: 0, collected: 0, boundaryExit: 0 }
    ]));
    let invalidCount = 0;
    let bypassedOutletCount = 0;
    const speedScale = Math.max(4, state.maximumSpeed * 0.72);
    ctx.save();
    for (const particle of state.particles) {
      const phase = particle.boundaryExit ? "boundaryExit"
        : particle.deposited ? "collected" : particle.escaped ? "falling" : "retained";
      counts[phase] += 1;
      mass[phase] += 1 / particle.inverseMass;
      byComponent[particle.component][phase] += 1;
      if (!Number.isFinite(particle.x + particle.y + particle.vx + particle.vy)) invalidCount += 1;
      // Component bounds come from the grain-packing samples and can stop a
      // fraction of a grain above the smooth mask at compact sizes.  A true
      // bypass is an unregistered grain outside the collision domain, not a
      // grain still sitting in that last curved row of glyph material.
      if (!particle.escaped && !state.mask.contains(particle.x, particle.y)) {
        bypassedOutletCount += 1;
      }
      if (particle.boundaryExit) continue;
      paintGrain(ctx, particle, phase, env.legendFocus, speedScale);
    }
    for (const contact of state.wallContacts.slice(-320)) {
      ctx.fillStyle = rgba(COLORS.orange, 0.12 + contact.intensity * 0.38);
      ctx.beginPath();
      ctx.arc(contact.x, contact.y, 0.8 + contact.intensity * 1.25, 0, TAU);
      ctx.fill();
    }
    const outlineAlpha = 0.42;
    drawSmoothMaskContour(ctx, contours, rgba(COLORS.outline, outlineAlpha), skipsOutlet);
    ctx.strokeStyle = rgba(COLORS.sandDark, 0.28);
    ctx.lineWidth = 0.85;
    line(ctx, state.groundLeft, state.groundY + 0.5, state.groundRight, state.groundY + 0.5);
    ctx.restore();

    const particleCount = state.particles.length;
    const dischargedPercent = particleCount ? 100 * (particleCount - counts.retained) / particleCount : 0;
    simulationTelemetry.granular = {
      solverBackend: state.solver?.backend ?? "javascript",
      catchingUp: state.catchingUp,
      solvedThroughSeconds: state.step * state.dt,
      particleCount,
      initialMass: state.initialMass,
      counts,
      mass,
      byComponent,
      invalidCount,
      bypassedOutletCount,
      dischargedPercent,
      remainingCount: counts.retained,
      outletCount: everyOutlet.length,
      meanGrainDiameter: state.grainRadius * 2,
      apertureWidths: everyOutlet.map((outlet) => outlet.halfWidth * 2),
      outlets: everyOutlet.map((outlet) => ({
        component: outlet.component.index,
        x: outlet.x,
        y: outlet.topY,
        width: outlet.halfWidth * 2,
        componentTop: outlet.component.top,
        componentBottom: outlet.component.bottom,
        componentLeft: outlet.component.left,
        componentRight: outlet.component.right,
        componentWidth: outlet.component.width,
        placement: outlet.placement
      })),
      firstEscapeSeconds: state.firstEscapeSeconds,
      lastEscapeSeconds: state.lastEscapeSeconds,
      firstArrivalSeconds: state.firstArrivalSeconds,
      lastArrivalSeconds: state.lastArrivalSeconds,
      contourSegmentCount: contours.length,
      openContourSegmentCount,
      wallContactCount: state.wallContacts.length,
      wallGeometry: "smooth-mask-contour",
      reservoirGeometry: "glyph-mask-only",
      outletGeometry: "openings-in-lowest-exterior-glyph-contour",
      guideWallCount: 0,
      auxiliaryChannelCount: 0,
      hiddenRoutingForce: false,
      floorRole: "receiver-only",
      outlineRenderOrder: "after-particles",
      persistentOutlineAlpha: outlineAlpha
    };
    return `2D HARD-DISK DEM · GLYPH-WALL GRAVITY + IMPULSE CONTACT + COULOMB FRICTION\n${particleCount} GRAINS · ${everyOutlet.length} LOW-POINT GLYPH OPENINGS · DISCHARGED ${dischargedPercent.toFixed(1)} % · COLLECTED ${counts.collected}`;
  }

  let granularFlowCache = null;
  const externalGrainContactNormals = Array.from({ length: 14 }, (_, i) => {
    const angle = i / 14 * TAU;
    return [Math.cos(angle), Math.sin(angle)];
  });

  function createGranularFlowSolver(mask, seed, w, h, legend) {
    // Scale the added supply with the available collector width. The same
    // fixed-radius grains otherwise pack too densely on narrow displays.
    const particleCount = Math.round(1200 + 300 * Core.clamp((w - 390) / 850));
    const glyphs = globalThis.CoupledMotion.glyphGeometry(mask).glyphs;
    const baseRadius = Core.clamp(Math.min(w, h) / 360, 2.05, 3.5);
    const particles = Array.from({ length: particleCount }, (_, index) => {
      const glyph = glyphs[index % glyphs.length];
      const radius = baseRadius * (0.82 + seeded(seed, index, "external-grain-radius") * 0.26);
      const spread = seeded(seed, index, "external-grain-x") + seeded(seed, index, "external-grain-spread") - 1;
      return {
        x: glyph.cx + spread * (glyph.maxX - glyph.minX) * 0.63,
        y: 34 - seeded(seed, index, "external-grain-y") * 24,
        oldX: 0,
        oldY: 0,
        vx: (seeded(seed, index, "external-grain-vx") - 0.5) * 5,
        vy: 0,
        radius,
        inverseMass: 1 / (radius * radius),
        releaseTime: index / particleCount * 55,
        active: false,
        deposited: false
      };
    });
    const contactCellSize = baseRadius * 2.2;
    const contactHashColumns = Math.ceil(w / contactCellSize) + 4;
    const contactHashRows = Math.ceil(h / contactCellSize) + 4;
    return {
      key: `${seed}:${w}:${h}`,
      mask,
      particles,
      step: 0,
      progress: 0,
      dt: 1 / 30,
      gravity: 12.6,
      groundY: h - 3,
      externalFeed: true,
      legend,
      contactCellSize,
      contactHashColumns,
      contactHashRows,
      contactHashOffset: 2,
      contactHead: new Int32Array(contactHashColumns * contactHashRows),
      contactNext: new Int32Array(particles.length),
      maximumSpeed: 0,
      activeCount: 0
    };
  }

  function resolveExternalGranularWall(state, particle, w) {
    if (!particle.active) return;
    let pushX = 0;
    let pushY = 0;
    let contacts = 0;
    for (const [nx, ny] of externalGrainContactNormals) {
      if (state.mask.contains(particle.x + nx * particle.radius, particle.y + ny * particle.radius)) {
        pushX -= nx;
        pushY -= ny;
        contacts += 1;
      }
    }
    if (state.mask.contains(particle.x, particle.y)) contacts += 3;
    if (contacts) {
      const { legend } = state;
      const { x, y, radius } = particle;
      if (legend && x + radius >= legend.left && x - radius <= legend.right
        && y + radius >= legend.top && y - radius <= legend.bottom) particle.touchedLegend = true;
      const magnitude = Math.hypot(pushX, pushY);
      if (magnitude < 1e-6) {
        particle.x = particle.oldX;
        particle.y = particle.oldY;
        particle.vx *= -0.18;
        particle.vy *= -0.18;
      } else {
        const nx = pushX / magnitude;
        const ny = pushY / magnitude;
        particle.x += nx * Math.min(particle.radius * 0.8, 0.3 + contacts * particle.radius * 0.12);
        particle.y += ny * Math.min(particle.radius * 0.8, 0.3 + contacts * particle.radius * 0.12);
        const normalVelocity = particle.vx * nx + particle.vy * ny;
        if (normalVelocity < 0) {
          const tangentX = particle.vx - normalVelocity * nx;
          const tangentY = particle.vy - normalVelocity * ny;
          particle.vx = -normalVelocity * 0.16 * nx + tangentX * 0.58;
          particle.vy = -normalVelocity * 0.16 * ny + tangentY * 0.58;
        }
      }
    }
    if (particle.x - particle.radius < 8) {
      particle.x = 8 + particle.radius;
      if (particle.vx < 0) particle.vx *= -0.16;
    }
    if (particle.x + particle.radius > w - 8) {
      particle.x = w - 8 - particle.radius;
      if (particle.vx > 0) particle.vx *= -0.16;
    }
    resolveGranularGround(state, particle);
  }

  function stepGranularFlow(state, w) {
    const time = (state.step + 1) * state.dt;
    state.activeCount = 0;
    state.maximumSpeed = 0;
    for (const particle of state.particles) {
      if (!particle.active && time >= particle.releaseTime) {
        particle.active = true;
        particle.oldX = particle.x;
        particle.oldY = particle.y;
      }
      if (!particle.active) continue;
      state.activeCount += 1;
      particle.oldX = particle.x;
      particle.oldY = particle.y;
      particle.vy += state.gravity * state.dt;
      particle.vx *= 0.999;
      particle.vy *= 0.999;
      particle.x += particle.vx * state.dt;
      particle.y += particle.vy * state.dt;
    }
    for (let iteration = 0; iteration < 2; iteration += 1) {
      for (const particle of state.particles) resolveExternalGranularWall(state, particle, w);
      resolveGranularContacts(state);
    }
    for (const particle of state.particles) {
      if (!particle.active) continue;
      resolveExternalGranularWall(state, particle, w);
      const speed = Math.hypot(particle.vx, particle.vy);
      state.maximumSpeed = Math.max(state.maximumSpeed, speed);
    }
    state.step += 1;
  }

  function granularFlowState(mask, seed, w, h, progress, live, legend) {
    const key = `${seed}:${w}:${h}`;
    const reset = !granularFlowCache || granularFlowCache.key !== key || progress < granularFlowCache.progress;
    if (reset) {
      granularFlowCache?.solver?.dispose();
      granularFlowCache = createGranularFlowSolver(mask, seed, w, h, legend);
      granularFlowCache.solver = Kernels?.createGrainSolver?.(granularFlowCache, {
        width: w, height: h, contours: mask.contours, normals: externalGrainContactNormals, legend
      });
    }
    const state = granularFlowCache;
    const targetStep = Math.floor(Core.clamp(progress) * 60 / state.dt);
    if (state.solver && !live && targetStep > state.step) {
      state.solver.advance(state.step, targetStep - state.step);
      state.step = targetStep;
      state.catchingUp = false;
    } else {
      advancePlaybackSteps(state, targetStep, live, reset, () => {
        if (state.solver) state.solver.advance(state.step++, 1);
        else stepGranularFlow(state, w);
      });
    }
    state.solver?.snapshot();
    state.progress = progress;
    return state;
  }

  function drawGranularFlow(env) {
    const { ctx, w, h, progress, seed, mask } = env;
    prepareScene(env, "granularflow");
    const state = granularFlowState(env.obstacleMask, seed, w, h, progress, env.seek === false, env.legendObstacle);
    if (env.geometry) Object.assign(env.geometry, {
      wall: state.mask, particles: state.particles, particleKind: "grains", edgeWidth: wallLineWidth
    });
    ctx.save();
    const contourSegments = smoothMaskContour(mask, w, h);
    ctx.strokeStyle = rgba(COLORS.sandDark, 0.34);
    line(ctx, 8, state.groundY - 0.5, w - 8, state.groundY - 0.5);
    const speedScale = Math.max(4, state.maximumSpeed * 0.72);
    let depositedCount = 0;
    let pileHeight = 0;
    let piledAboveFloorCount = 0;
    let lowestGrainEdge = 0;
    let legendHitCount = 0;
    for (const particle of state.particles) {
      if (!particle.active) continue;
      lowestGrainEdge = Math.max(lowestGrainEdge, particle.y + particle.radius);
      if (particle.touchedLegend) legendHitCount++;
      if (particle.deposited) {
        depositedCount += 1;
        pileHeight = Math.max(pileHeight, state.groundY - particle.y + particle.radius);
        if (particle.y + particle.radius < state.groundY - particle.radius) piledAboveFloorCount++;
      }
      paintGrain(ctx, particle, particle.deposited ? "collected" : "falling", env.legendFocus, speedScale);
    }
    const outlineAlpha = 0.54;
    drawSmoothMaskContour(ctx, contourSegments, rgba(COLORS.outline, outlineAlpha));
    ctx.restore();
    simulationTelemetry.granularflow = {
      solverBackend: state.solver?.backend ?? "javascript",
      catchingUp: state.catchingUp,
      solvedThroughSeconds: state.step * state.dt,
      particleCount: state.particles.length,
      activeCount: state.activeCount,
      depositedCount,
      piledAboveFloorCount,
      pileHeight,
      lowestGrainEdge,
      legendHitCount,
      floorY: state.groundY,
      contourSegmentCount: contourSegments.length,
      wallGeometry: "smooth-mask-contour",
      outlineRenderOrder: "after-particles",
      persistentOutlineAlpha: outlineAlpha
    };
    return `EXTERNAL 2D HARD-DISK DEM · NUMERAL COLLISION OBSTACLES\n${state.activeCount}/${state.particles.length} RELEASED · e 0.18 · μ 0.44 · DEPOSITED ${depositedCount}`;
  }

  let electrostaticCache = null;
  const electrostaticModelWidthM = 0.24;

  function electrostaticState(mask, seed, w, h) {
    const columns = 160;
    const rows = Math.max(72, Math.round(columns * h / w));
    const key = `${seed}:${w}:${h}:${columns}:${rows}`;
    if (electrostaticCache?.key === key) return electrostaticCache;
    const grid = buildExteriorGrid(mask, w, h, columns, rows);
    const { solid, mesh } = grid;
    const potential = new Float32Array(solid.length);
    for (let y = 0; y < rows; y += 1) {
      for (let x = 0; x < columns; x += 1) {
        const cell = y * columns + x;
        potential[cell] = solid[cell] ? 0 : 1;
      }
    }
    // One physical scale maps both screen axes. Rectangular grid cells can
    // result from the minimum row count on wide viewports.
    const metersPerPixel = electrostaticModelWidthM / w;
    const dx = metersPerPixel * w / columns;
    const dy = metersPerPixel * h / rows;
    const problem = { columns, rows, solid, potential, dx, dy };
    const field = Kernels?.solveElectricField?.(problem) ?? Core.solveElectrostaticField(problem);
    electrostaticCache = { key, columns, rows, solid, mesh, dx, dy, ...field };
    return electrostaticCache;
  }

  function electrostaticFieldLayer(state) {
    const stops = [COLORS.rampLow, COLORS.rampNeutral, COLORS.rampHigh];
    const palette = stops.join(":");
    if (state.fieldLayer?.palette === palette) return state.fieldLayer;

    const { columns, rows, solid, fieldX, fieldY, maximumFieldGradient } = state;
    const colors = stops.map(hex => [1, 3, 5].map(index => parseInt(hex.slice(index, index + 2), 16)));
    const canvas = document.createElement("canvas");
    canvas.width = columns;
    canvas.height = rows;
    const layer = canvas.getContext("2d", { willReadFrequently: true });
    const pixels = layer.createImageData(columns, rows);

    // Use the peak of the unit-voltage solve for every frame. The boundary
    // drive scales opacity at draw time, including a completely unlit start.
    const reference = Math.max(1e-9, maximumFieldGradient);
    for (let cell = 0; cell < solid.length; cell++) {
      if (solid[cell]) continue;
      const level = Math.sqrt(Core.clamp(Math.hypot(fieldX[cell], fieldY[cell]) / reference));
      const stop = level < 0.5 ? 0 : 1;
      const blend = Core.smoothstep(0, 1, 2 * level - stop);
      const offset = cell * 4;
      for (let channel = 0; channel < 3; channel++) {
        pixels.data[offset + channel] = lerp(colors[stop][channel], colors[stop + 1][channel], blend);
      }
      pixels.data[offset + 3] = level * 255;
    }
    layer.putImageData(pixels, 0, 0);
    state.fieldLayer = { palette, canvas };
    return state.fieldLayer;
  }

  function sampleElectrostaticVector(state, x, y, w, h) {
    const gx = x * state.columns / w - 0.5;
    const gy = y * state.rows / h - 0.5;
    const column = Math.floor(gx);
    const row = Math.floor(gy);
    const tx = gx - column;
    const ty = gy - row;
    let fieldX = 0;
    let fieldY = 0;
    let weightSum = 0;
    for (let oy = 0; oy <= 1; oy++) {
      for (let ox = 0; ox <= 1; ox++) {
        const cx = column + ox;
        const cy = row + oy;
        if (cx < 0 || cy < 0 || cx >= state.columns || cy >= state.rows) continue;
        const cell = cy * state.columns + cx;
        if (state.solid[cell]) continue;
        const weight = (ox ? tx : 1 - tx) * (oy ? ty : 1 - ty);
        weightSum += weight;
        fieldX += state.fieldX[cell] * weight;
        fieldY += state.fieldY[cell] * weight;
      }
    }
    return weightSum > 1e-6 ? { x: fieldX / weightSum, y: fieldY / weightSum } : null;
  }

  function drawElectrostatics(env) {
    const { ctx, w, h, progress, mask, seed } = env;
    const state = electrostaticState(env.obstacleMask, seed, w, h);
    if (env.geometry) Object.assign(env.geometry, {
      domainMesh: state.mesh, edgeWidth: wallLineWidth,
      rim: env.sharedRim ? COLORS.outline : null
    });
    const drive = Core.smoothstep(0.02, 0.72, progress);
    const appliedVoltage = 120 * drive;
    const cellWidth = w / state.columns;
    const cellHeight = h / state.rows;
    const { canvas } = electrostaticFieldLayer(state);
    ctx.save();
    ctx.globalAlpha = 0.38 * drive;
    NumeralGeometry.paintConformingRaster(ctx, canvas, state.mesh, w, h);
    ctx.restore();
    prepareScene(env, "electrostatics");

    const seeds = [];
    for (let index = 0; index < 14; index += 1) {
      const x = (index + 0.5) / 14 * w;
      seeds.push({ x, y: cellHeight * 1.5 });
      seeds.push({ x, y: h - cellHeight * 1.5 });
    }
    for (let index = 0; index < 8; index += 1) {
      const y = (index + 0.5) / 8 * h;
      seeds.push({ x: cellWidth * 1.5, y });
      seeds.push({ x: w - cellWidth * 1.5, y });
    }

    ctx.save();
    clipNumeralGrid(ctx, env.obstacleMask, w, h, true);
    if (drive > 0) {
      drawIntegralCurves(
        ctx,
        seeds,
        (x, y) => sampleElectrostaticVector(state, x, y, w, h),
        {
          width: w,
          height: h,
          stepSize: 3.8,
          contains: (x, y) => !env.obstacleMask.contains(x, y),
          maximumSteps: 420,
          minimumMagnitude: 1e-5 / Math.max(state.dx, state.dy),
          minimumPoints: 5,
          lineWidth: 0.9,
          strokeStyle: (index) => index % 5 === 0
            ? rgba(COLORS.paper, drive * 0.36)
            : rgba(COLORS.rampNeutral, drive * 0.29)
        }
      );
    }
    if (!env.sharedRim) {
      strokeNumeralBoundary(ctx, mask, w, h, rgba(COLORS.outline, 0.29 + drive * 0.11));
    }
    ctx.restore();

    const maximumFieldVPerM = state.maximumFieldGradient * appliedVoltage;
    env.legend = {
      title: "Electric field |E| (kV/m)",
      stops: [[0, rgba(COLORS.rampLow, 0)], [0.25, rgba(COLORS.rampNeutral, 0.19 * drive)], [1, rgba(COLORS.rampHigh, 0.38 * drive)]],
      ticks: drive > 0 ? ["0", legendNumber(maximumFieldVPerM / 1000)] : ["0"],
      note: drive > 0 ? "Dark interiors are grounded" : "Boundary drive off"
    };
    simulationTelemetry.electrostatics = {
      solverBackend: state.backend ?? "javascript",
      driveScale: drive,
      appliedVoltage,
      conductorPotentialV: 0,
      boundaryPotentialV: appliedVoltage,
      maximumFieldVPerM,
      cellWidthM: state.dx,
      cellHeightM: state.dy,
      modelWidthM: electrostaticModelWidthM,
      visibleFieldLineCount: drive > 0 ? seeds.length : 0,
      rippleAmplitude: 0,
      fixedSpatialNormalization: true,
      solverIterations: state.solverIterations
    };
    return `DIRICHLET LAPLACE FIELD · GROUNDED NUMERAL CONDUCTORS · SURROUNDING BOUNDARY ${appliedVoltage.toFixed(1)} V\n|E|max ${(maximumFieldVPerM / 1000).toFixed(1)} kV/m · ${drive > 0 ? seeds.length : 0} INWARD FIELD LINES · ${electrostaticModelWidthM} m MODEL WIDTH · SOR ${state.solverIterations} ITERATIONS`;
  }

  function experimentDrawer(solveAndDraw) {
    return (env) => {
      if (env.geometry) {
        env.geometry.wall = env.mask;
        env.geometry.plate = { edgeWidth: Math.max(0.9, env.mask.pitch * 0.009), filled: !env.mode.startsWith("foam") };
      }
      const { values, readout, legend } = solveAndDraw(env, COLORS);
      if (legend) env.legend = legend;
      simulationTelemetry[env.mode] = values;
      return readout;
    };
  }

  function drawSoftStructure(mode, negativeSpace, fracture) {
    return experimentDrawer((env, colors) => {
      const mask = negativeSpace ? negativeSpaceMask(env.mask, env.w, env.h) : env.mask;
      prepareScene(env, mode);
      return globalThis.SoftStructures.drawStatic({ ...env, mask }, colors, fracture);
    });
  }

  function drawPlasticPress(env) {
    prepareScene(env, "plasticpress");
    const { values, readout, legend } = globalThis.PlasticPress.draw(env, COLORS);
    env.legend = legend;
    simulationTelemetry.plasticpress = values;
    return readout;
  }

  const DRAWERS = Object.freeze({
    thermal: drawThermal,
    thermalfield: drawThermalField,
    wave: drawWave,
    wavescattering: drawWaveScattering,
    drivenwave: drawDrivenWave,
    reaction: drawReaction,
    turing: drawTuring,
    turingfield: drawTuringField,
    reactionfield: drawReactionField,
    aerodynamics: drawAerodynamics,
    internalflow: drawInternalFlow,
    springchain: experimentDrawer(globalThis.CoupledMotion.drawChain),
    optics: experimentDrawer(globalThis.GlassOptics.draw),
    opticsfield: experimentDrawer(globalThis.GlassOptics.drawExternal),
    pendulums: experimentDrawer(globalThis.NumeralPendulums.draw),
    magneticfield: experimentDrawer(globalThis.GlyphMaterials.drawField),
    foam: experimentDrawer(globalThis.NumeralFoam.draw),
    foamfield: experimentDrawer(globalThis.NumeralFoam.drawExternal),
    solidification: experimentDrawer(globalThis.DirectionalSolidification.draw),
    solidificationfield: experimentDrawer(globalThis.DirectionalSolidification.drawExternal),
    seismic: drawShakeTable,
    voidcompression: drawVoidCompression,
    voidfracture: drawVoidFracture,
    structural: drawStructural,
    fracture: drawFracture,
    softvoidcompression: drawSoftStructure("softvoidcompression", true, false),
    softstructural: drawSoftStructure("softstructural", false, false),
    softvoidfracture: drawSoftStructure("softvoidfracture", true, true),
    softfracture: drawSoftStructure("softfracture", false, true),
    softseismic: drawShakeTable,
    granular: drawGranular,
    granularflow: drawGranularFlow,
    electrostatics: drawElectrostatics,
    plasticpress: drawPlasticPress
  });

  const missingDrawers = MODES.filter(mode => typeof DRAWERS[mode] !== "function");
  const unlistedDrawers = Object.keys(DRAWERS).filter(mode => !Object.hasOwn(META, mode));
  if (missingDrawers.length || unlistedDrawers.length) {
    throw new Error(`Simulation catalog and renderers disagree. Missing: ${missingDrawers.join(", ")}. Unlisted: ${unlistedDrawers.join(", ")}.`);
  }

  const reactionKey = {
    title: "Reaction state",
    keys: [["square", "rampLow", "Rest"], ["square", "rampNeutral", "Recovery / onset"], ["square", "rampHigh", "Excitation"]]
  };
  const fractureKey = {
    title: "Cohesive fracture",
    keys: [["line", "rampLow", "Intact"], ["line", "rampHigh", "Strain or damage"], ["gap", "paper", "Cohesive opening"]],
    note: "Opening develops with damage · free surface at damage ≥ 0.985"
  };
  const solidificationKey = {
    title: "Solidification",
    keys: [["square", "liquidHot", "Warm liquid"], ["square", "liquidCool", "Cool liquid"], ["line", "phaseFront", "Freezing front"],
      ["square", "grainAccent", "Grain interiors"], ["dark-line", "grainBoundary", "Grain boundaries"]]
  };
  const keyedLegends = {
    reaction: reactionKey,
    reactionfield: reactionKey,
    turing: {
      title: "Morphogen concentration",
      keys: [["square", "rampLow", "Substrate-rich"], ["square", "rampNeutral", "Pattern onset"], ["square", "rampHigh", "Activator-rich"]],
      note: "Diffusion-driven steady pattern"
    },
    turingfield: {
      title: "Morphogen concentration",
      keys: [["square", "rampLow", "Substrate-rich"], ["square", "rampNeutral", "Pattern onset"],
        ["square", "rampHigh", "Activator-rich"], ["line", "outline", "No-flux wall"]]
    },
    fracture: fractureKey,
    voidfracture: fractureKey,
    granular: {
      title: "Granular vessel",
      keys: [["dot", grainRoles.retained, "In vessel", "retained"],
        ["dot", grainRoles.falling, "Falling", "falling"], ["dot", grainRoles.collected, "In pile", "collected"]],
      note: "Select a group to highlight"
    },
    granularflow: {
      keys: [["dot", grainRoles.falling, "In stream", "falling"],
        ["dot", grainRoles.collected, "In pile", "collected"]],
      note: "Select a group to highlight"
    },
    springchain: {
      title: "Driven chain",
      keys: [["line", "orange", "Actuator"], ["line", "cyan", "Spring"], ["line", "blue", "Damper / anchor"],
        ["force", "forceApplied", "Actuator force · N"], ["force", "forceReaction", "Stop reaction · N"]]
    },
    optics: {
      title: "Glass optics",
      keys: [["line", "rampLow", "Sample rays"]],
      note: "Rays continue to the viewport boundary"
    },
    opticsfield: {
      title: "External Glass Optics",
      keys: [["line", "rampLow", "Sample rays"], ["square", "cyanDim", "Glass"]],
      note: "Numeral-shaped air gaps in glass"
    },
    pendulums: {
      title: "Pendulum linkage",
      keys: [["ring", "paper", "Center of mass"], ["arrow", "orange", "Initial impulse · left pendulum"],
        ["line", "orange", "Coupling spring"]]
    },
    magneticfield: {
      keys: [["line", "rampHigh", "North pole"], ["line", "rampLow", "South pole"], ["arrow", "paper", "Direction"]],
      note: "Equal poles rotate along each numeral"
    },
    solidification: solidificationKey,
    solidificationfield: { keys: solidificationKey.keys }
  };

  const legendMasks = new WeakMap();

  function simulationObstacles(env, mode) {
    const { mask, legendLayout } = env;
    env.legendObstacle = null;
    if (META[mode].geometry !== GEOMETRY.EXTERNAL_FIELD || !legendLayout || legendLayout.panelWidth < 40) return mask;
    const overlaps = legendLayout.top < mask.bounds.bottom && legendLayout.bottom > mask.bounds.top
      && legendLayout.left < mask.bounds.right && legendLayout.right > mask.bounds.left;
    if (overlaps) return mask;
    env.legendObstacle = legendLayout;
    let cached = legendMasks.get(mask);
    if (cached?.layout !== legendLayout) {
      const contours = [...mask.contours, legendLayout.contour];
      cached = { layout: legendLayout, mask: { ...mask, contours, contains: NumeralGeometry.prepareContains(contours) } };
      legendMasks.set(mask, cached);
    }
    return cached.mask;
  }

  function draw(mode, env) {
    const id = Object.hasOwn(DRAWERS, mode) ? mode : "structural";
    const key = Object.hasOwn(keyedLegends, id) ? keyedLegends[id] : null;
    env.legend = key ? { ...key, keys: key.keys.map(([shape, color, ...key]) => [shape, COLORS[color], ...key]) } : null;
    env.obstacleMask = simulationObstacles(env, id);
    if (env.geometry && env.legendObstacle) env.geometry.numeralContours = env.mask.contours;
    const readout = DRAWERS[id](env);
    const domainMesh = env.geometry?.domainMesh;
    const geometryModel = domainMesh?.renderedAsElements ? "single-boundary-conforming-control-volume-mesh"
      : domainMesh ? "unverified-grid-domain"
      : env.geometry?.mesh ? "single-solver-render-structural-mesh"
        : env.geometry?.continuum || env.geometry?.contourLoops || env.geometry?.wall
          ? "single-canonical-contour-domain" : "single-proxy-apparatus";
    simulationTelemetry[id] = {
      ...(simulationTelemetry[id] || {}),
      geometryModel,
      conformingBoundaryCellCount: domainMesh
        ? domainMesh.boundary.reduce((sum, value) => sum + value, 0) : 0,
      conformingBoundaryElementCount: domainMesh?.renderedBoundaryElementCount || 0,
      meshRendering: domainMesh?.renderingModel || null,
      duplicateDisplayMesh: false,
      cartesianGridOverlay: false,
      legendObstacle: env.legendObstacle ? {
        left: env.legendObstacle.left, top: env.legendObstacle.top,
        right: env.legendObstacle.right, bottom: env.legendObstacle.bottom
      } : null
    };
    if (!env.legend) throw new Error(`Missing simulation legend for ${id}`);
    return readout;
  }

  function getTelemetry(mode) {
    return simulationTelemetry[mode] || null;
  }

  function profileFor(mode) {
    const geometry = META[mode]?.geometry || GEOMETRY.INTERNAL_DOMAIN;
    return RENDER_PROFILES[geometry];
  }

  return {
    META,
    DRAWERS,
    COLORS,
    COLOR_SCHEMES,
    setColorScheme,
    GEOMETRY,
    RENDER_PROFILES,
    profileFor,
    draw,
    getTelemetry
  };
});
