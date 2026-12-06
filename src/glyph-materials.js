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

  function newMagnet(grid, seed) {
    const random = generator(seed);
    const bias = grid.cells.map(
      () => 1.4 * Math.sqrt(-2 * Math.log(random())) * Math.cos(2 * Math.PI * random())
    );
    const spins = new Int8Array(bias.length).fill(-1);
    return { grid, bias, spins, field: -10, time: 0, changed: 0 };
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
      return sign * local > 0;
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

  const api = { generator, materialGrid, newMagnet, advanceMagnet, drawMagnet };
  root.GlyphMaterials = api;
  if (typeof module === "object" && module.exports) module.exports = api;
})(globalThis);
