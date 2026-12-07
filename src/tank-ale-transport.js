(function (root) {
  "use strict";

  const atmospherePa = 101325;
  const airConstant = 287.05 * 293.15;

  function create(mesh) {
    const { area, active, faces } = mesh;
    const count = area.length;
    const gasMass = Float64Array.from(area, (volume, i) => active[i] ? volume * atmospherePa / airConstant : 0);
    const adjacency = Array.from({ length: count }, () => []);
    for (const [index, face] of faces.entries()) {
      adjacency[face.a].push(index);
      if (face.b >= 0) adjacency[face.b].push(index);
    }
    return {
      mesh, adjacency, gasMass, water: new Float64Array(count),
      pressure: new Float64Array(count).fill(atmospherePa),
      waterFlux: new Float64Array(faces.length),
      gasFlux: new Float64Array(faces.length),
      outWater: new Float64Array(count), outGas: new Float64Array(count),
      liquid: new Float64Array(count), capacity: new Float64Array(count),
      queued: new Uint8Array(count), revisits: new Uint8Array(count), queue: [],
      waterIn: 0, waterOut: 0, gasIn: 0, gasOut: 0
    };
  }

  function validateLiquid(state) {
    const { mesh: { faces }, adjacency, liquid, capacity, queue, queued, revisits, waterFlux } = state;
    const tolerance = 1e-14;
    queue.length = 0;
    queued.fill(0);
    revisits.fill(0);
    function enqueue(i) {
      if (i >= 0 && !queued[i] && liquid[i] > capacity[i] + tolerance) {
        queue.push(i);
        queued[i] = 1;
      }
    }
    for (let i = 0; i < liquid.length; i++) enqueue(i);
    for (let read = 0; read < queue.length; read++) {
      const cell = queue[read];
      queued[cell] = 0;
      let excess = liquid[cell] - capacity[cell];
      // If a nearly full cycle reappears, cancel a complete incoming term.
      // Each such cancellation eliminates an edge from subsequent passes.
      const repeat = revisits[cell]++ > 1;
      for (const index of adjacency[cell]) {
        if (excess <= tolerance) break;
        const face = faces[index];
        const sign = face.b === cell ? 1 : -1;
        const incoming = sign * waterFlux[index];
        if (incoming <= tolerance || face.b < 0 && Number.isFinite(face.port?.inflow)) continue;
        const correction = repeat ? incoming : Math.min(incoming, excess);
        waterFlux[index] -= sign * correction;
        liquid[cell] -= correction;
        excess -= correction;
        const donor = sign > 0 ? face.a : face.b;
        if (donor < 0) continue;
        liquid[donor] += correction;
        enqueue(donor);
      }
      if (excess > tolerance) {
        state.badLiquidCell = { cell, excess, liquid: liquid[cell], capacity: capacity[cell] };
        return false;
      }
    }
    return true;
  }

  function upstreamFill(mesh, water, face, volume, donor) {
    if (face.port?.gasOnly) return 0;
    if (donor < 0) return face.port?.fill ?? 0;
    const current = water[donor];
    if (face.b < 0) return current;
    const other = donor === face.a ? face.b : face.a;
    const upstream = donor + donor - other;
    if (!mesh.active[upstream] || (Math.abs(donor - other) === 1
        && Math.floor(donor / mesh.columns) !== Math.floor(upstream / mesh.columns))) return current;
    const left = current - water[upstream], right = water[other] - current;
    if (left * right <= 0) return current;
    // A monotone-upstream reconstruction keeps the miscible numerical
    // transition only as wide as needed for an advecting volume fraction.
    const slope = Math.sign(left) * Math.min(2 * Math.abs(left), 2 * Math.abs(right), 0.5 * Math.abs(left + right));
    const courant = Math.min(1, Math.abs(volume) / mesh.areaOld[donor]);
    return Math.min(1, Math.max(0, current + 0.5 * (1 - courant) * slope));
  }

  function transport(state, dt) {
    const { mesh: { faces, area, areaOld, active }, water, gasMass,
      waterFlux, gasFlux, outWater, outGas, liquid, capacity } = state;
    outWater.fill(0);
    outGas.fill(0);
    for (let i = 0; i < water.length; i++) {
      if (!active[i]) continue;
      liquid[i] = water[i] * areaOld[i];
      // A meaningful gas inventory cannot occupy zero volume. In a wet
      // cell this only reserves the numerical volume needed by the EOS.
      const space = gasMass[i] > 1e-12 ? 1 - 1e-7 : 1;
      capacity[i] = area[i] * space;
    }
    for (const [index, face] of faces.entries()) {
      const relief = face.b >= 0 || face.port;
      const volume = relief ? face.relativeFlux * dt : 0;
      const donor = volume >= 0 ? face.a : face.b;
      const fill = upstreamFill(state.mesh, water, face, volume, donor);
      waterFlux[index] = volume * fill;
      if (donor >= 0) outWater[donor] += Math.abs(waterFlux[index]);
    }
    for (const [index, face] of faces.entries()) {
      const donor = waterFlux[index] >= 0 ? face.a : face.b;
      if (donor >= 0 && outWater[donor] > liquid[donor]) waterFlux[index] *= liquid[donor] / outWater[donor];
    }
    for (const [index, { a, b }] of faces.entries()) {
      liquid[a] -= waterFlux[index];
      if (b >= 0) liquid[b] += waterFlux[index];
    }
    // A moving cell with insufficient outflow is an invalid pressure step.
    // In that case the caller retries before committing material inventories.
    if (!validateLiquid(state)) return false;
    for (const [index, face] of faces.entries()) {
      if (face.b < 0 && !face.port) {
        gasFlux[index] = 0;
        continue;
      }
      const volume = face.relativeFlux * dt;
      const donor = volume >= 0 ? face.a : face.b;
      const remaining = volume - waterFlux[index];
      const density = donor >= 0
        ? gasMass[donor] / Math.max(1e-14, (1 - water[donor]) * areaOld[donor])
        : (face.port.pressurePa ?? atmospherePa) / airConstant;
      gasFlux[index] = remaining * density;
      if (donor >= 0) outGas[donor] += Math.abs(gasFlux[index]);
    }
    for (const [index, face] of faces.entries()) {
      const donor = gasFlux[index] >= 0 ? face.a : face.b;
      if (donor >= 0 && outGas[donor] > gasMass[donor]) gasFlux[index] *= gasMass[donor] / outGas[donor];
    }
    // Apply shared fluxes simultaneously. A donor may also be a receiver
    // during this step, so its allowance always uses the beginning inventory.
    for (const [index, { a, b, port }] of faces.entries()) {
      const gas = gasFlux[index], wet = waterFlux[index];
      gasMass[a] -= gas;
      if (b >= 0) gasMass[b] += gas;
      if (b < 0 && port) {
        state.waterIn += Math.max(0, -wet);
        state.waterOut += Math.max(0, wet);
        state.gasIn += Math.max(0, -gas);
        state.gasOut += Math.max(0, gas);
      }
    }
    for (let i = 0; i < water.length; i++) if (active[i]) water[i] = liquid[i] / area[i];
    return true;
  }

  const api = { create, transport };
  root.TankALETransport = api;
  if (typeof module === "object" && module.exports) module.exports = api;
})(globalThis);
