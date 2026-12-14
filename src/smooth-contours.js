(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.ChronoSmoothContours = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  function pose(outlines, deformed) {
    return outlines.map(({ points }) => points.map(p => ({
      x: p.x + (deformed ? p.dx || 0 : 0),
      y: p.y + (deformed ? p.dy || 0 : 0)
    })));
  }

  function signedDistance(ctx, grid, outlines) {
    const { left, top, pitch, columns, rows } = grid;
    ctx.resetTransform();
    ctx.clearRect(0, 0, columns, rows);
    ctx.setTransform(1 / pitch, 0, 0, 1 / pitch, 0.5 - left / pitch, 0.5 - top / pitch);
    ctx.beginPath();
    for (const [first, ...points] of outlines) {
      ctx.moveTo(first.x, first.y);
      for (const { x, y } of points) ctx.lineTo(x, y);
      ctx.closePath();
    }
    ctx.fill("evenodd");
    const rgba = ctx.getImageData(0, 0, columns, rows).data;
    const inside = new Uint8Array(columns * rows);
    for (let y = 1; y < rows - 1; y++) for (let x = 1; x < columns - 1; x++) {
      const i = y * columns + x;
      inside[i] = rgba[4 * i + 3] >= 128;
    }

    // Seed the distance on either side of each wall, then propagate distances
    // in both directions. Raster coverage preserves fine smooth-wall detail.
    const distance = new Float32Array(inside.length).fill(columns + rows);
    for (let i = 0; i < inside.length; i++) {
      if (inside[i] === (inside[i - 1] || 0) && inside[i] === (inside[i + 1] || 0)
        && inside[i] === (inside[i - columns] || 0) && inside[i] === (inside[i + columns] || 0)) continue;
      const coverage = rgba[4 * i + 3] / 255;
      distance[i] = Math.max(0.002, Math.abs(coverage - 0.5));
    }
    const diagonal = Math.SQRT2;
    for (let y = 0; y < rows; y++) for (let x = 0; x < columns; x++) {
      const i = y * columns + x;
      if (x) distance[i] = Math.min(distance[i], distance[i - 1] + 1);
      if (!y) continue;
      distance[i] = Math.min(distance[i], distance[i - columns] + 1);
      if (x) distance[i] = Math.min(distance[i], distance[i - columns - 1] + diagonal);
      if (x < columns - 1) distance[i] = Math.min(distance[i], distance[i - columns + 1] + diagonal);
    }
    for (let y = rows - 1; y >= 0; y--) for (let x = columns - 1; x >= 0; x--) {
      const i = y * columns + x;
      if (x < columns - 1) distance[i] = Math.min(distance[i], distance[i + 1] + 1);
      if (y === rows - 1) continue;
      distance[i] = Math.min(distance[i], distance[i + columns] + 1);
      if (x) distance[i] = Math.min(distance[i], distance[i + columns - 1] + diagonal);
      if (x < columns - 1) distance[i] = Math.min(distance[i], distance[i + columns + 1] + diagonal);
    }
    return distance.map((value, i) => inside[i] ? -value : value);
  }

  function prepare(source, target, slot) {
    const sourceMoves = source.some(loop => loop.points.some(p => p.dx || p.dy));
    const rest = pose(source, false);
    const departure = sourceMoves ? pose(source, true) : rest;
    const arrival = pose(target, true);
    const points = departure.flat().concat(arrival.flat(), sourceMoves ? rest.flat() : []);
    const minX = Math.min(...points.map(p => p.x));
    const maxX = Math.max(...points.map(p => p.x));
    const minY = Math.min(...points.map(p => p.y));
    const maxY = Math.max(...points.map(p => p.y));
    const pitch = Math.max(0.75, (maxY - minY) / 140, (maxX - minX) / 100);
    const left = Math.max(slot.left, minX - 2 * pitch), right = Math.min(slot.right, maxX + 2 * pitch);
    const top = minY - 2 * pitch;
    const columns = Math.floor((right - left) / pitch) + 1;
    const rows = Math.ceil((maxY - top) / pitch) + 3;
    const grid = { left, top, pitch, columns, rows };
    const canvas = document.createElement("canvas");
    canvas.width = columns;
    canvas.height = rows;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    const home = signedDistance(ctx, grid, rest);
    const first = sourceMoves ? signedDistance(ctx, grid, departure) : home;
    const identical = arrival.length === rest.length && arrival.every((loop, i) =>
      loop.length === rest[i].length && loop.every((p, j) => p.x === rest[i][j].x && p.y === rest[i][j].y));
    const last = identical ? home : signedDistance(ctx, grid, arrival);
    const horizontalBounds = outlines => {
      const points = outlines.flat();
      return { left: Math.min(...points.map(p => p.x)), right: Math.max(...points.map(p => p.x)) };
    };
    return { ...grid, first, home, last,
      departureBounds: horizontalBounds(departure), homeBounds: horizontalBounds(rest),
      arrivalBounds: horizontalBounds(arrival) };
  }

  // A triangle has at most one contour segment. Adjacent triangles use the
  // exact same vertex on a shared edge. Positive padding closes every loop,
  // and avoiding zero-valued vertices keeps independent paths disjoint.
  function loops(grid, values) {
    const { left, top, pitch, columns, rows } = grid;
    const crossings = new Map();
    function edge(a, b) {
      if (a > b) [a, b] = [b, a];
      const id = a * values.length + b;
      if (crossings.has(id)) return crossings.get(id);
      const ratio = values[a] / (values[a] - values[b]);
      const t = Math.min(0.99999, Math.max(0.00001, ratio));
      const ax = a % columns, ay = Math.floor(a / columns);
      const point = {
        x: left + pitch * (ax + t * (b % columns - ax)),
        y: top + pitch * (ay + t * (Math.floor(b / columns) - ay)),
        links: []
      };
      crossings.set(id, point);
      return point;
    }
    function triangle(a, b, c) {
      const first = values[a] < 0, second = values[b] < 0, third = values[c] < 0;
      if (first === second && first === third) return;
      const from = first === second ? edge(c, a) : edge(a, b);
      const to = second === third ? edge(c, a) : edge(b, c);
      from.links.push(to);
      to.links.push(from);
    }
    for (let y = 0; y < rows - 1; y++) for (let x = 0; x < columns - 1; x++) {
      const a = y * columns + x, b = a + 1, c = a + columns, d = c + 1;
      const first = values[a] < 0;
      if (first === (values[b] < 0) && first === (values[c] < 0) && first === (values[d] < 0)) continue;
      triangle(a, b, d);
      triangle(a, d, c);
    }
    const paths = [];
    for (const first of crossings.values()) {
      if (first.visited) continue;
      const path = [];
      let previous, point = first;
      do {
        point.visited = true;
        path.push({ x: point.x, y: point.y });
        const next = point.links[0] === previous ? point.links[1] : point.links[0];
        previous = point;
        point = next;
      } while (point && !point.visited);
      if (point === first) paths.push(path);
    }
    return paths;
  }

  function serpentineProgress(field, index, progress) {
    if (!field.serpentinePhases) {
      field.serpentinePhases = Float32Array.from(field.first, (_, i) => {
        const x = i % field.columns;
        const y = Math.floor(i / field.columns);
        const u = x / Math.max(1, field.columns - 1);
        const v = y / Math.max(1, field.rows - 1);
        const winding = v + 0.16 * Math.sin(2 * Math.PI * (u + 1.35 * v));
        return 0.16 + 0.68 * Math.max(0, Math.min(1, winding));
      });
    }
    // Carry the identity change down the glyph behind a curved, traveling
    // front. Keeping the phase away from both endpoints preserves the exact
    // source and target silhouettes at progress zero and one.
    const phase = field.serpentinePhases[index];
    const t = Math.max(0, Math.min(1, (progress - phase + 0.13) / 0.26));
    return t * t * (3 - 2 * t);
  }

  function trace(ctx, field, morph, recover, serpentine = false) {
    const { first, home, last } = field;
    if (first === home) recover = 1;
    if (first === home && last === home) morph = 0;
    if (field.morph !== morph || field.recover !== recover || field.serpentine !== serpentine) {
      const values = morph === 1 ? last : morph === 0 && recover === 1 ? home :
        first.map((from, i) => {
          const localMorph = serpentine ? serpentineProgress(field, i, morph) : morph;
          return (1 - localMorph) * ((1 - recover) * from + recover * home[i]) + localMorph * last[i];
        });
      field.paths = loops(field, values);
      // Distance blending can temporarily contract an asymmetric glyph, then
      // slide it sideways after its new identity is already recognizable. Keep
      // its horizontal registration moving continuously between the endpoints.
      const points = field.paths.flat();
      if (points.length && field.departureBounds) {
        const actualLeft = Math.min(...points.map(p => p.x));
        const actualRight = Math.max(...points.map(p => p.x));
        const bound = key => (1 - morph) * ((1 - recover) * field.departureBounds[key]
          + recover * field.homeBounds[key]) + morph * field.arrivalBounds[key];
        const left = bound("left"), right = bound("right");
        if (actualRight > actualLeft) for (const point of points) {
          point.x = left + (point.x - actualLeft) * (right - left) / (actualRight - actualLeft);
        }
      }
      field.morph = morph;
      field.recover = recover;
      field.serpentine = serpentine;
    }
    ctx.beginPath();
    for (const path of field.paths) {
      ctx.moveTo(path[0].x, path[0].y);
      for (let i = 1; i < path.length; i++) ctx.lineTo(path[i].x, path[i].y);
      ctx.closePath();
    }
  }

  return { prepare, trace, loops };
});
