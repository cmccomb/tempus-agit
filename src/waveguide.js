(function (root) {
  "use strict";

  const { clamp, smoothstep } = root.ChronoCore;
  const { glassField, trace, surfaceNormal, index } = root.GlassOptics;
  const { materialGrid } = root.GlyphMaterials;
  const cache = new WeakMap();
  const criticalDegrees = (Math.asin(1 / index) * 180) / Math.PI;

  function pathLength(points, last) {
    let total = 0;
    for (let i = 1; i <= last; i++) {
      total += Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]);
    }
    return total;
  }

  function launch(field, source, tip, screen, maxHits = 12) {
    const { normal, hand } = source;
    const axial = Math.cos(tip),
      outward = Math.sin(tip);
    const dx = -normal.y * hand * axial + normal.x * outward;
    const dy = normal.x * hand * axial + normal.y * outward;
    const interfaces = [];
    const { points } = trace(field, source.x, source.y, dx, dy, screen, { maxHits, interfaces });
    const escape = interfaces.find((hit) => hit.inside && !hit.reflected);
    const last = escape?.point ?? points.length - 1;
    return {
      points,
      interfaces,
      last,
      escaped: Boolean(escape),
      reflections: interfaces.filter((hit) => hit.point <= last && hit.reflected).length
    };
  }

  function sourcesFor(mask, field, pitch, screen) {
    const grid = materialGrid(mask, pitch, 34);
    const { cells, neighbors } = grid;
    const visited = new Uint8Array(cells.length);
    const sources = [];
    for (let i = 0; i < cells.length; i++) {
      if (visited[i]) continue;
      const material = [i];
      visited[i] = 1;
      for (let k = 0; k < material.length; k++) {
        for (let d = 0; d < 4; d++) {
          const next = neighbors[material[k] * 8 + d];
          if (next >= 0 && !visited[next]) {
            visited[next] = 1;
            material.push(next);
          }
        }
      }

      const inside = material
        .map((site) => cells[site])
        .filter(({ x, y }) => field.sample(x, y) < -field.cell);
      const nearWall = inside.filter(({ x, y }) => field.sample(x, y) > -pitch * 0.043);
      const candidates = nearWall.length ? nearWall : inside;
      let best = null,
        bestScore = -1;
      const stride = Math.max(1, Math.floor(candidates.length / 26));
      for (let k = 0; k < candidates.length; k += stride) {
        const { x, y } = candidates[k];
        const normal = surfaceNormal(field, x, y);
        if (!normal) continue;
        for (const hand of [-1, 1]) {
          const source = { x, y, normal, hand };
          const guide = launch(field, source, 0.19, screen, 8);
          const leak = launch(field, source, 1.39, screen, 3);
          const score =
            Math.min(2.65, pathLength(guide.points, guide.last) / pitch) +
            0.13 * Math.min(5, guide.reflections) +
            (leak.escaped ? 0.3 : 0);
          if (score > bestScore) {
            best = source;
            bestScore = score;
          }
        }
      }
      if (!best && inside.length) {
        best = { ...inside[0], normal: { x: 1, y: 0 }, hand: 1 };
      }
      if (best) sources.push(best);
    }
    return sources;
  }

  function draw(env, colors) {
    const { ctx, mask, progress, w, h } = env;
    const geo = root.CoupledMotion.glyphGeometry(mask);
    const { pitch } = geo;
    let scene = cache.get(mask);
    if (!scene) {
      const field = glassField(mask, pitch);
      const screen = { left: 0, top: 0, right: w, bottom: h };
      scene = { field, screen, sources: sourcesFor(mask, field, pitch, screen) };
      cache.set(mask, scene);
    }
    const drive = smoothstep(0.22, 0.52, progress) - smoothstep(0.68, 0.95, progress);
    const aim = 0.16 + drive * 1.31;
    const opacity = root.CoupledMotion.apparatusOpacity(progress);
    let escaped = 0,
      guided = 0,
      openingReflections = 0;
    ctx.save();
    for (const glyph of geo.glyphs) root.CoupledMotion.plate(ctx, geo, glyph, colors, 0.38 * opacity);
    for (const source of scene.sources) {
      for (const offset of [-0.064, 0, 0.064]) {
        const ray = launch(scene.field, source, aim + offset, scene.screen);
        if (offset === 0) {
          if (ray.escaped) escaped++;
          if (ray.reflections >= 2) guided++;
          if (ray.interfaces[0]?.reflected) openingReflections++;
        }
        const { points, last } = ray;
        ctx.lineJoin = "round";
        ctx.lineCap = "round";
        ctx.strokeStyle = colors.sand;
        ctx.lineWidth = (offset === 0 ? 1.55 : 0.86) * Math.max(1, pitch / 208);
        ctx.globalAlpha = opacity * (offset === 0 ? 0.96 : 0.32);
        ctx.beginPath();
        ctx.moveTo(...points[0]);
        for (let i = 1; i <= last; i++) ctx.lineTo(...points[i]);
        ctx.stroke();

        if (!ray.escaped || points.length <= last + 1) continue;
        const [x, y] = points[last];
        const [nextX, nextY] = points[last + 1];
        const length = Math.hypot(nextX - x, nextY - y);
        if (length < 0.25) continue;
        const span = clamp((pitch * 0.58) / length);
        const endX = x + span * (nextX - x),
          endY = y + span * (nextY - y);
        const beam = ctx.createLinearGradient(x, y, endX, endY);
        beam.addColorStop(0, colors.cyan);
        beam.addColorStop(1, colors.cyan + "00");
        ctx.strokeStyle = beam;
        root.CoupledMotion.line(ctx, x, y, endX, endY);
        if (offset === 0) {
          ctx.fillStyle = colors.cyan;
          ctx.beginPath();
          ctx.arc(x, y, Math.max(1.35, pitch * 0.009), 0, 2 * Math.PI);
          ctx.fill();
        }
      }
      ctx.globalAlpha = opacity;
      ctx.fillStyle = colors.orange;
      ctx.beginPath();
      ctx.arc(source.x, source.y, Math.max(1.8, pitch * 0.013), 0, 2 * Math.PI);
      ctx.fill();
    }
    ctx.restore();
    const emitters = scene.sources.length;
    return {
      values: { emitters, openingReflections, guided, escaped, criticalDegrees },
      readout: `INTERNAL NUMERAL WAVEGUIDE · SNELL REFRACTION AND TOTAL INTERNAL REFLECTION\n${openingReflections} / ${emitters} CENTRAL RAYS REFLECT AT FIRST CONTACT · CRITICAL ANGLE ${criticalDegrees.toFixed(1)}°`
    };
  }

  root.NumeralWaveguide = { draw };
})(globalThis);
