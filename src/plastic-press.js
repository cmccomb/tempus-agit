(function (root, factory) {
  const commonJS = typeof module === "object" && module.exports;
  const api = factory(
    commonJS ? require("./core.js") : root.ChronoCore,
    commonJS ? require("./soft-structures.js") : root.SoftStructures,
    commonJS ? require("./force-arrows.js") : root.ChronoForces
  );
  if (commonJS) module.exports = api;
  else root.PlasticPress = api;
})(globalThis, function (Core, SoftStructures, Forces) {
  "use strict";

  const STEPS = 216;
  const DT = 1 / 90;
  const ITERATIONS = 18;
  const LOAD_END = 0.62;
  const HOLD_END = 0.68;
  const RELEASE_END = 0.84;
  const FRICTION = 0.32;
  const GRAVITY = 1.1; // Digit heights per second squared.
  const ELASTIC_COMPLIANCE = 0.02; // XPBD compliance divided by DT², in mesh units.
  const YIELD_STRAIN = 0.065;
  const HARDENING = 0.28;
  const STRAIN_SCALE = 0.12;
  const scenes = new WeakMap();

  function create(mask, spacing, seed) {
    const mesh = SoftStructures.sampleSurface(mask, spacing, 0.24);
    const { left, right, top, bottom, height } = mask.bounds;
    const x = Float64Array.from(mesh.nodes, point => point.x);
    const y = Float64Array.from(mesh.nodes, point => point.y);
    const inverseMass = new Float64Array(x.length);
    const vx = new Float64Array(x.length), vy = new Float64Array(x.length);
    const edgesByPair = new Map();
    const edges = mesh.edges.map(({ from: a, to: b, shared }, index) => {
      edgesByPair.set(Math.min(a, b) * x.length + Math.max(a, b), index);
      const length = Math.hypot(x[b] - x[a], y[b] - y[a]);
      return { a, b, shared, length, rest: length, multiplier: 0, plastic: 0,
        compliance: ELASTIC_COMPLIANCE };
    });
    const elements = mesh.triangles.map(([a, b, c]) => {
      const area = (x[b] - x[a]) * (y[c] - y[a]) - (y[b] - y[a]) * (x[c] - x[a]);
      const mass = area / (6 * spacing * spacing);
      inverseMass[a] += mass;
      inverseMass[b] += mass;
      inverseMass[c] += mass;
      const edge = (i, j) => edgesByPair.get(Math.min(i, j) * x.length + Math.max(i, j));
      return { a, b, c, area, edges: [edge(a, b), edge(b, c), edge(c, a)] };
    });
    for (let id = 0; id < x.length; id++) inverseMass[id] = 1 / Math.max(inverseMass[id], 0.22);

    const boundary = edges.filter(edge => !edge.shared);
    const boundaryFrom = new Map(boundary.map(edge => [edge.a, edge.b]));
    const contourLoops = [], boundaryIds = new Map();
    while (boundaryFrom.size) {
      const start = boundaryFrom.keys().next().value, loop = [];
      let id = start;
      while (boundaryFrom.has(id)) {
        const point = mesh.nodes[id];
        loop.push(point);
        boundaryIds.set(`${point.x},${point.y}`, id);
        const next = boundaryFrom.get(id);
        boundaryFrom.delete(id);
        id = next;
      }
      if (id === start && loop.length >= 3) contourLoops.push(loop);
    }

    const component = new Int32Array(x.length);
    const regions = [...mesh.regions].sort((a, b) => a.left - b.left);
    const bodies = regions.map((region, index) => {
      const { ids } = region;
      const originX = ids.reduce((sum, id) => sum + x[id], 0) / ids.length;
      const originY = ids.reduce((sum, id) => sum + y[id], 0) / ids.length;
      const random = purpose => Core.random01(Core.hashString(`${seed}:press:${index}:${purpose}`));
      const spin = (index % 2 ? 1 : -1) * (0.055 + 0.09 * random("spin"));
      const slide = (random("slide") - 0.5) * height * 0.14;
      for (const id of ids) {
        component[id] = index;
        vx[id] = slide - spin * (y[id] - originY);
        vy[id] = spin * (x[id] - originX);
      }
      return { ids, skin: [], rim: [], bands: [] };
    });
    for (const edge of boundary) {
      const body = bodies[component[edge.a]];
      body.skin.push(edge);
      body.rim.push(edge.a);
    }

    const openWidth = right - left + height * 0.28;
    const looseWidth = regions.reduce((sum, region) => sum + region.right - region.left, 0);
    const floor = bottom + height * 0.035, roof = top - height * 0.15;
    const restArea = elements.reduce((sum, element) => sum + element.area * 0.5, 0);
    // Leave free volume in the chamber for the material to shear and buckle.
    const closedWidth = Math.max(0.72 * looseWidth, restArea / ((floor - roof) * 0.72));
    const state = { ...mesh, seed, spacing, height, x, y, vx, vy, inverseMass, edges, elements,
      constraints: edges.concat(spanningConstraints(edges, x, y, spacing)),
      bodies, contourLoops, boundaryIds, restArea, openWidth, closedWidth, floor, roof,
      center: (left + right) * 0.5, previousX: x.slice(), previousY: y.slice(), frames: [] };
    state.frames.push(snapshot(state, openWidth, [], []));
    return state;
  }

  function spanningConstraints(edges, x, y, spacing) {
    // Longer constraints transmit load across several cells in each sweep.
    // Every span must follow three existing collinear edges through the material.
    const links = new Map();
    const tolerance = spacing * 1e-6;
    for (let { a, b } of edges) {
      let dx = x[b] - x[a], dy = y[b] - y[a];
      if (dx < -tolerance || (Math.abs(dx) <= tolerance && dy < 0)) {
        [a, b] = [b, a];
        dx = -dx;
        dy = -dy;
      }
      const u = Math.round(dx / spacing), v = Math.round(dy / spacing);
      if ((!u && !v) || Math.abs(dx - u * spacing) > tolerance
        || Math.abs(dy - v * spacing) > tolerance) continue;
      links.set(a * 9 + (u + 1) * 3 + v + 1, b);
    }
    const spans = [];
    for (const [key, b] of links) {
      const a = Math.floor(key / 9), direction = key % 9;
      const c = links.get(b * 9 + direction);
      if (c === undefined) continue;
      const d = links.get(c * 9 + direction);
      if (d === undefined) continue;
      const length = Math.hypot(x[d] - x[a], y[d] - y[a]);
      spans.push({ a, b: d, length, rest: length, multiplier: 0, plastic: 0,
        compliance: 0.32 });
    }
    return spans;
  }

  // Each compliant distance constraint carries an XPBD multiplier for the current step.
  function solveEdges(state) {
    const { x, y, inverseMass } = state;
    for (const edge of state.constraints) {
      const { a, b, rest, multiplier, compliance } = edge;
      const dx = x[b] - x[a], dy = y[b] - y[a], length = Math.sqrt(dx * dx + dy * dy);
      if (length < 1e-8) continue;
      const change = (rest - length - compliance * multiplier)
        / (inverseMass[a] + inverseMass[b] + compliance);
      edge.multiplier += change;
      const dxPerMass = change * dx / length, dyPerMass = change * dy / length;
      x[a] -= inverseMass[a] * dxPerMass;
      y[a] -= inverseMass[a] * dyPerMass;
      x[b] += inverseMass[b] * dxPerMass;
      y[b] += inverseMass[b] * dyPerMass;
    }
  }

  function solveAreas(state, minimumWidth = Infinity) {
    const { x, y, inverseMass, center, roof, floor } = state;
    const minimumOnly = Number.isFinite(minimumWidth);
    const left = center - minimumWidth * 0.5, right = center + minimumWidth * 0.5;
    let corrected = false;
    for (const { a, b, c, area } of state.elements) {
      let ax = y[b] - y[c], ay = x[c] - x[b];
      let bx = y[c] - y[a], by = x[a] - x[c];
      let cx = y[a] - y[b], cy = x[b] - x[a];
      const current = bx * (x[b] - x[a]) + by * (y[b] - y[a]);
      const target = minimumOnly ? 0.29 * area : area;
      if (minimumOnly) {
        if (current >= 0.16 * area) continue;
        // For the inversion barrier at a wall, give the area correction to
        // the available degrees of freedom rather than pushing into the fixture.
        if (ax < 0 ? x[a] <= left : x[a] >= right) ax = 0;
        if (bx < 0 ? x[b] <= left : x[b] >= right) bx = 0;
        if (cx < 0 ? x[c] <= left : x[c] >= right) cx = 0;
        if (ay < 0 ? y[a] <= roof : y[a] >= floor) ay = 0;
        if (by < 0 ? y[b] <= roof : y[b] >= floor) by = 0;
        if (cy < 0 ? y[c] <= roof : y[c] >= floor) cy = 0;
        corrected = true;
      }
      const norm = inverseMass[a] * (ax * ax + ay * ay) + inverseMass[b] * (bx * bx + by * by)
        + inverseMass[c] * (cx * cx + cy * cy);
      const change = (target - current) / Math.max(1e-12, norm);
      x[a] += change * inverseMass[a] * ax;
      y[a] += change * inverseMass[a] * ay;
      x[b] += change * inverseMass[b] * bx;
      y[b] += change * inverseMass[b] * by;
      x[c] += change * inverseMass[c] * cx;
      y[c] += change * inverseMass[c] * cy;
    }
    return corrected;
  }

  function indexSkin(state, body) {
    const { x, y, spacing } = state;
    const { bands, rim, skin } = body;
    if (!rim.length) return;
    let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity;
    for (const id of rim) {
      left = Math.min(x[id], left);
      right = Math.max(x[id], right);
      top = Math.min(y[id], top);
      bottom = Math.max(y[id], bottom);
    }
    Object.assign(body, { left, right, top, bottom });
    const count = Math.floor((bottom - top) / spacing) + 1;
    for (let i = 0; i < count; i++) {
      if (bands[i]) bands[i].length = 0;
      else bands[i] = [];
    }
    bands.length = count;
    for (const edge of skin) {
      const ay = y[edge.a], by = y[edge.b];
      const first = Math.floor((Math.min(ay, by) - top) / spacing);
      const last = Math.floor((Math.max(ay, by) - top) / spacing);
      for (let i = first; i <= last; i++) bands[i].push(edge);
    }
  }

  function digitContacts(state, sample, target, skin, measure) {
    const { x, y, inverseMass, previousX, previousY, spacing, nodes } = state;
    const self = sample === target;
    if (sample.left > target.right + skin || sample.right < target.left - skin
      || sample.top > target.bottom + skin || sample.bottom < target.top - skin) return 0;
    let deepest = 0;
    for (const id of sample.rim) {
      const px = x[id], py = y[id];
      if (px < target.left - skin || px > target.right + skin
        || py < target.top - skin || py > target.bottom + skin) continue;
      const band = Math.floor((py - target.top) / spacing);
      let inside = false;
      for (const { a, b } of self ? [] : (target.bands[band] ?? [])) {
        if ((y[a] > py) !== (y[b] > py)
          && px < x[a] + (py - y[a]) * (x[b] - x[a]) / (y[b] - y[a])) inside = !inside;
      }
      let nearest, along, nx, ny, depth;
      let best = inside ? Infinity : (self ? spacing * 0.55 : skin) ** 2;
      for (let i = Math.max(0, band - 1); i <= Math.min(target.bands.length - 1, band + 1); i++) {
        for (const edge of target.bands[i]) {
          const { a, b } = edge;
          const dx = x[b] - x[a], dy = y[b] - y[a], length2 = dx * dx + dy * dy;
          if (length2 < 1e-12) continue;
          const t = Core.clamp(((px - x[a]) * dx + (py - y[a]) * dy) / length2);
          const sx = px - x[a] - t * dx, sy = py - y[a] - t * dy;
          const distance = sx * sx + sy * sy;
          if (distance >= best) continue;
          const length = Math.sqrt(length2);
          let normalX = dy / length, normalY = -dx / length;
          let penetration = (inside ? 1 : -1) * Math.sqrt(distance);
          if (self) {
            if (t <= 0 || t >= 1 || a === id || b === id) continue;
            const restX = nodes[id].x - (1 - t) * nodes[a].x - t * nodes[b].x;
            const restY = nodes[id].y - (1 - t) * nodes[a].y - t * nodes[b].y;
            if (restX * restX + restY * restY < (1.35 * spacing) ** 2) continue;
            const oldDx = previousX[b] - previousX[a], oldDy = previousY[b] - previousY[a];
            const oldX = previousX[id] - previousX[a] - t * oldDx;
            const oldY = previousY[id] - previousY[a] - t * oldDy;
            // Follow the exterior side of a remote edge through a fold.
            // Neighbors in the undeformed mesh never collide with one another.
            if (oldX * oldDy - oldY * oldDx < -2 * skin * Math.hypot(oldDx, oldDy)) continue;
            penetration = -(sx * normalX + sy * normalY);
            if (penetration <= -skin) continue;
          } else if (distance > 1e-14) {
            const direction = (inside ? -1 : 1) / Math.sqrt(distance);
            normalX = sx * direction;
            normalY = sy * direction;
          }
          nearest = edge;
          along = t;
          best = distance;
          nx = normalX;
          ny = normalY;
          depth = penetration;
        }
      }
      if (!nearest) continue;
      deepest = Math.max(deepest, depth + skin);
      if (measure) continue;
      const { a, b } = nearest, u = 1 - along;
      const mass = inverseMass[id] + inverseMass[a] * u * u + inverseMass[b] * along * along;
      const normal = (skin + depth) / mass;
      const dx = px - previousX[id] - u * (x[a] - previousX[a]) - along * (x[b] - previousX[b]);
      const dy = py - previousY[id] - u * (y[a] - previousY[a]) - along * (y[b] - previousY[b]);
      const tangent = Core.clamp((dx * ny - dy * nx) / mass, -FRICTION * normal, FRICTION * normal);
      const cx = normal * nx - tangent * ny, cy = normal * ny + tangent * nx;
      x[id] += inverseMass[id] * cx;
      y[id] += inverseMass[id] * cy;
      x[a] -= inverseMass[a] * u * cx;
      y[a] -= inverseMass[a] * u * cy;
      x[b] -= inverseMass[b] * along * cx;
      y[b] -= inverseMass[b] * along * cy;
    }
    return deepest;
  }

  function contactDigits(state, measure = false) {
    const { bodies, spacing } = state;
    const skin = spacing * (measure ? 0.24 : 0.12);
    const pairs = [];
    for (const body of bodies) indexSkin(state, body);
    if (!measure) {
      for (const body of bodies) digitContacts(state, body, body, skin, false);
    }
    for (let i = 0; i < bodies.length; i++) {
      for (let j = i + 1; j < bodies.length; j++) {
        const forward = digitContacts(state, bodies[i], bodies[j], skin, measure);
        const reverse = digitContacts(state, bodies[j], bodies[i], skin, measure);
        if (measure && (forward > 0 || reverse > 0)) {
          pairs.push({ a: i, b: j, depth: Math.max(0, forward - skin, reverse - skin) });
        }
      }
    }
    return pairs;
  }

  function contactWalls(state, width, walls) {
    const { x, y, previousX, previousY, inverseMass, floor, roof, center } = state;
    const left = center - width * 0.5, right = center + width * 0.5;
    for (const [index, body] of state.bodies.entries()) {
      for (const id of body.ids) {
        const dx = Core.clamp(x[id], left, right) - x[id];
        if (dx) {
          x[id] += dx;
          y[id] -= Core.clamp(y[id] - previousY[id], -FRICTION * Math.abs(dx), FRICTION * Math.abs(dx));
          const reaction = Math.abs(dx) / inverseMass[id];
          const wall = walls[dx > 0 ? 0 : 1];
          wall.body.add(index);
          wall.reaction += reaction;
          wall.moment += reaction * y[id];
        }
        const dy = Core.clamp(y[id], roof, floor) - y[id];
        if (dy) {
          y[id] += dy;
          const friction = FRICTION * Math.abs(dy);
          x[id] = Core.clamp(x[id] - Core.clamp(x[id] - previousX[id], -friction, friction), left, right);
          if (dy < 0) walls[2].body.add(index);
        }
      }
    }
  }

  function updatePlasticity(state) {
    const { x, y } = state;
    for (const edge of state.constraints) {
      if (edge.length < 1e-5 * state.spacing) continue;
      const length = Math.max(edge.length * 0.2, Math.hypot(x[edge.b] - x[edge.a], y[edge.b] - y[edge.a]));
      const strain = Math.log(length / edge.rest);
      const excess = Math.abs(strain) - YIELD_STRAIN - HARDENING * edge.plastic;
      if (excess <= 0) continue;
      // This reduced material stores a permanent stretch for each edge.
      // The separate signed-area constraints resist both compaction and inversion.
      const logStretch = Core.clamp(Math.log(edge.rest / edge.length) + Math.sign(strain) * 0.10 * excess, -0.85, 0.70);
      const next = edge.length * Math.exp(logStretch);
      edge.plastic += Math.abs(Math.log(next / edge.rest));
      edge.rest = next;
    }
  }

  function platenWidth(state, progress) {
    const close = Core.smoothstep(0.07, LOAD_END, progress);
    const open = Core.smoothstep(HOLD_END, 1, progress);
    return state.openWidth - (state.openWidth - state.closedWidth) * (close - open);
  }

  function snapshot(state, width, walls, pairs) {
    const { x, y, restArea } = state;
    const plastic = new Float32Array(state.elements.length);
    let plasticIntegral = 0, area = 0, invertedElementCount = 0;
    for (const [index, { a, b, c, area: reference, edges }] of state.elements.entries()) {
      const deformed = (x[b] - x[a]) * (y[c] - y[a]) - (y[b] - y[a]) * (x[c] - x[a]);
      area += deformed * 0.5;
      if (deformed <= 0) invertedElementCount++;
      plastic[index] = edges.reduce((sum, id) => sum + state.edges[id].plastic, 0) / 3;
      plasticIntegral += plastic[index] * reference * 0.5;
    }
    return { x: Float32Array.from(x), y: Float32Array.from(y), plastic, width, pairs,
      meanPlasticStrain: plasticIntegral / Math.max(1, restArea),
      maximumPlasticStrain: plastic.reduce((max, value) => Math.max(max, value), 0),
      areaRatio: area / Math.max(1, restArea), invertedElementCount,
      walls: walls.map(({ body, reaction, moment }) =>
        ({ bodies: [...body], reaction, y: reaction > 0 ? moment / reaction : null })) };
  }

  function simulateFrame(state, step) {
    const { x, y, vx, vy, previousX, previousY } = state;
    const progress = step / STEPS, width = platenWidth(state, progress);
    previousX.set(x);
    previousY.set(y);
    for (let id = 0; id < x.length; id++) {
      x[id] += vx[id] * DT;
      y[id] += (vy[id] + state.height * GRAVITY * DT) * DT;
    }
    for (const edge of state.constraints) edge.multiplier = 0;
    const walls = Array.from({ length: 3 }, () => ({ body: new Set(), reaction: 0, moment: 0 }));
    for (let i = 0; i < ITERATIONS; i++) {
      solveEdges(state);
      solveAreas(state);
      contactDigits(state);
      contactWalls(state, width, walls);
    }
    // Follow the coupled solve with contact sweeps that do not reapply the
    // elastic target. This limits overlap where neighboring digits slide past
    // one another while their contact normals are changing.
    for (let i = 0; i < 4; i++) {
      contactDigits(state);
      contactWalls(state, width, walls);
      solveAreas(state, width);
    }
    for (let i = 0; i < 32 && solveAreas(state, width); i++) {
      contactWalls(state, width, walls);
    }
    updatePlasticity(state);
    const damping = Math.exp(-3.3 * DT) / DT;
    for (let id = 0; id < x.length; id++) {
      vx[id] = (x[id] - previousX[id]) * damping;
      vy[id] = (y[id] - previousY[id]) * damping;
    }
    state.frames.push(snapshot(state, width, walls, contactDigits(state, true)));
  }

  function frameAt(state, progress) {
    const target = Core.clamp(progress) * STEPS;
    const first = Math.floor(target), last = Math.ceil(target);
    while (state.frames.length <= last) simulateFrame(state, state.frames.length);
    const a = state.frames[first], b = state.frames[last];
    if (first === last) return a;
    const t = target - first;
    const mix = (from, to) => from + (to - from) * t;
    return { ...a, progress, width: mix(a.width, b.width),
      x: a.x.map((value, id) => mix(value, b.x[id])),
      y: a.y.map((value, id) => mix(value, b.y[id])),
      plastic: a.plastic.map((value, id) => mix(value, b.plastic[id])),
      meanPlasticStrain: mix(a.meanPlasticStrain, b.meanPlasticStrain),
      maximumPlasticStrain: mix(a.maximumPlasticStrain, b.maximumPlasticStrain),
      areaRatio: mix(a.areaRatio, b.areaRatio) };
  }

  function colorChannels(hex) {
    const value = Number.parseInt(hex.slice(1), 16);
    return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
  }

  function mixColor(from, to, amount, alpha) {
    const a = colorChannels(from), b = colorChannels(to), t = Core.clamp(amount);
    const channels = a.map((value, index) => Math.round(value + (b[index] - value) * t));
    return `rgba(${channels.join(", ")}, ${alpha})`;
  }

  function plasticColor(colors, fraction, alpha = 0.82) {
    if (fraction < 0.5) return mixColor(colors.rampLow, colors.rampNeutral, fraction * 2, alpha);
    return mixColor(colors.rampNeutral, colors.rampHigh, (fraction - 0.5) * 2, alpha);
  }

  function paintMaterial(ctx, state, frame, colors) {
    const buckets = Array.from({ length: 12 }, () => new Path2D());
    for (const [index, { a, b, c }] of state.elements.entries()) {
      const fraction = Core.clamp(frame.plastic[index] / STRAIN_SCALE);
      const path = buckets[Math.round(fraction * (buckets.length - 1))];
      path.moveTo(frame.x[a], frame.y[a]);
      path.lineTo(frame.x[b], frame.y[b]);
      path.lineTo(frame.x[c], frame.y[c]);
      path.closePath();
    }
    buckets.forEach((path, level) => {
      const fraction = level / (buckets.length - 1);
      ctx.fillStyle = plasticColor(colors, fraction, 0.55 + fraction * 0.40);
      ctx.fill(path);
    });
    ctx.beginPath();
    for (const { a, b, shared } of state.edges) {
      if (shared) {
        ctx.moveTo(frame.x[a], frame.y[a]);
        ctx.lineTo(frame.x[b], frame.y[b]);
      }
    }
    ctx.strokeStyle = mixColor(colors.ink, colors.outline, 0.72, 0.18);
    ctx.lineWidth = 0.45;
    ctx.stroke();
    ctx.beginPath();
    for (const { a, b, shared } of state.edges) {
      if (!shared) {
        ctx.moveTo(frame.x[a], frame.y[a]);
        ctx.lineTo(frame.x[b], frame.y[b]);
      }
    }
    ctx.strokeStyle = colors.outline;
    ctx.globalAlpha = 0.82;
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.globalAlpha = 1;
  }

  function paintPress(ctx, state, frame, colors) {
    const left = state.center - frame.width * 0.5;
    const right = state.center + frame.width * 0.5;
    const baseLeft = state.center - state.openWidth * 0.5;
    const baseRight = state.center + state.openWidth * 0.5;
    const { floor, roof } = state;
    const center = (floor + roof) * 0.5;
    const frameInset = Math.max(16, state.height * 0.105);
    ctx.save();
    ctx.fillStyle = mixColor(colors.ink, colors.paper, 0.31, 0.87);
    ctx.strokeStyle = mixColor(colors.ink, colors.paper, 0.71, 0.90);
    ctx.lineWidth = 1;

    for (const y of [roof - 5, floor]) {
      ctx.fillRect(baseLeft - frameInset, y, state.openWidth + 2 * frameInset, 5);
      ctx.strokeRect(baseLeft - frameInset, y, state.openWidth + 2 * frameInset, 5);
    }
    for (const [platen, base, side] of [[left, baseLeft, -1], [right, baseRight, 1]]) {
      const mount = base + side * frameInset;
      ctx.fillRect(Math.min(mount, platen), center - 4, Math.abs(mount - platen), 8);
      ctx.strokeRect(Math.min(mount, platen), center - 4, Math.abs(mount - platen), 8);
      ctx.fillRect(mount - 6, center - 20, 12, 40);
      ctx.strokeRect(mount - 6, center - 20, 12, 40);
      const plate = side < 0 ? platen - 6 : platen;
      ctx.fillRect(plate, roof, 6, floor - roof);
      ctx.strokeRect(plate, roof, 6, floor - roof);
    }
    ctx.restore();
    return { leftPlatenX: left, rightPlatenX: right, roof, floor, platenCount: 2 };
  }

  function draw(env, colors) {
    const { mask, progress, ctx, fg, geometry, seed, w, h } = env;
    let state = scenes.get(mask);
    if (!state || state.seed !== seed) {
      state = create(mask, Math.max(3.4, mask.bounds.height / 24), seed);
      scenes.set(mask, state);
    }
    const frame = frameAt(state, progress);
    ctx.save();
    paintMaterial(ctx, state, frame, colors);
    ctx.restore();
    const apparatus = paintPress(fg || ctx, state, frame, colors);

    let contactArrowCount = 0;
    for (const [side, wall] of frame.walls.slice(0, 2).entries()) {
      if (wall.reaction <= state.spacing * 0.015) continue;
      const left = side === 0;
      Forces.draw(fg || ctx, { x: left ? apparatus.leftPlatenX : apparatus.rightPlatenX, y: wall.y,
        fx: left ? wall.reaction : -wall.reaction, reference: state.height * 0.10,
        color: left ? colors.forceApplied : colors.forceReaction, ink: colors.ink,
        maxLength: Forces.lengthLimit(w, h), headAtContact: true });
      contactArrowCount++;
    }

    if (geometry) Object.assign(geometry, {
      continuum: true,
      contourLoops: state.contourLoops,
      plateDisplacement: (_, x, y) => {
        const id = state.boundaryIds.get(`${x},${y}`);
        return { dx: frame.x[id] - x, dy: frame.y[id] - y };
      }
    });

    const phase = progress < 0.13 ? "GRAVITY SETTLING"
      : progress <= HOLD_END ? (contactArrowCount ? "CONTACT CRUSHING" : "PLATEN APPROACH")
        : progress < RELEASE_END ? "UNLOADING" : "PERMANENT SET";
    const values = {
      deformationModel: "elastoplastic-edge-and-area-constraints",
      contactModel: "unilateral-boundary-contact-with-friction",
      phase,
      numeralCount: state.bodies.length,
      numeralContactCount: frame.pairs.length,
      numeralContactPairs: frame.pairs.map(({ a, b }) => `${a + 1}–${b + 1}`),
      floorContactCount: frame.walls[2]?.bodies.length ?? 0,
      maximumContactPenetrationPx: Math.max(0, ...frame.pairs.map(pair => pair.depth)),
      platenContactCount: frame.walls.slice(0, 2).filter(wall => wall.reaction > 0).length,
      contactArrowCount,
      platenReactions: frame.walls.slice(0, 2).map(wall => wall.reaction / (state.spacing * DT * DT)),
      meanPlasticStrain: frame.meanPlasticStrain,
      maximumPlasticStrain: frame.maximumPlasticStrain,
      areaRatio: frame.areaRatio,
      invertedElementCount: frame.invertedElementCount,
      apparatus
    };
    const legend = Forces.legend({
      title: "Accumulated plastic strain",
      stops: [[0, plasticColor(colors, 0)], [0.5, plasticColor(colors, 0.5)], [1, plasticColor(colors, 1)]],
      ticks: ["0", `${50 * STRAIN_SCALE}%`, `≥ ${100 * STRAIN_SCALE}%`]
    }, colors, "Left platen reaction", "Right platen reaction");
    return { values, legend,
      readout: `OPPOSED-PLATEN HORIZONTAL HYDRAULIC PRESS · ${phase}\n`
        + `${values.floorContactCount} FLOOR · ${values.numeralContactCount} NUMERAL · ${values.platenContactCount} PLATEN CONTACTS\n`
        + `MEAN PLASTIC STRAIN ${(100 * frame.meanPlasticStrain).toFixed(1)}%` };
  }

  return { create, frameAt, draw };
});
