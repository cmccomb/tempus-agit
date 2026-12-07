(function (root, factory) {
  const pressure = factory();
  if (typeof module === "object" && module.exports) module.exports = pressure;
  else root.TankALEPressure = pressure;
})(globalThis, function () {
  "use strict";

  const atmosphere = 101325;
  const waterDensity = 997;
  const airRT = 287.05 * 293.15;
  const tiny = 1e-12;

  function create({ columns, rows, active, areaOld, area, water, waterVolume, gasMass, pressure,
    faces, maximumIterations = 100 }) {
    const cell = () => new Float64Array(active.length);
    const count = faces.length;
    const values = {
      columns, rows, active, areaOld, area, water, waterVolume, gasMass, pressure, faces, maximumIterations,
      indices: Array.from(active.keys()).filter(i => active[i]),
      interior: Array.from(faces.keys()).filter(i => faces[i].b >= 0),
      faceA: Int32Array.from(faces, face => face.a),
      faceB: Int32Array.from(faces, face => face.b),
      bodyFaces: [],
      density: cell(), storage: cell(), compressibilityDefect: cell(), gcl: cell(),
      divergence: cell(), diagonal: cell(), bodyDiagonal: cell(), rhs: cell(),
      guess: cell(), residual: cell(), z: cell(), direction: cell(), product: cell(),
      inverse: cell(), triangle: cell(), west: cell(), north: cell(), east: cell(), south: cell(),
      predicted: new Float64Array(count), conductance: new Float64Array(count)
    };
    return values;
  }

  function movingWall(face) {
    return Number.isInteger(face.body) && face.body >= 0;
  }

  function bodySpeed(body, face) {
    return face.gx * body.vx + face.gy * body.vy + face.spin * body.omega;
  }

  function momentum(faces, pressure, body, dt) {
    let x = 0, y = 0, torque = 0;
    for (const face of faces) {
      const p = pressure[face.a];
      x += face.gx * p;
      y += face.gy * p;
      torque += face.spin * p;
    }
    return { x, y, torque, vx: dt * x / body.mass, vy: dt * y / body.mass, omega: dt * torque / body.inertia };
  }

  function assemble(s, dt, bodies, coupleBodies, guessPressure) {
    const { active, areaOld, area, water, waterVolume, gasMass, pressure, faces,
      indices, bodyFaces, columns, density, storage, compressibilityDefect,
      gcl, divergence, diagonal, bodyDiagonal, rhs, guess, east, south, predicted, conductance } = s;
    bodyFaces.length = bodies.length;
    for (let i = 0; i < bodies.length; i++) bodyFaces[i] = [];
    gcl.fill(0);
    divergence.fill(0);
    diagonal.fill(0);
    bodyDiagonal.fill(0);
    rhs.fill(0);
    east.fill(0);
    south.fill(0);
    conductance.fill(0);
    let minimumAreaRatio = Infinity;

    for (const i of indices) {
      if (!(areaOld[i] > 0 && area[i] > 0)) throw new RangeError("ALE fluid cells must have positive geometric area");
      if (!(pressure[i] > 0)) throw new RangeError("ALE pressure must be positive and absolute");
      minimumAreaRatio = Math.min(minimumAreaRatio, area[i] / areaOld[i]);
      const liquid = waterVolume ? waterVolume[i] : water[i] * areaOld[i];
      const gasVolume = gasMass[i] * airRT / pressure[i];
      density[i] = (liquid * waterDensity + gasMass[i]) / areaOld[i];
      // Expand the old conserved gas inventory at its projected pressure.
      // The defect is a volume imbalance, not a reset of gauge pressure.
      storage[i] = gasVolume / (pressure[i] * dt);
      compressibilityDefect[i] = (gasVolume + liquid - areaOld[i]) / dt;
      const geometricRate = (area[i] - areaOld[i]) / dt;
      divergence[i] = geometricRate - compressibilityDefect[i];
      diagonal[i] = storage[i];
      guess[i] = (guessPressure?.[i] ?? pressure[i]) - atmosphere;
      rhs[i] = storage[i] * (pressure[i] - atmosphere);
    }

    for (let k = 0; k < faces.length; k++) {
      const face = faces[k];
      const { a, b, port } = face;
      if (!active[a] || (b >= 0 && !active[b])) throw new RangeError("ALE faces must join active pressure cells");
      if (!(face.area > 0)) throw new RangeError("ALE face length must be positive");
      const mesh = (face.swept ?? 0) / dt;
      const interiorFace = b >= 0;
      const coupled = coupleBodies && movingWall(face) && !bodies[face.body]?.fixed;
      let flux = face.flux ?? 0;
      if (coupled) {
        const body = bodies[face.body];
        if (!body || !(body.mass > 0 && body.inertia > 0)) throw new RangeError("ALE wall references an invalid rigid body");
        flux = bodySpeed(body, face);
        bodyFaces[face.body].push(face);
        bodyDiagonal[a] += dt * ((face.gx ** 2 + face.gy ** 2) / body.mass + face.spin ** 2 / body.inertia);
      } else if (Number.isFinite(port?.inflow)) {
        flux = -port.inflow;
      } else if (!interiorFace && !Number.isFinite(port?.pressurePa)) {
        // A stationary or prescribed impermeable mesh wall transports no phase.
        flux = mesh;
      }
      predicted[k] = flux;
      const relative = flux - mesh;
      divergence[a] += relative;
      gcl[a] += mesh;
      if (interiorFace) {
        divergence[b] -= relative;
        gcl[b] -= mesh;
      }

      const pressurePort = !interiorFace && !coupled && !Number.isFinite(port?.inflow)
        && Number.isFinite(port?.pressurePa);
      if (!interiorFace && !pressurePort) continue;
      if (!(face.distance > 0)) throw new RangeError("ALE pressure face distance must be positive");
      const rhoFace = interiorFace ? (density[a] + density[b]) * 0.5 : density[a];
      if (!(rhoFace > 0)) throw new RangeError("ALE fluid density must be positive");
      const coefficient = dt * face.area / (rhoFace * face.distance);
      conductance[k] = coefficient;
      diagonal[a] += coefficient;
      if (interiorFace) {
        diagonal[b] += coefficient;
        const low = Math.min(a, b), high = Math.max(a, b);
        if (high - low === 1 && Math.floor(low / columns) === Math.floor(high / columns)) east[low] = -coefficient;
        if (high - low === columns) south[low] = -coefficient;
      } else rhs[a] += coefficient * (port.pressurePa - atmosphere);
    }

    s.maximumGCLResidual = 0;
    for (const i of indices) {
      rhs[i] -= divergence[i];
      s.maximumGCLResidual = Math.max(s.maximumGCLResidual, Math.abs((area[i] - areaOld[i]) / dt - gcl[i]));
    }
    s.minimumAreaRatio = minimumAreaRatio;
  }

  function solve(s, dt, bodies) {
    const { columns, indices, bodyFaces, interior, faceA, faceB, diagonal, bodyDiagonal, conductance,
      inverse, triangle, west, north, east, south, rhs, guess, residual, z, direction, product } = s;
    inverse.fill(0);
    for (const i of indices) {
      const left = i % columns > 0 ? i - 1 : -1;
      const up = i - columns;
      const l = left >= 0 ? east[left] * inverse[left] : 0;
      const t = up >= 0 ? south[up] * inverse[up] : 0;
      const a = diagonal[i] + bodyDiagonal[i];
      const cross = (l ? l * south[left] * inverse[left] : 0) + (t ? t * east[up] * inverse[up] : 0);
      const pivot = a - l * l - t * t - 0.97 * cross;
      inverse[i] = 1 / Math.sqrt(Math.max(tiny, pivot < 0.25 * a ? a : pivot));
      west[i] = l;
      north[i] = t;
    }

    function precondition() {
      for (const i of indices) {
        let value = residual[i];
        if (west[i]) value -= west[i] * triangle[i - 1];
        if (north[i]) value -= north[i] * triangle[i - columns];
        triangle[i] = value * inverse[i];
      }
      for (let k = indices.length - 1; k >= 0; k--) {
        const i = indices[k];
        let value = triangle[i];
        if (east[i]) value -= east[i] * inverse[i] * z[i + 1];
        if (south[i]) value -= south[i] * inverse[i] * z[i + columns];
        z[i] = value * inverse[i];
      }
    }

    function multiply(x, out) {
      for (const i of indices) out[i] = diagonal[i] * x[i];
      for (const k of interior) {
        const a = faceA[k], b = faceB[k];
        const transfer = conductance[k];
        out[a] -= transfer * x[b];
        out[b] -= transfer * x[a];
      }
      // dV/dt = Gv, traction = +G^T p, v = v* + dt M^-1 G^T p.
      // Substitution contributes the symmetric positive rigid operator.
      for (let i = 0; i < bodyFaces.length; i++) {
        const group = bodyFaces[i];
        if (!group.length) continue;
        let forceX = 0, forceY = 0, torque = 0;
        for (const face of group) {
          const p = x[face.a];
          forceX += face.gx * p;
          forceY += face.gy * p;
          torque += face.spin * p;
        }
        const { mass, inertia } = bodies[i];
        const vx = dt * forceX / mass, vy = dt * forceY / mass, omega = dt * torque / inertia;
        for (const face of group) out[face.a] += face.gx * vx + face.gy * vy + face.spin * omega;
      }
    }

    multiply(guess, product);
    let rr = 0;
    let scale = 0;
    for (const i of indices) {
      residual[i] = rhs[i] - product[i];
      scale += rhs[i] ** 2 / Math.max(tiny, diagonal[i] + bodyDiagonal[i]);
    }
    precondition();
    for (const i of indices) {
      rr += residual[i] * z[i];
      direction[i] = z[i];
    }

    let iteration = 0;
    const threshold = Math.max(1e-18, scale * 1e-13);
    for (; iteration < s.maximumIterations && rr > threshold; iteration++) {
      multiply(direction, product);
      let curvature = 0;
      for (const i of indices) curvature += direction[i] * product[i];
      if (!(curvature > 1e-25)) break;
      const factor = rr / curvature;
      for (const i of indices) {
        guess[i] += factor * direction[i];
        residual[i] -= factor * product[i];
      }
      precondition();
      let next = 0;
      for (const i of indices) next += residual[i] * z[i];
      const ratio = next / rr;
      for (const i of indices) direction[i] = z[i] + ratio * direction[i];
      rr = next;
    }

    s.pressureIterations = iteration;
    s.pressureResidual = Math.sqrt(Math.max(0, rr) / Math.max(1e-18, scale));
    s.maximumContinuityResidual = 0;
    multiply(guess, product);
    for (const i of indices) {
      s.maximumContinuityResidual = Math.max(s.maximumContinuityResidual, Math.abs(rhs[i] - product[i]));
    }
  }

  function project(state, dt, { bodies = [], coupleBodies = true, guessPressure } = {}) {
    if (!(dt > 0) || !Number.isFinite(dt)) throw new RangeError("ALE timestep must be positive");
    assemble(state, dt, bodies, coupleBodies, guessPressure);
    solve(state, dt, bodies);
    const { indices, faces, pressure, guess, predicted, conductance, bodyFaces } = state;
    for (const i of indices) pressure[i] = atmosphere + guess[i];
    for (const [i, group] of bodyFaces.entries()) {
      if (!group.length) continue;
      const body = bodies[i];
      const impulse = momentum(group, guess, body, dt);
      body.vx += impulse.vx;
      body.vy += impulse.vy;
      body.omega += impulse.omega;
      body.load = { x: impulse.x, y: impulse.y, torque: impulse.torque };
    }

    state.maximumWallSweepMismatch = 0;
    for (let k = 0; k < faces.length; k++) {
      const face = faces[k];
      const mesh = (face.swept ?? 0) / dt;
      const coupled = coupleBodies && movingWall(face) && !bodies[face.body]?.fixed;
      if (coupled) {
        face.flux = bodySpeed(bodies[face.body], face);
        face.relativeFlux = 0;
        // The caller must account for this implicit pose correction when
        // finalizing the mesh and advancing the phase inventories.
        state.maximumWallSweepMismatch = Math.max(state.maximumWallSweepMismatch, Math.abs(face.flux - mesh));
      } else {
        const other = face.b >= 0 ? guess[face.b] : (face.port?.pressurePa ?? atmosphere) - atmosphere;
        face.flux = predicted[k] - conductance[k] * (other - guess[face.a]);
        face.relativeFlux = face.flux - mesh;
      }
    }
    return state;
  }

  return { create, project, atmosphere, waterDensity, airRT };
});
