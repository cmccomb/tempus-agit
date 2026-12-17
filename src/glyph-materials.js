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

  function newMagnet(grid, seed, pinning) {
    const random = generator(seed);
    const bias = grid.cells.map(
      () => 1.4 * Math.sqrt(-2 * Math.log(random())) * Math.cos(2 * Math.PI * random())
    );
    const spins = new Int8Array(bias.length).fill(-1);
    return { grid, bias, spins, pinning, field: -10, time: 0, changed: 0 };
  }

  // Zero-temperature ferromagnetic RFIM. At each field, exhaust all unstable neighbors.
  function relax(m, field) {
    const { spins, bias, grid } = m;
    const sign = field >= m.field ? 1 : -1;
    const queue = [];
    function unstable(i) {
      if (spins[i] === sign) return false;
      let local = field + bias[i];
      for (let k = 0; k < 4; k++) {
        const j = grid.neighbors[8 * i + k];
        if (j >= 0) local += spins[j];
      }
      // A site switches only when the energy released can overcome its barrier.
      return sign * local > (m.pinning?.[i] ?? 0);
    }
    for (let i = 0; i < spins.length; i++) if (unstable(i)) queue.push(i);
    let flips = 0;
    for (let n = 0; n < queue.length; n++) {
      const i = queue[n];
      if (spins[i] === sign) continue;
      spins[i] = sign;
      flips++;
      for (let k = 0; k < 4; k++) {
        const j = grid.neighbors[8 * i + k];
        if (j >= 0 && unstable(j)) queue.push(j);
      }
    }
    m.field = field;
    m.changed += flips;
  }
  // Sweep slowly through the coercive range where individual domains reverse.
  const sweep = [
    [0, -6],
    [6, 0],
    [9, 0.55],
    [24, 2.4],
    [30, 6]
  ];
  function fieldAt(t) {
    const u = t <= 30 ? t : t - 30,
      sign = t <= 30 ? 1 : -1;
    for (let i = 1; i < sweep.length; i++) {
      const [end, b] = sweep[i],
        [start, a] = sweep[i - 1];
      if (u <= end) return sign * (a + ((b - a) * (u - start)) / (end - start));
    }
    return sign * 6;
  }

  function advanceMagnet(m, time) {
    if (time < m.time) {
      m.spins.fill(-1);
      m.time = 0;
      m.field = -10;
      m.changed = 0;
    }
    // Ferromagnetic monotone sweeps are independent of field subdivision.
    if (m.time < 30 && time >= 30) relax(m, 6);
    const field = fieldAt(time);
    if (m.field !== field) relax(m, field);
    m.time = time;
  }

  const externalMagnets = new WeakMap();
  const magneticFinalizer = typeof FinalizationRegistry === "function"
    ? new FinalizationRegistry(solver => solver.dispose()) : null;
  const responseStep = 1 / 15;
  const responseTime = 0.18;
  const responseHistory = 1.5;
  // Four uniaxial materials, from soft to hard, share the same applied field.
  // The barriers are symmetric for both sweep directions and measured in J.
  const digitPinning = [0, 0.55, 1.15, 1.75];

  function externalFieldGrid(mask, width, height, magnetGrid) {
    const columns = 128;
    const rows = Math.max(72, Math.round(columns * height / width));
    const count = columns * rows;
    const mesh = root.NumeralGeometry.conformingGrid(mask.contours, width, height, columns, rows);
    const solid = mesh.active.slice();
    const materialIndex = new Int32Array(count).fill(-1);
    const cellWidth = width / columns;
    const cellHeight = height / rows;
    for (let row = 0; row < rows; row++) {
      for (let column = 0; column < columns; column++) {
        const index = row * columns + column;
        const x = (column + 0.5) * cellWidth;
        const y = (row + 0.5) * cellHeight;
        if (!solid[index]) continue;
        const materialColumn = Math.round((x - magnetGrid.left) / magnetGrid.cell);
        const materialRow = Math.round((y - magnetGrid.top) / magnetGrid.cell);
        let nearestMaterial = -1;
        let nearestDistance = Infinity;
        for (let rowOffset = -2; rowOffset <= 2; rowOffset++) {
          for (let columnOffset = -2; columnOffset <= 2; columnOffset++) {
            const candidateColumn = materialColumn + columnOffset;
            const candidateRow = materialRow + rowOffset;
            if (candidateColumn < 0 || candidateColumn >= magnetGrid.cols
              || candidateRow < 0 || candidateRow >= magnetGrid.rows) continue;
            const candidate = magnetGrid.ids[candidateRow * magnetGrid.cols + candidateColumn];
            if (candidate < 0) continue;
            const materialCell = magnetGrid.cells[candidate];
            const distance = Math.hypot(materialCell.x - x, materialCell.y - y);
            if (distance < nearestDistance) {
              nearestMaterial = candidate;
              nearestDistance = distance;
            }
          }
        }
        materialIndex[index] = nearestMaterial;
      }
    }
    const boundary = [];
    for (let row = 1; row < rows - 1; row++) {
      for (let column = 1; column < columns - 1; column++) {
        const index = row * columns + column;
        if (solid[index]) continue;
        let normalX = 0;
        let normalY = 0;
        if (solid[index - 1]) normalX += 1;
        if (solid[index + 1]) normalX -= 1;
        if (solid[index - columns]) normalY += 1;
        if (solid[index + columns]) normalY -= 1;
        if (normalX || normalY) boundary.push({ index, column, row, normalX, normalY });
      }
    }
    const layer = document.createElement("canvas");
    layer.width = columns;
    layer.height = rows;
    const field = {
      columns,
      rows,
      count,
      width,
      height,
      cellWidth,
      cellHeight,
      solid,
      mesh,
      materialIndex,
      unmappedMaterialCellCount: materialIndex.reduce((sum, material, index) => (
        sum + (solid[index] && material < 0 ? 1 : 0)
      ), 0),
      boundary,
      magnetizationX: new Float64Array(count),
      source: new Float64Array(count),
      potential: new Float64Array(count),
      fieldX: new Float64Array(count),
      fieldY: new Float64Array(count),
      layer,
      image: layer.getContext("2d", { willReadFrequently: true }).createImageData(columns, rows),
      solvedChanges: -1,
      solvedTime: -1,
      referencePotential: 0,
      referenceField: 0,
      appliedFieldX: 0,
      appliedFieldRatio: 0.08,
      tint: ""
    };
    field.rustSolver = root.ChronoGrayScottKernel?.createMagneticSolver?.(
      materialIndex, solid, magnetGrid.cells.length
    ) ?? null;
    return field;
  }

  function solveExternalField(field, magnet) {
    const { columns, rows, count, solid, materialIndex } = field;
    const iterations = 280;
    if (field.rustSolver) {
      field.rustSolver.solve(magnet.spins, field, 1.82, iterations);
      measureStrayField(field);
      field.iterations = iterations;
      field.solvedChanges = magnet.changed;
      field.solvedTime = magnet.time;
      field.tint = "";
      return;
    }
    const mx = field.magnetizationX;
    for (let index = 0; index < count; index++) {
      const material = materialIndex[index];
      mx[index] = material >= 0 ? magnet.spins[material] : 0;
    }

    field.source.fill(0);
    for (let row = 1; row < rows - 1; row++) {
      for (let column = 1; column < columns - 1; column++) {
        const index = row * columns + column;
        // In lattice units, div(M) is the Poisson source for the magnetic
        // scalar potential. M is horizontal because the RFIM field is swept
        // along the x axis.
        const source = 0.5 * (mx[index + 1] - mx[index - 1]);
        field.source[index] = source;
      }
    }

    const potential = field.potential;
    const omega = 1.82;
    for (let iteration = 0; iteration < iterations; iteration++) {
      for (let row = 1; row < rows - 1; row++) {
        for (let column = 1; column < columns - 1; column++) {
          const index = row * columns + column;
          const relaxed = 0.25 * (
            potential[index - 1] + potential[index + 1]
            + potential[index - columns] + potential[index + columns]
            - field.source[index]
          );
          potential[index] += omega * (relaxed - potential[index]);
        }
      }
    }

    measureStrayField(field);
    field.iterations = iterations;
    field.solvedChanges = magnet.changed;
    field.solvedTime = magnet.time;
    field.tint = "";
  }

  function measureStrayField(field) {
    if (field.rustSolver) {
      const metrics = field.rustSolver.measure(field);
      if (!field.referencePotential) {
        field.referencePotential = metrics.maximumPotential;
        field.referenceField = metrics.maximumField;
      }
      Object.assign(field, metrics);
      return;
    }
    const { columns, rows, solid, potential } = field;
    let netSource = 0;
    let sourceMomentX = 0;
    let maximumPotential = 0;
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
        netSource += field.source[index];
        sourceMomentX += field.source[index] * (column + 0.5 - columns * 0.5);
        maximumPotential = Math.max(maximumPotential, Math.abs(potential[index]));
        const hx = -0.5 * (potential[index + 1] - potential[index - 1]);
        const hy = -0.5 * (potential[index + columns] - potential[index - columns]);
        field.fieldX[index] = solid[index] ? 0 : hx;
        field.fieldY[index] = solid[index] ? 0 : hy;
        if (solid[index]) continue;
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
        if (!adjacentMaterial && Math.abs(field.source[index]) < 1e-12) {
          const residual = potential[index - 1] + potential[index + 1]
            + potential[index - columns] + potential[index + columns]
            - 4 * potential[index];
          residualSum += Math.abs(residual);
          residualCount++;
        }
      }
    }
    if (!field.referencePotential) {
      field.referencePotential = maximumPotential;
      field.referenceField = maximumField;
    }
    field.netSource = netSource;
    field.sourceMomentX = sourceMomentX;
    field.maximumPotential = maximumPotential;
    field.maximumField = maximumField;
    field.meanLaplaceResidual = residualSum / Math.max(1, residualCount);
    field.meanStrayNearField = nearFieldSum / Math.max(1, nearFieldCount);
    field.meanStrayFarField = farFieldSum / Math.max(1, farFieldCount);
  }

  function equilibriumArrays(magnet, field) {
    return [magnet.spins, field.magnetizationX, field.source, field.potential];
  }

  function responseBlend(out, from, target, elapsed) {
    const amount = -Math.expm1(-elapsed / responseTime);
    for (let arrayIndex = 0; arrayIndex < out.length; arrayIndex++) {
      const values = out[arrayIndex], a = from[arrayIndex], b = target[arrayIndex];
      for (let i = 0; i < values.length; i++) values[i] = a[i] + amount * (b[i] - a[i]);
    }
  }

  function prepareResponse(magnet, equilibrium) {
    const target = equilibriumArrays(magnet, equilibrium);
    const values = target.map(array => Float64Array.from(array));
    const tickValues = values.map(array => array.slice());
    const field = {
      ...equilibrium, magnetizationX: values[1], source: values[2], potential: values[3],
      fieldX: equilibrium.fieldX.slice(), fieldY: equilibrium.fieldY.slice()
    };
    return { target, values, tickValues, field, tick: 0, time: -1, solveCount: 1 };
  }

  function advanceResponse(state, time, seek) {
    const { magnet, equilibrium, response } = state;
    if (response.time === time) return;
    const tick = Math.floor((time + 1e-10) / responseStep);
    const initial = response.time < 0;
    const discontinuity = time < response.time || time - response.time > responseHistory;
    function sampleEquilibrium(nextTick) {
      response.tick = nextTick;
      advanceMagnet(magnet, nextTick * responseStep);
      if (equilibrium.solvedChanges !== magnet.changed) {
        solveExternalField(equilibrium, magnet);
        response.solveCount++;
      }
    }
    if (discontinuity) {
      // Replay history for an explicit seek. A live view that opens in the
      // middle of the minute warm-starts at the current physical equilibrium
      // so it cannot enter an endless backlog of missed Poisson solves.
      const first = seek ? Math.max(0, tick - Math.ceil(responseHistory / responseStep)) : tick;
      equilibrium.potential.fill(0);
      equilibrium.solvedChanges = -1;
      sampleEquilibrium(first);
      response.tickValues.forEach((array, index) => array.set(response.target[index]));
    } else if (initial && !seek && tick > 0) {
      sampleEquilibrium(tick);
      response.tickValues.forEach((array, index) => array.set(response.target[index]));
    }
    if (seek) {
      while (response.tick < tick) {
        // A newly triggered avalanche only enters the response after its
        // source checkpoint, after integrating the preceding target to it.
        responseBlend(response.tickValues, response.tickValues, response.target, responseStep);
        sampleEquilibrium(response.tick + 1);
      }
    } else if (response.tick < tick) {
      // A delayed frame advances the same monotone RFIM sweep to the newest
      // sample. It performs one solve and retains a continuous response from
      // the last rendered part of the physical history.
      const elapsed = (tick - response.tick) * responseStep;
      responseBlend(response.tickValues, response.tickValues, response.target, elapsed);
      sampleEquilibrium(tick);
    }
    responseBlend(response.values, response.tickValues, response.target,
      Math.max(0, time - response.tick * responseStep));
    // The Poisson solve is linear: potential, div(M), and M all use the
    // same causal response. The displayed field comes from the responding
    // numerals. The uniform drive is accounted for in the total-field metrics.
    measureStrayField(response.field);
    applyUniformField(response.field, fieldAt(time));
    response.field.tint = "";
    response.time = time;
  }

  function applyUniformField(field, appliedField) {
    // The RFIM drive is nondimensionalized by the exchange coupling J. A
    // modest demagnetizing ratio maps that drive onto the same lattice units
    // as the solved stray field. The uniform applied field is harmonic, so it
    // superposes without changing the Poisson source or exterior divergence.
    field.appliedFieldX = appliedField / 6 * field.referenceField * field.appliedFieldRatio;
    let maximumTotalField = 0;
    let maximumTotalPotential = 0;
    let nearFieldSum = 0;
    let nearFieldCount = 0;
    let farFieldSum = 0;
    let farFieldCount = 0;
    for (let row = 1; row < field.rows - 1; row++) {
      for (let column = 1; column < field.columns - 1; column++) {
        const index = row * field.columns + column;
        if (field.solid[index]) continue;
        const xField = field.fieldX[index] + field.appliedFieldX;
        const yField = field.fieldY[index];
        const magnitude = Math.hypot(xField, yField);
        const potential = field.potential[index]
          - field.appliedFieldX * (column + 0.5 - field.columns * 0.5);
        maximumTotalField = Math.max(maximumTotalField, magnitude);
        maximumTotalPotential = Math.max(maximumTotalPotential, Math.abs(potential));
        const adjacentMaterial = field.solid[index - 1] || field.solid[index + 1]
          || field.solid[index - field.columns] || field.solid[index + field.columns];
        if (adjacentMaterial) {
          nearFieldSum += magnitude;
          nearFieldCount++;
        }
        if (column < 8 || column >= field.columns - 8 || row < 8 || row >= field.rows - 8) {
          farFieldSum += magnitude;
          farFieldCount++;
        }
      }
    }
    field.maximumTotalField = maximumTotalField;
    field.maximumTotalPotential = maximumTotalPotential;
    field.meanNearField = nearFieldSum / Math.max(1, nearFieldCount);
    field.meanFarField = farFieldSum / Math.max(1, farFieldCount);
  }

  function paintStrayField(field, tint) {
    const rgb = [1, 3, 5].map(offset => Number.parseInt(tint.slice(offset, offset + 2), 16));
    const scale = Math.max(1e-9, field.referenceField);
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
    const step = Math.min(field.cellWidth, field.cellHeight);
    // Use the gradient of the same interpolant used by the downhill check.
    const xField = -((1 - ty) * (topRight - top) + ty * (bottomRight - bottom)) * step / field.cellWidth;
    const yField = (above - below) * step / field.cellHeight;
    return { x: xField, y: yField, potential: above + ty * (below - above), magnitude: Math.hypot(xField, yField) };
  }

  function traceExternalField(field, seed, direction, inside) {
    const points = [{ x: seed.x, y: seed.y }];
    let x = seed.x;
    let y = seed.y;
    const step = Math.min(field.cellWidth, field.cellHeight) * 0.42;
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
      const midX = x + direction * sample.x / sample.magnitude * step * 0.5;
      const midY = y + direction * sample.y / sample.magnitude * step * 0.5;
      if (inside(midX, midY)) return endAtWall(midX, midY);
      const middle = sampleExternalField(field, midX, midY);
      if (!middle || middle.magnitude < minimum) break;
      const nextX = x + direction * middle.x / middle.magnitude * step;
      const nextY = y + direction * middle.y / middle.magnitude * step;
      if (inside(nextX, nextY)) return endAtWall(nextX, nextY);
      const next = sampleExternalField(field, nextX, nextY);
      if (!next || direction * (sample.potential - next.potential) <= 0) break;
      x = nextX;
      y = nextY;
      sample = next;
      points.push({ x, y });
    }
    return { points, wall: null };
  }

  function fieldSeeds(field, geo) {
    const seeds = [];
    const stride = Math.max(1, Math.floor(field.boundary.length / 42));
    for (let index = 0; index < field.boundary.length; index += stride) {
      const { column, row } = field.boundary[index];
      seeds.push({ x: (column + 0.5) * field.cellWidth, y: (row + 0.5) * field.cellHeight, gap: false });
    }
    for (let index = 1; index < geo.glyphs.length; index++) {
      const x = (geo.glyphs[index - 1].maxX + geo.glyphs[index].minX) * 0.5;
      for (const fraction of [0.3, 0.5, 0.7]) {
        seeds.push({ x, y: geo.bounds.top + geo.bounds.height * fraction, gap: true });
      }
    }
    return seeds;
  }

  function poleSegments(loops, inside) {
    const segments = [];
    for (const loop of loops) {
      for (let i = 0; i < loop.length; i++) {
        const a = loop[i], b = loop[(i + 1) % loop.length];
        const dx = b.x - a.x, dy = b.y - a.y;
        const length = Math.hypot(dx, dy);
        if (length < 1e-6) continue;
        const x = (a.x + b.x) * 0.5, y = (a.y + b.y) * 0.5;
        const nx = -dy / length, ny = dx / length;
        const sign = inside(x + nx * 0.6, y + ny * 0.6) ? -1 : 1;
        segments.push({ a, b, x, y, dx, dy, lengthSquared: length * length,
          nx: sign * nx, ny: sign * ny, pole: 0 });
      }
    }
    return segments;
  }

  function resolvePoleSigns(field, segments) {
    const threshold = field.referenceField * 0.045;
    for (const segment of segments) {
      const { x, y, nx, ny } = segment;
      const sample = sampleExternalField(field, x + nx, y + ny);
      const outward = sample ? nx * sample.x + ny * sample.y : 0;
      segment.pole = Math.abs(outward) < threshold ? 0 : Math.sign(outward);
    }
  }

  function wallPole(segments, wall) {
    if (!wall) return 0;
    let best = 36;
    let pole = 0;
    for (const segment of segments) {
      const { a, dx, dy, lengthSquared } = segment;
      const projection = Math.max(0, Math.min(1,
        ((wall.x - a.x) * dx + (wall.y - a.y) * dy) / lengthSquared));
      const distance = (wall.x - a.x - projection * dx) ** 2 + (wall.y - a.y - projection * dy) ** 2;
      if (distance < best) {
        best = distance;
        pole = segment.pole;
      }
    }
    return pole;
  }

  function paintPoles(ctx, segments, colors) {
    ctx.lineCap = "round";
    ctx.lineWidth = 2.6;
    ctx.globalAlpha = 0.86;
    for (const [pole, color] of [[1, colors.rampHigh], [-1, colors.rampLow]]) {
      ctx.strokeStyle = color;
      ctx.beginPath();
      for (const { a, b, nx, ny, pole: sign } of segments) {
        if (sign !== pole) continue;
        ctx.moveTo(a.x + nx * 3.3, a.y + ny * 3.3);
        ctx.lineTo(b.x + nx * 3.3, b.y + ny * 3.3);
      }
      ctx.stroke();
    }
  }

  function drawMagneticField(env, colors) {
    const { ctx, mask, seed, progress, w, h } = env;
    const geo = root.CoupledMotion.glyphGeometry(mask);
    let state = externalMagnets.get(mask);
    if (!state || state.seed !== seed || state.width !== w || state.height !== h) {
      if (state?.equilibrium?.rustSolver) {
        magneticFinalizer?.unregister(state.equilibrium);
        state.equilibrium.rustSolver.dispose();
      }
      const grid = materialGrid(mask, geo.pitch, 34);
      const slots = grid.cells.map(({ x }) => mask.slotAt(x));
      const magnet = newMagnet(grid, seed, slots.map(slot => digitPinning[slot] ?? 0));
      const equilibrium = externalFieldGrid(mask, w, h, grid);
      // Establish the reference at negative saturation before any seek.
      solveExternalField(equilibrium, magnet);
      const inside = root.NumeralGeometry.prepareContains(mask.contours);
      state = {
        seed, width: w, height: h, slots, magnet, equilibrium, seeds: fieldSeeds(equilibrium, geo),
        poles: poleSegments(mask.contours, inside), response: prepareResponse(magnet, equilibrium)
      };
      if (equilibrium.rustSolver) {
        magneticFinalizer?.register(equilibrium, equilibrium.rustSolver, equilibrium);
      }
      externalMagnets.set(mask, state);
    }
    const targetTime = progress * 60;
    advanceResponse(state, targetTime, env.seek);
    const { field, values } = state.response;
    const respondingSpins = values[0];
    if (field.tint !== colors.rampNeutral) paintStrayField(field, colors.rampNeutral);
    resolvePoleSigns(field, state.poles);
    if (env.geometry) Object.assign(env.geometry, {
      domainMesh: field.mesh, rim: env.sharedRim ? colors.outline : null
    });

    ctx.save();
    ctx.imageSmoothingEnabled = true;
    ctx.save();
    root.NumeralGeometry.clip(ctx, env.obstacleMask ?? mask, w, h, true);
    root.NumeralGeometry.paintConformingRaster(ctx, field.layer, field.mesh, w, h);
    ctx.restore();
    const moments = geo.glyphs.map(() => 0);
    const sites = geo.glyphs.map(() => 0);
    let totalMoment = 0;
    let equilibriumMoment = 0;
    let totalLag = 0;
    respondingSpins.forEach((spin, index) => {
      const slot = state.slots[index];
      if (slot != null && slot < moments.length) {
        moments[slot] += spin;
        sites[slot]++;
      }
      totalMoment += spin;
      equilibriumMoment += state.magnet.spins[index];
      totalLag += Math.abs(spin - state.magnet.spins[index]);
    });
    const digitMagnetization = moments.map((moment, slot) => moment / Math.max(1, sites[slot]));
    const magnetization = totalMoment / Math.max(1, state.magnet.spins.length);
    const rfimGrid = state.magnet.grid;
    ctx.save();
    ctx.globalAlpha = 0.19;
    root.NumeralGeometry.paintConformingCells(
      ctx, rfimGrid.mesh, cell => rfimGrid.mesh.active[cell] ? colors.rampNeutral : null,
      rfimGrid.originX, rfimGrid.originY
    );
    ctx.restore();

    let fieldLineCount = 0;
    let gapLineCount = 0;
    let gapDirectionX = 0;
    let northToSouthLineCount = 0;
    ctx.save();
    const boundaryMask = env.obstacleMask ?? mask;
    root.NumeralGeometry.clip(ctx, boundaryMask, w, h, true);
    for (const [seedIndex, point] of state.seeds.entries()) {
      if (boundaryMask.contains(point.x, point.y)) continue;
      const local = sampleExternalField(field, point.x, point.y);
      if (!local || local.magnitude < 1e-9) continue;
      const backward = traceExternalField(field, point, -1, boundaryMask.contains);
      const forward = traceExternalField(field, point, 1, boundaryMask.contains);
      const startPole = wallPole(state.poles, backward.wall);
      const endPole = wallPole(state.poles, forward.wall);
      // A grazing trace can land on a neighboring segment across a discrete
      // corner. Only show landings consistent with the marked outward flux.
      if (startPole < 0 || endPole > 0) continue;
      if (startPole > 0 && endPole < 0) northToSouthLineCount++;
      const points = backward.points.reverse().concat(forward.points.slice(1));
      if (points.length < 2) continue;
      const strength = Math.min(1, local.magnitude / Math.max(1e-9, field.referenceField));
      const visibility = Math.min(1, (points.length - 1) / 14) * Math.min(1, strength / 0.045);
      ctx.strokeStyle = point.gap ? colors.paper : colors.rampNeutral;
      ctx.globalAlpha = visibility * ((point.gap ? 0.31 : 0.20) + strength * 0.22);
      ctx.lineWidth = point.gap ? 1.05 : 0.8;
      ctx.beginPath();
      ctx.moveTo(points[0].x, points[0].y);
      for (let index = 1; index < points.length; index++) ctx.lineTo(points[index].x, points[index].y);
      ctx.stroke();
      if (point.gap || seedIndex % 5 === 0) {
        const { x, y } = point;
        const direction = Math.atan2(local.y, local.x);
        const size = point.gap ? 5 : 4;
        ctx.globalAlpha = visibility * (point.gap ? 0.62 : 0.39);
        ctx.beginPath();
        ctx.moveTo(x - size * Math.cos(direction - 0.55), y - size * Math.sin(direction - 0.55));
        ctx.lineTo(x, y);
        ctx.lineTo(x - size * Math.cos(direction + 0.55), y - size * Math.sin(direction + 0.55));
        ctx.stroke();
      }
      fieldLineCount++;
      if (point.gap) {
        gapLineCount++;
        gapDirectionX += local.x / local.magnitude;
      }
    }
    ctx.restore();
    if (!env.geometry?.rim) {
      ctx.strokeStyle = colors.outline;
      ctx.globalAlpha = 0.34;
      ctx.lineWidth = 0.8;
      root.NumeralGeometry.trace(ctx, mask.contours, w, h);
      ctx.stroke();
    }
    paintPoles(ctx, state.poles, colors);
    ctx.restore();

    return {
      values: {
        appliedField: fieldAt(targetTime),
        magnetization,
        digitMagnetization,
        equilibriumMagnetization: equilibriumMoment / Math.max(1, respondingSpins.length),
        responseLag: totalLag / Math.max(1, respondingSpins.length),
        responseSeconds: responseTime,
        sourceStepSeconds: responseStep,
        equilibriumSolveCount: state.response.solveCount,
        flips: state.magnet.changed,
        solver: "magnetic-scalar-potential-poisson",
        solverBackend: field.rustSolver?.backend ?? "javascript",
        solverIterations: field.iterations,
        netMagneticCharge: field.netSource,
        sourceMomentX: field.sourceMomentX,
        maximumPotential: field.maximumPotential,
        maximumStrayField: field.maximumField,
        appliedFieldLattice: field.appliedFieldX,
        appliedToSaturationStrayRatio: field.appliedFieldRatio,
        maximumTotalPotential: field.maximumTotalPotential,
        maximumTotalField: field.maximumTotalField,
        meanLaplaceResidual: field.meanLaplaceResidual,
        meanNearField: field.meanNearField,
        meanFarField: field.meanFarField,
        fieldLineCount,
        gapLineCount,
        northToSouthLineCount,
        northPoleSegments: state.poles.filter(segment => segment.pole > 0).length,
        southPoleSegments: state.poles.filter(segment => segment.pole < 0).length,
        meanGapFieldDirectionX: gapDirectionX / Math.max(1, gapLineCount),
        unmappedMaterialCellCount: field.unmappedMaterialCellCount,
        materialBoundaryCellCount: rfimGrid.mesh?.boundary.reduce((sum, value) => sum + value, 0) || 0,
        materialRendering: "rfim-conforming-control-volume-mesh"
      },
      readout: `MAGNETOSTATIC POISSON FIELD · RFIM NUMERAL MAGNETIZATION\nH/J ${fieldAt(targetTime).toFixed(2)} · M/Msat ${magnetization.toFixed(2)} · |Hstray|max ${field.maximumField.toExponential(2)} · ${fieldLineCount} FIELD LINES\nDIGIT M/Msat ${digitMagnetization.map(value => value.toFixed(2)).join("  ")}`
    };
  }

  const api = {
    generator,
    materialGrid,
    newMagnet,
    advanceMagnet,
    drawField: drawMagneticField,
    externalFieldGrid,
    solveExternalField
  };
  root.GlyphMaterials = api;
  if (typeof module === "object" && module.exports) module.exports = api;
})(globalThis);
