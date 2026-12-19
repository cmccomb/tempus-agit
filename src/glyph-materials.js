(function (root) {
  "use strict";
  const directions = [
    [1, 0],
    [0, 1],
    [-1, 0],
    [0, -1],
    [1, 1],
    [-1, 1],
    [-1, -1],
    [1, -1]
  ];
  function generator(seed) {
    let s = seed >>> 0;
    const next = () => {
      s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
      return (s + 0.5) / 4294967296;
    };
    next.state = () => s;
    return next;
  }

  function materialGrid(mask, pitch, resolution) {
    const b = mask.bounds,
      cell = Math.max(1, pitch / resolution);
    const left = b.left - cell * 2,
      top = b.top - cell * 2;
    const cols = Math.ceil(b.width / cell) + 6,
      rows = Math.ceil(b.height / cell) + 6;
    const originX = left - cell / 2;
    const originY = top - cell / 2;
    const localContours = mask.contours?.map(loop => loop.map(point => ({
      x: point.x - originX,
      y: point.y - originY
    })));
    const mesh = localContours
      ? root.NumeralGeometry.conformingGrid(
        localContours, cols * cell, rows * cell, cols, rows, Boolean(mask.exterior)
      )
      : null;
    if (mesh) {
      mesh.localContours = mesh.contours;
      mesh.contours = mask.contours;
      mesh.originX = originX;
      mesh.originY = originY;
    }
    const ids = new Int32Array(rows * cols).fill(-1);
    const cells = [];
    for (let r = 1; r < rows - 1; r++)
      for (let c = 1; c < cols - 1; c++) {
        const x = left + c * cell,
          y = top + r * cell;
        if (mesh ? (!mesh.active[r * cols + c] || (mask.frameContains && !mask.frameContains(x, y)))
          : !mask.contains(x, y)) continue;
        ids[r * cols + c] = cells.length;
        cells.push({ x, y, row: r, col: c });
      }
    const neighbors = new Int32Array(cells.length * 8);
    cells.forEach(({ col, row }, i) =>
      directions.forEach(([dx, dy], j) => {
        neighbors[i * 8 + j] = ids[(row + dy) * cols + (col + dx)];
      })
    );
    return { left, top, cell, cells, ids, cols, rows, neighbors, mesh, originX, originY };
  }

  const externalMagnets = new WeakMap();
  const magneticFinalizer = typeof FinalizationRegistry === "function"
    ? new FinalizationRegistry(solver => solver.dispose()) : null;
  const samplesPerTurn = 720;
  const iterations = 200;
  const relaxation = 1.94;

  function poleLoops(mask, cell) {
    return mask.contours.map(points => {
      const edges = [];
      let perimeter = 0;
      let left = Infinity;
      let right = -Infinity;
      let top = Infinity;
      let origin = 0;
      for (let i = 0; i < points.length; i++) {
        const a = points[i];
        const b = points[(i + 1) % points.length];
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const length = Math.hypot(dx, dy);
        if (length < 1e-6) continue;
        if (a.y < top) {
          top = a.y;
          origin = perimeter;
        }
        left = Math.min(left, a.x);
        right = Math.max(right, a.x);
        const nx = -dy / length;
        const ny = dx / length;
        const sign = mask.contains(a.x + dx * 0.5 + nx * 0.6, a.y + dy * 0.5 + ny * 0.6) ? -1 : 1;
        // Keep long straight strokes resolved on the field grid as well as curves.
        const count = Math.ceil(length / (cell * 0.5));
        for (let j = 0; j < count; j++) {
          edges.push({
            a: { x: a.x + dx * j / count, y: a.y + dy * j / count },
            dx: dx / count, dy: dy / count, length: length / count,
            start: perimeter, nx: sign * nx, ny: sign * ny
          });
          perimeter += length / count;
        }
      }
      const slot = mask.slotAt((left + right) * 0.5);
      return {
        edges, perimeter, slot, phase: origin / perimeter + slot / 12,
        seedCount: Math.max(2, Math.round(perimeter / (mask.pitch * 0.52)))
      };
    }).filter(loop => loop.edges.length > 0);
  }

  function polePatch(loop, phase) {
    const { edges, perimeter } = loop;
    const start = (phase % 1) * perimeter;
    let index = edges.findIndex(edge => edge.start + edge.length > start);
    let from = start - edges[index].start;
    let remaining = perimeter * 0.5;
    const parts = [];
    while (remaining > 1e-9) {
      const edge = edges[index];
      const length = Math.min(remaining, edge.length - from);
      if (length > 1e-9) {
        const x = edge.a.x + edge.dx * (from / edge.length);
        const y = edge.a.y + edge.dy * (from / edge.length);
        const dx = edge.dx * (length / edge.length);
        const dy = edge.dy * (length / edge.length);
        parts.push({ x, y, dx, dy, length, nx: edge.nx, ny: edge.ny });
      }
      remaining -= length;
      index = (index + 1) % edges.length;
      from = 0;
    }
    return parts;
  }

  function magneticPatches(loops, turn) {
    return loops.map(loop => ({
      loop,
      north: polePatch(loop, loop.phase + turn),
      south: polePatch(loop, loop.phase + turn + 0.5)
    }));
  }

  function externalFieldGrid(mask, width, height) {
    const columns = 128;
    const rows = Math.max(48, Math.round(columns * height / width));
    const count = columns * rows;
    const mesh = root.NumeralGeometry.conformingGrid(mask.contours, width, height, columns, rows);
    const solid = mesh.active;
    const layer = document.createElement("canvas");
    layer.width = columns;
    layer.height = rows;
    const cellWidth = width / columns;
    const cellHeight = height / rows;
    const cell = Math.min(cellWidth, cellHeight);
    return {
      columns, rows, count, cellWidth, cellHeight, cell,
      weightX: (cell / cellWidth) ** 2,
      weightY: (cell / cellHeight) ** 2,
      solid, mesh, layer,
      source: new Float64Array(count), potential: new Float64Array(count),
      fieldX: new Float64Array(count), fieldY: new Float64Array(count),
      image: layer.getContext("2d").createImageData(columns, rows),
      referenceField: 0.8,
      rustSolver: root.ChronoGrayScottKernel?.createMagneticSolver?.(solid) ?? null
    };
  }

  function depositPatch(field, source, parts, sign) {
    // Deposit the signed arc length on cell centers. The bilinear weights sum
    // to one, so the positive and negative half-perimeters cancel on the grid.
    const { cell, cellWidth, cellHeight, columns, rows } = field;
    for (const { x, y, dx, dy, length } of parts) {
      const gx = Math.max(1, Math.min(columns - 2, (x + dx * 0.5) / cellWidth - 0.5));
      const gy = Math.max(1, Math.min(rows - 2, (y + dy * 0.5) / cellHeight - 0.5));
      const column = Math.floor(gx);
      const row = Math.floor(gy);
      const index = row * columns + column;
      const tx = gx - column;
      const ty = gy - row;
      const charge = -sign * length * cell / (cellWidth * cellHeight);
      source[index] += charge * (1 - tx) * (1 - ty);
      source[index + 1] += charge * tx * (1 - ty);
      source[index + columns] += charge * (1 - tx) * ty;
      source[index + columns + 1] += charge * tx * ty;
    }
  }

  function solveExternalField(field, patches) {
    const { count, columns, rows, weightX, weightY } = field;
    const source = new Float64Array(count);
    const potential = new Float64Array(count);
    for (const { north, south } of patches) {
      depositPatch(field, source, north, 1);
      depositPatch(field, source, south, -1);
    }
    if (field.rustSolver) {
      field.rustSolver.solve({ columns, rows, weightX, weightY, source, potential }, relaxation, iterations);
    } else {
      const scale = 0.5 / (weightX + weightY);
      for (let iteration = 0; iteration < iterations; iteration++) {
        for (let row = 1; row < rows - 1; row++) {
          for (let column = 1; column < columns - 1; column++) {
            const index = row * columns + column;
            const relaxed = scale * (weightX * (potential[index - 1] + potential[index + 1])
              + weightY * (potential[index - columns] + potential[index + columns]) - source[index]);
            potential[index] += relaxation * (relaxed - potential[index]);
          }
        }
      }
    }
    return { source, potential };
  }

  function measureStrayField(field) {
    if (field.rustSolver) {
      Object.assign(field, field.rustSolver.measure(field));
      return;
    }
    const { columns, rows, solid, potential, weightX, weightY, source } = field;
    let netSource = 0;
    let sourceMomentX = 0;
    let sourceMomentY = 0;
    let maximumField = 0;
    let residualSum = 0;
    let residualCount = 0;
    let nearFieldSum = 0;
    let nearFieldCount = 0;
    let farFieldSum = 0;
    let farFieldCount = 0;
    for (let row = 1; row < rows - 1; row++) {
      for (let column = 1; column < columns - 1; column++) {
        const index = row * columns + column;
        netSource += source[index];
        sourceMomentX += source[index] * (column + 0.5 - columns * 0.5);
        sourceMomentY += source[index] * (row + 0.5 - rows * 0.5);
        if (solid[index]) continue;
        const hx = -0.5 * Math.sqrt(weightX) * (potential[index + 1] - potential[index - 1]);
        const hy = -0.5 * Math.sqrt(weightY) * (potential[index + columns] - potential[index - columns]);
        field.fieldX[index] = hx;
        field.fieldY[index] = hy;
        const magnitude = Math.hypot(hx, hy);
        maximumField = Math.max(maximumField, magnitude);
        const adjacentMaterial = solid[index - 1] || solid[index + 1]
          || solid[index - columns] || solid[index + columns];
        if (adjacentMaterial) {
          nearFieldSum += magnitude;
          nearFieldCount++;
        }
        if (column < 8 || column >= columns - 8 || row < 8 || row >= rows - 8) {
          farFieldSum += magnitude;
          farFieldCount++;
        }
        if (!adjacentMaterial && Math.abs(source[index]) < 1e-12) {
          const middle = 2 * potential[index];
          residualSum += Math.abs(weightX * (potential[index - 1] + potential[index + 1] - middle)
            + weightY * (potential[index - columns] + potential[index + columns] - middle));
          residualCount++;
        }
      }
    }
    Object.assign(field, {
      netSource, sourceMomentX, sourceMomentY, maximumField,
      meanLaplaceResidual: residualSum / Math.max(1, residualCount),
      meanStrayNearField: nearFieldSum / Math.max(1, nearFieldCount),
      meanStrayFarField: farFieldSum / Math.max(1, farFieldCount)
    });
  }

  function advanceExternalField(state, turn) {
    const { field, loops, samples } = state;
    const sample = turn * samplesPerTurn;
    const first = Math.floor(sample);
    const amount = sample - first;
    for (const tick of samples.keys()) {
      if (tick !== first && tick !== first + 1) samples.delete(tick);
    }
    for (const tick of [first, first + 1]) {
      if (!samples.has(tick)) {
        samples.set(tick, solveExternalField(field, magneticPatches(loops, (tick % samplesPerTurn) / samplesPerTurn)));
      }
    }
    const a = samples.get(first);
    const b = samples.get(first + 1);
    // Poisson is linear, so interpolate both the source and its solution.
    // The two neighboring samples make a seek identical to continuous play.
    for (let i = 0; i < field.count; i++) {
      field.source[i] = a.source[i] + amount * (b.source[i] - a.source[i]);
      field.potential[i] = a.potential[i] + amount * (b.potential[i] - a.potential[i]);
    }
    measureStrayField(field);
  }

  function paintStrayField(field, tint) {
    const rgb = [1, 3, 5].map(offset => Number.parseInt(tint.slice(offset, offset + 2), 16));
    const scale = field.referenceField;
    for (let index = 0; index < field.count; index++) {
      const at = index * 4;
      if (field.solid[index]) {
        field.image.data[at + 3] = 0;
        continue;
      }
      const level = Math.min(1, Math.hypot(field.fieldX[index], field.fieldY[index]) / scale);
      field.image.data.set(rgb, at);
      field.image.data[at + 3] = Math.round(255 * 0.42 * level ** 0.72);
    }
    field.layer.getContext("2d").putImageData(field.image, 0, 0);
    field.tint = tint;
  }

  function sampleExternalField(field, x, y) {
    const gx = x / field.cellWidth - 0.5;
    const gy = y / field.cellHeight - 0.5;
    const column = Math.floor(gx);
    const row = Math.floor(gy);
    if (column < 0 || column >= field.columns - 1 || row < 0 || row >= field.rows - 1) return null;
    const index = row * field.columns + column;
    const tx = gx - column;
    const ty = gy - row;
    const { potential: grid } = field;
    const top = grid[index], topRight = grid[index + 1];
    const bottom = grid[index + field.columns], bottomRight = grid[index + field.columns + 1];
    const above = top + tx * (topRight - top);
    const below = bottom + tx * (bottomRight - bottom);
    const step = field.cell;
    // Use the gradient of the same interpolant used by the downhill check.
    const xField = -((1 - ty) * (topRight - top) + ty * (bottomRight - bottom)) * step / field.cellWidth;
    const yField = (above - below) * step / field.cellHeight;
    return { x: xField, y: yField, potential: above + ty * (below - above), magnitude: Math.hypot(xField, yField) };
  }

  function traceExternalField(field, seed, inside, direction = 1) {
    const points = [{ x: seed.x, y: seed.y }];
    let x = seed.x;
    let y = seed.y;
    const step = direction * field.cell * 0.42;
    const minimum = field.referenceField * 2e-4;
    let sample = sampleExternalField(field, x, y);
    const endAtWall = (tipX, tipY) => {
      let lo = 0, hi = 1;
      for (let i = 0; i < 10; i++) {
        const fraction = (lo + hi) * 0.5;
        if (inside(x + (tipX - x) * fraction, y + (tipY - y) * fraction)) hi = fraction;
        else lo = fraction;
      }
      const wall = { x: x + (tipX - x) * lo, y: y + (tipY - y) * lo };
      points.push(wall);
      return { points, wall };
    };
    for (let iteration = 0; iteration < 460; iteration++) {
      if (!sample || sample.magnitude < minimum) break;
      const midX = x + sample.x / sample.magnitude * step * 0.5;
      const midY = y + sample.y / sample.magnitude * step * 0.5;
      if (inside(midX, midY)) return endAtWall(midX, midY);
      const middle = sampleExternalField(field, midX, midY);
      if (!middle || middle.magnitude < minimum) break;
      const nextX = x + middle.x / middle.magnitude * step;
      const nextY = y + middle.y / middle.magnitude * step;
      if (inside(nextX, nextY)) return endAtWall(nextX, nextY);
      const next = sampleExternalField(field, nextX, nextY);
      if (!next || direction * (next.potential - sample.potential) >= 0) break;
      x = nextX;
      y = nextY;
      sample = next;
      points.push({ x, y });
    }
    return { points, wall: null };
  }

  function paintPole(ctx, parts) {
    ctx.moveTo(parts[0].x, parts[0].y);
    for (const { x, y, dx, dy } of parts) ctx.lineTo(x + dx, y + dy);
  }

  function wallPole(patches, wall) {
    if (!wall) return 0;
    let best = 4;
    let pole = 0;
    for (const { north, south } of patches) {
      for (const [sign, parts] of [[1, north], [-1, south]]) {
        for (const { x, y, dx, dy, length } of parts) {
          const fraction = Math.max(0, Math.min(1, ((wall.x - x) * dx + (wall.y - y) * dy) / length ** 2));
          const distance = (wall.x - x - fraction * dx) ** 2 + (wall.y - y - fraction * dy) ** 2;
          if (distance < best) {
            best = distance;
            pole = sign;
          }
        }
      }
    }
    return pole;
  }

  function paintFieldLines(ctx, field, patches, inside, bounds, colors) {
    const upperY = bounds.top * 0.48;
    const left = Math.max(field.cellWidth, bounds.left - bounds.width * 0.12);
    const right = Math.min(field.cellWidth * (field.columns - 1), bounds.right + bounds.width * 0.12);
    const upperSpacing = Math.max(field.cellWidth * 4, (right - left) / 12);
    const clearance = upperSpacing * 0.34;
    const fadeDistance = upperSpacing * 0.18;
    const coverageRadius = clearance + fadeDistance;
    const upperPoints = [];
    let fieldLineCount = 0;
    let northToSouthLineCount = 0;
    let upperFieldLineCount = 0;
    ctx.strokeStyle = colors.paper;
    ctx.lineWidth = 0.85;

    function paintLine(points, from, to, visibility = 1) {
      if (points.length < 4) return;
      fieldLineCount++;
      if (from > 0 && to < 0) northToSouthLineCount++;
      const opacity = visibility * Math.min(1, (points.length - 1) / 18);
      let reachesUpperBand = false;
      ctx.globalAlpha = opacity * 0.44;
      ctx.beginPath();
      ctx.moveTo(points[0].x, points[0].y);
      for (const point of points) {
        if (Math.abs(point.y - upperY) < coverageRadius) {
          upperPoints.push(point);
          reachesUpperBand = true;
        }
        ctx.lineTo(point.x, point.y);
      }
      ctx.stroke();
      if (reachesUpperBand) upperFieldLineCount++;

      const mid = Math.floor(points.length * 0.45);
      const tip = points[mid];
      const next = points[mid + 1];
      const angle = Math.atan2(next.y - tip.y, next.x - tip.x);
      ctx.globalAlpha = opacity * 0.64;
      ctx.beginPath();
      ctx.moveTo(tip.x - 4 * Math.cos(angle - 0.55), tip.y - 4 * Math.sin(angle - 0.55));
      ctx.lineTo(tip.x, tip.y);
      ctx.lineTo(tip.x - 4 * Math.cos(angle + 0.55), tip.y - 4 * Math.sin(angle + 0.55));
      ctx.stroke();
    }

    for (const { loop, north } of patches) {
      const spacing = loop.perimeter * 0.5 / loop.seedCount;
      let distance = spacing * 0.5;
      let start = 0;
      for (const { x, y, dx, dy, length, nx, ny } of north) {
        while (distance < start + length) {
          const fraction = (distance - start) / length;
          distance += spacing;
          const edge = { x: x + dx * fraction, y: y + dy * fraction };
          const seed = { x: edge.x + nx * field.cell * 0.55, y: edge.y + ny * field.cell * 0.55 };
          if (inside(seed.x, seed.y)) continue;
          const sample = sampleExternalField(field, seed.x, seed.y);
          if (!sample || sample.x * nx + sample.y * ny <= 0) continue;
          const { points, wall } = traceExternalField(field, seed, inside);
          points.unshift(edge);
          paintLine(points, 1, wallPole(patches, wall));
        }
        start += length;
      }
    }

    // Sample open space above the digits as well. Trace both directions so
    // upper lines can reach either pole as the patches rotate.
    for (let x = left + upperSpacing * 0.5; x < right; x += upperSpacing) {
      const seed = { x, y: upperY };
      if (inside(x, upperY)) continue;
      const nearestSquared = upperPoints.reduce((nearest, point) => Math.min(nearest,
        (point.x - x) ** 2 + (point.y - upperY) ** 2), coverageRadius ** 2);
      const visibility = (Math.sqrt(nearestSquared) - clearance) / fadeDistance;
      if (visibility <= 0) continue;
      const backward = traceExternalField(field, seed, inside, -1);
      const forward = traceExternalField(field, seed, inside);
      paintLine(backward.points.reverse().concat(forward.points.slice(1)),
        wallPole(patches, backward.wall), wallPole(patches, forward.wall), visibility);
    }
    return { fieldLineCount, northToSouthLineCount, upperFieldLineCount };
  }

  function drawMagneticField(env, colors) {
    const { ctx, mask, progress, w, h } = env;
    let state = externalMagnets.get(mask);
    if (!state) {
      const field = externalFieldGrid(mask, w, h);
      state = { field, loops: poleLoops(mask, field.cell), samples: new Map(), turn: -1 };
      if (field.rustSolver) magneticFinalizer?.register(field, field.rustSolver);
      externalMagnets.set(mask, state);
    }
    const { field, loops } = state;
    const turn = progress % 1;
    if (state.turn !== turn || field.tint !== colors.rampNeutral) {
      advanceExternalField(state, turn);
      paintStrayField(field, colors.rampNeutral);
      state.turn = turn;
    }
    const patches = magneticPatches(loops, turn);
    if (env.geometry) env.geometry.domainMesh = field.mesh;

    const boundaryMask = env.obstacleMask ?? mask;
    ctx.save();
    ctx.imageSmoothingEnabled = true;
    ctx.save();
    root.NumeralGeometry.clip(ctx, boundaryMask, w, h, true);
    root.NumeralGeometry.paintConformingRaster(ctx, field.layer, field.mesh, w, h);
    const lines = paintFieldLines(ctx, field, patches, boundaryMask.contains, mask.bounds, colors);
    ctx.restore();
    ctx.globalAlpha = 0.19;
    root.NumeralGeometry.paintConformingCells(ctx, field.mesh, () => colors.rampNeutral);

    ctx.globalAlpha = 0.95;
    ctx.lineWidth = 2.8;
    ctx.lineJoin = "round";
    ctx.strokeStyle = colors.rampHigh;
    ctx.beginPath();
    for (const { north } of patches) paintPole(ctx, north);
    ctx.stroke();
    ctx.strokeStyle = colors.rampLow;
    ctx.beginPath();
    for (const { south } of patches) paintPole(ctx, south);
    ctx.stroke();
    ctx.restore();

    const digitPoles = mask.slots.filter(slot => slot.index !== null).map(() => ({ north: 0, south: 0 }));
    for (const { loop, north, south } of patches) {
      for (const part of north) digitPoles[loop.slot].north += part.length;
      for (const part of south) digitPoles[loop.slot].south += part.length;
    }
    return {
      values: {
        solver: "magnetic-scalar-potential-poisson",
        solverBackend: field.rustSolver?.backend ?? "javascript",
        solverIterations: iterations,
        poleTurn: turn,
        digitPoles,
        netMagneticCharge: -field.netSource,
        sourceMomentX: -field.sourceMomentX,
        sourceMomentY: -field.sourceMomentY,
        maximumStrayField: field.maximumField,
        meanLaplaceResidual: field.meanLaplaceResidual,
        meanNearField: field.meanStrayNearField,
        meanFarField: field.meanStrayFarField,
        ...lines
      },
      readout: `MAGNETOSTATIC POISSON FIELD · ROTATING BOUNDARY POLES
EQUAL NORTH AND SOUTH ARCS · ${Math.round(turn * 360) % 360}° · ${lines.fieldLineCount} FIELD LINES`
    };
  }

  const api = { generator, materialGrid, drawField: drawMagneticField };
  root.GlyphMaterials = api;
  if (typeof module === "object" && module.exports) module.exports = api;
})(globalThis);
