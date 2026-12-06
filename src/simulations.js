(function (root, factory) {
  root.ChronoSimulations = factory(root.ChronoCore);
})(typeof globalThis !== "undefined" ? globalThis : this, function (Core) {
  "use strict";

  const TAU = Math.PI * 2;
  const COLORS = Object.freeze({
    paper: "#e7ecee",
    cyan: "#9bbfca",
    cyanDim: "#54747d",
    blue: "#6689a2",
    orange: "#d9925b",
    red: "#b96350",
    sand: "#cbb88d",
    sandDark: "#806f50",
    violet: "#a59abc",
    ink: "#080b0e"
  });

  const META = Object.freeze({
    thermal: { name: "THERMAL DIFFUSION", quantity: "TEMPERATURE" },
    wave: { name: "WAVE PROPAGATION", quantity: "DISPLACEMENT" },
    reaction: { name: "REACTION–DIFFUSION", quantity: "CONCENTRATION" },
    orbital: { name: "ORBITAL MECHANICS", quantity: "SPECIFIC ENERGY" },
    aerodynamics: { name: "AERODYNAMICS", quantity: "MOMENTUM" },
    structural: { name: "STRUCTURAL MECHANICS", quantity: "COMPRESSIVE LOAD" },
    fracture: { name: "FRACTURE MECHANICS", quantity: "DAMAGE" },
    granular: { name: "GRANULAR MECHANICS", quantity: "MASS TRANSFER" },
    electrostatics: { name: "ELECTROSTATICS", quantity: "POTENTIAL" }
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

  function mixColor(a, b, t, alpha = 1) {
    const av = parseInt(a.slice(1), 16);
    const bv = parseInt(b.slice(1), 16);
    const ar = (av >> 16) & 255;
    const ag = (av >> 8) & 255;
    const ab = av & 255;
    const br = (bv >> 16) & 255;
    const bg = (bv >> 8) & 255;
    const bb = bv & 255;
    return `rgba(${Math.round(lerp(ar, br, t))}, ${Math.round(lerp(ag, bg, t))}, ${Math.round(lerp(ab, bb, t))}, ${alpha})`;
  }

  function seeded(seed, index, salt = "") {
    return Core.random01(Core.hashString(`${seed}:${index}:${salt}`));
  }

  function line(ctx, x1, y1, x2, y2) {
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
  }

  function arrow(ctx, x1, y1, x2, y2, size = 8) {
    const angle = Math.atan2(y2 - y1, x2 - x1);
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.lineTo(x2 - Math.cos(angle - 0.5) * size, y2 - Math.sin(angle - 0.5) * size);
    ctx.moveTo(x2, y2);
    ctx.lineTo(x2 - Math.cos(angle + 0.5) * size, y2 - Math.sin(angle + 0.5) * size);
    ctx.stroke();
  }

  function drawCalibrationGrid(env, alpha = 0.05, spacing = 64) {
    const { ctx, w, h } = env;
    ctx.save();
    ctx.strokeStyle = `rgba(222, 233, 236, ${alpha})`;
    ctx.lineWidth = 0.6;
    for (let x = spacing / 2; x < w; x += spacing) line(ctx, x, 0, x, h);
    for (let y = spacing / 2; y < h; y += spacing) line(ctx, 0, y, w, y);
    ctx.restore();
  }

  function buildMaskGrid(mask, w, h, columns = 96, rows = 54) {
    const active = new Uint8Array(columns * rows);
    for (let y = 0; y < rows; y += 1) {
      for (let x = 0; x < columns; x += 1) {
        const px = (x + 0.5) / columns * w;
        const py = (y + 0.5) / rows * h;
        active[y * columns + x] = mask.contains(px, py) ? 1 : 0;
      }
    }
    return { columns, rows, active };
  }

  function domainNeighbor(field, active, columns, rows, x, y, center, fixedBoundary = false) {
    if (x < 0 || x >= columns || y < 0 || y >= rows) return fixedBoundary ? 0 : center;
    const index = y * columns + x;
    return active[index] ? field[index] : (fixedBoundary ? 0 : center);
  }

  let thermalCache = null;

  function thermalState(mask, w, h, seed, progress) {
    const key = `${seed}:${w}:${h}`;
    if (!thermalCache || thermalCache.key !== key || progress < thermalCache.progress) {
      const grid = buildMaskGrid(mask, w, h);
      const temperature = new Float32Array(grid.active.length);
      for (let y = 0; y < grid.rows; y += 1) {
        for (let x = 0; x < grid.columns; x += 1) {
          const index = y * grid.columns + x;
          if (!grid.active[index]) continue;
          const normalizedY = y / grid.rows;
          temperature[index] = normalizedY < 0.42
            ? Core.smoothstep(0.42, 0.18, normalizedY)
            : 0;
        }
      }
      thermalCache = { key, ...grid, temperature, step: 0, progress: 0 };
    }

    const targetStep = Math.floor(Core.clamp(progress) * 260);
    while (thermalCache.step < targetStep) {
      const next = new Float32Array(thermalCache.temperature.length);
      for (let y = 0; y < thermalCache.rows; y += 1) {
        for (let x = 0; x < thermalCache.columns; x += 1) {
          const index = y * thermalCache.columns + x;
          if (!thermalCache.active[index]) continue;
          const center = thermalCache.temperature[index];
          const laplacian = domainNeighbor(thermalCache.temperature, thermalCache.active, thermalCache.columns, thermalCache.rows, x - 1, y, center)
            + domainNeighbor(thermalCache.temperature, thermalCache.active, thermalCache.columns, thermalCache.rows, x + 1, y, center)
            + domainNeighbor(thermalCache.temperature, thermalCache.active, thermalCache.columns, thermalCache.rows, x, y - 1, center)
            + domainNeighbor(thermalCache.temperature, thermalCache.active, thermalCache.columns, thermalCache.rows, x, y + 1, center)
            - 4 * center;
          next[index] = Core.clamp(center + 0.2 * laplacian);
        }
      }
      thermalCache.temperature = next;
      thermalCache.step += 1;
    }
    thermalCache.progress = progress;
    return thermalCache;
  }

  function drawThermal(env) {
    const { ctx, w, h, progress, mask, seed } = env;
    drawCalibrationGrid(env, 0.03, 74);
    const diffusivity = 1.1e-5;
    const state = thermalState(mask, w, h, seed, progress);
    const cellWidth = w / state.columns;
    const cellHeight = h / state.rows;
    const dxM = 0.24 / state.columns;
    const dtS = 0.2 * dxM * dxM / diffusivity;
    let meanTemperature = 0;
    let activeCells = 0;
    ctx.save();
    for (let y = 0; y < state.rows; y += 1) {
      for (let x = 0; x < state.columns; x += 1) {
        const index = y * state.columns + x;
        if (!state.active[index]) continue;
        const temperature = state.temperature[index];
        meanTemperature += temperature;
        activeCells += 1;
        ctx.fillStyle = mixColor(COLORS.blue, COLORS.orange, temperature, 0.12 + temperature * 0.78);
        ctx.fillRect(x * cellWidth, y * cellHeight, cellWidth + 0.35, cellHeight + 0.35);
      }
    }
    ctx.restore();
    return `HEAT EQUATION · INSULATED NUMERAL BOUNDARY\nt ${(state.step * dtS).toFixed(1)} s · ⟨T⟩ ${(meanTemperature / Math.max(1, activeCells)).toFixed(3)}`;
  }

  let waveCache = null;

  function waveState(mask, w, h, seed, progress) {
    const key = `${seed}:${w}:${h}`;
    if (!waveCache || waveCache.key !== key || progress < waveCache.progress) {
      const grid = buildMaskGrid(mask, w, h);
      const current = new Float32Array(grid.active.length);
      const previous = new Float32Array(grid.active.length);
      for (let y = 0; y < grid.rows; y += 1) {
        for (let x = 0; x < grid.columns; x += 1) {
          const index = y * grid.columns + x;
          if (!grid.active[index]) continue;
          const px = (x + 0.5) / grid.columns;
          const py = (y + 0.5) / grid.rows;
          const impulse = Math.exp(-Math.pow((py - 0.38) / 0.055, 2)) * Math.sin(px * Math.PI * 14);
          current[index] = impulse;
          previous[index] = impulse * 0.985;
        }
      }
      waveCache = { key, ...grid, current, previous, step: 0, progress: 0 };
    }

    const targetStep = Math.floor(Core.clamp(progress) * 360);
    while (waveCache.step < targetStep) {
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
          next[index] = (2 * center - waveCache.previous[index] + 0.22 * laplacian) - velocity * 0.006;
        }
      }
      waveCache.previous = waveCache.current;
      waveCache.current = next;
      waveCache.step += 1;
    }
    waveCache.progress = progress;
    return waveCache;
  }

  function drawWave(env) {
    const { ctx, w, h, progress, mask, seed } = env;
    drawCalibrationGrid(env, 0.028, 70);
    const state = waveState(mask, w, h, seed, progress);
    const cellWidth = w / state.columns;
    const cellHeight = h / state.rows;
    let energy = 0;
    ctx.save();
    for (let y = 0; y < state.rows; y += 1) {
      for (let x = 0; x < state.columns; x += 1) {
        const index = y * state.columns + x;
        if (!state.active[index]) continue;
        const displacement = state.current[index];
        energy += displacement * displacement;
        const normalized = Core.clamp(Math.abs(displacement) * 1.8);
        ctx.fillStyle = displacement >= 0
          ? rgba(COLORS.cyan, 0.1 + normalized * 0.72)
          : rgba(COLORS.violet, 0.1 + normalized * 0.72);
        ctx.fillRect(x * cellWidth, y * cellHeight, cellWidth + 0.4, cellHeight + 0.4);
      }
    }
    ctx.restore();
    return `2D WAVE EQUATION · FIXED NUMERAL BOUNDARY\nMODAL ENERGY  ${energy.toExponential(2)}`;
  }

  let reactionCache = null;

  function reactionState(mask, w, h, seed, targetProgress) {
    const key = `${seed}:${w}:${h}`;
    if (!reactionCache || reactionCache.key !== key || targetProgress < reactionCache.progress) {
      const grid = buildMaskGrid(mask, w, h);
      const u = new Float32Array(grid.active.length);
      const v = new Float32Array(grid.active.length);
      const activeIndices = [];
      for (let index = 0; index < grid.active.length; index += 1) {
        if (!grid.active[index]) continue;
        u[index] = 1;
        activeIndices.push(index);
      }
      const visited = new Uint8Array(grid.active.length);
      const components = [];
      for (const start of activeIndices) {
        if (visited[start]) continue;
        const component = [];
        const queue = [start];
        visited[start] = 1;
        for (let cursor = 0; cursor < queue.length; cursor += 1) {
          const current = queue[cursor];
          component.push(current);
          const x = current % grid.columns;
          const y = Math.floor(current / grid.columns);
          for (const [nx, ny] of [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]]) {
            if (nx < 0 || nx >= grid.columns || ny < 0 || ny >= grid.rows) continue;
            const neighbor = ny * grid.columns + nx;
            if (!grid.active[neighbor] || visited[neighbor]) continue;
            visited[neighbor] = 1;
            queue.push(neighbor);
          }
        }
        components.push(component);
      }
      for (let componentIndex = 0; componentIndex < components.length; componentIndex += 1) {
        const component = components[componentIndex];
        for (let patch = 0; patch < 2; patch += 1) {
          const selected = component[Math.floor(seeded(seed, componentIndex * 2 + patch, "rd-center") * component.length)] || component[0];
          const cx = selected % grid.columns;
          const cy = Math.floor(selected / grid.columns);
          for (let y = cy - 2; y <= cy + 2; y += 1) {
            for (let x = cx - 2; x <= cx + 2; x += 1) {
              if (x < 0 || x >= grid.columns || y < 0 || y >= grid.rows) continue;
              const index = y * grid.columns + x;
              if (!grid.active[index]) continue;
              v[index] = 0.72 + seeded(seed, index, "rd-v") * 0.12;
              u[index] = 0.42 + seeded(seed, index, "rd-u") * 0.08;
            }
          }
        }
      }
      reactionCache = { key, ...grid, u, v, step: 0, progress: 0 };
    }

    const targetStep = Math.floor(Core.clamp(targetProgress) * 760);
    const cacheColumns = reactionCache.columns;
    const cacheRows = reactionCache.rows;
    const diffusionU = 0.16;
    const diffusionV = 0.08;
    const feed = 0.035;
    const kill = 0.062;
    while (reactionCache.step < targetStep) {
      const nextU = new Float32Array(reactionCache.u.length);
      const nextV = new Float32Array(reactionCache.v.length);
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
            + domainNeighbor(reactionCache.u, reactionCache.active, cacheColumns, cacheRows, x, south, u) - 4 * u;
          const laplacianV = domainNeighbor(reactionCache.v, reactionCache.active, cacheColumns, cacheRows, west, y, v)
            + domainNeighbor(reactionCache.v, reactionCache.active, cacheColumns, cacheRows, east, y, v)
            + domainNeighbor(reactionCache.v, reactionCache.active, cacheColumns, cacheRows, x, north, v)
            + domainNeighbor(reactionCache.v, reactionCache.active, cacheColumns, cacheRows, x, south, v) - 4 * v;
          const reaction = u * v * v;
          nextU[index] = Core.clamp(u + diffusionU * laplacianU - reaction + feed * (1 - u));
          nextV[index] = Core.clamp(v + diffusionV * laplacianV + reaction - (feed + kill) * v);
        }
      }
      reactionCache.u = nextU;
      reactionCache.v = nextV;
      reactionCache.step += 1;
    }
    reactionCache.progress = targetProgress;
    return reactionCache;
  }

  function drawReaction(env) {
    const { ctx, w, h, progress, mask, seed } = env;
    drawCalibrationGrid(env, 0.025, 80);
    const state = reactionState(mask, w, h, seed, progress);
    ctx.save();
    let concentrationSum = 0;
    for (let gy = 0; gy < state.rows; gy += 1) {
      for (let gx = 0; gx < state.columns; gx += 1) {
        const cellIndex = gy * state.columns + gx;
        const concentration = state.v[cellIndex];
        if (!state.active[cellIndex]) continue;
        concentrationSum += concentration;
        const reacted = Math.max(concentration, 1 - state.u[cellIndex]);
        const x = (gx + 0.5) / state.columns * w;
        const y = (gy + 0.5) / state.rows * h;
        const activation = Core.clamp(reacted / 0.34);
        const speciesRatio = concentration / Math.max(1e-6, state.u[cellIndex] + concentration);
        ctx.fillStyle = mixColor(COLORS.cyanDim, COLORS.violet, speciesRatio, 0.1 + activation * 0.4);
        ctx.beginPath();
        ctx.arc(x, y, 1 + activation * 2.2, 0, TAU);
        ctx.fill();
      }
    }
    ctx.restore();
    const meanConcentration = concentrationSum / state.v.length;
    return `GRAY–SCOTT ON NUMERAL DOMAIN · NO-FLUX WALL\nF 0.035 · k 0.062 · ⟨V⟩ ${meanConcentration.toFixed(3)}`;
  }

  let orbitalCache = null;

  function numeralGravityState(mask, w, h, seed) {
    const key = `${seed}:${w}:${h}`;
    if (orbitalCache && orbitalCache.key === key) return orbitalCache;
    const sourcePoints = mask.points(Math.max(14, Math.round(Math.min(w, h) / 58)));
    const stride = Math.max(1, Math.ceil(sourcePoints.length / 180));
    const masses = sourcePoints.filter((_, index) => index % stride === 0).slice(0, 180);
    const muTotal = 2.2e6;
    const muPerPoint = muTotal / Math.max(1, masses.length);
    const softening = Math.max(12, Math.min(w, h) * 0.018);
    const dt = 0.035;
    const steps = 360;
    const bodies = [];

    function acceleration(x, y) {
      let ax = 0;
      let ay = 0;
      for (const mass of masses) {
        const dx = mass.x - x;
        const dy = mass.y - y;
        const radius2 = dx * dx + dy * dy + softening * softening;
        const scale = muPerPoint / Math.pow(radius2, 1.5);
        ax += dx * scale;
        ay += dy * scale;
      }
      return { x: ax, y: ay };
    }

    for (let index = 0; index < 9; index += 1) {
      const angle = seeded(seed, index, "gravity-angle") * TAU;
      const radius = Math.max(mask.bounds.width * 0.58, Math.min(w, h) * (0.34 + index * 0.018));
      let x = mask.bounds.cx + Math.cos(angle) * radius;
      let y = mask.bounds.cy + Math.sin(angle) * radius * 0.72;
      const speed = Math.sqrt(muTotal / radius) * (0.78 + seeded(seed, index, "gravity-speed") * 0.16);
      let vx = -Math.sin(angle) * speed;
      let vy = Math.cos(angle) * speed;
      const trajectory = [];
      let a = acceleration(x, y);
      for (let step = 0; step <= steps; step += 1) {
        let potential = 0;
        for (const mass of masses) {
          potential -= muPerPoint / Math.sqrt(Math.pow(mass.x - x, 2) + Math.pow(mass.y - y, 2) + softening * softening);
        }
        trajectory.push({ x, y, vx, vy, energy: 0.5 * (vx * vx + vy * vy) + potential });
        vx += a.x * dt * 0.5;
        vy += a.y * dt * 0.5;
        x += vx * dt;
        y += vy * dt;
        a = acceleration(x, y);
        vx += a.x * dt * 0.5;
        vy += a.y * dt * 0.5;
      }
      bodies.push(trajectory);
    }
    orbitalCache = { key, masses, bodies, steps, dt, muTotal };
    return orbitalCache;
  }

  function drawOrbital(env) {
    const { ctx, w, h, progress, seed, mask } = env;
    drawCalibrationGrid(env, 0.025, 86);
    const state = numeralGravityState(mask, w, h, seed);
    const targetStep = Math.min(state.steps, Math.floor(progress * state.steps));
    let energySum = 0;
    ctx.save();
    ctx.globalAlpha = 0.045;
    ctx.drawImage(mask.canvas, 0, 0, w, h);
    ctx.globalAlpha = 1;
    ctx.fillStyle = rgba(COLORS.paper, 0.26);
    for (const mass of state.masses) ctx.fillRect(mass.x - 1.35, mass.y - 1.35, 2.7, 2.7);
    for (let index = 0; index < state.bodies.length; index += 1) {
      const trajectory = state.bodies[index];
      const body = trajectory[targetStep];
      energySum += body.energy;
      ctx.strokeStyle = index % 3 === 0 ? rgba(COLORS.orange, 0.24) : rgba(COLORS.cyan, 0.2);
      ctx.lineWidth = 1;
      ctx.beginPath();
      const start = Math.max(0, targetStep - 36);
      for (let step = start; step <= targetStep; step += 1) {
        const point = trajectory[step];
        if (step === start) ctx.moveTo(point.x, point.y); else ctx.lineTo(point.x, point.y);
      }
      ctx.stroke();
      ctx.fillStyle = index % 3 === 0 ? COLORS.orange : COLORS.cyan;
      ctx.globalAlpha = 0.86;
      ctx.beginPath();
      ctx.arc(body.x, body.y, 2.4 + (index % 3), 0, TAU);
      ctx.fill();
    }
    ctx.restore();
    return `SOFTENED N-BODY FIELD FROM NUMERAL MASS\n⟨SPECIFIC ENERGY⟩  ${(energySum / state.bodies.length).toExponential(2)} px²/s²`;
  }

  function drawAerodynamics(env) {
    const { ctx, w, h, progress, mask } = env;
    const freeStreamSpeed = 5 + progress * 25;
    drawCalibrationGrid(env, 0.022, 72);
    ctx.save();
    ctx.globalAlpha = 0.1;
    ctx.drawImage(mask.canvas, 0, 0, w, h);
    ctx.globalAlpha = 1;
    ctx.lineWidth = 0.9;
    let collisionCount = 0;
    for (let row = 0; row < 43; row += 1) {
      let x = -40;
      let y = h * 0.08 + row * (h * 0.84 / 42);
      let vx = 1;
      let vy = 0;
      let collided = false;
      const path = [];
      for (let step = 0; step < 250 && x > -60 && x < w + 60 && y > -40 && y < h + 40; step += 1) {
        path.push({ x, y });
        const stepLength = 9;
        let nextX = x + vx * stepLength;
        let nextY = y + vy * stepLength;
        if (mask.contains(nextX, nextY)) {
          collisionCount += 1;
          collided = true;
          const probe = 7;
          const gradientX = Number(mask.contains(nextX + probe, nextY)) - Number(mask.contains(nextX - probe, nextY));
          const gradientY = Number(mask.contains(nextX, nextY + probe)) - Number(mask.contains(nextX, nextY - probe));
          const magnitude = Math.hypot(gradientX, gradientY);
          if (magnitude > 1e-6) {
            const nx = gradientX / magnitude;
            const ny = gradientY / magnitude;
            const projection = vx * nx + vy * ny;
            vx -= 2 * projection * nx;
            vy -= 2 * projection * ny;
          } else {
            vx = -vx;
            vy = -vy;
          }
          nextX = x + vx * stepLength;
          nextY = y + vy * stepLength;
          if (mask.contains(nextX, nextY)) {
            nextX = x;
            nextY = y;
          }
        }
        x = nextX;
        y = nextY;
      }
      ctx.strokeStyle = collided
        ? rgba(COLORS.orange, 0.24 + (row % 4) * 0.025)
        : rgba(COLORS.cyan, 0.09 + (row % 4) * 0.018);
      ctx.beginPath();
      for (let index = 0; index < path.length; index += 1) {
        if (index === 0) ctx.moveTo(path[index].x, path[index].y);
        else ctx.lineTo(path[index].x, path[index].y);
      }
      ctx.stroke();
      if (path.length > 3) {
        const markerIndex = Math.floor((progress * 2.1 + row * 0.137) % 1 * (path.length - 1));
        const marker = path[markerIndex];
        ctx.fillStyle = row % 7 === 0 ? rgba(COLORS.orange, 0.76) : rgba(COLORS.paper, 0.42);
        ctx.fillRect(marker.x - 2.5, marker.y - 0.8, 5, 1.6);
      }
    }
    ctx.restore();
    return `RAREFIED FLOW · SPECULAR NUMERAL WALL\nU∞ ${freeStreamSpeed.toFixed(1)} m/s · COLLISIONS ${collisionCount}`;
  }

  function lattice(mask, step) {
    const points = mask.points(step);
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
    return { points, bonds, components };
  }

  function drawSupports(ctx, components, globalBounds, load) {
    ctx.save();
    ctx.strokeStyle = rgba(COLORS.paper, 0.34);
    ctx.fillStyle = rgba(COLORS.paper, 0.1);
    ctx.lineWidth = 1;
    for (const component of components) {
      if (component.height < globalBounds.height * 0.34) continue;
      const y = component.bottom + 22;
      const supportWidth = Core.clamp(component.width * 0.32, 13, 26);
      ctx.beginPath();
      ctx.moveTo(component.cx, y - 12);
      ctx.lineTo(component.cx - supportWidth, y + 6);
      ctx.lineTo(component.cx + supportWidth, y + 6);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      line(ctx, component.cx - supportWidth - 6, y + 8, component.cx + supportWidth + 6, y + 8);
      line(ctx, component.left - 4, component.top - 8, component.right + 4, component.top - 8);
      ctx.strokeStyle = rgba(COLORS.orange, 0.52);
      const arrowLength = 30 + load * 34;
      arrow(ctx, component.cx, component.top - arrowLength, component.cx, component.top - 10, 7);
      ctx.strokeStyle = rgba(COLORS.paper, 0.34);
    }
    ctx.restore();
  }

  function drawStructural(env) {
    const { ctx, fg, w, h, progress, mask, seed } = env;
    const highlightCtx = fg || ctx;
    const response = Core.structuralLoad(progress);
    const bounds = mask.bounds;
    const mesh = lattice(mask, Math.max(13, Math.round(Math.min(w, h) / 52)));
    drawCalibrationGrid(env, 0.026, 66);
    ctx.save();
    ctx.globalAlpha = 0.06;
    ctx.drawImage(mask.canvas, 0, 0, w, h);
    ctx.restore();

    function deformed(point) {
      const component = point.component;
      const yn = Core.clamp((point.y - component.top) / Math.max(1, component.height));
      const xn = (point.x - component.cx) / Math.max(1, component.width * 0.5);
      const deformationScale = 8;
      const poissonRatio = 0.33;
      const contraction = response.commandedStrain * deformationScale * component.height * (1 - yn);
      const poissonExpansion = xn * poissonRatio * response.axialStrain * deformationScale * component.width * 0.5;
      const isColumn = component.height >= bounds.height * 0.34;
      const direction = seeded(seed, component.index, "buckling-direction") < 0.5 ? -1 : 1;
      const buckling = isColumn
        ? direction * response.totalLateralAmplitudeM / 1.4 * component.height * deformationScale * Math.sin(Math.PI * yn)
        : 0;
      return { x: point.x + poissonExpansion + buckling, y: point.y + contraction };
    }

    ctx.save();
    ctx.lineWidth = Math.max(0.7, Math.min(w, h) / 1050);
    for (let index = 0; index < mesh.bonds.length; index += 1) {
      const [a, b] = mesh.bonds[index];
      const da = deformed(a);
      const db = deformed(b);
      const component = a.component;
      const yn = Core.clamp(((a.y + b.y) * 0.5 - component.top) / component.height);
      const bending = Math.abs(Math.sin(Math.PI * yn)) * response.lateral;
      const strain = Core.clamp(response.loadRatio * 0.55 + bending * 0.58);
      ctx.strokeStyle = mixColor(COLORS.cyanDim, COLORS.orange, Core.clamp(strain * 0.9), 0.18 + response.load * 0.22);
      line(ctx, da.x, da.y, db.x, db.y);

      if (index % 17 === 0) {
        ctx.strokeStyle = rgba(COLORS.paper, 0.045);
        line(ctx, a.x, a.y, b.x, b.y);
      }

      if (strain > 0.58 && index % 5 === 0) {
        highlightCtx.save();
        highlightCtx.strokeStyle = mixColor(COLORS.cyan, COLORS.orange, Core.clamp(strain), 0.16 + response.load * 0.24);
        highlightCtx.lineWidth = 0.9 + Core.clamp(strain) * 0.7;
        line(highlightCtx, da.x, da.y, db.x, db.y);
        highlightCtx.restore();
      }
    }
    for (let index = 0; index < mesh.points.length; index += 3) {
      const point = deformed(mesh.points[index]);
      ctx.fillStyle = rgba(COLORS.ink, 0.46);
      ctx.fillRect(point.x - 1, point.y - 1, 2, 2);
    }
    ctx.restore();
    drawSupports(highlightCtx, mesh.components, bounds, response.load);

    ctx.save();
    ctx.strokeStyle = rgba(COLORS.paper, 0.16);
    ctx.setLineDash([5, 8]);
    ctx.strokeRect(bounds.left, bounds.top, bounds.width, bounds.height);
    ctx.restore();
    const regime = response.postCritical ? "POST-CRITICAL" : "PRE-CRITICAL";
    return `P / Pcr  ${response.loadRatio.toFixed(2)} · P ${(response.loadN / 1000).toFixed(0)} kN · ${regime}\nIMPERFECT PINNED BEAM–COLUMN · RAYLEIGH–RITZ · DISP ×8`;
  }

  function drawFracture(env) {
    const { ctx, fg, w, h, progress, mask, seed } = env;
    const crackCtx = fg || ctx;
    const bounds = mask.bounds;
    const fracture = Core.fractureState(progress);
    const mesh = lattice(mask, Math.max(12, Math.round(Math.min(w, h) / 56)));
    const loadedComponents = mesh.components.filter((component) => component.height >= bounds.height * 0.34);
    const loaded = new Set(loadedComponents.map((component) => component.index));
    drawCalibrationGrid(env, 0.024, 70);

    ctx.save();
    ctx.globalAlpha = 0.045;
    ctx.drawImage(mask.canvas, 0, 0, w, h);
    ctx.restore();

    function componentState(component) {
      const phase = seeded(seed, component.index, "fracture-path") * TAU;
      const notchFromLeft = seeded(seed, component.index, "fracture-side") < 0.5;
      const delay = seeded(seed, component.index, "fracture-delay") * 0.075;
      return {
        phase,
        notchFromLeft,
        front: Core.clamp((fracture.crackProgress - delay) / Math.max(0.001, 1 - delay))
      };
    }

    function crackY(x, component) {
      const state = componentState(component);
      const xn = (x - component.left) / Math.max(1, component.width);
      const base = component.top + component.height * (0.48 + (seeded(seed, component.index, "fracture-height") - 0.5) * 0.12);
      return base + Math.sin(xn * Math.PI * 2 + state.phase) * component.height * 0.022;
    }

    function crackCoordinate(x, component) {
      const state = componentState(component);
      const normalized = Core.clamp((x - component.left) / Math.max(1, component.width));
      return state.notchFromLeft ? normalized : 1 - normalized;
    }

    function fragmentOffset(point) {
      const component = point.component;
      if (!loaded.has(component.index)) return { x: point.x, y: point.y };
      const state = componentState(component);
      const yn = Core.clamp((point.y - component.top) / Math.max(1, component.height));
      const elasticScale = 24;
      const elasticY = (yn - 0.5) * fracture.strain * elasticScale * component.height;
      const plane = crackY(point.x, component);
      const verticalSide = point.y < plane ? -1 : 1;
      const opening = state.front * state.front * Math.min(16, component.height * 0.065);
      const rotation = verticalSide * (point.x - component.cx) / Math.max(1, component.width) * state.front * 2.5;
      return {
        x: point.x + rotation,
        y: point.y + elasticY + verticalSide * opening
      };
    }

    ctx.save();
    ctx.lineWidth = Math.max(0.7, Math.min(w, h) / 1080);
    let broken = 0;
    let damageSum = 0;
    let loadedBonds = 0;
    for (let index = 0; index < mesh.bonds.length; index += 1) {
      const [a, b] = mesh.bonds[index];
      const component = a.component;
      if (!loaded.has(component.index)) {
        ctx.strokeStyle = rgba(COLORS.cyanDim, 0.075);
        ctx.lineWidth = 0.65;
        line(ctx, a.x, a.y, b.x, b.y);
        continue;
      }
      loadedBonds += 1;
      const state = componentState(component);
      const midpointX = (a.x + b.x) * 0.5;
      const midpointY = (a.y + b.y) * 0.5;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const length = Math.max(1e-6, Math.hypot(dx, dy));
      const nx = dx / length;
      const ny = dy / length;
      const directionalStrain = fracture.strain * Math.max(0, ny * ny - 0.33 * nx * nx);
      const pathY = crackY(midpointX, component);
      const distanceToPathM = Math.abs(midpointY - pathY) / component.height * 1.4;
      const along = crackCoordinate(midpointX, component);
      const frontX = state.notchFromLeft
        ? component.left + state.front * component.width
        : component.right - state.front * component.width;
      const tipY = crackY(frontX, component);
      const tipDistanceM = Math.hypot(midpointX - frontX, midpointY - tipY) / component.height * 1.4;
      const crackLengthM = fracture.initialCrackM + state.front * 0.34;
      const stressConcentration = 1 + Math.min(5, Math.sqrt(crackLengthM / Math.max(0.0005, 2 * Math.PI * tipDistanceM)));
      const processZone = Math.exp(-distanceToPathM / 0.007);
      const heterogeneity = 0.82 + seeded(seed, index, "cohesive-strength") * 0.28;
      const localStrain = directionalStrain * (1 + processZone * (stressConcentration - 1));
      const cohesive = Core.cohesiveDamage(localStrain, 0.00135 * heterogeneity, 0.0045 * heterogeneity);
      const crossesPlane = (a.y - crackY(a.x, component)) * (b.y - crackY(b.x, component)) <= 0;
      const frontDamage = crossesPlane ? Core.smoothstep(-0.015, 0.035, state.front - along) : 0;
      const bondDamage = Math.max(cohesive, frontDamage);
      damageSum += bondDamage;
      const failed = bondDamage >= 0.985;
      if (failed) {
        broken += 1;
        continue;
      }
      const da = fragmentOffset(a);
      const db = fragmentOffset(b);
      ctx.strokeStyle = mixColor(COLORS.cyanDim, COLORS.orange, bondDamage, 0.14 + bondDamage * 0.34);
      ctx.lineWidth = 0.7 + bondDamage * 0.7;
      line(ctx, da.x, da.y, db.x, db.y);
    }
    ctx.restore();

    function drawCrackPath(component) {
      const state = componentState(component);
      const initialFraction = Core.clamp(fracture.initialCrackM / 0.34, 0.008, 0.035);
      const front = Math.max(initialFraction, state.front);
      const steps = 52;
      for (const [strokeStyle, lineWidth] of [
        [rgba(COLORS.ink, 0.96), 4.4],
        [rgba(COLORS.orange, 0.58), 1.05]
      ]) {
        crackCtx.beginPath();
        let drawing = false;
        for (let index = 0; index <= steps; index += 1) {
          const local = index / steps;
          const along = local * front;
          const x = state.notchFromLeft
            ? component.left + along * component.width
            : component.right - along * component.width;
          const jitter = (seeded(seed, index + component.index * 97, "crack") - 0.5) * component.height * 0.018;
          const y = crackY(x, component) + jitter;
          if (!mask.contains(x, y)) {
            drawing = false;
            continue;
          }
          if (!drawing) crackCtx.moveTo(x, y); else crackCtx.lineTo(x, y);
          drawing = true;
        }
        crackCtx.strokeStyle = strokeStyle;
        crackCtx.lineWidth = lineWidth;
        crackCtx.stroke();
      }
    }

    crackCtx.save();
    crackCtx.lineCap = "round";
    crackCtx.lineJoin = "round";
    for (const component of loadedComponents) drawCrackPath(component);
    crackCtx.restore();

    crackCtx.save();
    crackCtx.strokeStyle = rgba(COLORS.orange, 0.52);
    crackCtx.lineWidth = 1.15;
    for (const component of loadedComponents) {
      const state = componentState(component);
      const elasticOffset = fracture.strain * 12 * component.height;
      const opening = state.front * state.front * Math.min(16, component.height * 0.065);
      const topY = component.top - elasticOffset - opening - 9;
      const bottomY = component.bottom + elasticOffset + opening + 9;
      line(crackCtx, component.left - 3, topY, component.right + 3, topY);
      line(crackCtx, component.left - 3, bottomY, component.right + 3, bottomY);
      const extension = 23 + fracture.load * 34;
      arrow(crackCtx, component.cx, topY - 3, component.cx, topY - extension, 7);
      arrow(crackCtx, component.cx, bottomY + 3, component.cx, bottomY + extension, 7);
    }
    crackCtx.restore();

    const ratio = loadedBonds ? broken / loadedBonds : 0;
    const meanDamage = loadedBonds ? damageSum / loadedBonds : 0;
    return `VERTICAL NUMERAL COUPONS · K / KIC  ${fracture.drivingRatio.toFixed(2)}\nDAMAGE ${(meanDamage * 100).toFixed(1)} % · COHESIVE BONDS FAILED ${(ratio * 100).toFixed(1)} %`;
  }

  let granularPopulationCache = null;

  function buildGranularPopulation(mask, bounds, seed, w, h, count) {
    const key = `${seed}:${w}:${h}:${count}`;
    if (granularPopulationCache?.key === key) return granularPopulationCache;
    const step = Math.max(7, Math.round(Math.min(w, h) / 120));
    const structure = lattice(mask, step);
    const components = structure.components.filter((component) => component.height >= bounds.height * 0.34);
    const totalWeight = components.reduce((sum, component) => sum + component.points.length, 0) || 1;
    const samples = [];
    const geometries = new Map();
    let remaining = count;

    function continuousPoint(component, y0, y1, token, salt) {
      for (let attempt = 0; attempt < 36; attempt += 1) {
        const x = lerp(component.left, component.right, seeded(seed, token + attempt * 131, `${salt}-x`));
        const y = lerp(y0, y1, seeded(seed, token + attempt * 197, `${salt}-y`));
        if (mask.contains(x, y)) return { x, y };
      }
      const candidates = component.points.filter((point) => point.y >= y0 && point.y <= y1);
      const fallback = candidates.length ? candidates[token % candidates.length] : component.points[token % component.points.length];
      return { x: fallback.x, y: fallback.y };
    }

    for (let componentIndex = 0; componentIndex < components.length; componentIndex += 1) {
      const component = components[componentIndex];
      const componentCount = componentIndex === components.length - 1
        ? remaining
        : Math.max(1, Math.round(count * component.points.length / totalWeight));
      remaining -= componentCount;
      const middle = component.top + component.height * 0.5;
      const bottomBand = component.points.filter((point) => point.y >= component.bottom - step * 1.6);
      const outlet = bottomBand.reduce((best, point) => (
        Math.abs(point.x - component.cx) < Math.abs(best.x - component.cx) ? point : best
      ), bottomBand[0]);
      const throatBand = component.points.filter((point) => Math.abs(point.y - middle) <= component.height * 0.16);
      const throat = throatBand.reduce((best, point) => (
        Math.hypot(point.x - component.cx, point.y - middle) < Math.hypot(best.x - component.cx, best.y - middle)
          ? point : best
      ), throatBand[0] || component.points[0]);
      geometries.set(component.index, {
        component,
        outletX: outlet.x,
        bottomY: component.bottom,
        throatX: throat.x,
        throatY: throat.y,
        width: Math.max(12, component.width)
      });

      const componentSamples = [];
      for (let local = 0; local < componentCount; local += 1) {
        const token = samples.length + local + component.index * 10007;
        const start = continuousPoint(component, component.top, middle - 1, token, "upper");
        const lower = continuousPoint(component, middle + 1, component.bottom, token, "lower");
        componentSamples.push({
          component: component.index,
          start,
          lower,
          radius: 0.48 + seeded(seed, token, "grain-radius") * 0.72,
          releaseNoise: seeded(seed, token, "release-order"),
          streamVx: (seeded(seed, token, "stream-vx") - 0.5) * 0.035,
          pileA: seeded(seed, token, "pile-a"),
          pileB: seeded(seed, token, "pile-b"),
          pileDepth: seeded(seed, token, "pile-depth")
        });
      }
      componentSamples.sort((a, b) => (
        b.start.y + b.releaseNoise * step * 5 - (a.start.y + a.releaseNoise * step * 5)
      ));
      for (let rank = 0; rank < componentSamples.length; rank += 1) {
        componentSamples[rank].rank = rank;
        componentSamples[rank].componentCount = componentSamples.length;
        samples.push(componentSamples[rank]);
      }
    }

    granularPopulationCache = { key, samples, geometries };
    return granularPopulationCache;
  }

  function integrateMaskedGrain(mask, x, y, vx, vy, durationS, gravityPxS2, radius) {
    const steps = Math.max(1, Math.ceil(durationS * 120));
    const dt = durationS / steps;
    for (let step = 0; step < steps; step += 1) {
      vy += gravityPxS2 * dt;
      const nextX = x + vx * dt;
      const nextY = y + vy * dt;
      if (mask.contains(nextX, nextY)) {
        x = nextX;
        y = nextY;
        continue;
      }
      const sampleRadius = Math.max(2, radius * 2.4);
      const gx = (mask.contains(x + sampleRadius, y) ? 1 : 0) - (mask.contains(x - sampleRadius, y) ? 1 : 0);
      const gy = (mask.contains(x, y + sampleRadius) ? 1 : 0) - (mask.contains(x, y - sampleRadius) ? 1 : 0);
      const magnitude = Math.hypot(gx, gy);
      if (magnitude < 1e-6) {
        vx *= -0.18;
        vy *= -0.18;
      } else {
        const nx = gx / magnitude;
        const ny = gy / magnitude;
        const normalSpeed = vx * nx + vy * ny;
        if (normalSpeed < 0) {
          vx -= 1.16 * normalSpeed * nx;
          vy -= 1.16 * normalSpeed * ny;
        }
        const normalAfter = vx * nx + vy * ny;
        const tangentX = vx - normalAfter * nx;
        const tangentY = vy - normalAfter * ny;
        vx = normalAfter * nx + tangentX * 0.62;
        vy = normalAfter * ny + tangentY * 0.62;
      }
    }
    return { x, y };
  }

  function drawGranular(env) {
    const { ctx, w, h, progress, seed, mask, durationMs } = env;
    const bounds = mask.bounds;
    const count = Math.round(Core.clamp(Math.min(w, h) / 900, 0.82, 1.35) * 3600);
    const population = buildGranularPopulation(mask, bounds, seed, w, h, count);
    const meter = Core.granularMeter(progress, count);
    const physicalDurationS = (durationMs || 60_000) / 1000;
    const gravity = 9.81;
    const fallDistanceM = 0.28;
    const fallTimeS = Math.sqrt(2 * fallDistanceM / gravity);
    const bulkDensityKgM3 = 1550;
    const grainDiameterM = 0.0018;
    const apertureM = 0.011;
    const massFlowKgS = Core.beverlooMassFlow(bulkDensityKgM3, gravity, apertureM, grainDiameterM);
    const totalMassKg = massFlowKgS * physicalDurationS * Core.GRANULAR_PHASES.releaseEnd;
    const grainMassKg = bulkDensityKgM3 * Math.PI / 6 * Math.pow(grainDiameterM, 3);
    const physicalGrainCount = totalMassKg / grainMassKg;
    const trailPx = Math.min(h * 0.1, bounds.height * fallDistanceM / 1.4);
    const pixelsPerMeter = bounds.height / 1.4;
    const gravityPxS2 = gravity * pixelsPerMeter;
    drawCalibrationGrid(env, 0.022, 76);

    ctx.save();
    ctx.globalAlpha = 0.035;
    ctx.drawImage(mask.canvas, 0, 0, w, h);
    ctx.restore();

    ctx.save();
    for (let index = 0; index < population.samples.length; index += 1) {
      const sample = population.samples[index];
      const geometry = population.geometries.get(sample.component);
      const phase = Core.granularGrainPhase(progress, sample.rank, sample.componentCount);
      const radius = sample.radius;
      let x;
      let y;
      let alpha = 0.58;
      if (phase.name === "top") {
        x = sample.start.x;
        y = sample.start.y + phase.local * 0.8;
      } else if (phase.name === "internal") {
        const timeS = phase.local * Core.GRANULAR_PHASES.internalTransit * physicalDurationS;
        const state = integrateMaskedGrain(
          mask,
          geometry.throatX,
          geometry.throatY,
          sample.streamVx * pixelsPerMeter,
          0,
          timeS,
          gravityPxS2,
          radius
        );
        x = state.x;
        y = state.y;
        alpha = 0.72;
      } else if (phase.name === "lower") {
        x = sample.lower.x;
        y = sample.lower.y;
      } else if (phase.name === "outlet") {
        const physicalTimeS = phase.local * fallTimeS;
        y = geometry.bottomY + Core.ballisticFallDistance(physicalTimeS, gravity) / fallDistanceM * trailPx;
        x = geometry.outletX + sample.streamVx * pixelsPerMeter * physicalTimeS;
        alpha = 0.78;
      } else {
        const growth = Math.sqrt((sample.rank + 1) / sample.componentCount);
        const halfWidth = Math.min(geometry.width * 0.34, 48) * growth;
        const offset = (sample.pileA - sample.pileB) * halfWidth;
        const reposeHeight = (halfWidth - Math.abs(offset)) * Math.tan(32 * Math.PI / 180);
        x = geometry.outletX + offset;
        y = geometry.bottomY + trailPx + 10 - sample.pileDepth * reposeHeight;
      }
      ctx.fillStyle = index % 41 === 0 ? rgba(COLORS.orange, alpha) : rgba(COLORS.sand, alpha);
      if (radius < 0.85) ctx.fillRect(x, y, 1, 1);
      else {
        ctx.beginPath();
        ctx.arc(x, y, radius, 0, TAU);
        ctx.fill();
      }
    }

    const firstOutlet = Core.GRANULAR_PHASES.internalTransit + Core.GRANULAR_PHASES.lowerResidence;
    const lastOutlet = Core.GRANULAR_PHASES.releaseEnd + firstOutlet + Core.GRANULAR_PHASES.outletTransit;
    const outletAlpha = Core.smoothstep(firstOutlet, firstOutlet + 0.025, progress)
      * (1 - Core.smoothstep(lastOutlet - 0.035, lastOutlet, progress));
    if (outletAlpha > 0.002) {
      const segments = Math.max(1, population.geometries.size);
      const grainsInFlight = massFlowKgS / segments * fallTimeS / grainMassKg;
      const markerCount = Math.round(Core.clamp(grainsInFlight / 9, 13, 28));
      for (const [segmentIndex, geometry] of population.geometries) {
        for (let marker = 0; marker < markerCount; marker += 1) {
          const age = (marker + 0.5) / markerCount * fallTimeS;
          const phaseOffset = (progress * physicalDurationS * 9.7 + seeded(seed, marker + segmentIndex * 41, "stream")) % 1;
          const time = ((age / fallTimeS + phaseOffset) % 1) * fallTimeS;
          const distance = Core.ballisticFallDistance(time, gravity);
          const x = geometry.outletX
            + (seeded(seed, marker + segmentIndex * 67, "stream-vx") - 0.5) * 5 * (time / fallTimeS);
          const y = geometry.bottomY + 2 + distance / fallDistanceM * trailPx;
          ctx.fillStyle = marker % 9 === 0
            ? rgba(COLORS.orange, outletAlpha * 0.66)
            : rgba(COLORS.sand, outletAlpha * 0.58);
          ctx.beginPath();
          ctx.arc(x, y, 0.65 + seeded(seed, marker, "stream-r") * 0.55, 0, TAU);
          ctx.fill();
        }
      }
    }
    ctx.restore();
    return `CONTINUOUS NUMERAL HOPPERS · BEVERLOO ṁ ${(massFlowKgS * 1000).toFixed(1)} g/s · D ${(apertureM * 1000).toFixed(1)} mm\n≈${Math.round(physicalGrainCount / 100) / 10}k GRAINS · ${count} DENSITY SAMPLES · DISCHARGED ${Math.round(meter.collected / count * 100)} %`;
  }

  function drawElectrostatics(env) {
    const { ctx, w, h, progress, mask, seed } = env;
    const bounds = mask.bounds;
    const charge = Core.smoothstep(0.04, 0.94, progress);
    drawCalibrationGrid(env, 0.025, 72);
    const sampled = mask.points(Math.max(15, Math.round(Math.min(w, h) / 52)));
    const stride = Math.max(1, Math.ceil(sampled.length / 96));
    const electrodes = sampled.filter((_, index) => index % stride === 0).slice(0, 96);
    const positiveCount = Math.max(1, electrodes.filter((point) => point.x < bounds.cx).length);
    const negativeCount = Math.max(1, electrodes.length - positiveCount);
    const fieldCharges = electrodes.map((point) => ({
      x: point.x,
      y: point.y,
      q: point.x < bounds.cx ? 1 / positiveCount : -1 / negativeCount
    }));
    const positiveSources = fieldCharges.filter((point) => point.q > 0);
    ctx.save();
    const lineCount = Math.min(28, positiveSources.length);
    for (let index = 0; index < lineCount; index += 1) {
      const source = positiveSources[Math.floor(index / lineCount * positiveSources.length)];
      const angle = seeded(seed, index, "field-angle") * TAU;
      let x = source.x + Math.cos(angle) * 7;
      let y = source.y + Math.sin(angle) * 7;
      ctx.strokeStyle = index % 4 === 0
        ? rgba(COLORS.orange, charge * 0.38)
        : rgba(COLORS.cyan, charge * 0.27);
      ctx.lineWidth = 0.95;
      ctx.beginPath();
      ctx.moveTo(x, y);
      for (let step = 0; step < 230; step += 1) {
        const field = Core.electricField(x, y, fieldCharges);
        if (field.magnitude < 1e-12) break;
        x += field.x / field.magnitude * 6;
        y += field.y / field.magnitude * 6;
        ctx.lineTo(x, y);
        if (fieldCharges.some((point) => point.q < 0 && Math.hypot(x - point.x, y - point.y) < 7)) break;
        if (x < -20 || x > w + 20 || y < -20 || y > h + 20) break;
      }
      ctx.stroke();
    }

    const metersPerPixel = 0.24 / w;
    const coulombConstant = 8.9875517923e9;
    const totalPhysicalChargeC = 1e-9 * charge;
    let maximumPotential = 0;
    const displayPoints = mask.points(Math.max(8, Math.round(Math.min(w, h) / 105)));
    for (const point of displayPoints) {
      let potential = 0;
      for (const electrode of fieldCharges) {
        const radiusM = Math.max(0.0025, Math.hypot(point.x - electrode.x, point.y - electrode.y) * metersPerPixel);
        potential += coulombConstant * totalPhysicalChargeC * electrode.q / radiusM;
      }
      maximumPotential = Math.max(maximumPotential, Math.abs(potential));
      const normalized = Core.clamp(Math.abs(potential) / 90);
      ctx.fillStyle = potential >= 0
        ? rgba(COLORS.orange, charge * 0.16 + normalized * 0.72)
        : rgba(COLORS.cyan, charge * 0.16 + normalized * 0.72);
      ctx.beginPath();
      ctx.arc(point.x, point.y, 1.1 + normalized * 1.8, 0, TAU);
      ctx.fill();
    }

    for (const electrode of fieldCharges) {
      ctx.fillStyle = rgba(electrode.q > 0 ? COLORS.orange : COLORS.cyan, charge * 0.52);
      ctx.beginPath();
      ctx.arc(electrode.x, electrode.y, 1.8, 0, TAU);
      ctx.fill();
    }
    ctx.restore();
    return `DISTRIBUTED NUMERAL ELECTRODES · q ±${(totalPhysicalChargeC * 1e9).toFixed(2)} nC\n|max V|  ${maximumPotential.toFixed(1)} V`;
  }

  const DRAWERS = Object.freeze({
    thermal: drawThermal,
    wave: drawWave,
    reaction: drawReaction,
    orbital: drawOrbital,
    aerodynamics: drawAerodynamics,
    structural: drawStructural,
    fracture: drawFracture,
    granular: drawGranular,
    electrostatics: drawElectrostatics
  });

  function draw(mode, env) {
    const drawer = DRAWERS[mode] || DRAWERS.structural;
    return drawer(env);
  }

  return { META, DRAWERS, COLORS, draw };
});
