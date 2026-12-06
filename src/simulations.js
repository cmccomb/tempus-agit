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
      const columns = 192;
      const rows = Math.max(72, Math.round(columns * h / w));
      const grid = buildMaskGrid(mask, w, h, columns, rows);
      const temperature = new Float32Array(grid.active.length);
      const topBoundary = new Uint8Array(grid.active.length);
      const bottomBoundary = new Uint8Array(grid.active.length);
      let minimumY = grid.rows;
      let maximumY = 0;
      for (let y = 0; y < grid.rows; y += 1) {
        for (let x = 0; x < grid.columns; x += 1) {
          const index = y * grid.columns + x;
          if (!grid.active[index]) continue;
          temperature[index] = 0.08;
          minimumY = Math.min(minimumY, y);
          maximumY = Math.max(maximumY, y);
        }
      }
      for (let y = 0; y < grid.rows; y += 1) {
        for (let x = 0; x < grid.columns; x += 1) {
          const index = y * grid.columns + x;
          if (!grid.active[index]) continue;
          if (y <= minimumY + 3) topBoundary[index] = 1;
          if (y >= maximumY - 3) bottomBoundary[index] = 1;
        }
      }
      const diffusivityM2S = 1.1e-5;
      const dxM = 0.24 / grid.columns;
      const dtS = 0.22 * dxM * dxM / diffusivityM2S;
      const totalSteps = Math.ceil(60 / dtS);
      thermalCache = {
        key,
        ...grid,
        temperature,
        topBoundary,
        bottomBoundary,
        diffusivityM2S,
        dtS,
        totalSteps,
        step: 0,
        progress: 0,
        sourceTemperature: 0.08
      };
    }

    const targetStep = Math.floor(Core.clamp(progress) * thermalCache.totalSteps);
    while (thermalCache.step < targetStep) {
      const next = new Float32Array(thermalCache.temperature.length);
      const phase = (thermalCache.step + 1) / thermalCache.totalSteps;
      const sourceTemperature = 0.08 + 0.92 * Math.pow(Math.sin(TAU * phase), 2);
      for (let y = 0; y < thermalCache.rows; y += 1) {
        for (let x = 0; x < thermalCache.columns; x += 1) {
          const index = y * thermalCache.columns + x;
          if (!thermalCache.active[index]) continue;
          if (thermalCache.topBoundary[index]) {
            next[index] = sourceTemperature;
            continue;
          }
          if (thermalCache.bottomBoundary[index]) {
            next[index] = 0.08;
            continue;
          }
          const center = thermalCache.temperature[index];
          const laplacian = domainNeighbor(thermalCache.temperature, thermalCache.active, thermalCache.columns, thermalCache.rows, x - 1, y, center)
            + domainNeighbor(thermalCache.temperature, thermalCache.active, thermalCache.columns, thermalCache.rows, x + 1, y, center)
            + domainNeighbor(thermalCache.temperature, thermalCache.active, thermalCache.columns, thermalCache.rows, x, y - 1, center)
            + domainNeighbor(thermalCache.temperature, thermalCache.active, thermalCache.columns, thermalCache.rows, x, y + 1, center)
            - 4 * center;
          next[index] = Core.clamp(center + 0.22 * laplacian);
        }
      }
      thermalCache.temperature = next;
      thermalCache.sourceTemperature = sourceTemperature;
      thermalCache.step += 1;
    }
    thermalCache.progress = progress;
    return thermalCache;
  }

  function drawThermal(env) {
    const { ctx, w, h, progress, mask, seed } = env;
    drawCalibrationGrid(env, 0.03, 74);
    const state = thermalState(mask, w, h, seed, progress);
    const cellWidth = w / state.columns;
    const cellHeight = h / state.rows;
    let meanTemperature = 0;
    let maximumTemperature = 0;
    let activeCells = 0;
    ctx.save();
    for (let y = 0; y < state.rows; y += 1) {
      for (let x = 0; x < state.columns; x += 1) {
        const index = y * state.columns + x;
        if (!state.active[index]) continue;
        const temperature = state.temperature[index];
        meanTemperature += temperature;
        maximumTemperature = Math.max(maximumTemperature, temperature);
        activeCells += 1;
        const normalized = Core.clamp((temperature - 0.08) / 0.92);
        const thermalColor = normalized < 0.48
          ? mixColor(COLORS.blue, COLORS.cyan, normalized / 0.48, 0.28 + normalized * 0.62)
          : mixColor(COLORS.cyan, COLORS.orange, (normalized - 0.48) / 0.52, 0.58 + normalized * 0.38);
        ctx.fillStyle = thermalColor;
        ctx.fillRect(x * cellWidth, y * cellHeight, cellWidth + 0.65, cellHeight + 0.65);
      }
    }
    ctx.lineWidth = 0.7;
    for (const level of [0.24, 0.42, 0.6, 0.78]) {
      ctx.strokeStyle = rgba(level > 0.55 ? COLORS.orange : COLORS.paper, 0.13 + level * 0.16);
      ctx.beginPath();
      for (let y = 0; y < state.rows - 1; y += 1) {
        for (let x = 0; x < state.columns - 1; x += 1) {
          const index = y * state.columns + x;
          if (!state.active[index]) continue;
          const east = index + 1;
          const south = index + state.columns;
          if (state.active[east] && (state.temperature[index] - level) * (state.temperature[east] - level) < 0) {
            const px = (x + 1) * cellWidth;
            ctx.moveTo(px, y * cellHeight);
            ctx.lineTo(px, (y + 1) * cellHeight);
          }
          if (state.active[south] && (state.temperature[index] - level) * (state.temperature[south] - level) < 0) {
            const py = (y + 1) * cellHeight;
            ctx.moveTo(x * cellWidth, py);
            ctx.lineTo((x + 1) * cellWidth, py);
          }
        }
      }
      ctx.stroke();
    }
    ctx.restore();
    return `TRANSIENT HEAT EQUATION · TWO-CYCLE 60 s THERMAL TEST\nt ${(state.step * state.dtS).toFixed(1)} s · TPLATEN ${state.sourceTemperature.toFixed(2)} · ⟨T⟩ ${(meanTemperature / Math.max(1, activeCells)).toFixed(3)} · TMAX ${maximumTemperature.toFixed(2)}`;
  }

  let waveCache = null;

  function waveState(mask, w, h, seed, progress) {
    const key = `${seed}:${w}:${h}`;
    if (!waveCache || waveCache.key !== key || progress < waveCache.progress) {
      const columns = 320;
      const rows = Math.max(120, Math.round(columns * h / w));
      const grid = buildMaskGrid(mask, w, h, columns, rows);
      const current = new Float32Array(grid.active.length);
      const previous = new Float32Array(grid.active.length);
      const source = new Float32Array(grid.active.length);
      let minimumY = grid.rows;
      for (let y = 0; y < grid.rows; y += 1) {
        for (let x = 0; x < grid.columns; x += 1) {
          const index = y * grid.columns + x;
          if (!grid.active[index]) continue;
          minimumY = Math.min(minimumY, y);
        }
      }
      for (let y = 0; y < grid.rows; y += 1) {
        for (let x = 0; x < grid.columns; x += 1) {
          const index = y * grid.columns + x;
          if (!grid.active[index] || y > minimumY + 3) continue;
          source[index] = 0.82 + 0.18 * Math.sin(x / grid.columns * TAU * 5);
        }
      }
      waveCache = { key, ...grid, current, previous, source, totalSteps: 600, step: 0, progress: 0 };
    }

    const targetStep = Math.floor(Core.clamp(progress) * waveCache.totalSteps);
    while (waveCache.step < targetStep) {
      const next = new Float32Array(waveCache.current.length);
      const nextStep = waveCache.step + 1;
      const firstTime = (nextStep - 55) / 13;
      const secondTime = (nextStep - 355) / 16;
      const forcing = 0.21 * (
        (1 - 2 * firstTime * firstTime) * Math.exp(-firstTime * firstTime)
        + 0.82 * (1 - 2 * secondTime * secondTime) * Math.exp(-secondTime * secondTime)
      );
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
          next[index] = (2 * center - waveCache.previous[index] + 0.115 * laplacian)
            - velocity * 0.0012 + waveCache.source[index] * forcing;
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
    let maximumDisplacement = 0;
    for (let index = 0; index < state.current.length; index += 1) {
      if (!state.active[index]) continue;
      energy += state.current[index] * state.current[index];
      maximumDisplacement = Math.max(maximumDisplacement, Math.abs(state.current[index]));
    }
    ctx.save();
    ctx.globalAlpha = 0.032;
    ctx.drawImage(mask.canvas, 0, 0, w, h);
    ctx.restore();
    ctx.save();
    for (let y = 0; y < state.rows; y += 1) {
      for (let x = 0; x < state.columns; x += 1) {
        const index = y * state.columns + x;
        if (!state.active[index]) continue;
        const displacement = state.current[index];
        const east = domainNeighbor(state.current, state.active, state.columns, state.rows, x + 1, y, displacement, true);
        const south = domainNeighbor(state.current, state.active, state.columns, state.rows, x, y + 1, displacement, true);
        const gradient = Math.hypot(east - displacement, south - displacement);
        const scale = Math.max(0.018, maximumDisplacement * 0.72);
        const normalized = Core.clamp(Math.abs(displacement) / scale);
        const front = Core.clamp(gradient / scale);
        ctx.fillStyle = displacement >= 0
          ? rgba(COLORS.cyan, 0.06 + normalized * 0.67 + front * 0.18)
          : rgba(COLORS.violet, 0.06 + normalized * 0.67 + front * 0.18);
        ctx.fillRect(x * cellWidth, y * cellHeight, cellWidth + 0.55, cellHeight + 0.55);
      }
    }
    ctx.restore();
    return `HIGH-RESOLUTION 2D WAVE EQUATION · TWO RICKER PULSES\nGRID ${state.columns}×${state.rows} · t ${(progress * 60).toFixed(1)} s · |u|max ${maximumDisplacement.toExponential(2)} · NORM ${energy.toExponential(2)}`;
  }

  let reactionCache = null;

  function reactionState(mask, w, h, seed, targetProgress) {
    const key = `${seed}:${w}:${h}`;
    if (!reactionCache || reactionCache.key !== key || targetProgress < reactionCache.progress) {
      const columns = 256;
      const rows = Math.max(96, Math.round(columns * h / w));
      const grid = buildMaskGrid(mask, w, h, columns, rows);
      const u = new Float32Array(grid.active.length);
      const v = new Float32Array(grid.active.length);
      const activeIndices = [];
      for (let index = 0; index < grid.active.length; index += 1) {
        if (!grid.active[index]) continue;
        const noise = (seeded(seed, index, "fhn-background") - 0.5) * 0.012;
        u[index] = -1.2 + noise;
        v[index] = -0.625 + noise * 0.4;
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
      const sources = [[], [], [], []];
      for (let componentIndex = 0; componentIndex < components.length; componentIndex += 1) {
        const component = components[componentIndex];
        for (let pulse = 0; pulse < sources.length; pulse += 1) {
          const selected = component[Math.floor(
            seeded(seed, componentIndex * 17 + pulse, "fhn-source") * component.length
          )] || component[0];
          const cx = selected % grid.columns;
          const cy = Math.floor(selected / grid.columns);
          const radius = component.length > 180 ? 3 : 2;
          for (let y = cy - radius; y <= cy + radius; y += 1) {
            for (let x = cx - radius; x <= cx + radius; x += 1) {
              if (x < 0 || x >= grid.columns || y < 0 || y >= grid.rows) continue;
              const index = y * grid.columns + x;
              if (!grid.active[index] || Math.hypot(x - cx, y - cy) > radius) continue;
              sources[pulse].push(index);
            }
          }
        }
      }
      reactionCache = { key, ...grid, u, v, sources, step: 0, progress: 0, totalSteps: 1800 };
    }

    const targetStep = Math.floor(Core.clamp(targetProgress) * reactionCache.totalSteps);
    const cacheColumns = reactionCache.columns;
    const cacheRows = reactionCache.rows;
    const diffusionU = 0.55;
    const epsilon = 0.08;
    const parameterA = 0.7;
    const parameterB = 0.8;
    const dt = 0.12;
    const pulseCenters = [45, 520, 1000, 1450];
    while (reactionCache.step < targetStep) {
      const nextU = new Float32Array(reactionCache.u.length);
      const nextV = new Float32Array(reactionCache.v.length);
      const nextStep = reactionCache.step + 1;
      let activePulse = -1;
      for (let pulse = 0; pulse < pulseCenters.length; pulse += 1) {
        if (Math.abs(nextStep - pulseCenters[pulse]) <= 13) activePulse = pulse;
      }
      const stimulated = activePulse >= 0 ? new Set(reactionCache.sources[activePulse]) : null;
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
          const externalCurrent = stimulated?.has(index) ? 2.25 : 0;
          const du = diffusionU * laplacianU + u - (u * u * u) / 3 - v + externalCurrent;
          const dv = epsilon * (u + parameterA - parameterB * v);
          nextU[index] = Core.clamp(u + dt * du, -2.1, 2.1);
          nextV[index] = Core.clamp(v + dt * dv, -1.5, 1.5);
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
    const cellWidth = w / state.columns;
    const cellHeight = h / state.rows;
    ctx.save();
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
          ? mixColor(COLORS.violet, COLORS.orange, Core.smoothstep(0.48, 0.9, excitation), 0.4 + excitation * 0.56)
          : mixColor(COLORS.cyanDim, COLORS.violet, recovery, 0.16 + recovery * 0.34);
        ctx.fillStyle = color;
        ctx.fillRect(gx * cellWidth, gy * cellHeight, cellWidth + 0.55, cellHeight + 0.55);
      }
    }
    ctx.restore();
    return `FITZHUGH–NAGUMO EXCITABLE MEDIUM · 4 STIMULUS PULSES\na 0.70 · b 0.80 · ε 0.08 · t ${(progress * 60).toFixed(1)} s · ⟨EXCITATION⟩ ${(excitationSum / Math.max(1, activeCells)).toFixed(3)} · ⟨RECOVERY⟩ ${(recoverySum / Math.max(1, activeCells)).toFixed(3)}`;
  }

  let orbitalCache = null;

  function numeralGravityState(mask, w, h, seed) {
    const key = `${seed}:${w}:${h}`;
    if (orbitalCache && orbitalCache.key === key) return orbitalCache;
    const sourcePoints = mask.points(Math.max(10, Math.round(Math.min(w, h) / 82)));
    const stride = Math.max(1, Math.ceil(sourcePoints.length / 240));
    const masses = sourcePoints.filter((_, index) => index % stride === 0).slice(0, 240);
    const muTotal = 4.2e6;
    const muPerPoint = muTotal / Math.max(1, masses.length);
    const softening = Math.max(18, Math.min(w, h) * 0.022);
    const dt = 0.045;
    const steps = 900;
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

    const fieldColumns = 64;
    const fieldRows = Math.max(28, Math.round(fieldColumns * h / w));
    const fieldAx = new Float32Array(fieldColumns * fieldRows);
    const fieldAy = new Float32Array(fieldColumns * fieldRows);
    const fieldPotential = new Float32Array(fieldColumns * fieldRows);
    let maximumAcceleration = 0;
    let maximumPotential = 0;
    for (let gy = 0; gy < fieldRows; gy += 1) {
      for (let gx = 0; gx < fieldColumns; gx += 1) {
        const index = gy * fieldColumns + gx;
        const x = (gx + 0.5) / fieldColumns * w;
        const y = (gy + 0.5) / fieldRows * h;
        const a = acceleration(x, y);
        let potential = 0;
        for (const mass of masses) {
          potential -= muPerPoint / Math.sqrt(
            Math.pow(mass.x - x, 2) + Math.pow(mass.y - y, 2) + softening * softening
          );
        }
        fieldAx[index] = a.x;
        fieldAy[index] = a.y;
        fieldPotential[index] = potential;
        maximumAcceleration = Math.max(maximumAcceleration, Math.hypot(a.x, a.y));
        maximumPotential = Math.max(maximumPotential, Math.abs(potential));
      }
    }

    for (let index = 0; index < 18; index += 1) {
      const angle = seeded(seed, index, "gravity-angle") * TAU;
      const radius = Math.max(mask.bounds.width * 0.58, Math.min(w, h) * (0.46 + (index % 6) * 0.018));
      const verticalScale = 0.66 + (index % 3) * 0.035;
      let x = mask.bounds.cx + Math.cos(angle) * radius;
      let y = mask.bounds.cy + Math.sin(angle) * radius * verticalScale;
      const speed = Math.sqrt(muTotal / radius) * (0.93 + seeded(seed, index, "gravity-speed") * 0.1);
      const tangentX = -Math.sin(angle);
      const tangentY = Math.cos(angle) * verticalScale;
      const tangentMagnitude = Math.hypot(tangentX, tangentY);
      let vx = tangentX / tangentMagnitude * speed;
      let vy = tangentY / tangentMagnitude * speed;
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
    orbitalCache = {
      key,
      masses,
      bodies,
      steps,
      dt,
      muTotal,
      fieldColumns,
      fieldRows,
      fieldAx,
      fieldAy,
      fieldPotential,
      maximumAcceleration,
      maximumPotential
    };
    return orbitalCache;
  }

  function drawOrbital(env) {
    const { ctx, w, h, progress, seed, mask } = env;
    drawCalibrationGrid(env, 0.025, 86);
    const state = numeralGravityState(mask, w, h, seed);
    const targetStep = Math.min(state.steps, Math.floor(progress * state.steps));
    let energySum = 0;
    ctx.save();
    const fieldCellWidth = w / state.fieldColumns;
    const fieldCellHeight = h / state.fieldRows;
    for (let gy = 0; gy < state.fieldRows; gy += 1) {
      for (let gx = 0; gx < state.fieldColumns; gx += 1) {
        const index = gy * state.fieldColumns + gx;
        const potentialLevel = Core.clamp(Math.abs(state.fieldPotential[index]) / state.maximumPotential);
        ctx.fillStyle = rgba(COLORS.blue, 0.012 + potentialLevel * 0.095);
        ctx.fillRect(gx * fieldCellWidth, gy * fieldCellHeight, fieldCellWidth + 0.5, fieldCellHeight + 0.5);
      }
    }
    ctx.strokeStyle = rgba(COLORS.cyanDim, 0.23);
    ctx.lineWidth = 0.7;
    for (let gy = 2; gy < state.fieldRows; gy += 4) {
      for (let gx = 2; gx < state.fieldColumns; gx += 4) {
        const index = gy * state.fieldColumns + gx;
        const ax = state.fieldAx[index];
        const ay = state.fieldAy[index];
        const magnitude = Math.hypot(ax, ay);
        if (magnitude < 1e-8) continue;
        const length = 4 + 12 * Math.sqrt(Core.clamp(magnitude / state.maximumAcceleration));
        const x = (gx + 0.5) * fieldCellWidth;
        const y = (gy + 0.5) * fieldCellHeight;
        line(ctx, x, y, x + ax / magnitude * length, y + ay / magnitude * length);
      }
    }
    ctx.globalAlpha = 0.045;
    ctx.drawImage(mask.canvas, 0, 0, w, h);
    ctx.globalAlpha = 1;
    ctx.fillStyle = rgba(COLORS.paper, 0.34);
    for (const mass of state.masses) ctx.fillRect(mass.x - 1.25, mass.y - 1.25, 2.5, 2.5);
    for (let index = 0; index < state.bodies.length; index += 1) {
      const trajectory = state.bodies[index];
      const body = trajectory[targetStep];
      energySum += body.energy;
      ctx.strokeStyle = index % 4 === 0 ? rgba(COLORS.orange, 0.32) : rgba(COLORS.cyan, 0.25);
      ctx.lineWidth = 0.95;
      ctx.beginPath();
      const start = Math.max(0, targetStep - 145);
      for (let step = start; step <= targetStep; step += 1) {
        const point = trajectory[step];
        if (step === start) ctx.moveTo(point.x, point.y); else ctx.lineTo(point.x, point.y);
      }
      ctx.stroke();
      ctx.fillStyle = index % 4 === 0 ? COLORS.orange : COLORS.cyan;
      ctx.globalAlpha = 0.9;
      ctx.beginPath();
      ctx.arc(body.x, body.y, 2.2 + (index % 4) * 0.65, 0, TAU);
      ctx.fill();
    }
    ctx.restore();
    return `COLLISIONLESS VELOCITY–VERLET IN FIXED NUMERAL GRAVITY\n${state.bodies.length} TEST PARTICLES · t ${(targetStep * state.dt).toFixed(1)} s · ⟨SPECIFIC ENERGY⟩ ${(energySum / state.bodies.length).toExponential(2)} px²/s²`;
  }

  const LBM_EX = [0, 1, 0, -1, 0, 1, -1, -1, 1];
  const LBM_EY = [0, 0, 1, 0, -1, 1, 1, -1, -1];
  const LBM_WEIGHT = [4 / 9, 1 / 9, 1 / 9, 1 / 9, 1 / 9, 1 / 36, 1 / 36, 1 / 36, 1 / 36];
  const LBM_OPPOSITE = [0, 3, 4, 1, 2, 7, 8, 5, 6];
  let aeroCache = null;

  function lbmEquilibrium(direction, density, velocityX, velocityY) {
    const eu = LBM_EX[direction] * velocityX + LBM_EY[direction] * velocityY;
    const velocity2 = velocityX * velocityX + velocityY * velocityY;
    return LBM_WEIGHT[direction] * density * (1 + 3 * eu + 4.5 * eu * eu - 1.5 * velocity2);
  }

  function aerodynamicsState(mask, w, h, seed, progress) {
    const columns = 128;
    const rows = Math.max(54, Math.round(columns * h / w));
    const key = `${seed}:${w}:${h}:${columns}:${rows}`;
    if (!aeroCache || aeroCache.key !== key || progress < aeroCache.progress) {
      const cellCount = columns * rows;
      const solid = new Uint8Array(cellCount);
      const populations = new Float32Array(cellCount * 9);
      for (let y = 0; y < rows; y += 1) {
        for (let x = 0; x < columns; x += 1) {
          const cell = y * columns + x;
          solid[cell] = mask.contains((x + 0.5) / columns * w, (y + 0.5) / rows * h) ? 1 : 0;
          for (let direction = 0; direction < 9; direction += 1) {
            populations[cell * 9 + direction] = lbmEquilibrium(direction, 1, 0, 0.018);
          }
        }
      }
      aeroCache = {
        key,
        columns,
        rows,
        solid,
        populations,
        velocityX: new Float32Array(cellCount),
        velocityY: new Float32Array(cellCount),
        density: new Float32Array(cellCount),
        step: 0,
        progress: 0,
        inletVelocity: 0
      };
    }

    const targetStep = Math.floor(Core.clamp(progress) * 900);
    const relaxationTime = 0.518;
    while (aeroCache.step < targetStep) {
      const postCollision = new Float32Array(aeroCache.populations.length);
      const next = new Float32Array(aeroCache.populations.length);
      const ramp = Core.smoothstep(0, 170, aeroCache.step);
      const inletVelocity = 0.018 + ramp * 0.052;
      aeroCache.inletVelocity = inletVelocity;

      for (let y = 0; y < aeroCache.rows; y += 1) {
        for (let x = 0; x < aeroCache.columns; x += 1) {
          const cell = y * aeroCache.columns + x;
          if (aeroCache.solid[cell]) continue;
          let density = 0;
          let momentumX = 0;
          let momentumY = 0;
          for (let direction = 0; direction < 9; direction += 1) {
            const population = aeroCache.populations[cell * 9 + direction];
            density += population;
            momentumX += population * LBM_EX[direction];
            momentumY += population * LBM_EY[direction];
          }
          density = Math.max(0.25, density);
          let velocityX = momentumX / density;
          let velocityY = momentumY / density;
          if (y === 0) {
            velocityX = 0.0045 * Math.sin(x / aeroCache.columns * TAU * 3 + aeroCache.step * 0.035)
              + 0.002 * Math.sin(x / aeroCache.columns * TAU * 7 - aeroCache.step * 0.019);
            velocityY = inletVelocity;
            density = 1;
          }
          aeroCache.density[cell] = density;
          aeroCache.velocityX[cell] = velocityX;
          aeroCache.velocityY[cell] = velocityY;
          for (let direction = 0; direction < 9; direction += 1) {
            const index = cell * 9 + direction;
            const equilibrium = lbmEquilibrium(direction, density, velocityX, velocityY);
            postCollision[index] = aeroCache.populations[index]
              - (aeroCache.populations[index] - equilibrium) / relaxationTime;
          }
        }
      }

      for (let y = 0; y < aeroCache.rows; y += 1) {
        for (let x = 0; x < aeroCache.columns; x += 1) {
          const cell = y * aeroCache.columns + x;
          if (aeroCache.solid[cell]) continue;
          for (let direction = 0; direction < 9; direction += 1) {
            let nextX = x + LBM_EX[direction];
            const nextY = y + LBM_EY[direction];
            if (nextX < 0) nextX = aeroCache.columns - 1;
            if (nextX >= aeroCache.columns) nextX = 0;
            if (nextY < 0 || nextY >= aeroCache.rows) continue;
            const neighbor = nextY * aeroCache.columns + nextX;
            if (aeroCache.solid[neighbor]) {
              next[cell * 9 + LBM_OPPOSITE[direction]] += postCollision[cell * 9 + direction];
            } else {
              next[neighbor * 9 + direction] += postCollision[cell * 9 + direction];
            }
          }
        }
      }

      for (let x = 0; x < aeroCache.columns; x += 1) {
        const inletCell = x;
        const inletX = 0.0045 * Math.sin(x / aeroCache.columns * TAU * 3 + aeroCache.step * 0.035)
          + 0.002 * Math.sin(x / aeroCache.columns * TAU * 7 - aeroCache.step * 0.019);
        for (let direction = 0; direction < 9; direction += 1) {
          next[inletCell * 9 + direction] = lbmEquilibrium(direction, 1, inletX, inletVelocity);
        }
        const outletCell = (aeroCache.rows - 1) * aeroCache.columns + x;
        const sourceCell = (aeroCache.rows - 2) * aeroCache.columns + x;
        for (let direction = 0; direction < 9; direction += 1) {
          next[outletCell * 9 + direction] = next[sourceCell * 9 + direction];
        }
      }
      aeroCache.populations = next;
      aeroCache.step += 1;
    }
    aeroCache.progress = progress;
    return aeroCache;
  }

  function drawAerodynamics(env) {
    const { ctx, w, h, progress, mask, seed } = env;
    const state = aerodynamicsState(mask, w, h, seed, progress);
    const cellWidth = w / state.columns;
    const cellHeight = h / state.rows;
    const kinematicViscosity = (0.518 - 0.5) / 3;
    const characteristicCells = Math.max(8, mask.bounds.width / w * state.columns * 0.18);
    const reynolds = state.inletVelocity * characteristicCells / kinematicViscosity;
    let maximumVorticity = 0;
    drawCalibrationGrid(env, 0.018, 72);

    ctx.save();
    for (let y = 1; y < state.rows - 1; y += 1) {
      for (let x = 0; x < state.columns; x += 1) {
        const cell = y * state.columns + x;
        if (state.solid[cell]) continue;
        const west = y * state.columns + (x + state.columns - 1) % state.columns;
        const east = y * state.columns + (x + 1) % state.columns;
        const north = (y - 1) * state.columns + x;
        const south = (y + 1) * state.columns + x;
        const vorticity = 0.5 * ((state.velocityY[east] - state.velocityY[west])
          - (state.velocityX[south] - state.velocityX[north]));
        maximumVorticity = Math.max(maximumVorticity, Math.abs(vorticity));
        const speed = Math.hypot(state.velocityX[cell], state.velocityY[cell]);
        const intensity = Core.clamp(Math.abs(vorticity) / 0.035);
        ctx.fillStyle = vorticity >= 0
          ? rgba(COLORS.orange, intensity * 0.54 + speed * 0.65)
          : rgba(COLORS.cyan, intensity * 0.5 + speed * 0.65);
        ctx.fillRect(x * cellWidth, y * cellHeight, cellWidth + 0.4, cellHeight + 0.4);
      }
    }
    ctx.globalAlpha = 0.13;
    ctx.drawImage(mask.canvas, 0, 0, w, h);
    ctx.globalAlpha = 1;

    ctx.lineWidth = 0.85;
    for (let tracer = 0; tracer < 31; tracer += 1) {
      let x = (tracer + 0.5) / 31 * w;
      let y = 2;
      const path = [];
      for (let step = 0; step < 220 && y < h - 2; step += 1) {
        const gx = Math.max(0, Math.min(state.columns - 1, Math.floor(x / w * state.columns)));
        const gy = Math.max(0, Math.min(state.rows - 1, Math.floor(y / h * state.rows)));
        const cell = gy * state.columns + gx;
        if (state.solid[cell]) break;
        path.push({ x, y });
        const vx = state.velocityX[cell];
        const vy = state.velocityY[cell];
        const speed = Math.max(0.002, Math.hypot(vx, vy));
        x += vx / speed * 5.2;
        y += vy / speed * 5.2;
        if (x < 0) x += w;
        if (x >= w) x -= w;
      }
      if (path.length < 2) continue;
      ctx.strokeStyle = tracer % 6 === 0 ? rgba(COLORS.orange, 0.42) : rgba(COLORS.paper, 0.16);
      ctx.beginPath();
      for (let index = 0; index < path.length; index += 1) {
        if (index === 0) ctx.moveTo(path[index].x, path[index].y);
        else ctx.lineTo(path[index].x, path[index].y);
      }
      ctx.stroke();
      const marker = path[Math.floor((progress * 2.7 + tracer * 0.119) % 1 * path.length)];
      ctx.fillStyle = tracer % 6 === 0 ? rgba(COLORS.orange, 0.82) : rgba(COLORS.cyan, 0.55);
      ctx.fillRect(marker.x - 1.2, marker.y - 3, 2.4, 6);
    }
    ctx.restore();
    return `D2Q9 LATTICE–BOLTZMANN · TOP → BOTTOM · NO-SLIP NUMERALS\nRe ${reynolds.toFixed(0)} · UIN ${(state.inletVelocity * 28).toFixed(2)} m/s · |ω|max ${maximumVorticity.toFixed(3)}`;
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

  let structuralSolverCache = null;
  let fractureSolverCache = null;

  function createMechanicalSolver(mask, bounds, seed, w, h, kind) {
    const step = Math.max(12, Math.round(Math.min(w, h) / 56));
    const mesh = lattice(mask, step);
    const pointIndex = new Map();
    const loadedComponents = mesh.components.filter((component) => component.height >= bounds.height * 0.34);
    const loaded = new Set(loadedComponents.map((component) => component.index));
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
      x[index] = px;
      y[index] = point.y;
      targetX[index] = px;
      targetY[index] = point.y;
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

    const bonds = mesh.bonds.map(([a, b], index) => {
      const ia = pointIndex.get(a);
      const ib = pointIndex.get(b);
      const dx = restX[ib] - restX[ia];
      const dy = restY[ib] - restY[ia];
      const rest = Math.max(1e-6, Math.hypot(dx, dy));
      const component = a.component;
      const midpointX = (a.x + b.x) * 0.5;
      const midpointY = (a.y + b.y) * 0.5;
      let damage = 0;
      let onset = 1;
      let failure = 2;
      if (kind === "fracture" && loaded.has(component.index)) {
        const plane = component.top + component.height
          * (0.48 + (seeded(seed, component.index, "cohesive-plane") - 0.5) * 0.08);
        const weakZone = Math.exp(-Math.abs(midpointY - plane) / Math.max(1, component.height * 0.075));
        const heterogeneity = 0.86 + seeded(seed, index, "cohesive-threshold") * 0.28;
        onset = lerp(0.043, 0.016, weakZone) * heterogeneity;
        failure = onset + lerp(0.024, 0.012, weakZone) * heterogeneity;
        const notchLeft = seeded(seed, component.index, "notch-side") < 0.5;
        const nearSide = notchLeft
          ? midpointX <= component.left + component.width * 0.13
          : midpointX >= component.right - component.width * 0.13;
        const crossesPlane = (a.y - plane) * (b.y - plane) <= 0;
        if (nearSide && crossesPlane) damage = 1;
      }
      return { ia, ib, rest, component: component.index, damage, onset, failure, strain: 0 };
    });

    return {
      kind,
      mesh,
      loaded,
      loadedComponents,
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
      step: 0,
      progress: 0,
      reactionN: 0,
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

  function relaxMechanicalState(state, iterations, updateDamage) {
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
      if (updateDamage && iteration % 8 === 7) {
        for (const bond of state.bonds) {
          if (!state.loaded.has(bond.component) || bond.damage >= 0.999 || bond.strain <= bond.onset) continue;
          bond.damage = Math.max(bond.damage, Core.cohesiveDamage(bond.strain, bond.onset, bond.failure));
        }
      }
    }
  }

  function mechanicalState(mask, bounds, seed, w, h, progress, kind) {
    const key = `${kind}:${seed}:${w}:${h}`;
    let state = kind === "fracture" ? fractureSolverCache : structuralSolverCache;
    if (!state || state.key !== key || progress < state.progress) {
      state = createMechanicalSolver(mask, bounds, seed, w, h, kind);
      if (kind === "fracture") fractureSolverCache = state;
      else structuralSolverCache = state;
    }
    const totalSteps = kind === "fracture" ? 72 : 64;
    const targetStep = Math.floor(Core.clamp(progress) * totalSteps);
    const maximumEndStrain = kind === "fracture" ? 0.055 : 0.042;
    while (state.step < targetStep) {
      state.step += 1;
      const load = Core.smoothstep(0, 1, state.step / totalSteps);
      state.endStrain = load * maximumEndStrain;
      applyMechanicalConstraints(state, state.endStrain);
      relaxMechanicalState(state, kind === "fracture" ? 88 : 72, kind === "fracture");
    }

    const elasticModulusPa = kind === "fracture" ? 3e9 : 69e9;
    const barAreaM2 = kind === "fracture" ? 1.2e-5 : 2.8e-5;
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
    state.progress = progress;
    return state;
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
    const bounds = mask.bounds;
    const state = mechanicalState(mask, bounds, seed, w, h, progress, "structural");
    drawCalibrationGrid(env, 0.026, 66);
    ctx.save();
    ctx.globalAlpha = 0.06;
    ctx.drawImage(mask.canvas, 0, 0, w, h);
    ctx.restore();

    ctx.save();
    ctx.lineWidth = Math.max(0.7, Math.min(w, h) / 1050);
    for (let index = 0; index < state.bonds.length; index += 1) {
      const bond = state.bonds[index];
      const normalized = Core.clamp(Math.abs(bond.strain) / Math.max(0.006, state.maximumStrain * 0.72));
      const color = bond.strain < 0 ? COLORS.cyan : COLORS.orange;
      ctx.strokeStyle = mixColor(COLORS.cyanDim, color, normalized, 0.13 + normalized * 0.42);
      line(ctx, state.x[bond.ia], state.y[bond.ia], state.x[bond.ib], state.y[bond.ib]);
      if (index % 17 === 0) {
        ctx.strokeStyle = rgba(COLORS.paper, 0.045);
        line(ctx, state.restX[bond.ia], state.restY[bond.ia], state.restX[bond.ib], state.restY[bond.ib]);
      }
      if (normalized > 0.68 && index % 5 === 0) {
        highlightCtx.save();
        highlightCtx.strokeStyle = rgba(color, 0.2 + normalized * 0.36);
        highlightCtx.lineWidth = 0.8 + normalized * 0.8;
        line(highlightCtx, state.x[bond.ia], state.y[bond.ia], state.x[bond.ib], state.y[bond.ib]);
        highlightCtx.restore();
      }
    }
    for (let index = 0; index < state.x.length; index += 3) {
      ctx.fillStyle = rgba(COLORS.ink, 0.46);
      ctx.fillRect(state.x[index] - 1, state.y[index] - 1, 2, 2);
    }
    ctx.restore();
    drawSupports(highlightCtx, state.mesh.components, bounds, progress);

    ctx.save();
    ctx.strokeStyle = rgba(COLORS.paper, 0.16);
    ctx.setLineDash([5, 8]);
    ctx.strokeRect(bounds.left, bounds.top, bounds.width, bounds.height);
    ctx.restore();
    return `GEOMETRICALLY NONLINEAR NUMERAL TRUSS · Δ/H ${(state.endStrain * 100).toFixed(2)} %\nREACTION ${(state.reactionN / 1000).toFixed(1)} kN · |ε|max ${(state.maximumStrain * 100).toFixed(2)} %`;
  }

  function drawFracture(env) {
    const { ctx, fg, w, h, progress, mask, seed } = env;
    const crackCtx = fg || ctx;
    const bounds = mask.bounds;
    const state = mechanicalState(mask, bounds, seed, w, h, progress, "fracture");
    drawCalibrationGrid(env, 0.024, 70);

    ctx.save();
    ctx.globalAlpha = 0.045;
    ctx.drawImage(mask.canvas, 0, 0, w, h);
    ctx.restore();

    ctx.save();
    ctx.lineWidth = Math.max(0.7, Math.min(w, h) / 1080);
    let damageSum = 0;
    let loadedBonds = 0;
    for (let index = 0; index < state.bonds.length; index += 1) {
      const bond = state.bonds[index];
      if (!state.loaded.has(bond.component)) {
        ctx.strokeStyle = rgba(COLORS.cyanDim, 0.075);
        ctx.lineWidth = 0.65;
        line(ctx, state.x[bond.ia], state.y[bond.ia], state.x[bond.ib], state.y[bond.ib]);
        continue;
      }
      loadedBonds += 1;
      damageSum += bond.damage;
      if (bond.damage >= 0.985) {
        const midpointX = (state.x[bond.ia] + state.x[bond.ib]) * 0.5;
        const midpointY = (state.y[bond.ia] + state.y[bond.ib]) * 0.5;
        crackCtx.fillStyle = rgba(COLORS.orange, 0.48);
        crackCtx.beginPath();
        crackCtx.arc(midpointX, midpointY, 1.45, 0, TAU);
        crackCtx.fill();
        continue;
      }
      const strainLevel = Core.clamp(Math.max(0, bond.strain) / Math.max(0.01, bond.failure));
      const intensity = Math.max(bond.damage, strainLevel * 0.62);
      ctx.strokeStyle = mixColor(COLORS.cyanDim, COLORS.orange, intensity, 0.13 + intensity * 0.46);
      ctx.lineWidth = 0.7 + bond.damage * 0.8;
      line(ctx, state.x[bond.ia], state.y[bond.ia], state.x[bond.ib], state.y[bond.ib]);
    }
    ctx.restore();

    crackCtx.save();
    crackCtx.strokeStyle = rgba(COLORS.orange, 0.52);
    crackCtx.lineWidth = 1.15;
    for (const constraint of state.constraints) {
      const topY = constraint.top.reduce((sum, index) => sum + state.y[index], 0) / Math.max(1, constraint.top.length) - 9;
      const bottomY = constraint.bottom.reduce((sum, index) => sum + state.y[index], 0) / Math.max(1, constraint.bottom.length) + 9;
      line(crackCtx, constraint.component.left - 3, topY, constraint.component.right + 3, topY);
      line(crackCtx, constraint.component.left - 3, bottomY, constraint.component.right + 3, bottomY);
      const extension = 23 + progress * 34;
      arrow(crackCtx, constraint.component.cx, topY - 3, constraint.component.cx, topY - extension, 7);
      arrow(crackCtx, constraint.component.cx, bottomY + 3, constraint.component.cx, bottomY + extension, 7);
    }
    crackCtx.restore();

    const meanDamage = loadedBonds ? damageSum / loadedBonds : 0;
    return `EQUILIBRATED COHESIVE NUMERAL LATTICES · Δ/H ${(state.endStrain * 100).toFixed(2)} %\nREACTION ${(state.reactionN / 1000).toFixed(1)} kN · DAMAGE ${(meanDamage * 100).toFixed(1)} % · FAILED ${(state.failedFraction * 100).toFixed(1)} %`;
  }

  let granularSolverCache = null;
  const simulationTelemetry = Object.create(null);

  function circleInsideMask(mask, x, y, radius) {
    if (!mask.contains(x, y)) return false;
    for (let sample = 0; sample < 8; sample += 1) {
      const angle = sample / 8 * TAU;
      if (!mask.contains(x + Math.cos(angle) * radius, y + Math.sin(angle) * radius)) return false;
    }
    return true;
  }

  function createGranularSolver(mask, bounds, seed, w, h) {
    const grainRadius = Core.clamp(Math.min(w, h) / 410, 1.85, 2.45);
    const packingStep = grainRadius * 2.62;
    const structure = lattice(mask, packingStep);
    const components = structure.components.filter((component) => component.height >= bounds.height * 0.34);
    const activeComponents = new Set(components.map((component) => component.index));
    const candidates = structure.points.filter((point) => (
      activeComponents.has(point.component.index)
      && circleInsideMask(mask, point.x, point.y, grainRadius * 1.05)
    ));
    const maximumParticles = Math.round(Core.clamp(Math.min(w, h) / 900, 0.8, 1.25) * 880);
    const selected = candidates.length > maximumParticles
      ? Array.from({ length: maximumParticles }, (_, index) => candidates[Math.floor(index * candidates.length / maximumParticles)])
      : candidates;
    const outlets = new Map();
    for (const component of components) {
      const bottomBand = component.points.filter((point) => point.y >= component.bottom - packingStep * 1.6);
      const outletPoint = bottomBand.reduce((best, point) => (
        Math.abs(point.x - component.cx) < Math.abs(best.x - component.cx) ? point : best
      ), bottomBand[0] || component.points[0]);
      outlets.set(component.index, {
        x: outletPoint.x,
        bottomY: component.bottom + packingStep * 0.35,
        halfWidth: grainRadius * 3.55,
        component
      });
    }

    const particles = selected.map((point, index) => {
      const radius = grainRadius * (0.88 + seeded(seed, index, "dem-radius") * 0.18);
      const jitterX = (seeded(seed, index, "dem-jitter-x") - 0.5) * packingStep * 0.12;
      const jitterY = (seeded(seed, index, "dem-jitter-y") - 0.5) * packingStep * 0.12;
      return {
        x: point.x + jitterX,
        y: point.y + jitterY,
        oldX: point.x + jitterX,
        oldY: point.y + jitterY,
        vx: 0,
        vy: 0,
        radius,
        inverseMass: 1 / (radius * radius),
        component: point.component.index,
        escaped: false,
        deposited: false,
        accent: seeded(seed, index, "dem-accent") > 0.965
      };
    });

    return {
      key: `${seed}:${w}:${h}`,
      mask,
      bounds,
      components,
      outlets,
      particles,
      step: 0,
      progress: 0,
      escapedCount: 0,
      depositedCount: 0,
      maximumSpeed: 0,
      dt: 1 / 30,
      gravity: 10.8,
      groundY: Math.min(h - 88, bounds.bottom + Math.min(h * 0.17, bounds.height * 0.52))
    };
  }

  function outletIsOpen(outlet, x, y, radius) {
    return Math.abs(x - outlet.x) <= outlet.halfWidth - radius * 0.15
      && y >= outlet.bottomY - radius * 2.1;
  }

  function resolveGranularWall(state, particle) {
    const outlet = state.outlets.get(particle.component);
    if (!outlet || particle.escaped) return;
    if (outletIsOpen(outlet, particle.x, particle.y, particle.radius)) {
      if (particle.y > outlet.bottomY + particle.radius * 1.15) particle.escaped = true;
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
        const throughOutlet = outletIsOpen(outlet, sampleX, sampleY, particle.radius * 0.2);
        if (!throughOutlet && !state.mask.contains(sampleX, sampleY)) {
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
    if (!state.mask.contains(particle.x, particle.y) && !outletIsOpen(outlet, particle.x, particle.y, particle.radius)) {
      particle.x = particle.oldX;
      particle.y = particle.oldY;
      particle.vx *= -0.12;
      particle.vy *= -0.12;
    }
  }

  function resolveGranularGround(state, particle) {
    if (!particle.escaped) return;
    if (particle.y + particle.radius <= state.groundY) return;
    particle.y = state.groundY - particle.radius;
    if (particle.vy > 0) particle.vy *= -0.12;
    particle.vx *= 0.72;
    if (Math.abs(particle.vy) < 0.28) {
      particle.vy = 0;
      particle.deposited = true;
    }
  }

  function granularHash(particles, cellSize) {
    const hash = new Map();
    for (let index = 0; index < particles.length; index += 1) {
      const particle = particles[index];
      const key = `${Math.floor(particle.x / cellSize)}:${Math.floor(particle.y / cellSize)}`;
      let cell = hash.get(key);
      if (!cell) {
        cell = [];
        hash.set(key, cell);
      }
      cell.push(index);
    }
    return hash;
  }

  function resolveGranularContacts(state) {
    const cellSize = 6.2;
    const hash = granularHash(state.particles, cellSize);
    for (let index = 0; index < state.particles.length; index += 1) {
      const particle = state.particles[index];
      const cellX = Math.floor(particle.x / cellSize);
      const cellY = Math.floor(particle.y / cellSize);
      for (let offsetY = -1; offsetY <= 1; offsetY += 1) {
        for (let offsetX = -1; offsetX <= 1; offsetX += 1) {
          const neighbors = hash.get(`${cellX + offsetX}:${cellY + offsetY}`);
          if (!neighbors) continue;
          for (const neighborIndex of neighbors) {
            if (neighborIndex <= index) continue;
            const neighbor = state.particles[neighborIndex];
            const dx = neighbor.x - particle.x;
            const dy = neighbor.y - particle.y;
            const minimumDistance = particle.radius + neighbor.radius;
            const distanceSquared = dx * dx + dy * dy;
            if (distanceSquared >= minimumDistance * minimumDistance) continue;
            const distance = Math.max(1e-6, Math.sqrt(distanceSquared));
            const nx = dx / distance;
            const ny = dy / distance;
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
    for (const particle of state.particles) {
      particle.oldX = particle.x;
      particle.oldY = particle.y;
      particle.vy += state.gravity * state.dt;
      particle.vx *= 0.9992;
      particle.vy *= 0.9992;
      particle.x += particle.vx * state.dt;
      particle.y += particle.vy * state.dt;
    }
    for (let iteration = 0; iteration < 2; iteration += 1) {
      for (const particle of state.particles) {
        resolveGranularWall(state, particle);
        resolveGranularGround(state, particle);
      }
      resolveGranularContacts(state);
    }
    state.escapedCount = 0;
    state.depositedCount = 0;
    for (const particle of state.particles) {
      resolveGranularWall(state, particle);
      resolveGranularGround(state, particle);
      if (particle.escaped) state.escapedCount += 1;
      if (particle.deposited) state.depositedCount += 1;
      state.maximumSpeed = Math.max(state.maximumSpeed, Math.hypot(particle.vx, particle.vy));
    }
    state.step += 1;
  }

  function granularState(mask, bounds, seed, w, h, progress) {
    const key = `${seed}:${w}:${h}`;
    if (!granularSolverCache || granularSolverCache.key !== key || progress < granularSolverCache.progress) {
      granularSolverCache = createGranularSolver(mask, bounds, seed, w, h);
    }
    const targetStep = Math.floor(Core.clamp(progress) * 60 / granularSolverCache.dt);
    while (granularSolverCache.step < targetStep) stepGranularSolver(granularSolverCache);
    granularSolverCache.progress = progress;
    return granularSolverCache;
  }

  function drawGranular(env) {
    const { ctx, w, h, progress, seed, mask } = env;
    const bounds = mask.bounds;
    const state = granularState(mask, bounds, seed, w, h, progress);
    drawCalibrationGrid(env, 0.022, 76);

    ctx.save();
    ctx.globalAlpha = 0.035;
    ctx.drawImage(mask.canvas, 0, 0, w, h);
    ctx.restore();

    ctx.save();
    ctx.strokeStyle = rgba(COLORS.sandDark, 0.32);
    ctx.lineWidth = 0.9;
    for (const outlet of state.outlets.values()) {
      line(ctx, outlet.x - outlet.halfWidth - 9, outlet.bottomY, outlet.x - outlet.halfWidth, outlet.bottomY);
      line(ctx, outlet.x + outlet.halfWidth, outlet.bottomY, outlet.x + outlet.halfWidth + 9, outlet.bottomY);
      line(ctx, outlet.x - outlet.component.width * 0.22, state.groundY + 2, outlet.x + outlet.component.width * 0.22, state.groundY + 2);
    }
    for (let index = 0; index < state.particles.length; index += 1) {
      const particle = state.particles[index];
      const speed = Math.hypot(particle.vx, particle.vy);
      const speedLevel = Core.clamp(speed / Math.max(4, state.maximumSpeed * 0.72));
      ctx.fillStyle = particle.accent
        ? rgba(COLORS.orange, 0.55 + speedLevel * 0.32)
        : rgba(COLORS.sand, 0.42 + speedLevel * 0.38);
      ctx.beginPath();
      ctx.arc(particle.x, particle.y, particle.radius, 0, TAU);
      ctx.fill();
    }
    ctx.restore();

    const discharge = state.particles.length ? state.escapedCount / state.particles.length : 0;
    simulationTelemetry.granular = { dischargedPercent: discharge * 100 };
    return `2D HARD-DISK DEM · GRAVITY + IMPULSE CONTACT + COULOMB FRICTION\n${state.particles.length} REPRESENTATIVE GRAINS · e 0.18 · μ 0.44 · DISCHARGED ${(discharge * 100).toFixed(1)} %`;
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

  function getTelemetry(mode) {
    return simulationTelemetry[mode] || null;
  }

  return { META, DRAWERS, COLORS, draw, getTelemetry };
});
