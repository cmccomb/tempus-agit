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
    aerodynamics: { name: "AERODYNAMICS", quantity: "VELOCITY" },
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

  function drawThermal(env) {
    const { ctx, w, h, progress, mask } = env;
    drawCalibrationGrid(env, 0.03, 74);
    const diffusivity = 1.1e-5;
    const physicalTime = 0.08 + progress * 20;
    const metersPerPixel = 0.24 / w;
    const centerX = w * 0.5;
    const centerY = h * 0.5;
    const centerTemperature = Core.heatKernelTemperature(0, physicalTime, diffusivity);
    ctx.save();
    ctx.lineWidth = 1;
    for (let index = 1; index <= 12; index += 1) {
      const temperatureRatio = index / 13;
      const radiusM = Math.sqrt(-4 * diffusivity * physicalTime * Math.log(temperatureRatio));
      const radius = radiusM / metersPerPixel;
      ctx.strokeStyle = mixColor(COLORS.blue, COLORS.orange, temperatureRatio, 0.11 + temperatureRatio * 0.16);
      ctx.beginPath();
      ctx.arc(centerX, centerY, radius, 0, TAU);
      ctx.stroke();
    }

    const points = mask.points(11);
    for (const point of points) {
      const distanceM = Math.hypot(point.x - centerX, point.y - centerY) * metersPerPixel;
      const local = Core.clamp(Core.heatKernelTemperature(distanceM, physicalTime, diffusivity) / centerTemperature);
      const radius = 1.2 + local * 1.8;
      ctx.fillStyle = mixColor(COLORS.blue, COLORS.orange, local, 0.4 + local * 0.52);
      ctx.beginPath();
      ctx.arc(point.x, point.y, radius, 0, TAU);
      ctx.fill();
    }
    ctx.restore();
    return `HEAT KERNEL  ${physicalTime.toFixed(2)} s\nα  ${(diffusivity * 1e6).toFixed(1)} mm²/s`;
  }

  function drawWave(env) {
    const { ctx, w, h, progress, mask } = env;
    drawCalibrationGrid(env, 0.028, 70);
    const metersPerPixel = 0.24 / w;
    const waveSpeed = 0.45;
    const wavelength = 0.018;
    const frequency = waveSpeed / wavelength;
    const physicalTime = progress * 4;
    const amplitude = 0.003 * Core.smoothstep(0, 0.08, progress);
    const sources = [
      [w * 0.35, h * 0.5],
      [w * 0.65, h * 0.5]
    ];
    ctx.save();
    ctx.lineWidth = 1.1;
    for (let sourceIndex = 0; sourceIndex < sources.length; sourceIndex += 1) {
      const [sx, sy] = sources[sourceIndex];
      const wavelengthPx = wavelength / metersPerPixel;
      const phaseRadius = (waveSpeed * physicalTime / metersPerPixel) % wavelengthPx;
      for (let ring = 0; ring < 16; ring += 1) {
        const radius = phaseRadius + ring * wavelengthPx;
        const alpha = Math.max(0, 1 - radius / (w * 0.72)) * 0.22;
        ctx.strokeStyle = sourceIndex === 0 ? rgba(COLORS.cyan, alpha) : rgba(COLORS.violet, alpha);
        ctx.beginPath();
        ctx.arc(sx, sy, radius, 0, TAU);
        ctx.stroke();
      }
    }

    const points = mask.points(15);
    for (let index = 0; index < points.length; index += 1) {
      const point = points[index];
      const r1 = Math.hypot(point.x - sources[0][0], point.y - sources[0][1]) * metersPerPixel;
      const r2 = Math.hypot(point.x - sources[1][0], point.y - sources[1][1]) * metersPerPixel;
      const displacement = Core.waveDisplacement(r1, physicalTime, amplitude, wavelength, waveSpeed, 2.2)
        + Core.waveDisplacement(r2, physicalTime, amplitude, wavelength, waveSpeed, 2.2);
      const normalized = Core.clamp(Math.abs(displacement) / Math.max(amplitude * 2, 1e-9));
      ctx.fillStyle = displacement > 0
        ? rgba(COLORS.cyan, 0.2 + normalized * 0.36)
        : rgba(COLORS.violet, 0.2 + normalized * 0.36);
      ctx.fillRect(point.x - 1.2, point.y - 1.2, 2.4, 2.4);
    }
    ctx.restore();
    return `c  ${waveSpeed.toFixed(2)} m/s\nf  ${frequency.toFixed(1)} Hz`;
  }

  let reactionCache = null;

  function reactionState(seed, targetProgress) {
    const columns = 96;
    const rows = 54;
    const key = String(seed);
    if (!reactionCache || reactionCache.key !== key || targetProgress < reactionCache.progress) {
      const u = new Float32Array(columns * rows);
      const v = new Float32Array(columns * rows);
      u.fill(1);
      for (let patch = 0; patch < 11; patch += 1) {
        const cx = 8 + Math.floor(seeded(seed, patch, "rd-x") * (columns - 16));
        const cy = 7 + Math.floor(seeded(seed, patch, "rd-y") * (rows - 14));
        for (let y = cy - 3; y <= cy + 3; y += 1) {
          for (let x = cx - 3; x <= cx + 3; x += 1) {
            const index = y * columns + x;
            v[index] = 0.72 + seeded(seed, index, "rd-v") * 0.12;
            u[index] = 0.42 + seeded(seed, index, "rd-u") * 0.08;
          }
        }
      }
      reactionCache = { key, columns, rows, u, v, step: 0, progress: 0 };
    }

    const targetStep = Math.floor(Core.clamp(targetProgress) * 260);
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
        const north = (y + cacheRows - 1) % cacheRows;
        const south = (y + 1) % cacheRows;
        for (let x = 0; x < cacheColumns; x += 1) {
          const west = (x + cacheColumns - 1) % cacheColumns;
          const east = (x + 1) % cacheColumns;
          const index = y * cacheColumns + x;
          const u = reactionCache.u[index];
          const v = reactionCache.v[index];
          const laplacianU = reactionCache.u[y * cacheColumns + west]
            + reactionCache.u[y * cacheColumns + east]
            + reactionCache.u[north * cacheColumns + x]
            + reactionCache.u[south * cacheColumns + x] - 4 * u;
          const laplacianV = reactionCache.v[y * cacheColumns + west]
            + reactionCache.v[y * cacheColumns + east]
            + reactionCache.v[north * cacheColumns + x]
            + reactionCache.v[south * cacheColumns + x] - 4 * v;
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
    const state = reactionState(seed, progress);
    const points = mask.points(8);
    ctx.save();
    let concentrationSum = 0;
    for (let gy = 0; gy < state.rows; gy += 1) {
      for (let gx = 0; gx < state.columns; gx += 1) {
        const concentration = state.v[gy * state.columns + gx];
        concentrationSum += concentration;
        if (concentration < 0.035) continue;
        const x = (gx + 0.5) / state.columns * w;
        const y = (gy + 0.5) / state.rows * h;
        const activation = Core.clamp(concentration / 0.5);
        ctx.fillStyle = mixColor(COLORS.cyanDim, COLORS.violet, activation, 0.06 + activation * 0.22);
        ctx.beginPath();
        ctx.arc(x, y, 1 + activation * 2.2, 0, TAU);
        ctx.fill();
      }
    }
    for (const point of points) {
      const gx = Math.min(state.columns - 1, Math.floor(point.x / w * state.columns));
      const gy = Math.min(state.rows - 1, Math.floor(point.y / h * state.rows));
      const concentration = Core.clamp(state.v[gy * state.columns + gx] / 0.5);
      if (concentration < 0.025) continue;
      ctx.fillStyle = mixColor(COLORS.cyanDim, COLORS.orange, concentration, 0.24 + concentration * 0.64);
      ctx.beginPath();
      ctx.arc(point.x, point.y, 1.2 + concentration * 2.5, 0, TAU);
      ctx.fill();
    }
    ctx.restore();
    const meanConcentration = concentrationSum / state.v.length;
    return `GRAY–SCOTT  F 0.035 · k 0.062\n⟨V⟩  ${meanConcentration.toFixed(3)}`;
  }

  function drawOrbital(env) {
    const { ctx, w, h, progress, seed } = env;
    drawCalibrationGrid(env, 0.025, 86);
    const cx = w * 0.5;
    const cy = h * 0.5;
    const gravitationalParameter = 4 * Math.PI * Math.PI;
    const physicalTimeYears = progress * 0.72;
    const pixelsPerAu = Math.min(w, h) * 0.19;
    let energySum = 0;
    ctx.save();
    for (let index = 0; index < 9; index += 1) {
      const semiMajorAxisAu = 0.58 + index * 0.115;
      const eccentricity = 0.08 + seeded(seed, index, "ecc") * 0.48;
      const tilt = (seeded(seed, index, "tilt") - 0.5) * 0.66;
      const initialMeanAnomaly = seeded(seed, index, "anomaly") * TAU;
      const meanMotion = Math.sqrt(gravitationalParameter / Math.pow(semiMajorAxisAu, 3));
      const meanAnomaly = initialMeanAnomaly + meanMotion * physicalTimeYears;
      ctx.strokeStyle = rgba(COLORS.paper, 0.11 + (index % 3) * 0.03);
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let sample = 0; sample <= 96; sample += 1) {
        const eccentricAnomaly = sample / 96 * TAU;
        const x0 = semiMajorAxisAu * (Math.cos(eccentricAnomaly) - eccentricity) * pixelsPerAu;
        const y0 = semiMajorAxisAu * Math.sqrt(1 - eccentricity * eccentricity) * Math.sin(eccentricAnomaly) * pixelsPerAu;
        const x = cx + x0 * Math.cos(tilt) - y0 * Math.sin(tilt);
        const y = cy + x0 * Math.sin(tilt) + y0 * Math.cos(tilt);
        if (sample === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      ctx.stroke();

      const state = Core.keplerState(semiMajorAxisAu, eccentricity, meanAnomaly, gravitationalParameter);
      energySum += state.specificEnergy;
      const x0 = state.x * pixelsPerAu;
      const y0 = state.y * pixelsPerAu;
      const x = cx + x0 * Math.cos(tilt) - y0 * Math.sin(tilt);
      const y = cy + x0 * Math.sin(tilt) + y0 * Math.cos(tilt);
      ctx.fillStyle = index % 3 === 0 ? COLORS.orange : COLORS.cyan;
      ctx.globalAlpha = 0.82;
      ctx.beginPath();
      ctx.arc(x, y, 2.2 + (index % 3), 0, TAU);
      ctx.fill();

      ctx.strokeStyle = index % 3 === 0 ? rgba(COLORS.orange, 0.2) : rgba(COLORS.cyan, 0.2);
      ctx.beginPath();
      for (let trail = 1; trail < 15; trail += 1) {
        const trailState = Core.keplerState(
          semiMajorAxisAu,
          eccentricity,
          meanAnomaly - trail * meanMotion * 0.004,
          gravitationalParameter
        );
        const tx0 = trailState.x * pixelsPerAu;
        const ty0 = trailState.y * pixelsPerAu;
        const tx = cx + tx0 * Math.cos(tilt) - ty0 * Math.sin(tilt);
        const ty = cy + tx0 * Math.sin(tilt) + ty0 * Math.cos(tilt);
        if (trail === 1) ctx.moveTo(tx, ty); else ctx.lineTo(tx, ty);
      }
      ctx.stroke();
    }
    ctx.restore();
    return `⟨SPECIFIC ENERGY⟩  ${(energySum / 9).toFixed(2)} AU²/yr²\nTWO-BODY KEPLER ORBITS`;
  }

  function drawAerodynamics(env) {
    const { ctx, w, h, progress, mask } = env;
    const bounds = mask.bounds;
    const freeStreamSpeed = 5 + progress * 25;
    const centerX = bounds.cx;
    const centerY = bounds.cy;
    const cylinderRadius = Math.max(34, bounds.height * 0.58);
    drawCalibrationGrid(env, 0.022, 72);
    ctx.save();
    ctx.lineWidth = 0.9;
    for (let row = 0; row < 35; row += 1) {
      let x = -40;
      let y = h * 0.08 + row * (h * 0.84 / 34);
      const path = [];
      for (let step = 0; step < 190 && x < w + 45; step += 1) {
        path.push({ x, y });
        const velocity = Core.cylinderVelocity(x - centerX, y - centerY, 1, cylinderRadius);
        const magnitude = Math.max(1e-6, Math.hypot(velocity.x, velocity.y));
        x += velocity.x / magnitude * 12;
        y += velocity.y / magnitude * 12;
        if (Math.hypot(x - centerX, y - centerY) < cylinderRadius * 1.002) break;
      }
      ctx.strokeStyle = rgba(COLORS.cyan, 0.09 + (row % 4) * 0.018);
      ctx.beginPath();
      for (let index = 0; index < path.length; index += 1) {
        if (index === 0) ctx.moveTo(path[index].x, path[index].y);
        else ctx.lineTo(path[index].x, path[index].y);
      }
      ctx.stroke();
      if (path.length > 3) {
        const markerIndex = Math.floor((progress * 1.7 + row * 0.137) % 1 * (path.length - 1));
        const marker = path[markerIndex];
        ctx.fillStyle = row % 7 === 0 ? rgba(COLORS.orange, 0.76) : rgba(COLORS.paper, 0.42);
        ctx.fillRect(marker.x - 2.5, marker.y - 0.8, 5, 1.6);
      }
    }

    ctx.strokeStyle = rgba(COLORS.paper, 0.12);
    ctx.setLineDash([5, 8]);
    ctx.beginPath();
    ctx.arc(centerX, centerY, cylinderRadius, 0, TAU);
    ctx.stroke();
    ctx.restore();
    const reynolds = freeStreamSpeed * 0.18 / 1.5e-5;
    return `U∞  ${freeStreamSpeed.toFixed(1)} m/s\nPOTENTIAL FLOW · Re ${reynolds.toExponential(2)}`;
  }

  function lattice(mask, step) {
    const points = mask.points(step);
    const byKey = new Map();
    for (const point of points) byKey.set(`${point.gx}:${point.gy}`, point);
    const bonds = [];
    const offsets = [[1, 0], [0, 1], [1, 1], [1, -1]];
    for (const point of points) {
      for (const [dx, dy] of offsets) {
        const neighbor = byKey.get(`${point.gx + dx}:${point.gy + dy}`);
        if (neighbor) bonds.push([point, neighbor]);
      }
    }
    return { points, bonds };
  }

  function drawSupports(ctx, bounds, load) {
    const y = bounds.bottom + 22;
    ctx.save();
    ctx.strokeStyle = rgba(COLORS.paper, 0.34);
    ctx.fillStyle = rgba(COLORS.paper, 0.1);
    ctx.lineWidth = 1;
    for (const x of [bounds.left + bounds.width * 0.16, bounds.right - bounds.width * 0.16]) {
      ctx.beginPath();
      ctx.moveTo(x, y - 12);
      ctx.lineTo(x - 11, y + 6);
      ctx.lineTo(x + 11, y + 6);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      line(ctx, x - 17, y + 8, x + 17, y + 8);
    }
    ctx.strokeStyle = rgba(COLORS.orange, 0.52);
    const arrowLength = 36 + load * 42;
    for (let x = bounds.left + 24; x <= bounds.right - 24; x += Math.max(54, bounds.width / 8)) {
      arrow(ctx, x, bounds.top - arrowLength, x, bounds.top - 8, 7);
    }
    ctx.restore();
  }

  function drawStructural(env) {
    const { ctx, fg, w, h, progress, mask } = env;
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
      const yn = Core.clamp((point.y - bounds.top) / Math.max(1, bounds.height));
      const xn = (point.x - bounds.cx) / Math.max(1, bounds.width * 0.5);
      const deformationScale = 700;
      const poissonRatio = 0.33;
      const contraction = response.axialStrain * deformationScale * bounds.height * (1 - yn);
      const poissonExpansion = xn * poissonRatio * response.axialStrain * deformationScale * bounds.width * 0.5;
      const buckling = response.bucklingAmplitudeM / 1.4 * bounds.height * 12 * Math.sin(Math.PI * yn);
      return { x: point.x + poissonExpansion + buckling, y: point.y + contraction };
    }

    ctx.save();
    ctx.lineWidth = Math.max(0.7, Math.min(w, h) / 1050);
    for (let index = 0; index < mesh.bonds.length; index += 1) {
      const [a, b] = mesh.bonds[index];
      const da = deformed(a);
      const db = deformed(b);
      const yn = Core.clamp(((a.y + b.y) * 0.5 - bounds.top) / bounds.height);
      const bending = Math.abs(Math.sin(Math.PI * yn)) * Math.max(0, response.loadRatio - 1);
      const strain = Core.clamp(response.loadRatio * 0.58 + bending * 0.72);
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
    drawSupports(highlightCtx, bounds, response.load);

    ctx.save();
    ctx.strokeStyle = rgba(COLORS.paper, 0.16);
    ctx.setLineDash([5, 8]);
    ctx.strokeRect(bounds.left, bounds.top, bounds.width, bounds.height);
    ctx.restore();
    return `P / Pcr  ${response.loadRatio.toFixed(2)} · P ${(response.loadN / 1000).toFixed(1)} kN\nEULER COLUMN · DEFORMATION ×700`;
  }

  function bondWeakness(a, b, bounds, seed, index) {
    const mx = (a.x + b.x) * 0.5;
    const my = (a.y + b.y) * 0.5;
    const path1 = bounds.cy + Math.sin((mx - bounds.cx) * 0.018) * bounds.height * 0.13;
    const path2 = bounds.cy - bounds.height * 0.22 + Math.sin((mx - bounds.cx) * 0.027 + 1.4) * bounds.height * 0.09;
    const distance = Math.min(Math.abs(my - path1), Math.abs(my - path2));
    const pathFactor = Core.clamp(distance / Math.max(18, bounds.height * 0.15));
    const notch = mx < bounds.left + bounds.width * 0.16 && Math.abs(my - bounds.cy) < bounds.height * 0.13 ? 0.1 : 1;
    const noise = 0.54 + seeded(seed, index, "weak") * 0.46;
    return Core.clamp((0.18 + pathFactor * 0.82) * noise * notch);
  }

  function drawFracture(env) {
    const { ctx, fg, w, h, progress, mask, seed } = env;
    const crackCtx = fg || ctx;
    const bounds = mask.bounds;
    const fracture = Core.fractureState(progress);
    const mesh = lattice(mask, Math.max(12, Math.round(Math.min(w, h) / 56)));
    drawCalibrationGrid(env, 0.024, 70);

    ctx.save();
    ctx.globalAlpha = 0.045;
    ctx.drawImage(mask.canvas, 0, 0, w, h);
    ctx.restore();

    function crackY(x, path = 0) {
      if (path === 1) {
        return bounds.cy - bounds.height * 0.2
          + Math.sin((x - bounds.cx) * 0.027 + 1.4) * bounds.height * 0.085;
      }
      return bounds.cy + Math.sin((x - bounds.cx) * 0.018) * bounds.height * 0.13;
    }

    function fragmentOffset(point) {
      const failure = fracture.crackProgress;
      if (failure <= 0) return { x: point.x, y: point.y };
      const side = point.x < bounds.cx ? -1 : 1;
      const verticalSide = point.y < crackY(point.x) ? -1 : 1;
      return {
        x: point.x + side * failure * (4 + (point.y - bounds.top) / bounds.height * 13),
        y: point.y + verticalSide * failure * 7 + failure * failure * Math.min(68, h * 0.068)
      };
    }

    ctx.save();
    ctx.lineWidth = Math.max(0.7, Math.min(w, h) / 1080);
    let broken = 0;
    let damageSum = 0;
    for (let index = 0; index < mesh.bonds.length; index += 1) {
      const [a, b] = mesh.bonds[index];
      const weakness = bondWeakness(a, b, bounds, seed, index);
      const midpointX = (a.x + b.x) * 0.5;
      const midpointY = (a.y + b.y) * 0.5;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const length = Math.max(1e-6, Math.hypot(dx, dy));
      const nx = dx / length;
      const ny = dy / length;
      const directionalStrain = fracture.strain * Math.max(0, nx * nx - 0.34 * ny * ny);
      const distanceToPathM = Math.abs(midpointY - crackY(midpointX)) / bounds.width * 0.12;
      const tipDistanceM = Math.hypot(midpointX - bounds.left, midpointY - bounds.cy) / bounds.width * 0.12;
      const stressConcentration = 1 + Math.sqrt(fracture.initialCrackM / Math.max(0.0004, 2 * Math.PI * tipDistanceM));
      const pathConcentration = 1 + 1.8 * Math.exp(-distanceToPathM / 0.0025);
      const localStrain = directionalStrain * stressConcentration * pathConcentration;
      const onset = 0.00135 * (0.82 + weakness * 0.34);
      const failure = 0.0044 * (0.86 + weakness * 0.26);
      const bondDamage = Core.cohesiveDamage(localStrain, onset, failure);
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

    function drawCrackPath(path, front, branchStart = 0) {
      if (front <= branchStart) return;
      const steps = 42;
      const startX = bounds.left + bounds.width * branchStart;
      const endX = bounds.left + bounds.width * front;
      const branchLift = path === 1 ? -bounds.height * 0.04 : 0;
      for (const [strokeStyle, lineWidth] of [
        [rgba(COLORS.ink, 0.96), 4.4],
        [rgba(COLORS.orange, 0.58), 1.05]
      ]) {
        crackCtx.beginPath();
        for (let index = 0; index <= steps; index += 1) {
          const local = index / steps;
          const x = lerp(startX, endX, local);
          const jitter = (seeded(seed, index + path * 97, "crack") - 0.5) * bounds.height * 0.025;
          const y = crackY(x, path) + branchLift * local + jitter;
          if (index === 0) crackCtx.moveTo(x, y); else crackCtx.lineTo(x, y);
        }
        crackCtx.strokeStyle = strokeStyle;
        crackCtx.lineWidth = lineWidth;
        crackCtx.stroke();
      }
    }

    crackCtx.save();
    crackCtx.lineCap = "round";
    crackCtx.lineJoin = "round";
    const primaryFront = fracture.crackProgress;
    const branchFront = 0.34 + Core.smoothstep(0.38, 0.96, fracture.crackProgress) * 0.48;
    drawCrackPath(0, primaryFront);
    drawCrackPath(1, branchFront, 0.34);
    crackCtx.restore();

    crackCtx.save();
    crackCtx.strokeStyle = rgba(COLORS.orange, 0.52);
    crackCtx.lineWidth = 1.15;
    const extension = 24 + progress * 62;
    for (let y = bounds.top + bounds.height * 0.23; y < bounds.bottom; y += bounds.height * 0.27) {
      arrow(crackCtx, bounds.left - 8, y, bounds.left - extension, y, 8);
      arrow(crackCtx, bounds.right + 8, y, bounds.right + extension, y, 8);
    }
    crackCtx.restore();

    const ratio = mesh.bonds.length ? broken / mesh.bonds.length : 0;
    const meanDamage = mesh.bonds.length ? damageSum / mesh.bonds.length : 0;
    return `K / KIC  ${fracture.drivingRatio.toFixed(2)} · DAMAGE ${(meanDamage * 100).toFixed(1)} %\nCOHESIVE BONDS FAILED  ${(ratio * 100).toFixed(1)} %`;
  }

  function hourglassPath(ctx, cx, top, bottom, halfWidth, neckWidth) {
    const mid = (top + bottom) * 0.5;
    ctx.beginPath();
    ctx.moveTo(cx - halfWidth, top);
    ctx.bezierCurveTo(cx - halfWidth * 0.82, top + 54, cx - neckWidth, mid - 28, cx - neckWidth, mid);
    ctx.bezierCurveTo(cx - neckWidth, mid + 28, cx - halfWidth * 0.82, bottom - 54, cx - halfWidth, bottom);
    ctx.moveTo(cx + halfWidth, top);
    ctx.bezierCurveTo(cx + halfWidth * 0.82, top + 54, cx + neckWidth, mid - 28, cx + neckWidth, mid);
    ctx.bezierCurveTo(cx + neckWidth, mid + 28, cx + halfWidth * 0.82, bottom - 54, cx + halfWidth, bottom);
    ctx.stroke();
  }

  function drawGranular(env) {
    const { ctx, w, h, progress, seed } = env;
    const count = Math.round(Core.clamp(Math.min(w, h) / 650, 0.7, 1.4) * 390);
    const meter = Core.granularMeter(progress, count);
    const cx = w * 0.5;
    const top = h * 0.13;
    const bottom = h * 0.87;
    const mid = (top + bottom) * 0.5;
    const halfWidth = Math.min(w * 0.31, h * 0.42);
    const neckWidth = Math.max(8, halfWidth * 0.055);
    const physicalDurationS = 6;
    const gravity = 9.81;
    const fallDistanceM = 0.11;
    const fallTimeS = Math.sqrt(2 * fallDistanceM / gravity);
    const transitDuration = fallTimeS / physicalDurationS;
    const angleOfRepose = 31 * Math.PI / 180;
    const massFlowKgS = Core.beverlooMassFlow(1550, gravity, 0.011, 0.0018);
    drawCalibrationGrid(env, 0.022, 76);

    ctx.save();
    ctx.strokeStyle = rgba(COLORS.paper, 0.28);
    ctx.lineWidth = 1.1;
    hourglassPath(ctx, cx, top, bottom, halfWidth, neckWidth);
    ctx.strokeStyle = rgba(COLORS.paper, 0.4);
    ctx.lineWidth = 2;
    line(ctx, cx - halfWidth - 20, top, cx + halfWidth + 20, top);
    line(ctx, cx - halfWidth - 20, bottom, cx + halfWidth + 20, bottom);
    ctx.restore();

    ctx.save();
    for (let index = 0; index < count; index += 1) {
      const release = ((index + 0.5) / count) * 0.92;
      const transit = Core.clamp((progress - release) / transitDuration);
      const r1 = seeded(seed, index, "grain-x");
      const r2 = seeded(seed, index, "grain-y");
      const radius = 1.35 + seeded(seed, index, "grain-r") * 1.55;
      let x;
      let y;
      let alpha = 0.8;
      if (progress < release) {
        const topDepth = Math.sqrt(r2) * (mid - top - 28);
        y = top + 12 + topDepth;
        const localHalf = halfWidth * (1 - topDepth / (mid - top)) * 0.88 + neckWidth;
        x = cx + (r1 * 2 - 1) * localHalf;
        y += Core.clamp(progress / Math.max(release, 0.02)) * 5;
      } else if (transit < 1) {
        const horizontalVelocity = (r1 - 0.5) * neckWidth * 0.9;
        x = cx + horizontalVelocity * transit;
        y = mid - 8 + transit * transit * (bottom - mid - 40);
        alpha = 0.52 + transit * 0.34;
      } else {
        const settled = Core.smoothstep(0, 0.12, progress - release - transitDuration);
        const depositedFraction = meter.bottom / count;
        const pileHeight = (bottom - mid) * 0.56 * Math.sqrt(depositedFraction);
        const pileHalfWidth = Math.min(halfWidth * 0.9, pileHeight / Math.tan(angleOfRepose));
        const xOffset = (r1 * 2 - 1) * pileHalfWidth;
        const surfaceHeight = Math.max(0, pileHeight - Math.abs(xOffset) * Math.tan(angleOfRepose));
        const packedDepth = surfaceHeight * Math.sqrt(r2);
        x = lerp(cx, cx + xOffset, settled);
        y = lerp(bottom - 8, bottom - 8 - packedDepth, settled);
      }
      ctx.fillStyle = index % 13 === 0 ? rgba(COLORS.orange, alpha) : rgba(COLORS.sand, alpha);
      ctx.beginPath();
      ctx.arc(x, y, radius, 0, TAU);
      ctx.fill();
    }

    if (progress > 0.01 && progress < 0.975) {
      const gradient = ctx.createLinearGradient(cx, mid - 4, cx, bottom - 38);
      gradient.addColorStop(0, rgba(COLORS.sand, 0.5 * (1 - Core.smoothstep(0.9, 0.975, progress))));
      gradient.addColorStop(1, rgba(COLORS.sand, 0));
      ctx.strokeStyle = gradient;
      ctx.lineWidth = Math.max(1, neckWidth * 0.28);
      line(ctx, cx, mid - 2, cx, bottom - 38);
    }
    ctx.restore();

    ctx.save();
    ctx.font = `${Math.max(9, h * 0.012)}px "SF Mono", monospace`;
    ctx.fillStyle = rgba(COLORS.paper, 0.38);
    ctx.textAlign = "center";
    ctx.letterSpacing = "0.12em";
    ctx.fillText(`${Math.round((meter.top / count) * 100)}%`, cx, top + 24);
    ctx.fillText(`${Math.round((meter.bottom / count) * 100)}%`, cx, bottom - 15);
    ctx.restore();
    return `BEVERLOO ṁ  ${(massFlowKgS * 1000).toFixed(1)} g/s\nANGLE OF REPOSE  31° · ${count} GRAINS`;
  }

  function drawElectrostatics(env) {
    const { ctx, w, h, progress, mask } = env;
    const bounds = mask.bounds;
    const charge = Core.smoothstep(0.04, 0.94, progress);
    drawCalibrationGrid(env, 0.025, 72);
    const left = { x: bounds.left + bounds.width * 0.23, y: bounds.cy };
    const right = { x: bounds.right - bounds.width * 0.23, y: bounds.cy };
    const fieldCharges = [
      { x: left.x, y: left.y, q: 1 },
      { x: right.x, y: right.y, q: -1 }
    ];
    ctx.save();
    for (let index = 0; index < 32; index += 1) {
      const angle = index / 32 * TAU;
      let x = left.x + Math.cos(angle) * 8;
      let y = left.y + Math.sin(angle) * 8;
      ctx.strokeStyle = index % 4 === 0
        ? rgba(COLORS.orange, charge * 0.38)
        : rgba(COLORS.cyan, charge * 0.27);
      ctx.lineWidth = 0.95;
      ctx.beginPath();
      ctx.moveTo(x, y);
      for (let step = 0; step < 260; step += 1) {
        const field = Core.electricField(x, y, fieldCharges);
        if (field.magnitude < 1e-12) break;
        x += field.x / field.magnitude * 7;
        y += field.y / field.magnitude * 7;
        ctx.lineTo(x, y);
        if (Math.hypot(x - right.x, y - right.y) < 10) break;
        if (x < -20 || x > w + 20 || y < -20 || y > h + 20) break;
      }
      ctx.stroke();
    }

    const points = mask.points(19);
    const metersPerPixel = 0.24 / w;
    const coulombConstant = 8.9875517923e9;
    const physicalChargeC = 1e-9 * charge;
    let maximumPotential = 0;
    for (const point of points) {
      const rPositive = Math.max(0.003, Math.hypot(point.x - left.x, point.y - left.y) * metersPerPixel);
      const rNegative = Math.max(0.003, Math.hypot(point.x - right.x, point.y - right.y) * metersPerPixel);
      const potential = coulombConstant * physicalChargeC * (1 / rPositive - 1 / rNegative);
      maximumPotential = Math.max(maximumPotential, Math.abs(potential));
      const normalized = Core.clamp(Math.abs(potential) / 180);
      ctx.fillStyle = potential >= 0
        ? rgba(COLORS.orange, charge * 0.16 + normalized * 0.72)
        : rgba(COLORS.cyan, charge * 0.16 + normalized * 0.72);
      ctx.beginPath();
      ctx.arc(point.x, point.y, 1.1 + normalized * 1.8, 0, TAU);
      ctx.fill();
    }

    for (const [position, color] of [[left, COLORS.orange], [right, COLORS.cyan]]) {
      ctx.fillStyle = rgba(color, charge * 0.94);
      ctx.beginPath();
      ctx.arc(position.x, position.y, 5.5, 0, TAU);
      ctx.fill();
    }
    ctx.restore();
    return `COULOMB DIPOLE  q ±${(physicalChargeC * 1e9).toFixed(2)} nC\n|max V|  ${maximumPotential.toFixed(1)} V`;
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
