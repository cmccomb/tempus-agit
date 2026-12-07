(function (root, factory) {
  const flow = factory();
  if (typeof module === "object" && module.exports) module.exports = flow;
  else root.TwoPhaseFlow = flow;
})(globalThis, function () {
  "use strict";

  const atmospherePa = 101325;
  const waterDensity = 997;
  const airConstant = 287.05 * 293.15;
  const tiny = 1e-9;
  const clamp = (n, low, high) => Math.max(low, Math.min(high, n));
  const dirs = { left: 0, right: 1, top: 2, bottom: 3 };

  function create({ columns, rows, dx, dy = dx, active, fill, gasPressurePa, gravity = 9.81,
    drag = 0, viscosity = 0, maximumIterations = 100, movingMask = false }) {
    const size = columns * rows;
    const cellVolume = dx * dy; // Per metre out of the plane.
    const cells = () => new Float64Array(size);
    const water = cells();
    const gasMass = cells();
    const pressure = cells();
    const u = new Float64Array((columns + 1) * rows);
    const v = new Float64Array(columns * (rows + 1));
    for (let i = 0; i < size; i++) {
      if (!active[i]) continue;
      water[i] = clamp(typeof fill === "number" ? fill : fill?.[i] ?? 0, 0, 1);
      pressure[i] = (typeof gasPressurePa === "number" ? gasPressurePa : gasPressurePa?.[i]) ?? atmospherePa;
      gasMass[i] = (1 - water[i]) * cellVolume * pressure[i] / airConstant;
    }
    const face = [];
    const cellFaces = new Int32Array(size * 4);
    function add(a, b, axis, index, distance, area) {
      const faceIndex = face.length;
      face.push({ a, b, axis, index, distance, area });
      if (a >= 0) cellFaces[a * 4 + axis * 2 + 1] = faceIndex;
      if (b >= 0) cellFaces[b * 4 + axis * 2] = faceIndex;
    }
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x <= columns; x++) {
        const cell = y * columns + x;
        add(x ? cell - 1 : -1, x < columns ? cell : -1, 0, y * (columns + 1) + x, dx, dy);
      }
    }
    for (let y = 0; y <= rows; y++) {
      for (let x = 0; x < columns; x++) {
        const cell = y * columns + x;
        add(y ? cell - columns : -1, y < rows ? cell : -1, 1, cell, dy, dx);
      }
    }
    const faces = () => new Float64Array(face.length);
    return {
      columns, rows, dx, dy, cellVolume, active, water, gasMass, pressure, u, v, face, cellFaces,
      time: 0, waterIn: 0, waterOut: 0, gasIn: 0, gasOut: 0, pressureIterations: 0, maximumSpeed: 0,
      gravity, drag, viscosity, maximumIterations, movingMask,
      predicted: faces(), conductance: faces(), flux: faces(), waterFlux: faces(), gasFlux: faces(),
      overfull: [], waterQueued: new Uint8Array(size), waterPasses: new Uint8Array(size),
      flatVelocity: faces(), open: new Uint8Array(face.length), byFace: new Map(), portFlows: new Map(),
      indices: [], interiorFaces: [], wetted: cells(), density: cells(), gasDensity: cells(),
      divergence: cells(), diagonal: cells(), rhs: cells(), guess: cells(),
      residual: cells(), direction: cells(), product: cells(), donor: cells(), receiver: cells(),
      inversePivot: cells(), triangular: cells(), east: cells(), south: cells(),
      forwardWest: cells(), forwardNorth: cells(), backwardEast: cells(), backwardSouth: cells()
    };
  }

  function inventory(state) {
    let waterVolume = 0;
    let gasMass = 0;
    for (let i = 0; i < state.active.length; i++) {
      if (!state.active[i]) continue;
      waterVolume += state.water[i] * state.cellVolume;
      gasMass += state.gasMass[i];
    }
    return { waterVolume, gasMass, waterIn: state.waterIn, waterOut: state.waterOut,
      gasIn: state.gasIn, gasOut: state.gasOut };
  }

  function stableDt(state, ceiling = 0.025) {
    const d = Math.min(state.dx, state.dy);
    const transport = d / Math.max(1e-4, state.maximumSpeed + Math.sqrt(Math.abs(state.gravity) * d));
    const viscosity = state.viscosity > 0 ? 0.24 * d * d / state.viscosity : Infinity;
    return Math.min(ceiling, 0.38 * transport, viscosity);
  }

  function configure(state, ports) {
    const { active, water, gasMass, pressure, cellVolume, indices, wetted,
      gasDensity, density, byFace, portFlows } = state;
    byFace.clear();
    portFlows.clear();
    indices.length = 0;
    for (let i = 0; i < active.length; i++) {
      if (!active[i]) continue;
      indices.push(i);
      const air = 1 - water[i];
      // Keep the water pressure multiplier in fully wet cells. Gas-bearing
      // cell pressure follows the independently transported gas inventory.
      const densityEOS = gasMass[i] / (Math.max(air, tiny) * cellVolume);
      if (air > 1e-5 && densityEOS > tiny) pressure[i] = densityEOS * airConstant;
      gasDensity[i] = air > 1e-5 ? Math.max(0, densityEOS) : pressure[i] / airConstant;
      density[i] = water[i] * waterDensity + air * Math.max(0.05, gasDensity[i]);
      wetted[i] = air > 1e-5 ? air : 0;
    }
    for (const port of ports) {
      if (!active[port.cell]) continue;
      const faceIndex = state.cellFaces[4 * port.cell + dirs[port.direction]];
      const { a, b } = state.face[faceIndex];
      if (active[a] && active[b]) continue;
      if (port.gasOnly && water[port.cell] >= (port.wetThreshold ?? 0.12)) continue;
      byFace.set(faceIndex, port);
      portFlows.set(port, { water: 0, gas: 0 });
    }
  }

  function portResistance(port, waterFraction) {
    const resistance = port.resistance ?? 0;
    return port.gasOnly ? resistance / Math.max(0.02, 1 - waterFraction) : resistance;
  }

  function predictedMomentum(state, dt, wallU, wallV) {
    const { face, active, u, v, flatVelocity, predicted, cellFaces, open, byFace } = state;
    const damp = Math.exp(-state.drag * dt);
    for (let k = 0; k < face.length; k++) {
      const { axis, index } = face[k];
      flatVelocity[k] = (axis ? v : u)[index];
    }
    function velocity(cell, axis) {
      if (cell < 0 || !active[cell]) return 0;
      const i = 4 * cell + axis * 2;
      return (flatVelocity[cellFaces[i]] + flatVelocity[cellFaces[i + 1]]) * 0.5;
    }
    for (let k = 0; k < face.length; k++) {
      const { a, b, axis, index, distance } = face[k];
      const aOpen = active[a];
      const bOpen = active[b];
      const port = byFace.get(k);
      if (aOpen && bOpen) {
        open[k] = 1;
        const normal = flatVelocity[k];
        const upwind = normal >= 0 ? a : b;
        const axial = state.face[cellFaces[upwind * 4 + axis * 2 + (normal < 0 ? 1 : 0)]];
        const adjacent = axis ? v[axial.index] : u[axial.index];
        const along = -Math.abs(normal) * (normal - adjacent) / (axis ? state.dy : state.dx);
        const transverse = 0.5 * (velocity(a, 1 - axis) + velocity(b, 1 - axis));
        const offset = (transverse >= 0 ? -1 : 1) * (axis ? 1 : state.columns);
        const transverseFace = active[a + offset] && active[b + offset]
          && (axis ? Math.floor((a + offset) / state.columns) === Math.floor(a / state.columns) : true)
          ? cellFaces[(a + offset) * 4 + axis * 2 + 1] : -1;
        const other = transverseFace >= 0 ? flatVelocity[transverseFace] : normal;
        const across = -Math.abs(transverse) * (normal - other) / (axis ? state.dx : state.dy);
        const laplace = (adjacent - normal) / (axis ? state.dy ** 2 : state.dx ** 2)
          + (other - normal) / (axis ? state.dx ** 2 : state.dy ** 2);
        predicted[k] = damp * normal + dt * (along + across + state.viscosity * laplace + (axis ? state.gravity : 0));
      } else if (port) {
        const inward = aOpen ? -1 : 1;
        const cell = aOpen ? a : b;
        const inertia = state.density[cell] * distance * 0.5 / dt;
        const mobility = inertia / (inertia + portResistance(port, state.water[cell]));
        open[k] = Number.isFinite(port.velocity) ? 2 : 1;
        predicted[k] = open[k] === 2 ? inward * port.velocity
          : mobility * (damp * flatVelocity[k] + (axis ? state.gravity * dt : 0));
      } else {
        open[k] = 0;
        predicted[k] = (axis ? wallV : wallU)?.[index] ?? 0;
      }
    }
  }

  function pressureImpulse(body, gauge, dt) {
    let x = 0, y = 0, torque = 0;
    for (const { cell, gx, gy, spin } of body.faces) {
      x += gauge[cell] * gx;
      y += gauge[cell] * gy;
      torque += gauge[cell] * spin;
    }
    return { x: dt * x / body.mass, y: dt * y / body.mass, spin: dt * torque / body.inertia };
  }

  function project(state, dt, rigidBodies) {
    const { active, indices, face, density, pressure, wetted, open, byFace, predicted,
      conductance, divergence, diagonal, rhs, guess, residual, direction, product,
      donor: preconditioned, interiorFaces, inversePivot, triangular, east, south, columns,
      forwardWest, forwardNorth, backwardEast, backwardSouth } = state;
    const { cellVolume } = state;
    divergence.fill(0);
    conductance.fill(0);
    interiorFaces.length = 0;
    east.fill(0);
    south.fill(0);
    inversePivot.fill(0);
    diagonal.fill(0);
    rhs.fill(0);
    for (let k = 0; k < face.length; k++) {
      const { a, b, distance, area } = face[k];
      const aOpen = active[a];
      const bOpen = active[b];
      if (!aOpen && !bOpen) continue;
      const port = byFace.get(k);
      const cell = aOpen ? a : b;
      const flux = predicted[k] * area;
      if (aOpen) divergence[a] += flux;
      if (bOpen) divergence[b] -= flux;
      conductance[k] = 0;
      if (open[k] !== 1) continue;
      const correction = aOpen && bOpen ? dt / ((density[a] + density[b]) * 0.5 * distance)
        : 1 / (density[cell] * distance * 0.5 / dt + portResistance(port, state.water[cell]));
      conductance[k] = correction * area;
      if (aOpen && bOpen) {
        interiorFaces.push(k);
        (face[k].axis ? south : east)[a] = -conductance[k];
      }
      if (aOpen) diagonal[a] += conductance[k];
      if (bOpen) diagonal[b] += conductance[k];
      if (port) rhs[cell] += conductance[k] * (port.pressurePa - atmospherePa);
    }
    for (const i of indices) {
      const storage = wetted[i] * cellVolume / (dt * Math.max(1000, pressure[i]));
      diagonal[i] += storage;
      const old = pressure[i] - atmospherePa;
      rhs[i] += storage * old - divergence[i];
      guess[i] = old;
    }
    // Modified incomplete Cholesky on the five-point stencil. This preserves
    // the near-null pressure mode in low-Mach air, where diagonal-only PCG
    // leaves small divergence errors large enough to corrupt gas transport.
    for (const i of indices) {
      const l = i - 1;
      const t = i - columns;
      const left = l >= 0 ? east[l] * inversePivot[l] : 0;
      const top = t >= 0 ? south[t] * inversePivot[t] : 0;
      const correction = (left ? left * south[l] * inversePivot[l] : 0)
        + (top ? top * east[t] * inversePivot[t] : 0);
      const pivot = diagonal[i] - left * left - top * top - 0.97 * correction;
      const inverse = 1 / Math.sqrt(Math.max(tiny, pivot < 0.25 * diagonal[i] ? diagonal[i] : pivot));
      inversePivot[i] = inverse;
      forwardWest[i] = left;
      forwardNorth[i] = top;
      backwardEast[i] = east[i] * inverse;
      backwardSouth[i] = south[i] * inverse;
    }
    function precondition() {
      for (const i of indices) {
        let value = residual[i];
        if (forwardWest[i]) value -= forwardWest[i] * triangular[i - 1];
        if (forwardNorth[i]) value -= forwardNorth[i] * triangular[i - columns];
        triangular[i] = value * inversePivot[i];
      }
      for (let k = indices.length - 1; k >= 0; k--) {
        const i = indices[k];
        let value = triangular[i];
        if (backwardEast[i]) value -= backwardEast[i] * preconditioned[i + 1];
        if (backwardSouth[i]) value -= backwardSouth[i] * preconditioned[i + columns];
        preconditioned[i] = value * inversePivot[i];
      }
    }

    function apply(x, out) {
      for (const i of indices) out[i] = diagonal[i] * x[i];
      for (const k of interiorFaces) {
        const { a, b } = face[k];
        const coeff = conductance[k];
        out[a] -= coeff * x[b];
        out[b] -= coeff * x[a];
      }
      // Rigid-body momentum contributes a symmetric low-rank term to the
      // pressure equation. A pressure impulse moves the impermeable face
      // and changes the same cell flux that generated the impulse.
      for (const body of rigidBodies) {
        const impulse = pressureImpulse(body, x, dt);
        for (const { cell, gx, gy, spin } of body.faces) {
          out[cell] += gx * impulse.x + gy * impulse.y + spin * impulse.spin;
        }
      }
    }
    apply(guess, product);
    let rr = 0;
    let source = 0;
    for (const i of indices) {
      residual[i] = rhs[i] - product[i];
      source += rhs[i] ** 2 / Math.max(tiny, diagonal[i]);
    }
    precondition();
    for (const i of indices) {
      direction[i] = preconditioned[i];
      rr += residual[i] * preconditioned[i];
    }
    let iteration = 0;
    const threshold = Math.max(1e-14, source * 1e-12);
    for (; iteration < state.maximumIterations && rr > threshold; iteration++) {
      apply(direction, product);
      let denominator = 0;
      for (const i of indices) denominator += direction[i] * product[i];
      if (!(denominator > tiny * tiny)) break;
      const step = rr / denominator;
      let nextRR = 0;
      for (const i of indices) {
        guess[i] += step * direction[i];
        residual[i] -= step * product[i];
      }
      precondition();
      for (const i of indices) nextRR += residual[i] * preconditioned[i];
      const ratio = nextRR / rr;
      for (const i of indices) direction[i] = preconditioned[i] + ratio * direction[i];
      rr = nextRR;
    }
    state.pressureIterations = iteration;
    state.pressureResidual = Math.sqrt(rr / Math.max(source, 1e-14));
    state.maximumSpeed = 0;
    divergence.fill(0);
    for (const i of indices) pressure[i] = atmospherePa + guess[i];
    for (const body of rigidBodies) {
      const impulse = pressureImpulse(body, guess, dt);
      body.vx += impulse.x;
      body.vy += impulse.y;
      body.spin += impulse.spin;
      body.load = { x: impulse.x * body.mass / dt, y: impulse.y * body.mass / dt,
        torque: impulse.spin * body.inertia / dt };
      for (const { index, axis, rx, ry } of body.faces) {
        predicted[index] = axis ? body.vy + body.spin * rx : body.vx - body.spin * ry;
      }
    }
    for (let k = 0; k < face.length; k++) {
      const { a, b, axis, index, area } = face[k];
      const port = byFace.get(k);
      const outside = port ? port.pressurePa - atmospherePa : 0;
      let speed = predicted[k];
      if (conductance[k]) {
        const difference = (active[b] ? guess[b] : outside) - (active[a] ? guess[a] : outside);
        speed -= conductance[k] / area * difference;
      }
      (axis ? state.v : state.u)[index] = speed;
      if (open[k]) state.maximumSpeed = Math.max(state.maximumSpeed, Math.abs(speed));
      state.flux[k] = open[k] ? speed * dt * area : 0;
      if (active[a]) divergence[a] += speed * area;
      if (active[b]) divergence[b] -= speed * area;
    }
    state.maximumDivergence = 0;
    for (const i of indices) {
      state.maximumDivergence = Math.max(state.maximumDivergence, Math.abs(divergence[i]) / cellVolume);
    }
  }

  function transport(state) {
    const { face, active, indices, water, gasMass, gasDensity, cellVolume, byFace, portFlows,
      flux, waterFlux, gasFlux, donor, receiver } = state;
    donor.fill(0);
    for (let k = 0; k < face.length; k++) {
      if (!flux[k]) {
        waterFlux[k] = 0;
        continue;
      }
      const { a, b, axis } = face[k];
      const port = byFace.get(k);
      const positive = flux[k] >= 0;
      const from = positive ? a : b;
      const to = positive ? b : a;
      const source = active[from];
      let phase = source ? clamp(water[from], 0, 1) : port?.fill ?? 0;
      if (source && active[to]) {
        const upstreamFace = face[state.cellFaces[from * 4 + 2 * axis + (positive ? 0 : 1)]];
        const upstream = positive ? upstreamFace.a : upstreamFace.b;
        if (active[upstream]) {
          const left = phase - water[upstream];
          const right = water[to] - phase;
          // Monotone reconstruction sharpens the interface without creating
          // new extrema, and the same face flux updates both cells.
          if (left * right > 0) phase += 0.5 * Math.sign(left) *
            Math.min(2 * Math.abs(left), 2 * Math.abs(right), 0.5 * Math.abs(left + right));
        }
      }
      if (port?.gasOnly) phase = 0;
      phase = clamp(phase, 0, 1);
      waterFlux[k] = flux[k] * phase;
      if (source) donor[from] += Math.abs(waterFlux[k]);
    }
    for (const i of indices) donor[i] = Math.min(1, water[i] * cellVolume / Math.max(1e-28, donor[i]));
    for (let k = 0; k < face.length; k++) {
      const { a, b } = face[k];
      const from = flux[k] >= 0 ? a : b;
      if (active[from]) waterFlux[k] *= donor[from];
    }
    // Cancel just enough incoming transfer to respect capacity. A cancelled
    // transfer restores water to its donor, so revisit that cell if needed.
    // No cell inventory is clipped or changed apart from shared face fluxes.
    const { overfull, waterQueued, waterPasses, cellFaces } = state;
    const tolerance = cellVolume * 1e-10;
    overfull.length = 0;
    waterQueued.fill(0);
    waterPasses.fill(0);
    const capacity = i => cellVolume * Math.max(state.movingMask ? Math.min(1, water[i]) : 0,
      gasMass[i] > 1e-10 ? 1 - 1e-7 : 1);
    for (const i of indices) receiver[i] = water[i] * cellVolume;
    for (let k = 0; k < face.length; k++) {
      const amount = waterFlux[k];
      if (!amount) continue;
      const { a, b } = face[k];
      if (active[a]) receiver[a] -= amount;
      if (active[b]) receiver[b] += amount;
    }
    for (const i of indices) {
      if (receiver[i] <= capacity(i) + tolerance) continue;
      overfull.push(i);
      waterQueued[i] = 1;
    }
    for (let j = 0; j < overfull.length; j++) {
      const i = overfull[j];
      waterQueued[i] = 0;
      // A moving mask can generate an almost full cycle of cells. When a
      // cell is revisited, cancel its offending transfer in full instead
      // of sending a tiny excess around the cycle indefinitely.
      const breakCycle = state.movingMask && waterPasses[i]++ >= 2;
      let excess = receiver[i] - capacity(i);
      for (let dir = 0; dir < 4 && excess > tolerance; dir++) {
        const k = cellFaces[i * 4 + dir];
        const { a, b } = face[k];
        const sign = i === b ? 1 : -1;
        const incoming = sign * waterFlux[k];
        if (incoming <= tolerance) continue;
        const correction = breakCycle ? incoming : Math.min(incoming, excess);
        waterFlux[k] -= sign * correction;
        receiver[i] -= correction;
        excess -= correction;
        const from = sign === 1 ? a : b;
        if (!active[from]) continue;
        receiver[from] += correction;
        if (receiver[from] <= capacity(from) + tolerance || waterQueued[from]) continue;
        waterQueued[from] = 1;
        overfull.push(from);
      }
    }
    donor.fill(0);
    for (let k = 0; k < face.length; k++) {
      if (!flux[k]) {
        gasFlux[k] = 0;
        continue;
      }
      const { a, b } = face[k];
      const port = byFace.get(k);
      const from = flux[k] >= 0 ? a : b;
      const source = active[from];
      const density = source ? gasDensity[from] : (port?.pressurePa ?? atmospherePa) / airConstant;
      const volume = source ? flux[k] - waterFlux[k] : flux[k] * (port?.gasOnly ? 1 : 1 - (port?.fill ?? 0));
      gasFlux[k] = volume * density;
      if (source) donor[from] += Math.abs(gasFlux[k]);
    }
    for (const i of indices) donor[i] = Math.min(1, gasMass[i] / Math.max(1e-28, donor[i]));
    for (let k = 0; k < face.length; k++) {
      if (!flux[k]) continue;
      const { a, b } = face[k];
      const from = flux[k] >= 0 ? a : b;
      const amount = waterFlux[k];
      const air = gasFlux[k] * (active[from] ? donor[from] : 1);
      if (active[a]) {
        water[a] -= amount / cellVolume;
        gasMass[a] -= air;
      }
      if (active[b]) {
        water[b] += amount / cellVolume;
        gasMass[b] += air;
      }
      const port = byFace.get(k);
      if (port) {
        const sign = active[a] ? -1 : 1;
        const waterIn = sign * amount;
        const gasIn = sign * air;
        state.waterIn += Math.max(0, waterIn);
        state.waterOut += Math.max(0, -waterIn);
        state.gasIn += Math.max(0, gasIn);
        state.gasOut += Math.max(0, -gasIn);
        const volume = portFlows.get(port);
        volume.water += waterIn;
        volume.gas += gasIn;
      }
    }
    let excessiveWater = 0;
    for (const i of indices) excessiveWater = Math.max(excessiveWater, water[i] - 1, -water[i]);
    state.fractionError = excessiveWater;
  }

  function step(state, dt, { ports = [], wallU, wallV, rigidBodies = [] } = {}) {
    if (!(dt > 0) || !Number.isFinite(dt)) throw new RangeError("A finite positive timestep is required");
    configure(state, ports);
    predictedMomentum(state, dt, wallU, wallV);
    project(state, dt, rigidBodies);
    transport(state);
    state.time += dt;
  }

  return { create, step, stableDt, inventory, atmospherePa, waterDensity, airConstant };
});
