(function (root, factory) {
  const kernel = factory(root.ChronoGrayScottWasmBase64);
  if (typeof module === "object" && module.exports) module.exports = kernel;
  else root.ChronoGrayScottKernel = kernel;
})(typeof globalThis !== "undefined" ? globalThis : this, function (encoded) {
  "use strict";

  let wasm = null;
  let initializationError = null;
  try {
    if (!encoded || typeof WebAssembly !== "object") throw new Error("WebAssembly is unavailable");
    const binary = atob(encoded);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
    const module = new WebAssembly.Module(bytes);
    wasm = new WebAssembly.Instance(module, {}).exports;
    if (!wasm.memory || typeof wasm.gray_scott_advance !== "function") {
      throw new Error("Physics WASM exports are incomplete");
    }
  } catch (error) {
    initializationError = error instanceof Error ? error.message : String(error);
    wasm = null;
  }

  const physicsAvailable = Boolean(wasm
    && typeof wasm.soft_cg_begin === "function"
    && typeof wasm.lbm_advance_external === "function"
    && typeof wasm.lbm_advance_internal === "function"
    && typeof wasm.magnetic_solve === "function"
    && typeof wasm.magnetic_measure === "function");
  const counters = {
    grayScottAdvances: 0,
    softSolves: 0,
    softIterations: 0,
    externalFlowSteps: 0,
    internalFlowSteps: 0,
    magneticSolves: 0,
    magneticMeasures: 0,
    heatSteps: 0,
    waveSteps: 0,
    reactionSteps: 0,
    electricSolves: 0,
    grainChamberSteps: 0,
    grainFlowSteps: 0,
    foamSweeps: 0,
    solidificationSolves: 0,
    trussSolves: 0,
    trussRelaxations: 0
  };

  function allocation(ArrayType, length, allocate, deallocate) {
    const pointer = wasm[allocate](length);
    let disposed = false;
    return {
      pointer,
      length,
      view() {
        if (disposed) throw new Error("WASM buffer was disposed");
        return new ArrayType(wasm.memory.buffer, pointer, length);
      },
      dispose() {
        if (disposed) return;
        disposed = true;
        wasm[deallocate](pointer, length);
      }
    };
  }

  const f32 = length => allocation(Float32Array, length, "alloc_f32", "dealloc_f32");
  const f64 = length => allocation(Float64Array, length, "alloc_f64", "dealloc_f64");
  const u8 = length => allocation(Uint8Array, length, "alloc_u8", "dealloc_u8");
  const u32 = length => allocation(Uint32Array, length, "alloc_u32", "dealloc_u32");
  const i32 = length => allocation(Int32Array, length, "alloc_i32", "dealloc_i32");
  const disposeAll = buffers => buffers.forEach(buffer => buffer.dispose());

  function create(active, initialU, initialV) {
    if (!wasm) return null;
    const length = active.length;
    const u = f32(length);
    const v = f32(length);
    const nextU = f32(length);
    const nextV = f32(length);
    const activeBuffer = u8(length);
    const activeIndices = [];
    for (let index = 0; index < length; index += 1) {
      if (active[index]) activeIndices.push(index);
    }
    const indices = u32(activeIndices.length);
    const buffers = [u, v, nextU, nextV, activeBuffer, indices];
    let disposed = false;
    u.view().set(initialU);
    v.view().set(initialV);
    nextU.view().fill(0);
    nextV.view().fill(0);
    activeBuffer.view().set(active);
    indices.view().set(activeIndices);

    return {
      backend: "rust-wasm",
      advance(steps, parameters) {
        if (disposed) throw new Error("Gray–Scott WASM state was disposed");
        wasm.gray_scott_advance(
          u.pointer, v.pointer, nextU.pointer, nextV.pointer,
          activeBuffer.pointer, indices.pointer, activeIndices.length, length,
          parameters.columns, parameters.rows, parameters.diffusionU, parameters.diffusionV,
          parameters.feed, parameters.kill, steps
        );
        counters.grayScottAdvances += steps;
        return { u: Float32Array.from(u.view()), v: Float32Array.from(v.view()) };
      },
      dispose() {
        if (disposed) return;
        disposed = true;
        disposeAll(buffers);
      }
    };
  }

  function createSoftSolver(stiffness, links, dofs, prescribed, force) {
    if (!physicsAvailable) return null;
    const size = dofs.length;
    const offsets = u32(stiffness.offsets.length);
    const columns = u32(stiffness.columns.length);
    const values = f64(stiffness.values.length);
    const diagonal = f64(stiffness.diagonal.length);
    const upper = u32(links.length);
    const lower = u32(links.length);
    const linkStiffness = f64(links.length);
    const damage = f64(links.length);
    const activeStiffness = f64(links.length);
    const fixed = u8(size);
    const prescribedBuffer = f64(size);
    const forceBuffer = f64(size);
    const displacement = f64(size);
    const residual = f64(size);
    const direction = f64(size);
    const inverse = f64(size);
    const product = f64(size);
    const stats = f64(4);
    const buffers = [offsets, columns, values, diagonal, upper, lower, linkStiffness, damage, activeStiffness,
      fixed, prescribedBuffer, forceBuffer, displacement, residual, direction, inverse, product, stats];
    offsets.view().set(stiffness.offsets);
    columns.view().set(stiffness.columns);
    values.view().set(stiffness.values);
    diagonal.view().set(stiffness.diagonal);
    upper.view().set(links.map(link => link.upper));
    lower.view().set(links.map(link => link.lower));
    linkStiffness.view().set(links.map(link => link.stiffness));
    fixed.view().set(dofs);
    prescribedBuffer.view().set(prescribed);
    forceBuffer.view().set(force);
    let output = null;
    let maximumIterations = 0;
    let disposed = false;

    return {
      backend: "rust-wasm",
      begin(uValues, linkDamage, load, iterationLimit) {
        if (disposed) throw new Error("Soft-structure WASM state was disposed");
        output = uValues;
        maximumIterations = iterationLimit;
        displacement.view().set(uValues);
        damage.view().set(linkDamage);
        wasm.soft_cg_begin(
          offsets.pointer, columns.pointer, values.pointer, values.length, diagonal.pointer,
          upper.pointer, lower.pointer, linkStiffness.pointer, damage.pointer, activeStiffness.pointer, links.length,
          fixed.pointer, prescribedBuffer.pointer, forceBuffer.pointer,
          displacement.pointer, residual.pointer, direction.pointer, inverse.pointer, product.pointer,
          stats.pointer, size, load
        );
        counters.softSolves += 1;
      },
      iterate(chunk = 16) {
        if (!output) throw new Error("Soft-structure WASM solve was not initialized");
        const before = stats.view()[3];
        const done = Boolean(wasm.soft_cg_iterate(
          offsets.pointer, columns.pointer, values.pointer, values.length,
          upper.pointer, lower.pointer, activeStiffness.pointer, links.length,
          fixed.pointer, displacement.pointer, residual.pointer, direction.pointer, inverse.pointer,
          product.pointer, stats.pointer, size, maximumIterations, chunk
        ));
        const valuesNow = stats.view();
        counters.softIterations += Math.max(0, valuesNow[3] - before);
        if (done) output.set(displacement.view());
        return done;
      },
      result() {
        const valuesNow = stats.view();
        return {
          iterations: Math.min(maximumIterations, valuesNow[3]),
          residualNorm: valuesNow[1] > 0 ? Math.sqrt(valuesNow[0] / valuesNow[1]) : 0
        };
      },
      dispose() {
        if (disposed) return;
        disposed = true;
        disposeAll(buffers);
      }
    };
  }

  function createLbmBuffers(populations, domain, inlet, outlet) {
    const cellCount = domain.length;
    const current = f32(populations.length);
    const next = f32(populations.length);
    const post = f32(populations.length);
    const velocityX = f32(cellCount);
    const velocityY = f32(cellCount);
    const density = f32(cellCount);
    const domainBuffer = u8(cellCount);
    const inletBuffer = u8(cellCount);
    const outletBuffer = u8(cellCount);
    const open = u8(cellCount);
    const buffers = [current, next, post, velocityX, velocityY, density,
      domainBuffer, inletBuffer, outletBuffer, open];
    current.view().set(populations);
    next.view().fill(0);
    post.view().fill(0);
    domainBuffer.view().set(domain);
    if (inlet) inletBuffer.view().set(inlet);
    if (outlet) outletBuffer.view().set(outlet);
    return { cellCount, current, next, post, velocityX, velocityY, density,
      domainBuffer, inletBuffer, outletBuffer, open, buffers };
  }

  function publicLbmState(storage, initialPopulations) {
    return {
      populations: Float32Array.from(initialPopulations),
      velocityX: new Float32Array(storage.cellCount),
      velocityY: new Float32Array(storage.cellCount),
      density: new Float32Array(storage.cellCount),
      sync(includePopulations = false) {
        if (includePopulations) this.populations.set(storage.current.view());
        this.velocityX.set(storage.velocityX.view());
        this.velocityY.set(storage.velocityY.view());
        this.density.set(storage.density.view());
      }
    };
  }

  function createExternalLbm(populations, solid, { inlet, open, outletSources }) {
    if (!physicsAvailable) return null;
    const fluid = Uint8Array.from(solid, value => Number(!value));
    const storage = createLbmBuffers(populations, fluid, inlet);
    const outlet = i32(fluid.length);
    storage.open.view().set(open);
    outlet.view().set(outletSources);
    storage.buffers.push(outlet);
    const state = publicLbmState(storage, populations);
    let disposed = false;
    return Object.assign(state, {
      backend: "rust-wasm",
      advance(parameters) {
        if (disposed) throw new Error("External-flow WASM state was disposed");
        wasm.lbm_advance_external(
          storage.current.pointer, storage.next.pointer, storage.post.pointer,
          storage.velocityX.pointer, storage.velocityY.pointer, storage.density.pointer,
          storage.domainBuffer.pointer, storage.inletBuffer.pointer, storage.open.pointer, outlet.pointer,
          parameters.columns, parameters.rows, parameters.startStep, parameters.steps,
          parameters.relaxationTime, parameters.maximumInletVelocity,
          parameters.propagationX, parameters.propagationY
        );
        counters.externalFlowSteps += parameters.steps;
        state.sync(parameters.snapshotPopulations);
      },
      dispose() {
        if (disposed) return;
        disposed = true;
        disposeAll(storage.buffers);
      }
    });
  }

  function createInternalLbm(populations, active, inlet, outlet) {
    if (!physicsAvailable) return null;
    const storage = createLbmBuffers(populations, active, inlet, outlet);
    const state = publicLbmState(storage, populations);
    let disposed = false;
    return Object.assign(state, {
      backend: "rust-wasm",
      advance(parameters) {
        if (disposed) throw new Error("Internal-flow WASM state was disposed");
        wasm.lbm_advance_internal(
          storage.current.pointer, storage.next.pointer, storage.post.pointer,
          storage.velocityX.pointer, storage.velocityY.pointer, storage.density.pointer,
          storage.domainBuffer.pointer, storage.inletBuffer.pointer, storage.outletBuffer.pointer,
          storage.open.pointer, parameters.columns, parameters.rows, parameters.startStep,
          parameters.steps, parameters.relaxationTime, parameters.maximumInletVelocity
        );
        counters.internalFlowSteps += parameters.steps;
        state.sync(parameters.snapshotPopulations);
      },
      dispose() {
        if (disposed) return;
        disposed = true;
        disposeAll(storage.buffers);
      }
    });
  }

  function createMagneticSolver(solid) {
    if (!physicsAvailable) return null;
    const count = solid.length;
    const solidBuffer = u8(count);
    const source = f64(count);
    const potential = f64(count);
    const fieldX = f64(count);
    const fieldY = f64(count);
    const metrics = f64(7);
    const buffers = [solidBuffer, source, potential, fieldX, fieldY, metrics];
    solidBuffer.view().set(solid);
    let disposed = false;
    return {
      backend: "rust-wasm",
      solve(field, omega, iterations) {
        if (disposed) throw new Error("Magnetic WASM state was disposed");
        source.view().set(field.source);
        potential.view().set(field.potential);
        wasm.magnetic_solve(source.pointer, potential.pointer, field.columns, field.rows,
          field.weightX, field.weightY, omega, iterations);
        field.potential.set(potential.view());
        counters.magneticSolves += 1;
      },
      measure(field) {
        if (disposed) throw new Error("Magnetic WASM state was disposed");
        source.view().set(field.source);
        potential.view().set(field.potential);
        wasm.magnetic_measure(solidBuffer.pointer, source.pointer, potential.pointer,
          fieldX.pointer, fieldY.pointer, metrics.pointer, field.columns, field.rows,
          field.weightX, field.weightY);
        field.fieldX.set(fieldX.view());
        field.fieldY.set(fieldY.view());
        const values = metrics.view();
        counters.magneticMeasures += 1;
        return {
          netSource: values[0], sourceMomentX: values[1], sourceMomentY: values[2],
          maximumField: values[3], meanLaplaceResidual: values[4],
          meanStrayNearField: values[5], meanStrayFarField: values[6]
        };
      },
      dispose() {
        if (disposed) return;
        disposed = true;
        disposeAll(buffers);
      }
    };
  }

  function gridStencil(columns, rows, active, { fixedZero = false, interior = false } = {}) {
    const sites = [];
    const length = columns * rows;
    for (let y = interior ? 1 : 0; y < rows - Number(interior); y++) {
      for (let x = interior ? 1 : 0; x < columns - Number(interior); x++) {
        const cell = y * columns + x;
        if (!active[cell]) continue;
        const wall = fixedZero ? length : cell;
        sites.push(cell, x > 0 && active[cell - 1] ? cell - 1 : wall,
          x + 1 < columns && active[cell + 1] ? cell + 1 : wall,
          y > 0 && active[cell - columns] ? cell - columns : wall,
          y + 1 < rows && active[cell + columns] ? cell + columns : wall);
      }
    }
    const entries = u32(sites.length);
    entries.view().set(sites);
    return { entries, sites, count: sites.length / 5, length: length + 1 };
  }

  function initializeGridBuffer(length, values) {
    const buffer = f32(length);
    buffer.view().fill(0);
    if (values) buffer.view().set(values);
    return buffer;
  }

  function stencilFaceWeights(grid, columns, active, east, south) {
    const weights = f32(east ? grid.count * 4 : 0);
    if (!east) return weights;
    const view = weights.view();
    for (let row = 0; row < grid.count; row++) {
      const i = grid.sites[row * 5];
      view[row * 4] = i % columns > 0 ? east[i - 1] : 0;
      view[row * 4 + 1] = i % columns < columns - 1 ? east[i] : 0;
      view[row * 4 + 2] = i >= columns ? south[i - columns] : 0;
      view[row * 4 + 3] = i < active.length - columns ? south[i] : 0;
    }
    return weights;
  }

  function createHeatSolver({ columns, rows, active, tags, temperature, totalSteps,
    coefficient = 0, east, south, cellRate, interior = false }) {
    if (!wasm?.heat_grid) return null;
    const weighted = Boolean(cellRate);
    const grid = gridStencil(columns, rows, active, { interior });
    const first = initializeGridBuffer(grid.length, temperature);
    const next = initializeGridBuffer(grid.length, temperature);
    const boundary = u8(grid.length);
    const weights = stencilFaceWeights(grid, columns, active, east, south);
    const rates = f32(weighted ? grid.length : 0);
    boundary.view().fill(0);
    boundary.view().set(tags);
    if (weighted) rates.view().set(cellRate);
    return {
      backend: "rust-wasm",
      advance(start, steps) {
        wasm.heat_grid(first.pointer, next.pointer, grid.length, grid.entries.pointer, grid.count,
          boundary.pointer, weights.pointer, rates.pointer, coefficient, totalSteps, start, steps, weighted);
        temperature.set(first.view().subarray(0, temperature.length));
        counters.heatSteps += steps;
      },
      dispose() { disposeAll([grid.entries, first, next, boundary, weights, rates]); }
    };
  }

  function createWaveSolver({ columns, rows, active, source, damping, coefficient, fixedZero, interior, east, south }) {
    if (!wasm?.wave_grid) return null;
    const grid = gridStencil(columns, rows, active, { fixedZero, interior });
    let previous = initializeGridBuffer(grid.length);
    let current = initializeGridBuffer(grid.length);
    let next = initializeGridBuffer(grid.length);
    const force = f64(grid.length);
    const friction = f64(grid.length);
    const weights = stencilFaceWeights(grid, columns, active, east, south);
    force.view().fill(0);
    if (source) force.view().set(source);
    if (typeof damping === "number") friction.view().fill(damping);
    else {
      friction.view().fill(0);
      friction.view().set(damping);
    }
    return {
      backend: "rust-wasm",
      advance(amplitude) {
        wasm.wave_grid(previous.pointer, current.pointer, next.pointer, grid.length, grid.entries.pointer,
          grid.count, force.pointer, friction.pointer, coefficient, amplitude, east ? weights.pointer : 0);
        [previous, current, next] = [current, next, previous];
        counters.waveSteps++;
      },
      current() { return current.view(); },
      snapshot(state) {
        state.current.set(current.view().subarray(0, state.current.length));
        state.previous.set(previous.view().subarray(0, state.previous.length));
      },
      dispose() { disposeAll([grid.entries, previous, current, next, force, friction, weights]); }
    };
  }

  function createReactionSolver({ columns, rows, active, u, v, diffusion }) {
    if (!wasm?.fhn_grid) return null;
    const grid = gridStencil(columns, rows, active);
    let currentU = initializeGridBuffer(grid.length, u), currentV = initializeGridBuffer(grid.length, v);
    let nextU = initializeGridBuffer(grid.length), nextV = initializeGridBuffer(grid.length);
    const stimulus = u8(grid.length);
    stimulus.view().fill(0);
    let previousSites = [];
    return {
      backend: "rust-wasm",
      setStimulus(sites) {
        const mask = stimulus.view();
        for (const site of previousSites) mask[site] = 0;
        for (const site of sites) mask[site] = 1;
        previousSites = sites;
      },
      advance(amplitude) {
        wasm.fhn_grid(currentU.pointer, currentV.pointer, nextU.pointer, nextV.pointer, grid.length,
          grid.entries.pointer, grid.count, stimulus.pointer, amplitude, diffusion);
        [currentU, nextU] = [nextU, currentU];
        [currentV, nextV] = [nextV, currentV];
        counters.reactionSteps++;
        return currentU.view();
      },
      snapshot() {
        u.set(currentU.view().subarray(0, u.length));
        v.set(currentV.view().subarray(0, v.length));
      },
      dispose() { disposeAll([grid.entries, currentU, currentV, nextU, nextV, stimulus]); }
    };
  }

  function solveElectricField({ columns, rows, solid, potential, dx, dy }) {
    if (!wasm?.electric_solve) return null;
    const length = columns * rows;
    const voltage = initializeGridBuffer(length, potential);
    const domain = u8(length);
    const fieldX = initializeGridBuffer(length);
    const fieldY = initializeGridBuffer(length);
    const metrics = f64(2);
    domain.view().set(solid);
    try {
      wasm.electric_solve(voltage.pointer, domain.pointer, fieldX.pointer, fieldY.pointer,
        metrics.pointer, columns, rows, dx, dy);
      potential.set(voltage.view());
      const [solverIterations, maximumFieldGradient] = metrics.view();
      counters.electricSolves++;
      return { fieldX: fieldX.view().slice(), fieldY: fieldY.view().slice(),
        solverIterations, maximumFieldGradient, backend: "rust-wasm" };
    } finally {
      disposeAll([voltage, domain, fieldX, fieldY, metrics]);
    }
  }

  function createPressSolver(state, friction) {
    if (!wasm?.press_solver_create || !state.bodies.length || !state.nodes.length) return null;
    const nodeCount = state.nodes.length, bodyCount = state.bodies.length;
    const edgeCount = state.constraints.length, faceCount = state.elements.length;
    const x = f64(nodeCount), y = f64(nodeCount);
    const inverse = f64(nodeCount), edgeNodes = u32(2 * edgeCount);
    const compliance = f64(edgeCount), faceNodes = u32(3 * faceCount), areas = f64(faceCount);
    const ids = u32(state.bodies.reduce((count, body) => count + body.ids.length, 0));
    const skin = u32(2 * state.bodies.reduce((count, body) => count + body.skin.length, 0));
    const nodeOffsets = u32(bodyCount + 1), skinOffsets = u32(bodyCount + 1);
    const setup = [inverse, edgeNodes, compliance, faceNodes, areas, ids, skin, nodeOffsets, skinOffsets];
    let solver;
    try {
      x.view().set(state.nodes.map(node => node.x));
      y.view().set(state.nodes.map(node => node.y));
      inverse.view().set(state.inverseMass);
      edgeNodes.view().set(state.constraints.flatMap(({ a, b }) => [a, b]));
      compliance.view().set(state.constraints.map(edge => edge.compliance));
      faceNodes.view().set(state.elements.flatMap(({ a, b, c }) => [a, b, c]));
      areas.view().set(state.elements.map(element => element.area));
      const nodes = ids.view(), contours = skin.view();
      const nodeStarts = nodeOffsets.view(), skinStarts = skinOffsets.view();
      let node = 0, edge = 0;
      for (const [i, body] of state.bodies.entries()) {
        nodeStarts[i] = node;
        skinStarts[i] = edge;
        nodes.set(body.ids, node);
        node += body.ids.length;
        for (const { a, b } of body.skin) {
          contours[2 * edge] = a;
          contours[2 * edge + 1] = b;
          edge++;
        }
      }
      nodeStarts[bodyCount] = node;
      skinStarts[bodyCount] = edge;
      solver = wasm.press_solver_create(x.pointer, y.pointer, inverse.pointer, nodeCount,
        edgeNodes.pointer, compliance.pointer, edgeCount, faceNodes.pointer, areas.pointer, faceCount,
        ids.pointer, nodeOffsets.pointer, skin.pointer, skinOffsets.pointer, bodyCount,
        state.spacing, friction, state.center, state.roof, state.floor);
    } catch (error) {
      disposeAll([x, y]);
      throw error;
    } finally {
      disposeAll(setup);
    }
    const lengths = f64(edgeCount);
    const stride = bodyCount + 2;
    const reactions = f64(2 * stride);
    return {
      backend: "rust-wasm",
      step(state, width, iterations, walls) {
        x.view().set(state.x);
        y.view().set(state.y);
        const rest = lengths.view();
        for (let i = 0; i < edgeCount; i++) rest[i] = state.constraints[i].restLength;
        wasm.press_solver_step(solver, x.pointer, y.pointer, lengths.pointer, reactions.pointer, width, iterations);
        state.x.set(x.view());
        state.y.set(y.view());
        const totals = reactions.view();
        for (const [side, wall] of walls.entries()) {
          const start = side * stride;
          wall.reaction = totals[start];
          wall.moment = totals[start + 1];
          for (let i = start + 2; i < start + stride && totals[i] >= 0; i++) wall.body.add(totals[i]);
        }
      },
      dispose() {
        if (!solver) return;
        wasm.press_solver_dispose(solver);
        solver = 0;
        disposeAll([x, y, lengths, reactions]);
      }
    };
  }

  function createGrainSolver(state, external) {
    if (!wasm || !(external ? wasm.grain_flow_advance : wasm.grain_chamber_step)) return null;
    const { particles, contactHashColumns: columns, contactHashRows: rows,
      contactHashOffset: offset, contactCellSize: pitch } = state;
    const count = particles.length;
    const data = f64(count * 9), flags = u8(count);
    const head = i32(columns * rows), next = i32(count);
    const buffers = [data, flags, head, next];
    const initial = data.view(), initialFlags = flags.view();
    for (let i = 0, j = 0; i < count; i++, j += 9) {
      const p = particles[i];
      initial[j] = p.x; initial[j + 1] = p.y;
      initial[j + 2] = p.vx; initial[j + 3] = p.vy;
      initial[j + 4] = p.radius; initial[j + 5] = p.inverseMass;
      initial[j + 6] = p.oldX; initial[j + 7] = p.oldY;
      initial[j + 8] = p.releaseTime ?? 0;
      initialFlags[i] = p.active === false ? 0 : 1;
    }
    const width = external?.width ?? state.w, height = external?.height ?? state.h;
    const contours = external?.contours ?? state.mask.contours;
    const normals = external?.normals ?? Array.from({ length: 12 }, (_, index) => {
      const angle = index / 12 * 2 * Math.PI;
      return [Math.cos(angle), Math.sin(angle)];
    });
    const bands = Array.from({ length: Math.ceil(height / 8) + 1 }, () => []);
    for (const loop of contours) {
      for (let i = 0; i < loop.length; i++) {
        const a = loop[i], b = loop[(i + 1) % loop.length];
        if (a.y === b.y) continue;
        const first = Math.max(0, Math.floor(Math.min(a.y, b.y) / 8));
        const last = Math.min(bands.length - 1, Math.floor(Math.max(a.y, b.y) / 8));
        for (let band = first; band <= last; band++) bands[band].push(a.x, a.y, b.x, b.y);
      }
    }
    const offsets = u32(bands.length + 1);
    const edges = f64(bands.reduce((size, band) => size + band.length, 0));
    const directions = f64(normals.length * 2);
    const indexes = offsets.view(), coordinates = edges.view();
    let cursor = 0;
    for (const [index, band] of bands.entries()) {
      indexes[index] = cursor / 4;
      coordinates.set(band, cursor);
      cursor += band.length;
    }
    indexes[bands.length] = cursor / 4;
    directions.view().set(normals.flat());
    buffers.push(offsets, edges, directions);
    if (!external) {
      const { components, wallHashColumns, wallHashOffset, wallCellSize, wallSegmentHash, wallSegments } = state;
      const bucketCount = (Math.ceil(height / wallCellSize) + 4) * wallHashColumns;
      const bucketOffsets = u32(bucketCount + 1);
      let segmentCount = 0;
      for (let index = 0; index < bucketCount; index++) segmentCount += wallSegmentHash.get(index)?.length ?? 0;
      const segments = f64(segmentCount * 4);
      const componentIds = new Map(components.map(({ index }, ordinal) => [index, ordinal]));
      const componentBuffer = u32(count), outlets = f64(components.length * 6);
      const points = [];
      let row = 0;
      for (const component of components) {
        const { x, halfWidth, horizontalTolerance, openingInset, topY, points: surface } = state.outlets.get(component.index)[0];
        const start = points.length / 2;
        if (surface.length) {
          for (const point of surface) points.push(point.x, point.y);
        } else {
          points.push(NaN, topY);
        }
        outlets.view().set([x, halfWidth, horizontalTolerance, openingInset, start, points.length / 2], row);
        row += 6;
      }
      const outletPoints = f64(points.length), trace = f64(count * 12 * 3);
      const times = f64(count * 2), dimensions = f64(8);
      buffers.push(bucketOffsets, segments, componentBuffer, outlets, outletPoints, trace, times, dimensions);
      const bucketView = bucketOffsets.view(), segmentView = segments.view();
      let segment = 0;
      for (let index = 0; index < bucketCount; index++) {
        bucketView[index] = segment;
        for (const id of wallSegmentHash.get(index) ?? []) {
          const { x1, y1, x2, y2 } = wallSegments[id];
          segmentView.set([x1, y1, x2, y2], segment++ * 4);
        }
      }
      bucketView[bucketCount] = segment;
      componentBuffer.view().set(particles.map(({ component }) => componentIds.get(component)));
      outletPoints.view().set(points);
      times.view().fill(0);
      dimensions.view().set([width, height, state.groundY, state.dt, state.gravity, wallCellSize,
        wallHashColumns, wallHashOffset]);
      let captured = 0;
      return {
        backend: "rust-wasm",
        step(capture) {
          captured = wasm.grain_chamber_step(data.pointer, flags.pointer, componentBuffer.pointer,
            times.pointer, count, head.pointer, next.pointer, columns, rows, offset, pitch,
            edges.pointer, offsets.pointer, offsets.length, directions.pointer, segments.pointer,
            bucketOffsets.pointer, bucketOffsets.length, outlets.pointer, components.length,
            outletPoints.pointer, points.length / 2, capture ? trace.pointer : 0, dimensions.pointer,
            (state.step + 1) * state.dt);
          counters.grainChamberSteps++;
        },
        snapshot() {
          const values = data.view(), masks = flags.view(), timing = times.view(), contacts = trace.view();
          let maximum = 0, firstEscape = Infinity, lastEscape = 0, firstArrival = Infinity, lastArrival = 0;
          for (let i = 0, j = 0; i < count; i++, j += 9) {
            const p = particles[i];
            p.x = values[j]; p.y = values[j + 1];
            p.vx = values[j + 2]; p.vy = values[j + 3];
            p.escaped = Boolean(masks[i] & 2);
            p.deposited = Boolean(masks[i] & 4);
            p.boundaryExit = Boolean(masks[i] & 16);
            maximum = Math.max(maximum, p.vx * p.vx + p.vy * p.vy);
            if (p.escaped) {
              p.escapeSeconds = timing[i];
              firstEscape = Math.min(firstEscape, p.escapeSeconds);
              lastEscape = Math.max(lastEscape, p.escapeSeconds);
            }
            if (p.deposited) {
              p.arrivalSeconds = timing[count + i];
              firstArrival = Math.min(firstArrival, p.arrivalSeconds);
              lastArrival = Math.max(lastArrival, p.arrivalSeconds);
            }
          }
          state.maximumSpeed = Math.sqrt(maximum);
          state.firstEscapeSeconds = lastEscape ? firstEscape : null;
          state.lastEscapeSeconds = lastEscape || null;
          state.firstArrivalSeconds = lastArrival ? firstArrival : null;
          state.lastArrivalSeconds = lastArrival || null;
          state.wallContacts = Array.from({ length: captured }, (_, i) => ({
            x: contacts[3 * i], y: contacts[3 * i + 1], intensity: contacts[3 * i + 2]
          }));
        },
        dispose() { disposeAll(buffers); }
      };
    }
    const { legend } = external;
    const legendBox = f64(4);
    legendBox.view().set(legend ? [legend.left, legend.top, legend.right, legend.bottom]
      : [Infinity, Infinity, -Infinity, -Infinity]);
    buffers.push(legendBox);
    return {
      backend: "rust-wasm",
      advance(start, steps) {
        wasm.grain_flow_advance(data.pointer, flags.pointer, count, head.pointer, next.pointer,
          columns, rows, offset, pitch, edges.pointer, offsets.pointer, offsets.length,
          directions.pointer, normals.length, legendBox.pointer, width, state.groundY, state.dt, state.gravity,
          start, steps);
        counters.grainFlowSteps += steps;
      },
      snapshot() {
        const values = data.view(), masks = flags.view();
        let maximum = 0, active = 0;
        for (let i = 0, j = 0; i < count; i++, j += 9) {
          const p = particles[i];
          p.active = Boolean(masks[i] & 1);
          if (!p.active) continue;
          active++;
          p.x = values[j]; p.y = values[j + 1];
          p.vx = values[j + 2]; p.vy = values[j + 3];
          p.deposited = Boolean(masks[i] & 4);
          p.touchedLegend = Boolean(masks[i] & 8);
          maximum = Math.max(maximum, p.vx * p.vx + p.vy * p.vy);
        }
        state.maximumSpeed = Math.sqrt(maximum);
        state.activeCount = active;
      },
      dispose() { disposeAll(buffers); }
    };
  }

  function createFoamSolver(foam, randomState) {
    if (!wasm?.foam_exchange || !wasm.foam_relax || !foam.initial) return null;
    const { labels, grid, area, gas, initial, seed } = foam;
    const phases = i32(labels.length), neighbors = i32(grid.neighbors.length);
    const volume = u32(initial), amount = f64(initial), flux = f64(initial);
    const events = u32(labels.length * 6), random = u32(1);
    neighbors.view().set(grid.neighbors);
    random.view()[0] = randomState;
    function upload() {
      phases.view().set(labels);
      volume.view().set(area);
      amount.view().set(gas);
    }
    function syncGas() {
      const values = amount.view();
      for (let i = 0; i < initial; i++) gas[i] = values[i];
    }
    return {
      backend: "rust-wasm",
      exchange(visitFilm) {
        upload();
        const length = wasm.foam_exchange(phases.pointer, neighbors.pointer, labels.length,
          volume.pointer, amount.pointer, flux.pointer, initial, events.pointer, seed);
        syncGas();
        const keys = events.view();
        for (let i = 0; i < length * 3; i += 3) visitFilm(keys[i], keys[i + 1], keys[i + 2]);
      },
      relax() {
        upload();
        wasm.foam_relax(phases.pointer, neighbors.pointer, labels.length,
          volume.pointer, amount.pointer, initial, random.pointer);
        labels.set(phases.view());
        const volumes = volume.view();
        for (let i = 0; i < initial; i++) area[i] = volumes[i];
        syncGas();
        counters.foamSweeps++;
      },
      dispose() { disposeAll([phases, neighbors, volume, amount, flux, events, random]); }
    };
  }

  function growSolidification({ grid, depth, liquidus, queue, sites, orientations, intervals,
    edgeMoves, time, labels, parent, cellScale, bath }) {
    if (!wasm?.solidification_grow) return false;
    const count = depth.length, grains = sites.length;
    const neighbors = i32(grid.neighbors.length), depths = f64(count), starts = f64(count);
    const arrivals = f64(count), grainIds = i32(count), parents = i32(count);
    const initial = f64(grains * 14), moves = f64(16);
    try {
      neighbors.view().set(grid.neighbors);
      depths.view().set(depth);
      starts.view().set(liquidus);
      const setup = initial.view();
      queue.forEach(({ time, site, grain }, i) => setup.set([time, site, grain, 0, 0, 0, 0], i * 7));
      sites.forEach(({ family }, i) => {
        setup.set([0, 0, 0, orientations[i], ...intervals[family], Number(family === "columnar")], (grains + i) * 7);
      });
      moves.view().set(edgeMoves.flatMap(({ angle, distance }) => [angle, distance]));
      wasm.solidification_grow(neighbors.pointer, depths.pointer, starts.pointer,
        arrivals.pointer, grainIds.pointer, parents.pointer, count,
        initial.pointer, grains, moves.pointer, cellScale, bath ? 0.94 : 0.97);
      time.set(arrivals.view());
      labels.set(grainIds.view());
      parent.set(parents.view());
      counters.solidificationSolves++;
      return true;
    } finally {
      disposeAll([neighbors, depths, starts, arrivals, grainIds, parents, initial, moves]);
    }
  }

  function solveTruss({ elements, diagonal, force, fixed, displacement, product,
    limit, tolerance, loadNorm = 0 }) {
    if (!wasm?.truss_cg) return null;
    const size = displacement.length;
    const endpoints = u32(elements.length * 2), stiffness = f64(elements.length * 3);
    const diag = f64(size), load = f64(size), pins = u8(size), pose = f64(size), result = f64(size), stats = f64(2);
    const buffers = [endpoints, stiffness, diag, load, pins, pose, result, stats];
    try {
      const edge = endpoints.view(), values = stiffness.view();
      elements.forEach(({ a, b, xx, xy, yy }, i) => {
        edge[i * 2] = a; edge[i * 2 + 1] = b;
        values[i * 3] = xx; values[i * 3 + 1] = xy; values[i * 3 + 2] = yy;
      });
      diag.view().set(diagonal);
      if (force) load.view().set(force);
      else load.view().fill(0);
      pins.view().set(fixed);
      pose.view().set(displacement);
      wasm.truss_cg(endpoints.pointer, stiffness.pointer, elements.length,
        diag.pointer, load.pointer, pins.pointer, pose.pointer, result.pointer, stats.pointer,
        size, limit, tolerance, loadNorm);
      displacement.set(pose.view());
      product.set(result.view());
      counters.trussSolves++;
      const [residualNorm2, stoppingNorm2] = stats.view();
      return { residualNorm2, stoppingNorm2 };
    } finally {
      disposeAll(buffers);
    }
  }

  function createTrussRelaxation(state) {
    if (!wasm?.truss_relax) return null;
    const bonds = state.bonds.filter(bond => state.loaded.has(bond.component));
    const size = state.x.length;
    const endpoints = u32(bonds.length * 2), rest = f64(bonds.length);
    const damage = f64(bonds.length), strain = f64(bonds.length);
    const x = f64(size), y = f64(size), targetX = f64(size), targetY = f64(size);
    const fixedX = u8(size), fixedY = u8(size);
    endpoints.view().set(bonds.flatMap(({ ia, ib }) => [ia, ib]));
    rest.view().set(bonds.map(bond => bond.rest));
    return {
      backend: "rust-wasm",
      relax(iterations) {
        x.view().set(state.x); y.view().set(state.y);
        targetX.view().set(state.targetX); targetY.view().set(state.targetY);
        fixedX.view().set(state.fixedX); fixedY.view().set(state.fixedY);
        damage.view().set(bonds.map(bond => bond.damage));
        wasm.truss_relax(endpoints.pointer, rest.pointer, damage.pointer, strain.pointer, bonds.length,
          x.pointer, y.pointer, fixedX.pointer, fixedY.pointer, targetX.pointer, targetY.pointer, size, iterations);
        state.x.set(x.view()); state.y.set(y.view());
        const strains = strain.view();
        bonds.forEach((bond, i) => { if (bond.damage < 0.999) bond.strain = strains[i]; });
        counters.trussRelaxations += iterations;
      },
      dispose() { disposeAll([endpoints, rest, damage, strain, x, y, targetX, targetY, fixedX, fixedY]); }
    };
  }

  return Object.freeze({
    available: Boolean(wasm),
    physicsAvailable,
    backend: wasm ? "rust-wasm" : "javascript",
    initializationError,
    counters,
    create,
    createSoftSolver,
    createExternalLbm,
    createInternalLbm,
    createMagneticSolver,
    createHeatSolver,
    createWaveSolver,
    createReactionSolver,
    solveElectricField,
    createPressSolver,
    createGrainSolver,
    createFoamSolver,
    growSolidification,
    solveTruss,
    createTrussRelaxation
  });
});
