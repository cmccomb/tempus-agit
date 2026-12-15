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
    magneticMeasures: 0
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
  const i8 = length => allocation(Int8Array, length, "alloc_i8", "dealloc_i8");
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
    const fixed = u8(size);
    const prescribedBuffer = f64(size);
    const forceBuffer = f64(size);
    const displacement = f64(size);
    const residual = f64(size);
    const direction = f64(size);
    const inverse = f64(size);
    const product = f64(size);
    const stats = f64(4);
    const buffers = [offsets, columns, values, diagonal, upper, lower, linkStiffness, damage,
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
          upper.pointer, lower.pointer, linkStiffness.pointer, damage.pointer, links.length,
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
          upper.pointer, lower.pointer, linkStiffness.pointer, damage.pointer, links.length,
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

  function createExternalLbm(populations, solid) {
    if (!physicsAvailable) return null;
    const fluid = Uint8Array.from(solid, value => Number(!value));
    const storage = createLbmBuffers(populations, fluid);
    const state = publicLbmState(storage, populations);
    let disposed = false;
    return Object.assign(state, {
      backend: "rust-wasm",
      advance(parameters) {
        if (disposed) throw new Error("External-flow WASM state was disposed");
        wasm.lbm_advance_external(
          storage.current.pointer, storage.next.pointer, storage.post.pointer,
          storage.velocityX.pointer, storage.velocityY.pointer, storage.density.pointer,
          storage.domainBuffer.pointer, storage.inletBuffer.pointer, storage.open.pointer,
          parameters.columns, parameters.rows, parameters.startStep, parameters.steps,
          parameters.relaxationTime, parameters.maximumInletVelocity,
          parameters.inletEdge, parameters.outletEdge,
          parameters.propagationX, parameters.propagationY,
          Number(parameters.periodicX), Number(parameters.periodicY)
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

  function createMagneticSolver(materialIndex, solid, spinCount) {
    if (!physicsAvailable) return null;
    const count = materialIndex.length;
    const materials = i32(count);
    const solidBuffer = u8(count);
    const spins = i8(spinCount);
    const magnetization = f64(count);
    const source = f64(count);
    const potential = f64(count);
    const fieldX = f64(count);
    const fieldY = f64(count);
    const metrics = f64(8);
    const buffers = [materials, solidBuffer, spins, magnetization, source, potential, fieldX, fieldY, metrics];
    materials.view().set(materialIndex);
    solidBuffer.view().set(solid);
    let disposed = false;
    return {
      backend: "rust-wasm",
      solve(spinValues, field, omega = 1.82, iterations = 280) {
        if (disposed) throw new Error("Magnetic WASM state was disposed");
        spins.view().set(spinValues);
        potential.view().set(field.potential);
        wasm.magnetic_solve(materials.pointer, spins.pointer, spinCount,
          magnetization.pointer, source.pointer, potential.pointer,
          field.columns, field.rows, omega, iterations);
        field.magnetizationX.set(magnetization.view());
        field.source.set(source.view());
        field.potential.set(potential.view());
        counters.magneticSolves += 1;
      },
      measure(field) {
        if (disposed) throw new Error("Magnetic WASM state was disposed");
        source.view().set(field.source);
        potential.view().set(field.potential);
        wasm.magnetic_measure(solidBuffer.pointer, source.pointer, potential.pointer,
          fieldX.pointer, fieldY.pointer, metrics.pointer, field.columns, field.rows);
        field.fieldX.set(fieldX.view());
        field.fieldY.set(fieldY.view());
        const values = metrics.view();
        counters.magneticMeasures += 1;
        return {
          netSource: values[0], sourceMomentX: values[1], maximumPotential: values[2],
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
    createMagneticSolver
  });
});
