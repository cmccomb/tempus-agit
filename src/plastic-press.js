(function (root, factory) {
  const commonJS = typeof module === "object" && module.exports;
  const api = factory(
    commonJS ? require("./core.js") : root.ChronoCore,
    commonJS ? require("./soft-structures.js") : root.SoftStructures,
    commonJS ? require("./force-arrows.js") : root.ChronoForces,
    commonJS ? null : root.ChronoGrayScottKernel
  );
  if (commonJS) module.exports = api;
  else root.PlasticPress = api;
})(globalThis, function (Core, SoftStructures, Forces, Kernels) {
  "use strict";

  const STEPS = 216;
  const ITERATIONS = 38;
  const LOAD_END = 0.62;
  const HOLD_END = 0.68;
  const PACKED_COMPRESSION = 0.30;
  const FRICTION = 0.32;
  const CONTACT_CLEARANCE = 0.002; // Fraction of the mesh spacing.
  const ELASTIC_COMPLIANCE = 0.004; // Compliance in the scaled relaxation solve.
  const YIELD_DISTORTION = 0.10; // Yield stress in units of twice the shear modulus.
  const HARDENING = 0.25;
  const STRAIN_SCALE = 0.12;
  const scenes = new WeakMap();
  const solverFinalizer = typeof FinalizationRegistry === "function"
    ? new FinalizationRegistry(solver => solver.dispose()) : null;

  function create(mask, spacing, kernels = Kernels) {
    const mesh = SoftStructures.sampleSurface(mask, spacing, 0.24);
    const { left, right, top, bottom, height } = mask.bounds;
    const x = Float64Array.from(mesh.nodes, point => point.x);
    const y = Float64Array.from(mesh.nodes, point => point.y);
    const inverseMass = new Float64Array(x.length);
    const edgesByPair = new Map();
    const edgeKey = (a, b) => Math.min(a, b) * x.length + Math.max(a, b);
    const edges = mesh.edges.map(({ from: a, to: b, shared }) => {
      const dx = x[b] - x[a], dy = y[b] - y[a];
      const squared = dx * dx + dy * dy, length = Math.sqrt(squared);
      const edge = { a, b, shared, length, restLength: length, multiplier: 0,
        compliance: ELASTIC_COMPLIANCE, adjacent: [],
        normal: (dx * dx - dy * dy) / squared, shear: 2 * dx * dy / squared };
      edgesByPair.set(edgeKey(a, b), edge);
      return edge;
    });
    const nodeArea = new Float64Array(x.length);
    const elements = mesh.triangles.map(([a, b, c]) => {
      const dx1 = x[b] - x[a], dy1 = y[b] - y[a];
      const dx2 = x[c] - x[a], dy2 = y[c] - y[a];
      const area = dx1 * dy2 - dy1 * dx2;
      nodeArea[a] += area;
      nodeArea[b] += area;
      nodeArea[c] += area;
      const invRest = [dy2 / area, -dx2 / area, -dy1 / area, dx1 / area];
      const element = { a, b, c, area, invRest, plasticNormal: 0, plasticShear: 0, hardening: 0 };
      for (const key of [edgeKey(a, b), edgeKey(b, c), edgeKey(c, a)]) {
        edgesByPair.get(key).adjacent.push(element);
      }
      return element;
    });
    for (let id = 0; id < x.length; id++) {
      inverseMass[id] = 1 / Math.max(nodeArea[id] / (6 * spacing * spacing), 0.22);
    }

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

    const floor = bottom, roof = top - height * 0.15;
    const component = new Int32Array(x.length);
    const regions = [...mesh.regions].sort((a, b) => a.left - b.left);
    const bodies = regions.map((region, index) => {
      // Seat separate digits without changing their shape. Keep the original
      // relative pose of bodies whose horizontal projections already overlap.
      const isolated = regions.every(other => other === region
        || other.right <= region.left || other.left >= region.right);
      const offset = isolated ? floor - region.bottom : 0;
      for (const id of region.ids) {
        component[id] = index;
        y[id] += offset;
      }
      return { ids: region.ids, skin: [], rim: [], bands: [] };
    });
    for (const edge of boundary) {
      const body = bodies[component[edge.a]];
      body.skin.push(edge);
      body.rim.push(edge.a);
    }

    const openWidth = right - left + height * 0.28;
    const looseWidth = regions.reduce((sum, region) => sum + region.right - region.left, 0);
    const restArea = elements.reduce((sum, element) => sum + element.area * 0.5, 0);
    // Leave free volume in the chamber for the material to shear and buckle.
    const packing = rigidPacking(bodies, regions, x, y, spacing, openWidth, (left + right) * 0.5);
    const closedWidth = Math.max(packing ? (1 - PACKED_COMPRESSION) * packing.width : 0.75 * looseWidth,
      restArea / ((floor - roof) * 0.72));
    const spans = spanningConstraints(edges, x, y, spacing);
    const state = { ...mesh, spacing, height, x, y, inverseMass, edges, elements,
      nodeArea, spans, constraints: edges.concat(spans),
      bodies, contourLoops, boundaryIds, restArea, openWidth, closedWidth, floor, roof, packing,
      loaded: false,
      center: (left + right) * 0.5, previousX: x.slice(), previousY: y.slice(), frames: [] };
    state.solver = solverFinalizer ? kernels?.createPressSolver?.(state, FRICTION) : null;
    if (state.solver) solverFinalizer.register(state, state.solver);
    state.frames.push(snapshot(state, openWidth, wallContacts(), contactDigits(state, true)));
    return state;
  }

  function horizontalGap(left, right, x, y, spacing) {
    function extremeAt(body, level, side) {
      let extreme = -Infinity;
      const edges = spacing ? body.bands[Math.floor((level - body.top) / spacing)] ?? [] : body.skin;
      for (const { a, b } of edges) {
        if (level < Math.min(y[a], y[b]) || level > Math.max(y[a], y[b])) continue;
        const px = y[a] === y[b] ? Math.max(side * x[a], side * x[b])
          : side * (x[a] + (x[b] - x[a]) * (level - y[a]) / (y[b] - y[a]));
        extreme = Math.max(extreme, px);
      }
      return extreme;
    }
    let gap = Infinity;
    // Each contour is linear between vertex heights. The minimum gap
    // between the two facing envelopes is attained at one of those heights.
    for (const id of [...left.rim, ...right.rim]) {
      gap = Math.min(gap, -extremeAt(left, y[id], 1) - extremeAt(right, y[id], -1));
    }
    return gap;
  }

  function rigidPacking(bodies, regions, x, y, spacing, openWidth, center) {
    if (!regions.length) return null;
    const leftClearance = [regions[0].left - (center - openWidth * 0.5)];
    for (let index = 1; index < regions.length; index++) {
      if (regions[index - 1].right > regions[index].left) return null;
      const gap = horizontalGap(bodies[index - 1], bodies[index], x, y);
      if (!Number.isFinite(gap)) return null;
      // Leave a subpixel gap at rigid contact so rounding cannot cross the skins.
      leftClearance.push(leftClearance[index - 1] + Math.max(0, gap - CONTACT_CLEARANCE * spacing));
    }
    const rightGap = center + openWidth * 0.5 - regions.at(-1).right;
    const closingTravel = leftClearance.at(-1) + rightGap;
    const rightClearance = leftClearance.map(clearance => closingTravel - clearance);
    return { leftClearance, rightClearance, width: openWidth - closingTravel };
  }

  function placeRigidDigits(state, width) {
    const travel = (state.openWidth - width) * 0.5;
    for (const [index, { ids }] of state.bodies.entries()) {
      const left = travel - state.packing.leftClearance[index];
      const right = state.packing.rightClearance[index] - travel;
      // A jaw can translate a digit once it reaches it, or push it through a
      // chain of neighboring contacts. There is no compression before jamming.
      const shift = Core.clamp(0, left, right);
      for (const id of ids) state.x[id] = state.nodes[id].x + shift;
    }
  }

  function spanningConstraints(edges, x, y, spacing) {
    // Longer constraints transmit load across several cells in each sweep.
    // Every span must follow three existing collinear edges through the material.
    const links = new Map();
    const tolerance = spacing * 1e-6;
    for (const edge of edges) {
      let { a, b } = edge;
      let dx = x[b] - x[a], dy = y[b] - y[a];
      if (dx < -tolerance || (Math.abs(dx) <= tolerance && dy < 0)) {
        [a, b] = [b, a];
        dx = -dx;
        dy = -dy;
      }
      const u = Math.round(dx / spacing), v = Math.round(dy / spacing);
      if ((!u && !v) || Math.abs(dx - u * spacing) > tolerance
        || Math.abs(dy - v * spacing) > tolerance) continue;
      links.set(a * 9 + (u + 1) * 3 + v + 1, { end: b, edge });
    }
    const spans = [];
    for (const [key, first] of links) {
      const a = Math.floor(key / 9), direction = key % 9;
      const second = links.get(first.end * 9 + direction);
      if (!second) continue;
      const third = links.get(second.end * 9 + direction);
      if (!third) continue;
      const b = third.end;
      spans.push({ a, b, restLength: Math.hypot(x[b] - x[a], y[b] - y[a]),
        multiplier: 0, compliance: 0.09, segments: [first.edge, second.edge, third.edge] });
    }
    return spans;
  }

  // Each compliant distance constraint carries an XPBD multiplier for the current step.
  function solveEdges(state) {
    const { x, y, inverseMass } = state;
    for (const edge of state.constraints) {
      const { a, b, restLength, multiplier, compliance } = edge;
      const dx = x[b] - x[a], dy = y[b] - y[a], length = Math.sqrt(dx * dx + dy * dy);
      if (length < 1e-8) continue;
      const change = (restLength - length - compliance * multiplier)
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
        }
      }
    }
  }

  function platenWidth(state, progress) {
    const close = Core.smoothstep(0.07, LOAD_END, progress);
    const open = Core.smoothstep(HOLD_END, 1, progress);
    return state.openWidth - (state.openWidth - state.closedWidth) * (close - open);
  }

  function updateRestLengths(state) {
    for (const edge of state.edges) {
      if (!edge.length) continue;
      let normal = 0, shear = 0, weight = 0;
      for (const element of edge.adjacent) {
        normal += element.area * element.plasticNormal;
        shear += element.area * element.plasticShear;
        weight += element.area;
      }
      normal /= weight;
      shear /= weight;
      const magnitude = Math.sqrt(normal * normal + shear * shear);
      // The trace-free plastic log strain exponentiates to a stretch
      // with unit determinant. Squaring it gives the edge length metric.
      const metric = magnitude > 0
        ? Math.cosh(2 * magnitude)
          + Math.sinh(2 * magnitude) / magnitude * (normal * edge.normal + shear * edge.shear)
        : 1;
      edge.restLength = edge.length * Math.sqrt(metric);
    }
    for (const span of state.spans) {
      span.restLength = span.segments.reduce((length, edge) => length + edge.restLength, 0);
    }
  }

  function measureDeformation(state, x, y, advanceMaterial) {
    const normalAtNode = new Float64Array(x.length), shearAtNode = new Float64Array(x.length);
    let area = 0, invertedElementCount = 0;
    for (const { a, b, c, area: reference, invRest } of state.elements) {
      const dx1 = x[b] - x[a], dy1 = y[b] - y[a];
      const dx2 = x[c] - x[a], dy2 = y[c] - y[a];
      const deformed = dx1 * dy2 - dy1 * dx2;
      area += deformed * 0.5;
      if (deformed <= 0) {
        invertedElementCount++;
        continue;
      }

      // The two components of the trace-free log strain come from the
      // principal stretches of F and the material axes of FᵀF.
      const [r00, r01, r10, r11] = invRest;
      const f00 = dx1 * r00 + dx2 * r10, f01 = dx1 * r01 + dx2 * r11;
      const f10 = dy1 * r00 + dy2 * r10, f11 = dy1 * r01 + dy2 * r11;
      const normal = f00 * f00 + f10 * f10 - f01 * f01 - f11 * f11;
      const shear = 2 * (f00 * f01 + f10 * f11);
      const difference = Math.sqrt(normal * normal + shear * shear);
      if (difference < 1e-12) continue;
      const largestSquared = (f00 * f00 + f10 * f10 + f01 * f01 + f11 * f11 + difference) * 0.5;
      const distortion = Math.log(largestSquared / Math.max(1e-12, deformed / reference)) * 0.5;
      const weight = reference * distortion / difference;
      normalAtNode[a] += weight * normal;
      normalAtNode[b] += weight * normal;
      normalAtNode[c] += weight * normal;
      shearAtNode[a] += weight * shear;
      shearAtNode[b] += weight * shear;
      shearAtNode[c] += weight * shear;
    }

    // Recover the strain over each vertex patch so small cut triangles
    // cannot dominate the local material response or the strain colors.
    for (let id = 0; id < x.length; id++) {
      if (!state.nodeArea[id]) continue;
      normalAtNode[id] /= state.nodeArea[id];
      shearAtNode[id] /= state.nodeArea[id];
    }
    const strain = new Float32Array(state.elements.length);
    let elasticIntegral = 0, plasticIntegral = 0, maximumElasticStrain = 0;
    let yieldingElementCount = 0, plasticElementCount = 0;
    for (const [index, element] of state.elements.entries()) {
      const { a, b, c, area } = element;
      const normal = (normalAtNode[a] + normalAtNode[b] + normalAtNode[c]) / 3 - element.plasticNormal;
      const shear = (shearAtNode[a] + shearAtNode[b] + shearAtNode[c]) / 3 - element.plasticShear;
      const trial = Math.sqrt(normal * normal + shear * shear);
      const yieldLimit = YIELD_DISTORTION + HARDENING * element.hardening;
      let increment = 0;
      if (advanceMaterial && trial > yieldLimit) {
        // Radial return in normalized deviatoric stress. Elastic unloading
        // leaves the plastic strain tensor and hardening variable intact.
        increment = (trial - yieldLimit) / (1 + HARDENING);
        element.plasticNormal += normal * increment / trial;
        element.plasticShear += shear * increment / trial;
        element.hardening += increment;
        yieldingElementCount++;
      }
      if (element.hardening > 0) plasticElementCount++;
      strain[index] = trial - increment;
      elasticIntegral += area * strain[index] * 0.5;
      plasticIntegral += area * element.hardening * 0.5;
      maximumElasticStrain = Math.max(maximumElasticStrain, strain[index]);
    }
    if (yieldingElementCount) updateRestLengths(state);
    const referenceArea = Math.max(state.restArea, 1e-12);
    return { strain, maximumElasticStrain, yieldingElementCount, plasticElementCount,
      meanElasticStrain: elasticIntegral / referenceArea, meanPlasticStrain: plasticIntegral / referenceArea,
      areaRatio: area / referenceArea, invertedElementCount };
  }

  function wallContacts() {
    return Array.from({ length: 2 }, () => ({ body: new Set(), reaction: 0, moment: 0 }));
  }

  function snapshot(state, width, walls, pairs, advanceMaterial = false) {
    const material = measureDeformation(state, state.x, state.y, advanceMaterial);
    const floorContactCount = state.bodies.filter(body =>
      body.rim.some(id => state.y[id] >= state.floor - state.spacing * 1e-4)).length;
    return { x: state.x.slice(), y: state.y.slice(), width, pairs,
      loaded: state.loaded, floorContactCount, ...material,
      walls: walls.map(({ body, reaction, moment }) =>
        ({ bodies: [...body], reaction, y: reaction > 0 ? moment / reaction : null })) };
  }

  function projectRowContact(state, width, x = state.x, y = state.y) {
    if (!state.packing) return;
    const { spacing, center, bodies } = state;
    const clearance = Math.min(CONTACT_CLEARANCE * spacing, width / (4 * bodies.length));
    for (const body of bodies) indexSkin({ x, y, spacing }, body);
    const gaps = [];
    for (let index = 1; index < bodies.length; index++) {
      const left = bodies[index - 1], right = bodies[index];
      const gap = right.left >= left.right + clearance
        ? right.left - left.right : horizontalGap(left, right, x, y, spacing);
      gaps.push(gap);
    }
    if (!gaps.some(gap => gap < 0)) return;

    const leftWall = center - width * 0.5, rightWall = center + width * 0.5;
    const length = bodies.length;
    // These signed gaps enforce unilateral contact along every shared
    // horizontal slice. Take up the gaps by translation where possible.
    // If the row cannot fit by translation alone, admit an axial squeeze
    // of just the required size. A positive scale preserves mesh orientation.
    let scale = 1;
    for (let first = 0; first < length; first++) {
      let gap = 0;
      for (let last = first; last < length; last++) {
        if (last > first) gap += gaps[last - 1];
        const span = bodies[last].right - bodies[first].left - gap;
        if (span > 0) scale = Math.min(scale, (width - (last - first) * clearance) / span);
      }
    }

    const upper = new Float64Array(length);
    for (let i = length - 1; i >= 0; i--) {
      const limit = rightWall - (center + scale * (bodies[i].right - center));
      upper[i] = i === length - 1 ? limit : Math.min(limit, upper[i + 1] + scale * gaps[i] - clearance);
    }
    let shift = 0;
    for (const [i, body] of bodies.entries()) {
      const limit = leftWall - (center + scale * (body.left - center));
      const lower = i === 0 ? limit : Math.max(limit, shift - scale * gaps[i - 1] + clearance);
      shift = Core.clamp(0, lower, upper[i]);
      for (const id of body.ids) x[id] = center + scale * (x[id] - center) + shift;
    }
  }

  function keepElementsOriented(state, width, referenceWidth, fromX, fromY, x, y) {
    const inverted = ({ a, b, c }) =>
      (x[b] - x[a]) * (y[c] - y[a]) <= (y[b] - y[a]) * (x[c] - x[a]);
    if (!state.elements.some(inverted)) return;

    const scale = Math.min(1, width / referenceWidth);
    const baseX = fromX.map(value => state.center + scale * (value - state.center));
    // First backtrack only the vertices of incompatible elements toward
    // the previous feasible shape, capped by the current platen opening.
    for (let pass = 0; pass < 16; pass++) {
      let repaired = false;
      for (const element of state.elements) {
        if (!inverted(element)) continue;
        for (const id of [element.a, element.b, element.c]) {
          x[id] += (baseX[id] - x[id]) * 0.25;
          y[id] += (fromY[id] - y[id]) * 0.25;
        }
        repaired = true;
      }
      if (!repaired) return;
    }

    let fraction = 1;
    for (const { a, b, c, area } of state.elements) {
      const ux = baseX[b] - baseX[a], uy = fromY[b] - fromY[a];
      const vx = baseX[c] - baseX[a], vy = fromY[c] - fromY[a];
      const dux = x[b] - x[a] - ux, duy = y[b] - y[a] - uy;
      const dvx = x[c] - x[a] - vx, dvy = y[c] - y[a] - vy;
      const start = ux * vy - uy * vx;
      const linear = ux * dvy + dux * vy - uy * dvx - duy * vx;
      const quadratic = dux * dvy - duy * dvx;
      const minimumArea = Math.min(0.04 * area, 0.9 * start);
      // The signed area along a straight search direction is quadratic.
      // Check its interior minimum as well as the endpoint.
      const minimumAt = quadratic > 0
        ? Core.clamp(-linear / (2 * quadratic), 0, fraction)
        : fraction;
      let high = minimumAt;
      if (start + high * (linear + high * quadratic) >= minimumArea) continue;

      let low = 0;
      for (let i = 0; i < 12; i++) {
        const t = (low + high) * 0.5;
        if (start + t * (linear + t * quadratic) >= minimumArea) low = t;
        else high = t;
      }
      fraction = low;
    }
    if (fraction === 1) return;
    for (let id = 0; id < x.length; id++) {
      x[id] = baseX[id] + fraction * (x[id] - baseX[id]);
      y[id] = fromY[id] + fraction * (y[id] - fromY[id]);
    }
  }

  function solveReferenceStep(state, width, walls) {
    for (const edge of state.constraints) edge.multiplier = 0;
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
  }

  function solveFrame(state, step) {
    const { x, y, previousX, previousY } = state;
    const width = platenWidth(state, step / STEPS);
    let referenceWidth = state.frames.at(-1).width;
    if (state.packing && !state.loaded) {
      placeRigidDigits(state, Math.max(width, state.packing.width));
      if (width >= state.packing.width) {
        state.frames.push(snapshot(state, width, wallContacts(), contactDigits(state, true)));
        return;
      }
      state.loaded = true;
      referenceWidth = state.packing.width;
    }
    // Warm-start from the previous contact equilibrium. These coordinates
    // also anchor incremental friction. No velocity is carried into a new load step.
    previousX.set(x);
    previousY.set(y);
    const walls = wallContacts();
    if (state.solver) state.solver.step(state, width, ITERATIONS, walls);
    else solveReferenceStep(state, width, walls);
    // Commit the contact-feasible configuration before updating material history.
    keepElementsOriented(state, width, referenceWidth, previousX, previousY, x, y);
    projectRowContact(state, width);
    state.frames.push(snapshot(state, width, walls, contactDigits(state, true), true));
  }

  function frameAt(state, progress) {
    const target = Core.clamp(progress) * STEPS;
    const first = Math.floor(target), last = Math.ceil(target);
    while (state.frames.length <= last) solveFrame(state, state.frames.length);
    const a = state.frames[first], b = state.frames[last];
    if (first === last) return a;
    const t = target - first;
    const mix = (from, to) => from + (to - from) * t;
    const x = a.x.map((value, id) => mix(value, b.x[id]));
    const y = a.y.map((value, id) => mix(value, b.y[id]));
    const width = mix(a.width, b.width);
    if (state.packing && (a.loaded || b.loaded)) {
      keepElementsOriented(state, width, a.width, a.x, a.y, x, y);
      projectRowContact(state, width, x, y);
    }
    return { ...a, x, y, width,
      strain: a.strain.map((value, index) => mix(value, b.strain[index])),
      meanElasticStrain: mix(a.meanElasticStrain, b.meanElasticStrain),
      maximumElasticStrain: mix(a.maximumElasticStrain, b.maximumElasticStrain),
      meanPlasticStrain: mix(a.meanPlasticStrain, b.meanPlasticStrain),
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

  function strainColor(colors, fraction, alpha = 0.82) {
    if (fraction < 0.5) return mixColor(colors.rampLow, colors.rampNeutral, fraction * 2, alpha);
    return mixColor(colors.rampNeutral, colors.rampHigh, (fraction - 0.5) * 2, alpha);
  }

  function paintMaterial(ctx, state, frame, colors) {
    const buckets = Array.from({ length: 12 }, () => new Path2D());
    for (const [index, { a, b, c }] of state.elements.entries()) {
      const fraction = Core.clamp(frame.strain[index] / STRAIN_SCALE);
      const path = buckets[Math.round(fraction * (buckets.length - 1))];
      path.moveTo(frame.x[a], frame.y[a]);
      path.lineTo(frame.x[b], frame.y[b]);
      path.lineTo(frame.x[c], frame.y[c]);
      path.closePath();
    }
    buckets.forEach((path, level) => {
      const fraction = level / (buckets.length - 1);
      ctx.fillStyle = strainColor(colors, fraction, 0.55 + fraction * 0.40);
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
    const { mask, progress, ctx, fg, geometry, w, h } = env;
    let state = scenes.get(mask);
    if (!state) {
      state = create(mask, Math.max(3.4, mask.bounds.height / 32));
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

    const platenContactCount = frame.walls.slice(0, 2).filter(wall => wall.reaction > 0).length;
    const phase = progress <= HOLD_END ? (platenContactCount ? "UNDER LOAD" : "PLATEN APPROACH")
      : platenContactCount ? "UNLOADING" : "RELEASED";
    const values = {
      solverBackend: state.solver?.backend ?? "javascript",
      deformationModel: "quasi-static-elastoplastic-contact",
      contactModel: "unilateral-boundary-contact-with-friction",
      phase,
      numeralCount: state.bodies.length,
      numeralContactCount: frame.pairs.length,
      numeralContactPairs: frame.pairs.map(({ a, b }) => `${a + 1}–${b + 1}`),
      floorContactCount: frame.floorContactCount,
      maximumContactPenetrationPx: Math.max(0, ...frame.pairs.map(pair => pair.depth)),
      platenContactCount,
      contactArrowCount,
      platenReactions: frame.walls.slice(0, 2).map(wall => wall.reaction / state.spacing),
      meanElasticStrain: frame.meanElasticStrain,
      maximumElasticStrain: frame.maximumElasticStrain,
      meanPlasticStrain: frame.meanPlasticStrain,
      yieldingElementCount: frame.yieldingElementCount,
      plasticElementCount: frame.plasticElementCount,
      elementCount: state.elements.length,
      areaRatio: frame.areaRatio,
      invertedElementCount: frame.invertedElementCount,
      apparatus
    };
    const legend = Forces.legend({
      title: "Elastic distortion",
      stops: [[0, strainColor(colors, 0)], [0.5, strainColor(colors, 0.5)], [1, strainColor(colors, 1)]],
      ticks: ["0", `${50 * STRAIN_SCALE}%`, `≥ ${100 * STRAIN_SCALE}%`]
    }, colors, "Left platen reaction", "Right platen reaction");
    return { values, legend,
      readout: `OPPOSED-PLATEN HORIZONTAL HYDRAULIC PRESS · ${phase}\n`
        + `${values.floorContactCount} FLOOR · ${values.numeralContactCount} NUMERAL · ${values.platenContactCount} PLATEN CONTACTS\n`
        + `MEAN ELASTIC ${(100 * frame.meanElasticStrain).toFixed(1)}% · MEAN PLASTIC ${(100 * frame.meanPlasticStrain).toFixed(1)}%` };
  }

  return { create, frameAt, draw };
});
