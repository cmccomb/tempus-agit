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
    aerodynamics: { name: "AERODYNAMICS", quantity: "VORTICITY" },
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
    const { ctx, w, h, progress, mask, seed } = env;
    drawCalibrationGrid(env, 0.03, 74);

    const centerX = w * (0.2 + 0.6 * progress);
    const centerY = h * 0.5;
    const maxDistance = Math.hypot(w, h) * 0.62;
    const rings = 17;
    ctx.save();
    ctx.lineWidth = 1;
    for (let index = 0; index < rings; index += 1) {
      const radius = (index / rings) * maxDistance + progress * 34;
      const temperature = 1 - index / rings;
      ctx.strokeStyle = mixColor(COLORS.blue, COLORS.orange, temperature, 0.1 + temperature * 0.12);
      ctx.beginPath();
      ctx.ellipse(centerX, centerY, radius * 1.45, radius * 0.72, 0, 0, TAU);
      ctx.stroke();
    }

    const points = mask.points(11);
    for (let index = 0; index < points.length; index += 1) {
      const point = points[index];
      const distance = Math.hypot(point.x - centerX, point.y - centerY);
      const local = Core.clamp(progress * 1.35 + (1 - distance / maxDistance) * 0.52 + seeded(seed, index, "thermal") * 0.08);
      const radius = 1.2 + local * 1.8;
      ctx.fillStyle = mixColor(COLORS.blue, COLORS.orange, local, 0.34 + local * 0.48);
      ctx.beginPath();
      ctx.arc(point.x, point.y, radius, 0, TAU);
      ctx.fill();
    }
    ctx.restore();
    return `T / Tₘₐₓ  ${progress.toFixed(3)}\nDIFFUSIVITY  0.84`;
  }

  function drawWave(env) {
    const { ctx, w, h, progress, nowMs, mask } = env;
    drawCalibrationGrid(env, 0.028, 70);
    const sources = [
      [w * 0.35, h * 0.5],
      [w * 0.65, h * 0.5]
    ];
    const time = nowMs / 1000;
    ctx.save();
    ctx.lineWidth = 1.1;
    for (let sourceIndex = 0; sourceIndex < sources.length; sourceIndex += 1) {
      const [sx, sy] = sources[sourceIndex];
      for (let ring = 0; ring < 16; ring += 1) {
        const radius = ((ring * 52 + time * (54 + progress * 42)) % (w * 0.72));
        const alpha = (1 - radius / (w * 0.72)) * 0.22;
        ctx.strokeStyle = sourceIndex === 0 ? rgba(COLORS.cyan, alpha) : rgba(COLORS.violet, alpha);
        ctx.beginPath();
        ctx.arc(sx, sy, radius, 0, TAU);
        ctx.stroke();
      }
    }

    const points = mask.points(15);
    for (let index = 0; index < points.length; index += 1) {
      const point = points[index];
      const r1 = Math.hypot(point.x - sources[0][0], point.y - sources[0][1]);
      const r2 = Math.hypot(point.x - sources[1][0], point.y - sources[1][1]);
      const displacement = Math.sin(r1 * 0.036 - time * 4.2) + Math.sin(r2 * 0.036 - time * 3.8);
      ctx.fillStyle = displacement > 0
        ? rgba(COLORS.cyan, 0.2 + Math.abs(displacement) * 0.18)
        : rgba(COLORS.violet, 0.2 + Math.abs(displacement) * 0.18);
      ctx.fillRect(point.x - 1.2, point.y - 1.2, 2.4, 2.4);
    }
    ctx.restore();
    return `AMPLITUDE  ${(0.2 + progress * 0.8).toFixed(2)}\nINTERFERENCE  COHERENT`;
  }

  function drawReaction(env) {
    const { ctx, w, h, progress, nowMs, mask, seed } = env;
    drawCalibrationGrid(env, 0.025, 80);
    const points = mask.points(8);
    const time = nowMs / 1000;
    ctx.save();
    const fieldStep = Math.max(10, Math.round(Math.min(w, h) / 72));
    for (let y = h * 0.16; y < h * 0.84; y += fieldStep) {
      for (let x = w * 0.08; x < w * 0.92; x += fieldStep) {
        const field = Math.sin(x * 0.034 + Math.sin(y * 0.019) * 2.8 + time * 0.13)
          + Math.cos(y * 0.041 - time * 0.09)
          + Math.sin((x + y) * 0.012) * 0.7;
        const activation = Core.clamp((field - (1.25 - progress * 0.95)) / 1.8);
        if (activation <= 0.02) continue;
        ctx.fillStyle = mixColor(COLORS.cyanDim, COLORS.violet, activation, 0.045 + activation * 0.13);
        ctx.beginPath();
        ctx.arc(x, y, 0.8 + activation * 2.4, 0, TAU);
        ctx.fill();
      }
    }
    for (let index = 0; index < points.length; index += 1) {
      const point = points[index];
      const field = Math.sin(point.x * 0.038 + Math.sin(point.y * 0.021) * 2.4 + time * 0.16)
        + Math.cos(point.y * 0.047 - time * 0.11)
        + (seeded(seed, index, "reaction") - 0.5) * 1.2;
      const threshold = 1.55 - progress * 2.25;
      if (field < threshold) continue;
      const concentration = Core.clamp((field - threshold) / 2.2);
      ctx.fillStyle = mixColor(COLORS.cyanDim, COLORS.orange, concentration, 0.18 + concentration * 0.6);
      ctx.beginPath();
      ctx.arc(point.x, point.y, 1.2 + concentration * 2.5, 0, TAU);
      ctx.fill();
    }
    ctx.restore();
    return `ACTIVATOR  ${progress.toFixed(3)}\nPATTERN  TURING`;
  }

  function drawOrbital(env) {
    const { ctx, w, h, progress, nowMs, seed } = env;
    drawCalibrationGrid(env, 0.025, 86);
    const cx = w * 0.5;
    const cy = h * 0.5;
    const time = nowMs / 1000;
    ctx.save();
    for (let index = 0; index < 9; index += 1) {
      const radius = Math.min(w, h) * (0.16 + index * 0.035);
      const eccentricity = 0.38 + seeded(seed, index, "ecc") * 0.36;
      const tilt = (seeded(seed, index, "tilt") - 0.5) * 0.66;
      ctx.strokeStyle = rgba(COLORS.paper, 0.06 + (index % 3) * 0.025);
      ctx.lineWidth = 0.8;
      ctx.beginPath();
      ctx.ellipse(cx, cy, radius * (1 + progress * 0.12), radius * eccentricity, tilt, 0, TAU);
      ctx.stroke();

      const angle = time * (0.16 + index * 0.025) + index * 1.7;
      const x0 = Math.cos(angle) * radius * (1 + progress * 0.12);
      const y0 = Math.sin(angle) * radius * eccentricity;
      const x = cx + x0 * Math.cos(tilt) - y0 * Math.sin(tilt);
      const y = cy + x0 * Math.sin(tilt) + y0 * Math.cos(tilt);
      ctx.fillStyle = index % 3 === 0 ? COLORS.orange : COLORS.cyan;
      ctx.globalAlpha = 0.62;
      ctx.beginPath();
      ctx.arc(x, y, 2.2 + (index % 3), 0, TAU);
      ctx.fill();

      ctx.strokeStyle = index % 3 === 0 ? rgba(COLORS.orange, 0.12) : rgba(COLORS.cyan, 0.12);
      ctx.beginPath();
      for (let trail = 1; trail < 15; trail += 1) {
        const a = angle - trail * 0.025;
        const tx0 = Math.cos(a) * radius * (1 + progress * 0.12);
        const ty0 = Math.sin(a) * radius * eccentricity;
        const tx = cx + tx0 * Math.cos(tilt) - ty0 * Math.sin(tilt);
        const ty = cy + tx0 * Math.sin(tilt) + ty0 * Math.cos(tilt);
        if (trail === 1) ctx.moveTo(tx, ty); else ctx.lineTo(tx, ty);
      }
      ctx.stroke();
    }
    ctx.restore();
    return `ENERGY  ${(-1 + progress * 0.18).toFixed(3)}\nBODIES  09`;
  }

  function drawAerodynamics(env) {
    const { ctx, w, h, progress, nowMs, mask, seed } = env;
    const time = nowMs / 1000;
    const bounds = mask.bounds;
    const speed = 0.35 + progress * 1.65;
    drawCalibrationGrid(env, 0.022, 72);
    ctx.save();
    ctx.lineWidth = 0.85;
    for (let row = 0; row < 31; row += 1) {
      const baseY = h * 0.12 + row * (h * 0.76 / 30);
      const phase = seeded(seed, row, "stream") * TAU;
      ctx.strokeStyle = rgba(COLORS.cyan, 0.08 + (row % 4) * 0.015);
      ctx.beginPath();
      for (let x = -40; x < w + 50; x += 12) {
        const approach = Core.clamp(1 - Math.abs(x - bounds.cx) / (bounds.width * 0.82));
        const side = baseY < bounds.cy ? -1 : 1;
        const avoid = approach * side * Math.max(0, bounds.height * 0.42 - Math.abs(baseY - bounds.cy)) * 0.24;
        const wake = x > bounds.right
          ? Math.sin((x - bounds.right) * 0.035 - time * speed * 4.5 + phase) * Math.exp(-(x - bounds.right) / (w * 0.6)) * (6 + progress * 18)
          : 0;
        const y = baseY + avoid + wake;
        if (x === -40) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }

    for (let index = 0; index < 74; index += 1) {
      const lane = seeded(seed, index, "lane");
      const x = ((seeded(seed, index, "x") * w + time * speed * (80 + index % 5) * 0.9) % (w + 180)) - 90;
      let y = h * (0.13 + lane * 0.74);
      if (x > bounds.right) {
        y += Math.sin((x - bounds.right) * 0.042 - time * 5 + index) * (4 + progress * 22) * Math.exp(-(x - bounds.right) / (w * 0.65));
      }
      ctx.fillStyle = index % 9 === 0 ? rgba(COLORS.orange, 0.68) : rgba(COLORS.paper, 0.36);
      ctx.fillRect(x, y, 4 + progress * 6, 1.25);
    }

    for (let vortex = 0; vortex < 7; vortex += 1) {
      const x = bounds.right + 38 + vortex * Math.min(108, w * 0.055);
      const y = bounds.cy + Math.sin(vortex * 2.1 + time * 2.6) * bounds.height * 0.17;
      const radius = 12 + progress * (7 + vortex * 1.6);
      ctx.strokeStyle = vortex % 2 ? rgba(COLORS.orange, 0.14) : rgba(COLORS.cyan, 0.14);
      ctx.beginPath();
      ctx.arc(x, y, radius, 0.2, TAU * 0.86);
      ctx.stroke();
    }
    ctx.restore();
    return `U∞  ${(speed * 18).toFixed(1)} m/s\nRE  ${(2.4e4 + progress * 7.6e4).toExponential(2)}`;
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
    const meshCtx = fg || ctx;
    const response = Core.structuralLoad(progress);
    const bounds = mask.bounds;
    const mesh = lattice(mask, Math.max(13, Math.round(Math.min(w, h) / 52)));
    drawCalibrationGrid(env, 0.026, 66);
    ctx.save();
    ctx.globalAlpha = 0.075;
    ctx.drawImage(mask.canvas, 0, 0, w, h);
    ctx.restore();

    function deformed(point) {
      const yn = Core.clamp((point.y - bounds.top) / Math.max(1, bounds.height));
      const xn = (point.x - bounds.cx) / Math.max(1, bounds.width * 0.5);
      const compression = response.compression * Math.min(72, h * 0.075) * (1 - yn);
      const bulge = xn * response.lateral * Math.sin(Math.PI * yn) * Math.min(42, w * 0.026);
      const ripple = Math.sin(point.y * 0.04 + point.x * 0.017) * response.load * 1.3;
      return { x: point.x + bulge + ripple, y: point.y + compression };
    }

    meshCtx.save();
    meshCtx.lineWidth = Math.max(0.75, Math.min(w, h) / 980);
    for (const [a, b] of mesh.bonds) {
      const da = deformed(a);
      const db = deformed(b);
      const yn = Core.clamp(((a.y + b.y) * 0.5 - bounds.top) / bounds.height);
      const strain = response.load * (0.4 + (1 - yn) * 0.6) * (0.72 + Math.abs(a.x - b.x) / (Math.abs(a.y - b.y) + 14));
      meshCtx.strokeStyle = mixColor(COLORS.cyan, COLORS.orange, Core.clamp(strain * 0.9), 0.42 + response.load * 0.42);
      line(meshCtx, da.x, da.y, db.x, db.y);
    }
    for (let index = 0; index < mesh.points.length; index += 3) {
      const point = deformed(mesh.points[index]);
      meshCtx.fillStyle = rgba(COLORS.ink, 0.58);
      meshCtx.fillRect(point.x - 1.15, point.y - 1.15, 2.3, 2.3);
    }
    meshCtx.restore();
    drawSupports(meshCtx, bounds, response.load);

    meshCtx.save();
    meshCtx.strokeStyle = rgba(COLORS.paper, 0.2);
    meshCtx.setLineDash([5, 8]);
    meshCtx.strokeRect(bounds.left, bounds.top, bounds.width, bounds.height);
    meshCtx.restore();
    return `LOAD  ${(response.load * 100).toFixed(1)} %\nSHORTENING  ${(response.compression * 7.2).toFixed(2)} %`;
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
    const damage = Core.fractureDamage(progress);
    const mesh = lattice(mask, Math.max(12, Math.round(Math.min(w, h) / 56)));
    drawCalibrationGrid(env, 0.024, 70);

    ctx.save();
    ctx.globalAlpha = 0.05;
    ctx.drawImage(mask.canvas, 0, 0, w, h);
    ctx.restore();

    function fragmentOffset(point, weakness) {
      const failure = Core.clamp((damage - (0.54 + weakness * 0.38)) / 0.26);
      if (failure <= 0) return { x: point.x, y: point.y };
      const side = point.x < bounds.cx ? -1 : 1;
      return {
        x: point.x + side * failure * (6 + (point.y - bounds.top) / bounds.height * 16),
        y: point.y + failure * failure * Math.min(120, h * 0.12)
      };
    }

    crackCtx.save();
    crackCtx.lineWidth = Math.max(0.8, Math.min(w, h) / 980);
    let broken = 0;
    for (let index = 0; index < mesh.bonds.length; index += 1) {
      const [a, b] = mesh.bonds[index];
      const weakness = bondWeakness(a, b, bounds, seed, index);
      const threshold = 0.5 + weakness * 0.52;
      const failed = damage >= threshold;
      if (failed) {
        broken += 1;
        crackCtx.strokeStyle = rgba(COLORS.ink, 0.92);
        crackCtx.lineWidth = 2.4 + (1 - weakness) * 2.1;
        line(crackCtx, a.x, a.y, b.x, b.y);
        if (damage - threshold < 0.055) {
          const mx = (a.x + b.x) * 0.5;
          const my = (a.y + b.y) * 0.5;
          crackCtx.strokeStyle = rgba(COLORS.orange, 0.94 * (1 - (damage - threshold) / 0.055));
          crackCtx.lineWidth = 2.4;
          line(crackCtx, mx - 5, my - 4, mx + 5, my + 4);
        }
        continue;
      }
      const da = fragmentOffset(a, weakness);
      const db = fragmentOffset(b, weakness);
      const proximity = Core.clamp((damage - threshold + 0.18) / 0.18);
      crackCtx.strokeStyle = mixColor(COLORS.cyanDim, COLORS.orange, proximity, 0.26 + (1 - weakness) * 0.4);
      crackCtx.lineWidth = 0.8 + proximity * 0.8;
      line(crackCtx, da.x, da.y, db.x, db.y);
    }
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
    return `DAMAGE  ${(damage * 100).toFixed(1)} %\nFAILED BONDS  ${(ratio * 100).toFixed(1)} %`;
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
      const release = (index + 0.5) / count;
      const transit = Core.clamp((progress - release) / 0.065);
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
        const sway = Math.sin(index * 2.13) * neckWidth * 0.42;
        x = cx + sway * (1 - transit);
        y = mid - 8 + transit * (bottom - mid - 40);
        alpha = 0.52 + transit * 0.34;
      } else {
        const bottomIndex = Math.max(0, index - meter.top - meter.stream);
        const settled = Core.smoothstep(0, 0.2, progress - release - 0.065);
        const pileFraction = Core.clamp((release + 0.02) / Math.max(progress, 0.03));
        const layer = Math.sqrt(pileFraction);
        const pileHeight = (bottom - mid) * 0.63 * Math.sqrt(progress);
        y = bottom - 8 - pileHeight * (1 - layer * 0.86) * settled;
        const localHalf = halfWidth * (0.12 + layer * 0.78) * settled;
        x = cx + (r1 * 2 - 1) * localHalf;
        x += Math.sin(bottomIndex * 1.37) * radius * 0.45;
      }
      ctx.fillStyle = index % 13 === 0 ? rgba(COLORS.orange, alpha) : rgba(COLORS.sand, alpha);
      ctx.beginPath();
      ctx.arc(x, y, radius, 0, TAU);
      ctx.fill();
    }

    if (progress > 0.01 && progress < 0.995) {
      const gradient = ctx.createLinearGradient(cx, mid - 4, cx, bottom - 38);
      gradient.addColorStop(0, rgba(COLORS.sand, 0.5));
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
    return `TRANSFER  ${(progress * 100).toFixed(1)} %\nGRAINS  ${count}`;
  }

  function drawElectrostatics(env) {
    const { ctx, w, h, progress, nowMs, mask, seed } = env;
    const bounds = mask.bounds;
    const time = nowMs / 1000;
    const charge = Core.smoothstep(0.04, 0.94, progress);
    drawCalibrationGrid(env, 0.025, 72);
    const left = { x: bounds.left + bounds.width * 0.23, y: bounds.cy };
    const right = { x: bounds.right - bounds.width * 0.23, y: bounds.cy };
    ctx.save();
    for (let index = 0; index < 29; index += 1) {
      const angle = -Math.PI * 0.72 + index / 28 * Math.PI * 1.44;
      const spread = Math.sin(index / 28 * Math.PI) * h * 0.31 * charge;
      const sx = left.x;
      const sy = left.y + Math.sin(angle) * bounds.height * 0.28;
      const ex = right.x;
      const ey = right.y - Math.sin(angle) * bounds.height * 0.28;
      ctx.strokeStyle = index % 4 === 0 ? rgba(COLORS.orange, 0.14 + charge * 0.16) : rgba(COLORS.cyan, 0.08 + charge * 0.12);
      ctx.lineWidth = 0.8;
      ctx.beginPath();
      ctx.moveTo(sx, sy);
      ctx.bezierCurveTo(w * 0.42, sy - spread, w * 0.58, ey + spread, ex, ey);
      ctx.stroke();
    }

    const points = mask.points(19);
    for (let index = 0; index < points.length; index += 1) {
      const point = points[index];
      const polarity = point.x < bounds.cx ? 1 : -1;
      const flicker = 0.72 + Math.sin(time * 2.3 + seeded(seed, index, "charge") * TAU) * 0.18;
      ctx.fillStyle = polarity > 0 ? rgba(COLORS.orange, charge * flicker) : rgba(COLORS.cyan, charge * flicker);
      ctx.beginPath();
      ctx.arc(point.x, point.y, 1.2 + charge * 1.4, 0, TAU);
      ctx.fill();
    }
    ctx.restore();
    return `CHARGE  ${(charge * 100).toFixed(1)} %\nPOTENTIAL  ${(charge * 12).toFixed(2)} kV`;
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
