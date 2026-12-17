(function (root, factory) {
  const commonJS = typeof module === "object" && module.exports;
  if (commonJS) require("./gray-scott-wasm.js");
  const api = factory(
    typeof module === "object" && module.exports ? require("./core.js") : root.ChronoCore,
    typeof module === "object" && module.exports ? require("./soft-structures.js") : root.SoftStructures,
    typeof module === "object" && module.exports ? require("./force-arrows.js") : root.ChronoForces,
    commonJS ? require("./gray-scott-kernel.js") : root.ChronoGrayScottKernel
  );
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.PlasticPress = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (Core, SoftStructures, Forces, Kernels) {
  "use strict";

  const MATERIAL = Object.freeze({
    elasticModulusMPa: 1100,
    yieldStressMPa: 24,
    hardeningModulusMPa: 90,
    elasticPoisson: 0.38,
    referenceCompressiveStrain: 0.58
  });
  const FULL_STROKE_STRAIN = 0.72;
  const LOAD_END = 0.62;
  const HOLD_END = 0.68;
  const RELEASE_END = 0.84;
  const scenes = new WeakMap();
  const solverFinalizer = typeof FinalizationRegistry === "function"
    ? new FinalizationRegistry(solver => solver.dispose()) : null;
  const TAU = 2 * Math.PI;

  function monotonicResponse(totalStrain, material = MATERIAL) {
    const strain = Math.max(0, totalStrain);
    const { elasticModulusMPa: elastic, yieldStressMPa: yieldStress,
      hardeningModulusMPa: hardening } = material;
    const trialStress = elastic * strain;
    if (trialStress <= yieldStress) {
      return { totalStrain: strain, elasticStrain: strain, plasticStrain: 0,
        equivalentPlasticStrain: 0, stressMPa: trialStress, yielded: false };
    }
    // One-dimensional return mapping for linear isotropic hardening. The
    // plastic multiplier is the trial overstress divided by E + H.
    const plasticStrain = (trialStress - yieldStress) / (elastic + hardening);
    const stressMPa = elastic * (strain - plasticStrain);
    return { totalStrain: strain, elasticStrain: stressMPa / elastic, plasticStrain,
      equivalentPlasticStrain: plasticStrain, stressMPa, yielded: true };
  }

  const STEPS = 360;
  const DT = 1 / 120;

  function contactSkin(mesh, region, originX, originY) {
    const ids = new Set(region.ids);
    const points = [], edges = [], indices = new Map();
    const vertex = id => {
      if (!indices.has(id)) {
        const { x, y } = mesh.nodes[id];
        indices.set(id, points.length);
        points.push({ x: x - originX, y: y - originY });
      }
      return indices.get(id);
    };
    for (const { from, to, shared } of mesh.edges) {
      if (!shared && ids.has(from)) edges.push([vertex(from), vertex(to)]);
    }
    return { points, edges };
  }

  function create(mask, spacing, seed) {
    const mesh = SoftStructures.sampleSurface(mask, spacing);
    const { left, right, top, bottom, height, cx } = mask.bounds;
    const regions = mesh.regions.filter(region => region.bottom - region.top >= height * 0.34)
      .sort((a, b) => a.left - b.left);
    const bodies = regions.map((region, index) => {
      const nodes = region.ids.map(id => mesh.nodes[id]);
      const x = nodes.reduce((sum, point) => sum + point.x, 0) / nodes.length;
      const y = nodes.reduce((sum, point) => sum + point.y, 0) / nodes.length;
      const skin = contactSkin(mesh, region, x, y);
      const radiusSquared = nodes.reduce((sum, point) =>
        sum + (point.x - x) ** 2 + (point.y - y) ** 2, 0) / nodes.length;
      const inverseMass = 100 / nodes.length;
      const random = purpose => Core.random01(Core.hashString(`${seed}:press:${index}:${purpose}`));
      const spin = (index % 2 ? 1 : -1) * (0.29 + 0.23 * random("spin"));
      return {
        x, y, originX: x, originY: y, angle: 0, skin, region,
        foldPhase: random("fold") * TAU, height,
        vx: (random("slide") - 0.5) * height * 0.17,
        vy: (random("fall") - 0.5) * height * 0.15,
        spin, inverseMass, inverseInertia: inverseMass / Math.max(1, radiusSquared)
      };
    });
    const bodyByNode = new Array(mesh.nodes.length);
    bodies.forEach((body, index) => body.region.ids.forEach(id => { bodyByNode[id] = index; }));
    const openWidth = right - left + height * 0.28;
    const looseWidth = bodies.reduce((width, body) => width + body.region.right - body.region.left, 0);
    const state = { ...mesh, bodies, bodyByNode, height, seed, center: cx, floor: bottom + height * 0.18,
      roof: top - height * 0.15, openWidth, looseWidth, jamPose: null, jamProgress: null, closedWidth: null, frames: [] };
    state.solver = Kernels?.createPressContacts?.(bodies) ?? null;
    if (state.solver) solverFinalizer?.register(state, state.solver, state);
    const length = mesh.nodes.length;
    state.pose = { x: new Float64Array(length), y: new Float64Array(length), crest: new Float64Array(length) };
    state.frames.push(snapshotFrame({ bodies, contacts: [], width: openWidth },
      monotonicResponse(0), "GRAVITY SETTLING", false));
    return state;
  }

  function foldAmplitude(strain, height) {
    const fold = Core.smoothstep(0.06, 0.44, strain.plasticStrain + 0.32 * strain.elasticStrain);
    return height * 0.17 * (1 - strain.totalStrain * 0.28) * fold;
  }

  function worldPoint(body, x, y, strain, fold = foldAmplitude(strain, body.height)) {
    const cos = body.cos ?? Math.cos(body.angle), sin = body.sin ?? Math.sin(body.angle);
    const rx = cos * x - sin * y, ry = sin * x + cos * y;
    const phase = 1.45 * TAU * ry / body.height + body.foldPhase;
    const crest = Math.sin(phase) + 0.26 * Math.sin(2 * phase + 0.65);
    const foldedX = rx * (1 - strain.totalStrain) + fold * crest;
    const foldedY = ry * (1 + MATERIAL.elasticPoisson * strain.elasticStrain + 0.32 * strain.plasticStrain)
      + 0.58 * fold * Math.sin(1.12 * TAU * foldedX / body.height - 0.7 * body.foldPhase);
    return { x: body.x + foldedX, y: body.y + foldedY, crest };
  }

  function contactSurface(body, strain, bandHeight) {
    const oriented = { ...body, cos: Math.cos(body.angle), sin: Math.sin(body.angle) };
    const fold = foldAmplitude(strain, body.height);
    const points = body.skin.points.map(({ x, y }) => worldPoint(oriented, x, y, strain, fold));
    let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity;
    const supports = [null, null, null, null];
    for (const point of points) {
      if (point.x < left) { left = point.x; supports[0] = point; }
      if (point.x > right) { right = point.x; supports[1] = point; }
      if (point.y > bottom) { bottom = point.y; supports[2] = point; }
      if (point.y < top) { top = point.y; supports[3] = point; }
    }
    const bands = Array.from({ length: Math.floor((bottom - top) / bandHeight) + 1 }, () => []);
    const edges = body.skin.edges.map(([from, to]) => {
      const a = points[from], b = points[to], dx = b.x - a.x, dy = b.y - a.y;
      const edge = { a, b, dx, dy, length2: dx * dx + dy * dy };
      const first = Math.floor((Math.min(a.y, b.y) - top) / bandHeight);
      const last = Math.floor((Math.max(a.y, b.y) - top) / bandHeight);
      for (let band = first; band <= last; band++) bands[band].push(edge);
      return edge;
    });
    return { points, edges, bands, bandHeight, supports, left, right, top, bottom };
  }

  function boundaryProbe(surface, point, tolerance) {
    const { x, y } = point;
    if (x < surface.left - tolerance || x > surface.right + tolerance
      || y < surface.top - tolerance || y > surface.bottom + tolerance) return null;
    const { bands, bandHeight, top } = surface;
    const band = Math.floor((y - top) / bandHeight);
    let inside = false;
    for (const { a, b, dx, dy } of bands[band] ?? []) {
      if ((a.y > y) !== (b.y > y) && x < a.x + (y - a.y) * dx / dy) inside = !inside;
    }
    let distance2 = Infinity, nearest;
    const check = edges => {
      for (const { a, dx, dy, length2 } of edges) {
        if (!length2) continue;
        const t = Core.clamp(((x - a.x) * dx + (y - a.y) * dy) / length2);
        const px = a.x + t * dx, py = a.y + t * dy;
        const d2 = (x - px) ** 2 + (y - py) ** 2;
        if (d2 < distance2) { distance2 = d2; nearest = { px, py, dx, dy }; }
      }
    };
    for (let i = Math.max(0, band - 1); i <= Math.min(band + 1, bands.length - 1); i++) check(bands[i]);
    if (inside && distance2 > bandHeight * bandHeight) check(surface.edges);
    if (!inside && distance2 > tolerance * tolerance) return null;
    if (!nearest) return null;
    const { px, py, dx, dy } = nearest, distance = Math.sqrt(distance2);
    const edgeLength = Math.hypot(dx, dy);
    const normal = distance > 1e-9
      ? [(inside ? px - x : x - px) / distance, (inside ? py - y : y - py) / distance]
      : [dy / edgeLength, -dx / edgeLength];
    return { x: (x + px) * 0.5, y: (y + py) * 0.5, normal, depth: inside ? distance : -distance };
  }

  function pairContacts(a, b, first, second, tolerance) {
    if (first.right + tolerance < second.left || second.right + tolerance < first.left
      || first.bottom + tolerance < second.top || second.bottom + tolerance < first.top) return [];
    const candidates = [];
    for (const [source, target, sign] of [[first, second, -1], [second, first, 1]]) {
      const sample = point => {
        const hit = boundaryProbe(target, point, tolerance);
        if (!hit) return;
        candidates.push({ a, b, kind: "digit", x: hit.x, y: hit.y, depth: hit.depth,
          nx: hit.normal[0] * sign, ny: hit.normal[1] * sign });
      };
      source.points.forEach(sample);
      for (const { a, b, length2 } of source.edges) {
        if (length2 > 4 * tolerance * tolerance) sample({ x: (a.x + b.x) * 0.5, y: (a.y + b.y) * 0.5 });
      }
    }
    candidates.sort((a, b) => b.depth - a.depth);
    const closest = candidates[0];
    if (!closest) return [];
    const apart = a.height * 0.055;
    const other = candidates.find(contact => contact.depth >= Math.min(0, closest.depth)
      && Math.hypot(contact.x - closest.x, contact.y - closest.y) >= apart
      && contact.nx * closest.nx + contact.ny * closest.ny > 0.4);
    return other ? [closest, other] : [closest];
  }

  function findContacts(state, width, strain) {
    const tolerance = state.height * 0.004;
    const sides = [
      [-1, 0, width * 0.5 - state.center, "left"],
      [1, 0, state.center + width * 0.5, "right"],
      [0, 1, state.floor, "floor"],
      [0, -1, -state.roof, "roof"]
    ];
    const contacts = [];
    const surfaces = state.bodies.map(body => contactSurface(body, strain, state.height * 0.03));
    for (const [index, body] of state.bodies.entries()) {
      const surface = surfaces[index];
      for (const [side, [nx, ny, limit, kind]] of sides.entries()) {
        const { x, y } = surface.supports[side];
        const depth = nx * x + ny * y - limit;
        if (depth < -tolerance) continue;
        contacts.push({ a: body, b: null, nx, ny, depth, kind, x, y });
      }
      for (let next = index + 1; next < surfaces.length; next++) {
        contacts.push(...pairContacts(body, state.bodies[next], surface, surfaces[next], tolerance));
      }
    }
    return contacts;
  }

  function lever(body, contact, nx, ny) {
    return (contact.x - body.x) * ny - (contact.y - body.y) * nx;
  }

  function effectiveMass(body, arm) {
    return body ? body.inverseMass + body.inverseInertia * arm * arm : 0;
  }

  function separate(contact) {
    const { a, b, nx, ny, depth } = contact;
    if (depth <= 0) return;
    const armA = lever(a, contact, nx, ny), armB = b ? lever(b, contact, nx, ny) : 0;
    const amount = depth * 0.77 / (effectiveMass(a, armA) + effectiveMass(b, armB));
    a.x -= nx * amount * a.inverseMass;
    a.y -= ny * amount * a.inverseMass;
    a.angle -= armA * amount * a.inverseInertia;
    if (b) {
      b.x += nx * amount * b.inverseMass;
      b.y += ny * amount * b.inverseMass;
      b.angle += armB * amount * b.inverseInertia;
    }
  }

  function contactVelocity(contact, directionX, directionY, wallSpeed, maxImpulse) {
    const { a, b } = contact;
    const armA = lever(a, contact, directionX, directionY);
    const armB = b ? lever(b, contact, directionX, directionY) : 0;
    const incoming = a.vx * directionX + a.vy * directionY + a.spin * armA
      - (b ? b.vx * directionX + b.vy * directionY + b.spin * armB : wallSpeed);
    const impulse = Math.max(maxImpulse === Infinity ? 0 : -maxImpulse,
      Math.min(maxImpulse, incoming / (effectiveMass(a, armA) + effectiveMass(b, armB))));
    a.vx -= directionX * impulse * a.inverseMass;
    a.vy -= directionY * impulse * a.inverseMass;
    a.spin -= armA * impulse * a.inverseInertia;
    if (b) {
      b.vx += directionX * impulse * b.inverseMass;
      b.vy += directionY * impulse * b.inverseMass;
      b.spin += armB * impulse * b.inverseInertia;
    }
    return impulse;
  }

  function relaxContacts(state, width, strain, iterations) {
    if (state.solver) return state.solver.relax(state, width, strain, iterations);
    for (let i = 0; i < iterations; i++) {
      for (const contact of findContacts(state, width, strain)) separate(contact);
    }
    return findContacts(state, width, strain);
  }

  function hasLoadPath(contacts) {
    const connected = new Set(contacts.filter(contact => contact.kind === "left").map(contact => contact.a));
    let previousSize = -1;
    while (connected.size !== previousSize) {
      previousSize = connected.size;
      for (const { a, b } of contacts) {
        if (!b) continue;
        if (connected.has(a)) connected.add(b);
        if (connected.has(b)) connected.add(a);
      }
    }
    return contacts.some(contact => contact.kind === "right" && connected.has(contact.a));
  }

  function spanAt(surface, y) {
    if (y < surface.top || y > surface.bottom) return null;
    const band = surface.bands[Math.floor((y - surface.top) / surface.bandHeight)];
    let left = Infinity, right = -Infinity;
    for (const { a, b, dx, dy } of band) {
      if (y < Math.min(a.y, b.y) || y > Math.max(a.y, b.y)) continue;
      if (dy === 0) {
        left = Math.min(left, a.x, b.x);
        right = Math.max(right, a.x, b.x);
      } else {
        const x = a.x + dx * (y - a.y) / dy;
        left = Math.min(left, x);
        right = Math.max(right, x);
      }
    }
    return Number.isFinite(left) ? [left, right] : null;
  }

  function packEdges(state, bodies, strain) {
    const bandHeight = state.height * 0.03, tolerance = state.height * 0.004;
    const surfaces = bodies.map(body => {
      let surface = contactSurface(body, strain, bandHeight);
      const shift = Math.min(Math.max(0, state.roof - surface.top), state.floor - surface.bottom);
      if (shift) {
        body.y += shift;
        surface = contactSurface(body, strain, bandHeight);
      }
      return surface;
    });
    const shifts = [0], contacts = [];
    for (let i = 1; i < bodies.length; i++) {
      const right = surfaces[i];
      let best;
      for (let j = 0; j < i; j++) {
        const left = surfaces[j];
        for (const { y } of left.points.concat(right.points)) {
          const a = spanAt(left, y), b = spanAt(right, y);
          if (!a || !b) continue;
          const shift = shifts[j] + a[1] - b[0];
          if (!best || shift > best.shift) best = { j, shift, x: a[1] + shifts[j], y };
        }
      }
      shifts[i] = best?.shift ?? shifts[i - 1] + surfaces[i - 1].right - right.left;
      if (best) {
        contacts.push({ a: bodies[best.j], b: bodies[i], kind: "digit", nx: 1, ny: 0,
          depth: 0, x: best.x, y: best.y });
      }
    }
    let left = 0, right = 0;
    for (let i = 1; i < bodies.length; i++) {
      if (surfaces[i].left + shifts[i] < surfaces[left].left + shifts[left]) left = i;
      if (surfaces[i].right + shifts[i] > surfaces[right].right + shifts[right]) right = i;
    }
    const offset = state.center - (surfaces[left].left + shifts[left] + surfaces[right].right + shifts[right]) * 0.5;
    for (const contact of contacts) contact.x += offset;
    for (const [i, a] of bodies.entries()) {
      const dx = shifts[i] + offset;
      a.x += dx;
      const surface = surfaces[i];
      const walls = [
        [i === left, "left", -1, 0, 0],
        [i === right, "right", 1, 0, 0],
        [surface.bottom >= state.floor - tolerance, "floor", 0, 1, surface.bottom - state.floor],
        [surface.top <= state.roof + tolerance, "roof", 0, -1, state.roof - surface.top]
      ];
      for (const [side, [active, kind, nx, ny, depth]] of walls.entries()) {
        if (!active) continue;
        const { x, y } = surface.supports[side];
        contacts.push({ a, b: null, kind, nx, ny, depth, x: x + dx, y });
      }
    }
    return contacts;
  }

  function packedLayout(state, pose, strain) {
    const bodies = pose.map(body => ({ ...body }));
    const contacts = state.solver?.pack(state, bodies, strain) ?? packEdges(state, bodies, strain);
    const width = contacts.find(contact => contact.kind === "right").x
      - contacts.find(contact => contact.kind === "left").x;
    return { bodies, contacts, width };
  }

  function compress(state, p) {
    const closure = Core.smoothstep(state.jamProgress, LOAD_END, p);
    const strain = monotonicResponse(FULL_STROKE_STRAIN * closure);
    return snapshotFrame(packedLayout(state, state.jamPose, strain), strain, "CONTACT CRUSHING", true);
  }

  function snapshotFrame({ bodies, contacts, width }, strain, phase, loadPathEstablished) {
    const indices = new Map(bodies.map((body, index) => [body, index]));
    return {
      width, strain, phase, loadPath: hasLoadPath(contacts), loadPathEstablished,
      bodies: bodies.map(({ x, y, originX, originY, angle, foldPhase, height }) => ({ x, y, originX, originY, angle, foldPhase, height })),
      contacts: contacts.map(({ a, b, kind, depth, x, y }) =>
        ({ a: indices.get(a), b: indices.get(b), kind, depth, x, y }))
    };
  }

  function simulateFrame(state, step) {
    const p = step / STEPS;
    if (state.jamPose && p <= HOLD_END) {
      const frame = compress(state, p);
      frame.bodies.forEach(({ x, y, angle }, index) => {
        Object.assign(state.bodies[index], { x, y, angle, vx: 0, vy: 0, spin: 0 });
      });
      state.closedWidth = frame.width;
      state.frames.push(frame);
      return frame;
    }

    const previous = state.frames.at(-1);
    const { plasticStrain } = previous.strain;
    const remainingElastic = state.jamPose
      ? monotonicResponse(FULL_STROKE_STRAIN).elasticStrain * (1 - Core.smoothstep(HOLD_END, RELEASE_END, p)) : 0;
    const strain = { totalStrain: plasticStrain + remainingElastic, plasticStrain, elasticStrain: remainingElastic,
      stressMPa: MATERIAL.elasticModulusMPa * remainingElastic };
    const opening = Core.smoothstep(HOLD_END, 1, p);
    const closing = Core.smoothstep(0.07, 0.54, p);
    const width = state.jamPose
      ? state.closedWidth + (state.openWidth - state.closedWidth) * opening
      : state.openWidth + (state.looseWidth * 0.75 - state.openWidth) * closing;
    const wallSpeed = (width - previous.width) / (2 * DT);
    for (const body of state.bodies) {
      body.vy += state.height * 6 * DT;
      body.x += body.vx * DT;
      body.y += body.vy * DT;
      body.angle += body.spin * DT;
    }
    let contacts = relaxContacts(state, width, strain, 10);
    if (contacts.some(contact => contact.depth > state.height * 0.006)) {
      contacts = relaxContacts(state, width, strain, 24);
    }
    for (let i = 0; i < 4; i++) {
      for (const contact of contacts) {
        const wall = contact.kind === "left" || contact.kind === "right";
        const impulse = contactVelocity(contact, contact.nx, contact.ny, wall ? wallSpeed : 0, Infinity);
        if (impulse > 0) contactVelocity(contact, -contact.ny, contact.nx, 0, impulse * 0.44);
      }
    }
    for (const body of state.bodies) body.spin = Core.clamp(body.spin, -3.8, 3.8);
    if (!state.jamPose && state.bodies.length && p >= 0.18 && p < LOAD_END) {
      const layout = packedLayout(state, state.bodies, strain);
      // The free-settling pose jams when the platens reach its actual packed width.
      if (layout.width + state.height * 0.002 >= width && hasLoadPath(layout.contacts)) {
        state.jamPose = layout.bodies;
        state.jamProgress = p;
        return simulateFrame(state, step);
      }
    }
    const phase = state.jamPose ? (p < RELEASE_END ? "ELASTIC UNLOADING" : "PERMANENT SET")
      : p < 0.13 ? "GRAVITY SETTLING" : "PLATEN APPROACH";
    const frame = snapshotFrame({ bodies: state.bodies, contacts, width }, strain, phase, Boolean(state.jamPose));
    state.frames.push(frame);
    return frame;
  }

  function frameAt(state, progress) {
    const target = Core.clamp(progress) * STEPS;
    const first = Math.floor(target), last = Math.ceil(target);
    while (state.frames.length <= last) simulateFrame(state, state.frames.length);
    const a = state.frames[first], b = state.frames[last];
    if (first === last) return a;
    if (a.phase === "CONTACT CRUSHING" && b.phase === "CONTACT CRUSHING") return compress(state, progress);
    const t = target - first;
    const mix = (x, y) => x + (y - x) * t;
    return {
      ...a, width: mix(a.width, b.width),
      strain: { ...a.strain, totalStrain: mix(a.strain.totalStrain, b.strain.totalStrain),
        elasticStrain: mix(a.strain.elasticStrain, b.strain.elasticStrain),
        plasticStrain: mix(a.strain.plasticStrain, b.strain.plasticStrain),
        stressMPa: mix(a.strain.stressMPa, b.strain.stressMPa) },
      bodies: a.bodies.map((body, index) => ({ ...body,
        x: mix(body.x, b.bodies[index].x), y: mix(body.y, b.bodies[index].y),
        angle: mix(body.angle, b.bodies[index].angle)
      }))
    };
  }

  function regionForPoint(state, x) {
    return state.bodies.reduce((best, body, index) => {
      const distance = Math.max(body.region.left - x, x - body.region.right, 0);
      return distance < best.distance ? { index, distance } : best;
    }, { index: -1, distance: Infinity }).index;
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

  function paintMaterial(ctx, state, response, pose, colors, peakPlasticStrain) {
    const buckets = Array.from({ length: 12 }, () => new Path2D());
    for (const [a, b, c] of state.triangles) {
      const crest = (pose.crest[a] + pose.crest[b] + pose.crest[c]) / 3;
      const local = response.plasticStrain * (1 + 0.53 * crest);
      const level = Math.round(Core.clamp(local / peakPlasticStrain) * (buckets.length - 1));
      const path = buckets[level];
      path.moveTo(pose.x[a], pose.y[a]);
      path.lineTo(pose.x[b], pose.y[b]);
      path.lineTo(pose.x[c], pose.y[c]);
      path.closePath();
    }
    buckets.forEach((path, level) => {
      const fraction = level / (buckets.length - 1);
      ctx.fillStyle = plasticColor(colors, fraction, 0.55 + fraction * 0.40);
      ctx.fill(path);
    });
    ctx.beginPath();
    for (const { from, to, shared } of state.edges) {
      if (shared) {
        ctx.moveTo(pose.x[from], pose.y[from]);
        ctx.lineTo(pose.x[to], pose.y[to]);
      }
    }
    ctx.strokeStyle = mixColor(colors.ink, colors.outline, 0.72, 0.18);
    ctx.lineWidth = 0.45;
    ctx.stroke();
    ctx.beginPath();
    for (const { from, to, shared } of state.edges) {
      if (!shared) {
        ctx.moveTo(pose.x[from], pose.y[from]);
        ctx.lineTo(pose.x[to], pose.y[to]);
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
      if (state?.solver) {
        solverFinalizer?.unregister(state);
        state.solver.dispose();
      }
      state = create(mask, Math.max(3.4, mask.bounds.height / 34), seed);
      scenes.set(mask, state);
    }
    const frame = frameAt(state, progress);
    const { strain, phase, contacts, bodies } = frame;
    const peak = monotonicResponse(MATERIAL.referenceCompressiveStrain);
    const fold = foldAmplitude(strain, state.height);
    const oriented = bodies.map(body => ({ ...body, cos: Math.cos(body.angle), sin: Math.sin(body.angle) }));
    const transform = (x, y, index) => {
      const body = oriented[index];
      return body ? worldPoint(body, x - body.originX, y - body.originY, strain, fold) : { x, y, crest: 0 };
    };
    const { pose } = state;
    for (const [id, node] of state.nodes.entries()) {
      const point = transform(node.x, node.y, state.bodyByNode[id]);
      pose.x[id] = point.x;
      pose.y[id] = point.y;
      pose.crest[id] = point.crest;
    }

    ctx.save();
    paintMaterial(ctx, state, strain, pose, colors, peak.plasticStrain);
    ctx.restore();
    const apparatus = paintPress(fg || ctx, state, frame, colors);

    const leftContact = contacts.find(contact => contact.kind === "left");
    const rightContact = contacts.find(contact => contact.kind === "right");
    const showContact = strain.stressMPa > 1e-4;
    const contactArrowCount = showContact ? Number(Boolean(leftContact)) + Number(Boolean(rightContact)) : 0;
    if (contactArrowCount) {
      const maxLength = Forces.lengthLimit(w, h);
      for (const [contact, x, direction, color] of [
        [leftContact, apparatus.leftPlatenX, 1, colors.forceApplied],
        [rightContact, apparatus.rightPlatenX, -1, colors.forceReaction]
      ]) {
        if (!contact) continue;
        Forces.draw(fg || ctx, { x, y: contact.y, fx: direction * strain.stressMPa,
          reference: peak.stressMPa, color, ink: colors.ink, maxLength, headAtContact: true });
      }
    }

    if (geometry) Object.assign(geometry, {
      continuum: true,
      contourLoops: mask.contours,
      plateDisplacement: (_, x, y) => {
        const point = transform(x, y, regionForPoint(state, x));
        return { dx: point.x - x, dy: point.y - y };
      }
    });

    const values = {
      constitutiveModel: "one-dimensional-bilinear-isotropic-hardening-return-map",
      deformationModel: "irreversible-buckling-folds",
      maximumFoldOffsetPx: fold,
      solverBackend: state.solver?.backend ?? "javascript",
      contactModel: "deformed-digit-edges-with-friction",
      phase,
      numeralCount: bodies.length,
      numeralPoses: bodies.map(({ x, y, angle, originX, originY }) =>
        ({ dx: x - originX, dy: y - originY, angle })),
      floorContactCount: contacts.filter(contact => contact.kind === "floor").length,
      numeralContactCount: contacts.filter(contact => contact.kind === "digit").length,
      numeralContactPairs: [...new Set(contacts.filter(contact => contact.kind === "digit")
        .map(({ a, b }) => `${a + 1}–${b + 1}`))],
      maximumNumeralContactGapPx: Math.max(0, ...contacts.filter(contact => contact.kind === "digit")
        .map(contact => -contact.depth)),
      platenContactCount: Number(Boolean(leftContact)) + Number(Boolean(rightContact)),
      contactArrowCount,
      loadPath: frame.loadPath,
      loadPathEstablished: frame.loadPathEstablished,
      maximumContactPenetrationPx: Math.max(0, ...contacts.map(contact => contact.depth)),
      stressMPa: strain.stressMPa,
      totalCompressiveStrain: strain.totalStrain,
      elasticCompressiveStrain: strain.elasticStrain,
      equivalentPlasticStrain: strain.plasticStrain,
      residualStrain: strain.plasticStrain,
      apparatus
    };
    const legend = Forces.legend({
      title: "Equivalent plastic strain",
      stops: [[0, plasticColor(colors, 0)], [0.5, plasticColor(colors, 0.5)], [1, plasticColor(colors, 1)]],
      ticks: ["0", `${(50 * peak.plasticStrain).toFixed(1)}%`, `≥ ${(100 * peak.plasticStrain).toFixed(1)}%`]
    }, colors, "Left platen pressure", "Right platen pressure");
    return { values, legend,
      readout: `OPPOSED-PLATEN HORIZONTAL HYDRAULIC PRESS · ${phase}\n`
        + `${values.floorContactCount} FLOOR · ${values.numeralContactCount} NUMERAL · ${values.platenContactCount} PLATEN CONTACTS\n`
        + `σ ${strain.stressMPa.toFixed(1)} MPa · εP ${(100 * strain.plasticStrain).toFixed(2)}%` };
  }

  return { MATERIAL, LOAD_END, RELEASE_END, monotonicResponse, create, frameAt, draw };
});
