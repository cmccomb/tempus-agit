(function (root) {
  "use strict";

  // SI units. Drive the left end of five Kelvin–Voigt links; the right end is fixed.
  const dt = 1 / 120;
  const stiffness = 8;
  const viscosity = 0.8;
  const rollingDrag = 0.2;
  function actuator(t) {
    if (t <= 0 || t >= 44) return { x: 0, v: 0 };
    const fadeTime = Math.min(t, 44 - t, 4);
    const a = (Math.PI * fadeTime) / 4;
    const envelope = (1 - Math.cos(a)) / 2;
    const slope = fadeTime === 4 ? 0 : ((Math.sin(a) * Math.PI) / 8) * Math.sign(22 - t);
    const phase = 2 * Math.PI * (0.12 * t + 0.5 * 0.01 * t * t);
    const omega = 2 * Math.PI * (0.12 + 0.01 * t);
    return {
      x: 0.12 * envelope * Math.sin(phase),
      v: 0.12 * (slope * Math.sin(phase) + envelope * omega * Math.cos(phase))
    };
  }

  function newChain(masses) {
    return { masses, x: masses.map(() => 0), v: masses.map(() => 0), step: 0 };
  }

  function linkTension(leftX, leftV, rightX, rightV) {
    return stiffness * (rightX - leftX) + viscosity * (rightV - leftV);
  }

  function advanceChain(state, time) {
    const target = Math.round(time / dt);
    if (target < state.step) Object.assign(state, newChain(state.masses));
    const { x, v, masses } = state;
    const forces = new Float64Array(x.length);
    while (state.step < target) {
      const drive = actuator(state.step * dt);
      let leftX = drive.x,
        leftV = drive.v;
      for (let i = 0; i <= x.length; i++) {
        const rightX = x[i] ?? 0;
        const rightV = v[i] ?? 0;
        const tension = linkTension(leftX, leftV, rightX, rightV);
        if (i > 0) forces[i - 1] += tension;
        if (i < x.length) forces[i] = -tension - rollingDrag * rightV;
        leftX = rightX;
        leftV = rightV;
      }
      for (let i = 0; i < x.length; i++) {
        v[i] += (dt * forces[i]) / masses[i];
        x[i] += dt * v[i];
      }
      state.step++;
    }
    return state;
  }

  // Measure the same rasterized glyphs used by the other clock experiments.
  const geometryCache = new WeakMap();
  function glyphGeometry(mask) {
    if (geometryCache.has(mask)) return geometryCache.get(mask);
    const { slots, pitch, font, baseline, bounds } = mask;
    const glyphs = slots.filter(slot => slot.index !== null).map(({ char, left: start, right: end }) => {
      const cx = (start + end) / 2;
      const left = Math.floor(start);
      const right = Math.ceil(end);
      const sample = Math.max(1, Math.floor(pitch / 65));
      let count = 0,
        sumX = 0,
        sumY = 0,
        sumRadius2 = 0;
      let bottom = bounds.top,
        footX = cx,
        footCount = 0,
        minX = right,
        maxX = left;
      for (
        let y = Math.max(0, bounds.top - 4);
        y <= Math.min(mask.canvas.height - 1, bounds.bottom + 4);
        y += sample
      ) {
        for (let x = Math.max(0, left); x < Math.min(mask.canvas.width, right); x += sample) {
          if (!mask.contains(x, y)) continue;
          const dx = x - cx,
            dy = y - baseline;
          count++;
          sumX += dx;
          sumY += dy;
          sumRadius2 += dx * dx + dy * dy;
          minX = Math.min(minX, x);
          maxX = Math.max(maxX, x);
          if (y > bottom) {
            bottom = y;
            footX = 0;
            footCount = 0;
          }
          if (y === bottom) {
            footX += x;
            footCount++;
          }
        }
      }
      const n = Math.max(1, count);
      const dx = sumX / n,
        dy = sumY / n;
      return {
        char,
        cx,
        x: cx + dx,
        y: baseline + dy,
        bottom,
        minX,
        maxX,
        footX: footCount ? footX / footCount : cx,
        mass: Math.max(0.06, (count * sample * sample) / (pitch * pitch)),
        radius2: Math.max(1, sumRadius2 / n - dx * dx - dy * dy)
      };
    });
    const geometry = { glyphs, pitch, font, baseline, bounds };
    geometryCache.set(mask, geometry);
    return geometry;
  }

  function apparatusOpacity() {
    // The shared transition owns visibility while the solver remains fixed at
    // its initial or final state. Keep each apparatus fully rendered here.
    return 1;
  }

  function plate(ctx, geometry, glyph, colors, fillOpacity = 1, outline = true) {
    ctx.font = geometry.font;
    ctx.textAlign = "center";
    ctx.textBaseline = "alphabetic";
    const alpha = ctx.globalAlpha;
    ctx.fillStyle = colors.cyanDim;
    ctx.globalAlpha = alpha * fillOpacity;
    ctx.fillText(glyph.char, glyph.cx, geometry.baseline);
    ctx.globalAlpha = alpha;
    if (outline) {
      ctx.strokeStyle = colors.outline;
      ctx.lineWidth = Math.max(0.9, geometry.pitch * 0.009);
      ctx.strokeText(glyph.char, glyph.cx, geometry.baseline);
    }
  }

  function line(ctx, x1, y1, x2, y2) {
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
  }

  function spring(ctx, x1, x2, y, size) {
    const length = x2 - x1;
    ctx.beginPath();
    ctx.moveTo(x1, y);
    ctx.lineTo(x1 + length * 0.16, y);
    for (let i = 1; i < 11; i++) {
      ctx.lineTo(x1 + length * (0.16 + (0.68 * i) / 11), y + size * (i % 2 ? -1 : 1));
    }
    ctx.lineTo(x2 - length * 0.16, y);
    ctx.lineTo(x2, y);
    ctx.stroke();
  }

  function dashpot(ctx, x1, x2, y, size, restLength) {
    // Cylinder follows the left mount and piston follows the right mount.
    const back = x1 + restLength * 0.3;
    const end = x1 + restLength * 0.75;
    line(ctx, x1, y, back, y);
    ctx.beginPath();
    ctx.moveTo(end, y - size);
    ctx.lineTo(back, y - size);
    ctx.lineTo(back, y + size);
    ctx.lineTo(end, y + size);
    ctx.stroke();
    const piston = x2 - restLength * 0.48;
    line(ctx, piston, y - size * 0.68, piston, y + size * 0.68);
    line(ctx, piston, y, x2, y);
  }

  function drawChainLink(ctx, left, right, restLength, springY, damperY, pitch, terminal, colors) {
    // The terminal spans use longer rigid rods, not a different spring
    // coefficient. The active coil and piston still follow both endpoints.
    const activeLength = terminal ? Math.min(restLength, pitch * 0.75) : restLength;
    const rod = (restLength - activeLength) * 0.5;
    const x1 = left + rod, x2 = right - rod;
    ctx.strokeStyle = colors.cyan;
    if (rod) {
      line(ctx, left, springY, x1, springY);
      line(ctx, x2, springY, right, springY);
    }
    spring(ctx, x1, x2, springY, pitch * 0.03);
    ctx.strokeStyle = colors.blue;
    if (rod) {
      line(ctx, left, damperY, x1, damperY);
      line(ctx, x2, damperY, right, damperY);
    }
    dashpot(ctx, x1, x2, damperY, pitch * 0.019, activeLength);
    return { left, right, activeLeft: x1, activeRight: x2 };
  }

  const chains = new WeakMap();
  function drawChain({ ctx, fg, mask, w, h, progress, geometry: sceneGeometry }, colors) {
    const geometry = glyphGeometry(mask);
    const { glyphs: digits, pitch, bounds } = geometry;
    if (!chains.has(mask)) chains.set(mask, newChain(digits.map((g) => g.mass)));
    const t = 60 * progress;
    const state = advanceChain(chains.get(mask), t);
    const drive = actuator(t);
    const railY = bounds.bottom + pitch * 0.38;
    const supportY = railY - pitch * 0.115;
    const scale = pitch * 0.98;
    const wall = 0;
    const stop = w;
    const cylinderEnd = pitch * 0.14;
    const mount = pitch * 0.29;
    const positions = digits.map((g, i) => g.cx + state.x[i] * scale);
    if (sceneGeometry) {
      const offsets = state.x.map((x) => x * scale);
      sceneGeometry.plateDisplacement = (slot) => ({ dx: offsets[slot], dy: 0 });
    }
    const anchors = [mount + scale * drive.x, ...positions, stop];
    const resting = [mount, ...digits.map((g) => g.cx), stop];
    ctx.save();
    const opacity = apparatusOpacity(progress);
    ctx.globalAlpha = opacity;
    ctx.lineJoin = "round";
    ctx.lineWidth = Math.max(1, pitch * 0.011);
    ctx.strokeStyle = colors.cyanDim;
    line(ctx, wall, railY, stop, railY);
    for (const g of digits) line(ctx, g.cx, railY + 3, g.cx, railY + pitch * 0.058);
    const springY = supportY - pitch * 0.05, damperY = supportY + pitch * 0.022;
    const links = [];
    for (let i = 0; i < anchors.length - 1; i += 1) {
      links.push(drawChainLink(ctx, anchors[i], anchors[i + 1], resting[i + 1] - resting[i],
        springY, damperY, pitch, i === 0 || i === anchors.length - 2, colors));
    }
    ctx.strokeStyle = colors.orange;
    ctx.strokeRect(wall, supportY - pitch * 0.12, cylinderEnd, pitch * 0.2);
    line(ctx, cylinderEnd, supportY, anchors[0], supportY);
    line(ctx, anchors[0], supportY - pitch * 0.085, anchors[0], supportY + pitch * 0.07);
    ctx.strokeStyle = colors.blue;
    line(ctx, stop, supportY - pitch * 0.13, stop, railY);
    for (let j = 0; j < 4; j += 1) {
      line(ctx, stop, supportY + j * pitch * 0.035,
        stop - pitch * 0.045, supportY + (j + 1) * pitch * 0.035);
    }
    for (const [i, g] of digits.entries()) {
      const x = positions[i];
      ctx.strokeStyle = colors.cyanDim;
      const foot = g.footX + x - g.cx;
      ctx.beginPath();
      ctx.moveTo(foot, g.bottom);
      ctx.lineTo(foot, bounds.bottom + pitch * 0.08);
      ctx.lineTo(x, supportY - pitch * 0.085);
      ctx.lineTo(x, supportY + pitch * 0.048);
      ctx.stroke();
      ctx.fillStyle = colors.cyan;
      ctx.fillRect(x - pitch * 0.087, supportY + pitch * 0.045, pitch * 0.174, pitch * 0.035);
      for (const side of [-1, 1]) {
        ctx.beginPath();
        ctx.arc(x + side * pitch * 0.054, railY - pitch * 0.018, pitch * 0.018, 0, 2 * Math.PI);
        ctx.fill();
      }
      ctx.save();
      ctx.globalAlpha = 1;
      ctx.translate(x - g.cx, 0);
      plate(ctx, geometry, g, colors, opacity * 0.65);
      ctx.restore();
    }
    ctx.restore();
    const sampledDrive = actuator(state.step * dt);
    const applied = -linkTension(sampledDrive.x, sampledDrive.v, state.x[0], state.v[0]);
    const reaction = linkTension(state.x.at(-1), state.v.at(-1), 0, 0);
    const Forces = root.ChronoForces;
    const forceCtx = fg || ctx;
    forceCtx.save();
    forceCtx.globalAlpha = opacity;
    for (const [x, fx, color] of [[anchors[0], applied, colors.forceApplied],
      [stop, reaction, colors.forceReaction]]) {
      Forces.draw(forceCtx, {
        x, y: supportY, fx, color, ink: colors.ink, reference: 0.6,
        maxLength: Forces.lengthLimit(w, h), horizontalBounds: [wall, stop]
      });
    }
    forceCtx.restore();
    return {
      values: {
        displacement: [...state.x], velocity: [...state.v], masses: state.masses, actuator: drive.x,
        actuatorForceN: applied, stopReactionN: reaction,
        layout: {
          walls: [wall, stop], centers: positions, centeredRest: resting.slice(1, -1),
          carriageFootprints: digits.map((g, i) => {
            const dx = positions[i] - g.cx;
            return [g.minX + dx, g.maxX + dx];
          }),
          actuatorRest: mount, actuatorPiston: anchors[0], actuatorHousingEnd: cylinderEnd,
          springY, damperY, railY, links
        }
      },
      readout: `ACTUATED MASS–SPRING CHAIN · FOUR CARRIAGES · FIVE SPRING–DAMPER LINKS\n${t < 44 ? "FREQUENCY SWEEP" : "FREE DECAY"} · DRIVE ${(100 * drive.x).toFixed(1)} cm · END CARRIAGE ${(100 * state.x[3]).toFixed(1)} cm`
    };
  }

  const api = {
    actuator,
    newChain,
    advanceChain,
    drawChain,
    glyphGeometry,
    apparatusOpacity,
    plate,
    spring,
    line
  };
  root.CoupledMotion = api;
  if (typeof module === "object" && module.exports) module.exports = api;
})(globalThis);
