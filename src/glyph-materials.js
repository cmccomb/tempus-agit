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
    return () => {
      s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
      return (s + 0.5) / 4294967296;
    };
  }

  function materialGrid(mask, pitch, resolution) {
    const b = mask.bounds,
      cell = Math.max(1, pitch / resolution);
    const left = b.left - cell * 2,
      top = b.top - cell * 2;
    const cols = Math.ceil(b.width / cell) + 6,
      rows = Math.ceil(b.height / cell) + 6;
    const ids = new Int32Array(rows * cols).fill(-1);
    const cells = [];
    for (let r = 1; r < rows - 1; r++)
      for (let c = 1; c < cols - 1; c++) {
        const x = left + c * cell,
          y = top + r * cell;
        if (!mask.contains(x, y)) continue;
        ids[r * cols + c] = cells.length;
        cells.push({ x, y, row: r, col: c });
      }
    const neighbors = new Int32Array(cells.length * 8);
    cells.forEach(({ col, row }, i) =>
      directions.forEach(([dx, dy], j) => {
        neighbors[i * 8 + j] = ids[(row + dy) * cols + (col + dx)];
      })
    );
    return { left, top, cell, cells, ids, cols, rows, neighbors };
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

  function loopTrace(grid, seed) {
    const magnet = newMagnet(grid, seed),
      samples = [];
    for (let t = 0; t <= 60; t += 0.25) {
      advanceMagnet(magnet, t);
      samples.push([magnet.field, magnet.spins.reduce((sum, spin) => sum + spin, 0) / magnet.spins.length]);
    }
    return samples;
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

  const magnets = new WeakMap();
  function drawMagnet({ ctx, mask, seed, progress }, colors) {
    const geo = root.CoupledMotion.glyphGeometry(mask);
    let m = magnets.get(mask);
    if (!m || m.seed !== seed) {
      m = newMagnet(materialGrid(mask, geo.pitch, 34), seed);
      m.seed = seed;
      magnets.set(mask, m);
      m.layer = document.createElement("canvas");
      m.layer.width = m.grid.cols;
      m.layer.height = m.grid.rows;
      m.pixels = m.layer.getContext("2d").createImageData(m.grid.cols, m.grid.rows);
      m.painted = -1;
      m.loop = loopTrace(m.grid, seed);
      m.skin = document.createElement("canvas");
      m.skin.width = Math.ceil(m.grid.cell * m.grid.cols);
      m.skin.height = Math.ceil(m.grid.cell * m.grid.rows);
    }
    advanceMagnet(m, progress * 60);
    const { grid, spins } = m;
    if (m.painted !== m.changed || m.lastTime > m.time || m.tint !== colors.cyan) {
      const rgba = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).concat(255);
      const positive = rgba(colors.orange),
        negative = rgba(colors.cyan);
      m.tint = colors.cyan;
      let sum = 0;
      grid.cells.forEach(({ col, row }, i) => {
        const pos = spins[i] === 1;
        const at = (row * grid.cols + col) * 4;
        m.pixels.data.set(pos ? positive : negative, at);
        sum += spins[i];
      });
      m.layer.getContext("2d").putImageData(m.pixels, 0, 0);
      const skin = m.skin.getContext("2d");
      skin.clearRect(0, 0, m.skin.width, m.skin.height);
      skin.drawImage(m.layer, 0, 0, grid.cell * grid.cols, grid.cell * grid.rows);
      skin.globalCompositeOperation = "destination-in";
      skin.drawImage(mask.canvas, -grid.left + grid.cell / 2, -grid.top + grid.cell / 2);
      skin.globalCompositeOperation = "source-over";
      m.magnetization = sum / Math.max(1, spins.length);
      m.painted = m.changed;
    }
    m.lastTime = m.time;
    ctx.save();
    const opacity = Math.min(1, progress * 30, (1 - progress) * 30);
    const p = geo.pitch,
      mid = geo.bounds.cx,
      y = geo.bounds.bottom + p * 0.48;
    for (const g of geo.glyphs) root.CoupledMotion.plate(ctx, geo, g, colors, opacity * 0.46);
    ctx.globalAlpha = opacity;
    ctx.drawImage(m.skin, grid.left - grid.cell / 2, grid.top - grid.cell / 2);
    const extent = Math.min(geo.bounds.width * 0.4, p * 1.27),
      amp = p * 0.23;
    ctx.lineWidth = Math.max(1.1, p * 0.01);
    ctx.strokeStyle = colors.cyanDim;
    root.CoupledMotion.line(ctx, mid - extent, y, mid + extent, y);
    root.CoupledMotion.line(ctx, mid, y - amp * 1.14, mid, y + amp * 1.14);
    const tipX = mid + (extent * m.field) / 6,
      tipY = y - amp * m.magnetization;
    ctx.lineWidth = Math.max(1.4, p * 0.014);
    ctx.strokeStyle = colors.paper;
    ctx.beginPath();
    const samples = Math.floor(m.time * 4);
    for (let i = 0; i <= samples; i++) {
      const [h, mag] = m.loop[i],
        x = mid + (extent * h) / 6,
        yy = y - amp * mag;
      if (i === 0) ctx.moveTo(x, yy);
      else ctx.lineTo(x, yy);
    }
    ctx.lineTo(tipX, tipY);
    ctx.stroke();
    ctx.fillStyle = m.magnetization < 0 ? colors.cyan : colors.orange;
    ctx.beginPath();
    ctx.arc(tipX, tipY, Math.max(2.7, p * 0.025), 0, 2 * Math.PI);
    ctx.fill();
    ctx.font = `${Math.max(11, Math.round(p * 0.088))}px ui-monospace, monospace`;
    ctx.fillStyle = colors.cyan;
    ctx.textAlign = "left";
    ctx.fillText("H", mid + extent + 7, y + 4);
    ctx.fillText("M", mid + 5, y - amp * 1.13);
    ctx.restore();
    return {
      values: { field: m.field, magnetization: m.magnetization, flips: m.changed },
      readout: `RANDOM-FIELD ISING MAGNET · QUASISTATIC FIELD CYCLE\nH/J ${m.field.toFixed(2)} · M/Msat ${m.magnetization.toFixed(2)} · ${m.changed} SPIN REVERSALS`
    };
  }

  const externalMagnets = new WeakMap();
  // Four uniaxial materials, from soft to hard, share the same applied field.
  // The barriers are symmetric for both sweep directions and measured in J.
  const digitPinning = [0, 0.55, 1.15, 1.75];

  function externalFieldGrid(mask, width, height, magnetGrid) {
    const columns = 128;
    const rows = Math.max(72, Math.round(columns * height / width));
    const count = columns * rows;
    const solid = new Uint8Array(count);
    const materialIndex = new Int32Array(count).fill(-1);
    const cellWidth = width / columns;
    const cellHeight = height / rows;
    for (let row = 0; row < rows; row++) {
      for (let column = 0; column < columns; column++) {
        const index = row * columns + column;
        const x = (column + 0.5) * cellWidth;
        const y = (row + 0.5) * cellHeight;
        if (!mask.contains(x, y)) continue;
        solid[index] = 1;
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
    return {
      columns,
      rows,
      count,
      width,
      height,
      cellWidth,
      cellHeight,
      solid,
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
      image: layer.getContext("2d").createImageData(columns, rows),
      solvedChanges: -1,
      solvedTime: -1,
      referencePotential: 0,
      referenceField: 0,
      appliedFieldX: 0,
      appliedFieldRatio: 0.08,
      tint: ""
    };
  }

  function solveExternalField(field, magnet) {
    const { columns, rows, count, solid, materialIndex } = field;
    const mx = field.magnetizationX;
    for (let index = 0; index < count; index++) {
      const material = materialIndex[index];
      mx[index] = material >= 0 ? magnet.spins[material] : 0;
    }

    let netSource = 0;
    let sourceMomentX = 0;
    field.source.fill(0);
    for (let row = 1; row < rows - 1; row++) {
      for (let column = 1; column < columns - 1; column++) {
        const index = row * columns + column;
        // In lattice units, div(M) is the Poisson source for the magnetic
        // scalar potential. M is horizontal because the RFIM field is swept
        // along the x axis.
        const source = 0.5 * (mx[index + 1] - mx[index - 1]);
        field.source[index] = source;
        netSource += source;
        sourceMomentX += source * (column + 0.5 - columns * 0.5);
      }
    }

    const potential = field.potential;
    const omega = 1.82;
    const iterations = 280;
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
    field.iterations = iterations;
    field.solvedChanges = magnet.changed;
    field.solvedTime = magnet.time;
    field.tint = "";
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

  function paintStrayField(field, colors) {
    const positive = [1, 3, 5].map((at) => parseInt(colors.orange.slice(at, at + 2), 16));
    const negative = [1, 3, 5].map((at) => parseInt(colors.cyan.slice(at, at + 2), 16));
    const scale = Math.max(1e-9, field.referenceField);
    for (let index = 0; index < field.count; index++) {
      const at = index * 4;
      if (field.solid[index]) {
        field.image.data[at + 3] = 0;
        continue;
      }
      const level = Math.min(1, Math.hypot(field.fieldX[index], field.fieldY[index]) / scale);
      const polarity = 0.5 + 0.5 * Math.max(-1, Math.min(1,
        field.potential[index] / Math.max(1e-9, field.referencePotential * 0.15)));
      for (let channel = 0; channel < 3; channel++) {
        field.image.data[at + channel] = negative[channel] + (positive[channel] - negative[channel]) * polarity;
      }
      field.image.data[at + 3] = Math.round(255 * 0.42 * level ** 0.72);
    }
    field.layer.getContext("2d").putImageData(field.image, 0, 0);
    field.tint = `${colors.cyan}:${colors.orange}`;
  }

  function sampleExternalField(field, x, y) {
    const gx = x / field.cellWidth - 0.5;
    const gy = y / field.cellHeight - 0.5;
    const column = Math.floor(gx);
    const row = Math.floor(gy);
    if (column < 0 || column >= field.columns - 1 || row < 0 || row >= field.rows - 1) return null;
    const index = row * field.columns + column;
    const containingCell = Math.floor(y / field.cellHeight) * field.columns + Math.floor(x / field.cellWidth);
    if (field.solid[containingCell]) return null;
    const tx = gx - column;
    const ty = gy - row;
    const weights = [(1 - tx) * (1 - ty), tx * (1 - ty), (1 - tx) * ty, tx * ty];
    const indices = [index, index + 1, index + field.columns, index + field.columns + 1];
    let xField = 0;
    let yField = 0;
    let potential = 0;
    let weight = 0;
    for (let sample = 0; sample < 4; sample++) {
      const cell = indices[sample];
      if (field.solid[cell]) continue;
      xField += field.fieldX[cell] * weights[sample];
      yField += field.fieldY[cell] * weights[sample];
      potential += field.potential[cell] * weights[sample];
      weight += weights[sample];
    }
    if (weight < 1e-6) return null;
    xField = xField / weight + field.appliedFieldX;
    yField /= weight;
    potential = potential / weight - field.appliedFieldX * (gx + 0.5 - field.columns * 0.5);
    return { x: xField, y: yField, potential, magnitude: Math.hypot(xField, yField) };
  }

  function traceExternalField(field, seed, direction) {
    const points = [{ x: seed.x, y: seed.y }];
    let x = seed.x;
    let y = seed.y;
    const step = Math.min(field.cellWidth, field.cellHeight) * 0.48;
    let sample = sampleExternalField(field, x, y);
    for (let iteration = 0; iteration < 460; iteration++) {
      if (!sample || sample.magnitude < field.referenceField * 2e-4) break;
      const vx = direction * sample.x / sample.magnitude;
      const vy = direction * sample.y / sample.magnitude;
      const middle = sampleExternalField(field, x + vx * step * 0.5, y + vy * step * 0.5);
      if (!middle || middle.magnitude < field.referenceField * 2e-4) break;
      x += direction * middle.x / middle.magnitude * step;
      y += direction * middle.y / middle.magnitude * step;
      if (x <= 1 || x >= field.width - 1 || y <= 1 || y >= field.height - 1) break;
      const next = sampleExternalField(field, x, y);
      // A field line follows decreasing potential in the forward direction.
      // Stop when interpolation at the resolved boundary would turn it back.
      if (!next || direction * (sample.potential - next.potential) <= 0) break;
      sample = next;
      points.push({ x, y });
    }
    return points;
  }

  function drawFieldBoundary(ctx, field, colors) {
    ctx.strokeStyle = colors.paper;
    ctx.globalAlpha = 0.34;
    ctx.lineWidth = 0.8;
    ctx.beginPath();
    for (let row = 0; row < field.rows; row++) {
      for (let column = 0; column < field.columns; column++) {
        const index = row * field.columns + column;
        if (!field.solid[index]) continue;
        const left = column * field.cellWidth;
        const right = left + field.cellWidth;
        const top = row * field.cellHeight;
        const bottom = top + field.cellHeight;
        if (column === 0 || !field.solid[index - 1]) { ctx.moveTo(left, top); ctx.lineTo(left, bottom); }
        if (column === field.columns - 1 || !field.solid[index + 1]) { ctx.moveTo(right, top); ctx.lineTo(right, bottom); }
        if (row === 0 || !field.solid[index - field.columns]) { ctx.moveTo(left, top); ctx.lineTo(right, top); }
        if (row === field.rows - 1 || !field.solid[index + field.columns]) { ctx.moveTo(left, bottom); ctx.lineTo(right, bottom); }
      }
    }
    ctx.stroke();
  }

  function drawMagneticField(env, colors) {
    const { ctx, mask, seed, progress, w, h } = env;
    const geo = root.CoupledMotion.glyphGeometry(mask);
    let state = externalMagnets.get(mask);
    if (!state || state.seed !== seed || state.width !== w || state.height !== h) {
      const grid = materialGrid(mask, geo.pitch, 34);
      const slots = grid.cells.map(({ x }) => mask.slotAt(x));
      const magnet = newMagnet(grid, seed, slots.map(slot => digitPinning[slot] ?? 0));
      const field = externalFieldGrid(mask, w, h, grid);
      // Establish the reference at negative saturation before any seek.
      solveExternalField(field, magnet);
      state = { seed, width: w, height: h, slots, magnet, field };
      externalMagnets.set(mask, state);
    }
    const targetTime = progress * 60;
    if (targetTime < state.magnet.time) {
      state.field.potential.fill(0);
      state.field.solvedChanges = -1;
    }
    advanceMagnet(state.magnet, targetTime);
    if (state.field.solvedChanges !== state.magnet.changed) {
      solveExternalField(state.field, state.magnet);
    }
    applyUniformField(state.field, state.magnet.field);
    const tint = `${colors.cyan}:${colors.orange}`;
    if (state.field.tint !== tint) paintStrayField(state.field, colors);
    if (env.geometry) Object.assign(env.geometry, { grid: state.field, active: state.field.solid, wall: mask });

    ctx.save();
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(state.field.layer, 0, 0, w, h);
    const moments = geo.glyphs.map(() => 0);
    const sites = geo.glyphs.map(() => 0);
    let totalMoment = 0;
    state.magnet.spins.forEach((spin, index) => {
      const slot = state.slots[index];
      if (slot != null && slot < moments.length) {
        moments[slot] += spin;
        sites[slot]++;
      }
      totalMoment += spin;
    });
    const digitMagnetization = moments.map((moment, slot) => moment / Math.max(1, sites[slot]));
    const magnetization = totalMoment / Math.max(1, state.magnet.spins.length);
    for (let index = 0; index < state.field.count; index++) {
      if (!state.field.solid[index]) continue;
      const material = state.field.materialIndex[index];
      const positive = material >= 0 && state.magnet.spins[material] > 0;
      const column = index % state.field.columns;
      const row = Math.floor(index / state.field.columns);
      ctx.fillStyle = positive ? colors.orange : colors.cyan;
      ctx.globalAlpha = 0.22;
      ctx.fillRect(
        column * state.field.cellWidth,
        row * state.field.cellHeight,
        state.field.cellWidth + 0.3,
        state.field.cellHeight + 0.3
      );
    }

    const { field } = state;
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

    let fieldLineCount = 0;
    let gapLineCount = 0;
    for (const point of seeds) {
      const local = sampleExternalField(field, point.x, point.y);
      if (!local) continue;
      const backward = traceExternalField(field, point, -1).reverse();
      const forward = traceExternalField(field, point, 1);
      const points = backward.concat(forward.slice(1));
      if (points.length < 8) continue;
      const strength = Math.min(1, local.magnitude / Math.max(1e-9, field.referenceField));
      ctx.strokeStyle = point.gap ? colors.paper : colors.cyan;
      ctx.globalAlpha = (point.gap ? 0.31 : 0.20) + strength * 0.22;
      ctx.lineWidth = point.gap ? 1.05 : 0.8;
      ctx.beginPath();
      ctx.moveTo(points[0].x, points[0].y);
      for (let index = 1; index < points.length; index++) ctx.lineTo(points[index].x, points[index].y);
      ctx.stroke();
      if (point.gap || fieldLineCount % 5 === 0) {
        const at = Math.max(1, Math.min(points.length - 2, point.gap ? backward.length - 1 : Math.floor(points.length / 2)));
        const { x, y } = points[at];
        const direction = Math.atan2(points[at + 1].y - points[at - 1].y, points[at + 1].x - points[at - 1].x);
        const size = point.gap ? 5 : 4;
        ctx.globalAlpha = point.gap ? 0.62 : 0.39;
        ctx.beginPath();
        ctx.moveTo(x - size * Math.cos(direction - 0.55), y - size * Math.sin(direction - 0.55));
        ctx.lineTo(x, y);
        ctx.lineTo(x - size * Math.cos(direction + 0.55), y - size * Math.sin(direction + 0.55));
        ctx.stroke();
      }
      fieldLineCount++;
      if (point.gap) gapLineCount++;
    }
    drawFieldBoundary(ctx, state.field, colors);
    ctx.restore();

    return {
      values: {
        appliedField: state.magnet.field,
        magnetization,
        digitMagnetization,
        flips: state.magnet.changed,
        solver: "magnetic-scalar-potential-poisson",
        solverIterations: state.field.iterations,
        netMagneticCharge: state.field.netSource,
        sourceMomentX: state.field.sourceMomentX,
        maximumPotential: state.field.maximumPotential,
        maximumStrayField: state.field.maximumField,
        appliedFieldLattice: state.field.appliedFieldX,
        appliedToSaturationStrayRatio: state.field.appliedFieldRatio,
        maximumTotalPotential: state.field.maximumTotalPotential,
        maximumTotalField: state.field.maximumTotalField,
        meanLaplaceResidual: state.field.meanLaplaceResidual,
        meanNearField: state.field.meanNearField,
        meanFarField: state.field.meanFarField,
        fieldLineCount,
        gapLineCount,
        unmappedMaterialCellCount: state.field.unmappedMaterialCellCount
      },
      readout: `MAGNETOSTATIC POISSON FIELD · RFIM NUMERAL MAGNETIZATION\nH/J ${state.magnet.field.toFixed(2)} · M/Msat ${magnetization.toFixed(2)} · |Hstray|max ${state.field.maximumField.toExponential(2)} · ${fieldLineCount} FIELD LINES\nDIGIT M/Msat ${digitMagnetization.map(value => value.toFixed(2)).join("  ")}`
    };
  }

  const api = {
    generator,
    materialGrid,
    newMagnet,
    advanceMagnet,
    drawMagnet,
    drawField: drawMagneticField,
    externalFieldGrid,
    solveExternalField
  };
  root.GlyphMaterials = api;
  if (typeof module === "object" && module.exports) module.exports = api;
})(globalThis);
