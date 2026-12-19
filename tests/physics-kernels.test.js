const test = require("node:test");
const assert = require("node:assert/strict");

require("../src/gray-scott-wasm.js");
const Kernels = require("../src/gray-scott-kernel.js");

const EX = [0, 1, 0, -1, 0, 1, -1, -1, 1];
const EY = [0, 0, 1, 0, -1, 1, 1, -1, -1];
const WEIGHT = [4 / 9, 1 / 9, 1 / 9, 1 / 9, 1 / 9, 1 / 36, 1 / 36, 1 / 36, 1 / 36];
const OPPOSITE = [0, 3, 4, 1, 2, 7, 8, 5, 6];

function equilibrium(direction, density, velocityX, velocityY) {
  const eu = EX[direction] * velocityX + EY[direction] * velocityY;
  const velocity2 = velocityX * velocityX + velocityY * velocityY;
  return WEIGHT[direction] * density * (1 + 3 * eu + 4.5 * eu * eu - 1.5 * velocity2);
}

function initialPopulations(active) {
  const populations = new Float32Array(active.length * 9);
  for (let cell = 0; cell < active.length; cell += 1) {
    if (!active[cell]) continue;
    for (let direction = 0; direction < 9; direction += 1) {
      populations[cell * 9 + direction] = equilibrium(direction, 1, 0, 0);
    }
  }
  return populations;
}

function smoothstep(start, end, value) {
  const amount = Math.max(0, Math.min(1, (value - start) / (end - start)));
  return amount * amount * (3 - 2 * amount);
}

function referenceLbm(state, options) {
  const post = new Float32Array(state.populations.length);
  const next = new Float32Array(state.populations.length);
  for (let y = 0; y < state.rows; y += 1) {
    for (let x = 0; x < state.columns; x += 1) {
      const cell = y * state.columns + x;
      if (!state.active[cell]) continue;
      let density = 0;
      let momentumX = 0;
      let momentumY = 0;
      for (let direction = 0; direction < 9; direction += 1) {
        const population = state.populations[cell * 9 + direction];
        density += population;
        momentumX += population * EX[direction];
        momentumY += population * EY[direction];
      }
      density = Math.max(0.25, density);
      let velocityX = momentumX / density;
      let velocityY = momentumY / density;
      const imposed = options.velocity(x, y, cell);
      if (imposed) {
        velocityX = imposed.x;
        velocityY = imposed.y;
        density = 1;
      }
      state.density[cell] = density;
      state.velocityX[cell] = velocityX;
      state.velocityY[cell] = velocityY;
      for (let direction = 0; direction < 9; direction += 1) {
        const index = cell * 9 + direction;
        const target = equilibrium(direction, density, velocityX, velocityY);
        post[index] = state.populations[index]
          - (state.populations[index] - target) / options.relaxationTime;
      }
    }
  }
  for (let y = 0; y < state.rows; y += 1) {
    for (let x = 0; x < state.columns; x += 1) {
      const cell = y * state.columns + x;
      if (!state.active[cell]) continue;
      for (let direction = 0; direction < 9; direction += 1) {
        let nextX = x + EX[direction];
        let nextY = y + EY[direction];
        if (options.periodicX) nextX = (nextX + state.columns) % state.columns;
        if (options.periodicY) nextY = (nextY + state.rows) % state.rows;
        const outside = nextX < 0 || nextX >= state.columns || nextY < 0 || nextY >= state.rows;
        if (outside && options.open[cell]) continue;
        if (outside) {
          next[cell * 9 + OPPOSITE[direction]] += post[cell * 9 + direction];
          continue;
        }
        const neighbor = nextY * state.columns + nextX;
        if (!state.active[neighbor]) next[cell * 9 + OPPOSITE[direction]] += post[cell * 9 + direction];
        else next[neighbor * 9 + direction] += post[cell * 9 + direction];
      }
    }
  }
  options.boundaries(next);
  state.populations = next;
}

function maximumDifference(left, right) {
  let maximum = 0;
  for (let index = 0; index < left.length; index += 1) {
    maximum = Math.max(maximum, Math.abs(left[index] - right[index]));
  }
  return maximum;
}

test("the Rust/WASM sparse solver matches a known soft-structure equilibrium", () => {
  assert.equal(Kernels.physicsAvailable, true, Kernels.initializationError);
  const stiffness = {
    offsets: Uint32Array.from([0, 2, 4]),
    columns: Uint32Array.from([0, 1, 0, 1]),
    values: Float64Array.from([4, -1, -1, 3]),
    diagonal: Float64Array.from([4, 3])
  };
  const displacement = new Float64Array(2);
  const before = Kernels.counters.softSolves;
  const solver = Kernels.createSoftSolver(
    stiffness, [], new Uint8Array(2), new Float64Array(2), Float64Array.from([1, 2])
  );
  solver.begin(displacement, new Float64Array(0), 1, 100);
  while (!solver.iterate(1)) { /* Exercise resumable iteration chunks. */ }
  const result = solver.result();
  solver.dispose();
  assert.ok(Math.abs(displacement[0] - 5 / 11) < 1e-13);
  assert.ok(Math.abs(displacement[1] - 9 / 11) < 1e-13);
  assert.ok(result.residualNorm < 1e-12);
  assert.equal(Kernels.counters.softSolves, before + 1);
});

test("soft equilibria update the cohesive stiffness as an interface damages", () => {
  const stiffness = {
    offsets: Uint32Array.from([0, 1, 2, 3, 4]),
    columns: Uint32Array.from([0, 1, 2, 3]),
    values: Float64Array.from([4, 4, 3, 3]),
    diagonal: Float64Array.from([4, 4, 3, 3])
  };
  const displacement = new Float64Array(4);
  const solver = Kernels.createSoftSolver(
    stiffness, [{ upper: 0, lower: 1, stiffness: 10 }],
    Uint8Array.from([0, 1, 0, 0]), Float64Array.from([0, 2, 0, 0]), new Float64Array(4)
  );
  try {
    for (const [damage, load] of [[0, 1], [0.3, 0.6], [1, 1]]) {
      solver.begin(displacement, [damage], load, 50);
      while (!solver.iterate(1)) { /* exercise the resume path */ }
      const spring = 10 * (1 - damage);
      assert.equal(displacement[1], 2 * load);
      assert.ok(Math.abs(displacement[3] - 2 * load * spring / (3 + spring)) < 1e-10);
    }
  } finally {
    solver.dispose();
  }
});

test("the Rust/WASM external D2Q9 kernel matches the JavaScript solver at oblique open boundaries", () => {
  const columns = 12;
  const rows = 8;
  const solid = new Uint8Array(columns * rows);
  for (let y = 3; y <= 4; y += 1) for (let x = 5; x <= 6; x += 1) solid[y * columns + x] = 1;
  const active = Uint8Array.from(solid, value => Number(!value));
  const initial = initialPopulations(active);
  const reference = {
    columns, rows, active, populations: initial.slice(),
    velocityX: new Float32Array(active.length), velocityY: new Float32Array(active.length),
    density: new Float32Array(active.length)
  };
  const open = new Uint8Array(active.length);
  const inlet = new Uint8Array(active.length);
  const outletSources = new Int32Array(active.length).fill(-1);
  const propagationX = 0.8, propagationY = 0.6;
  for (let y = 0; y < rows; y += 1) {
    for (let x = 0; x < columns; x += 1) {
      const cell = y * columns + x;
      if (x === 0 || y === 0 || x === columns - 1 || y === rows - 1) open[cell] = 1;
      if (x === 0 || y === 0) inlet[cell] = 1;
      else if (open[cell]) outletSources[cell] =
        Math.min(y, rows - 2) * columns + Math.min(x, columns - 2);
    }
  }
  const imposedAt = (step, x, y) => {
    const ramp = smoothstep(0, 650, step);
    const speed = 0.07 * ramp;
    const transverse = (propagationY * x - propagationX * y) / Math.hypot(columns, rows);
    const perturbation = ramp * (0.0045 * Math.sin(transverse * Math.PI * 6 + step * 0.035)
      + 0.002 * Math.sin(transverse * Math.PI * 14 - step * 0.019));
    return { x: propagationX * speed + propagationY * perturbation,
      y: propagationY * speed - propagationX * perturbation };
  };
  for (let step = 240; step < 258; step += 1) {
    referenceLbm(reference, {
      relaxationTime: 0.518, periodicX: false, periodicY: false, open,
      velocity: (x, y, cell) => inlet[cell] ? imposedAt(step, x, y) : null,
      boundaries: next => {
        for (let cell = 0; cell < active.length; cell += 1) {
          if (inlet[cell]) {
            const velocity = imposedAt(step, cell % columns, Math.floor(cell / columns));
            for (let direction = 0; direction < 9; direction += 1) {
              next[cell * 9 + direction] = equilibrium(direction, 1, velocity.x, velocity.y);
            }
          } else if (outletSources[cell] !== -1) {
            next.copyWithin(cell * 9, outletSources[cell] * 9, (outletSources[cell] + 1) * 9);
          }
        }
      }
    });
  }
  const solver = Kernels.createExternalLbm(initial, solid, { inlet, open, outletSources });
  const before = Kernels.counters.externalFlowSteps;
  solver.advance({ columns, rows, startStep: 240, steps: 18, relaxationTime: 0.518,
    maximumInletVelocity: 0.07, propagationX, propagationY, snapshotPopulations: true });
  assert.ok(maximumDifference(solver.populations, reference.populations) < 2e-5);
  assert.ok(maximumDifference(solver.velocityX, reference.velocityX) < 2e-5);
  assert.ok(maximumDifference(solver.velocityY, reference.velocityY) < 2e-5);
  assert.equal(Kernels.counters.externalFlowSteps, before + 18);
  solver.dispose();
});

test("the Rust/WASM internal D2Q9 kernel matches the prior manifold algorithm", () => {
  const columns = 11;
  const rows = 10;
  const active = new Uint8Array(columns * rows);
  const inlet = new Uint8Array(active.length);
  const outlet = new Uint8Array(active.length);
  for (let y = 0; y < rows; y += 1) {
    for (let x = 3; x <= 7; x += 1) active[y * columns + x] = 1;
  }
  for (let x = 3; x <= 7; x += 1) {
    inlet[x] = 1;
    outlet[(rows - 1) * columns + x] = 1;
  }
  const initial = initialPopulations(active);
  const reference = {
    columns, rows, active, populations: initial.slice(),
    velocityX: new Float32Array(active.length), velocityY: new Float32Array(active.length),
    density: new Float32Array(active.length)
  };
  const open = Uint8Array.from(active, (_, cell) => Number(inlet[cell] || outlet[cell]));
  for (let step = 0; step < 20; step += 1) {
    const speed = 0.064 * smoothstep(0, 600, step);
    referenceLbm(reference, {
      relaxationTime: 0.535, periodicX: false, periodicY: false, open,
      velocity: (_x, _y, cell) => inlet[cell] ? { x: 0, y: speed } : null,
      boundaries: next => {
        for (let cell = 0; cell < active.length; cell += 1) {
          if (inlet[cell]) {
            for (let direction = 0; direction < 9; direction += 1) {
              next[cell * 9 + direction] = equilibrium(direction, 1, 0, speed);
            }
          } else if (outlet[cell]) {
            for (let direction = 0; direction < 9; direction += 1) {
              next[cell * 9 + direction] = next[(cell - columns) * 9 + direction];
            }
          }
        }
      }
    });
  }
  const solver = Kernels.createInternalLbm(initial, active, inlet, outlet);
  const before = Kernels.counters.internalFlowSteps;
  solver.advance({ columns, rows, startStep: 0, steps: 20, relaxationTime: 0.535,
    maximumInletVelocity: 0.064, snapshotPopulations: true });
  assert.ok(maximumDifference(solver.populations, reference.populations) < 2e-5);
  assert.ok(maximumDifference(solver.velocityY, reference.velocityY) < 2e-5);
  assert.equal(Kernels.counters.internalFlowSteps, before + 20);
  solver.dispose();
});

test("the Rust/WASM magnetic kernel solves a balanced boundary source on rectangular cells", () => {
  const columns = 10;
  const rows = 8;
  const count = columns * rows;
  const weightX = 0.64;
  const weightY = 1;
  const solid = new Uint8Array(count);
  for (let y = 2; y <= 5; y += 1) {
    for (let x = 3; x <= 6; x += 1) solid[y * columns + x] = 1;
  }
  const source = new Float64Array(count);
  for (let y = 2; y <= 5; y += 1) {
    source[y * columns + 3] = -1;
    source[y * columns + 6] = 1;
  }
  const expected = new Float64Array(count);
  for (let iteration = 0; iteration < 96; iteration += 1) {
    for (let y = 1; y < rows - 1; y += 1) for (let x = 1; x < columns - 1; x += 1) {
      const index = y * columns + x;
      const relaxed = (weightX * (expected[index - 1] + expected[index + 1])
        + weightY * (expected[index - columns] + expected[index + columns]) - source[index])
        / (2 * (weightX + weightY));
      expected[index] += 1.82 * (relaxed - expected[index]);
    }
  }
  const actual = {
    columns, rows, source, weightX, weightY,
    potential: new Float64Array(count), fieldX: new Float64Array(count), fieldY: new Float64Array(count)
  };
  const solver = Kernels.createMagneticSolver(solid);
  const beforeSolve = Kernels.counters.magneticSolves;
  const beforeMeasure = Kernels.counters.magneticMeasures;
  solver.solve(actual, 1.82, 96);
  const metrics = solver.measure(actual);
  assert.ok(maximumDifference(actual.potential, expected) < 1e-12);
  assert.equal(metrics.netSource, 0);
  assert.equal(metrics.sourceMomentX, 12);
  assert.equal(metrics.sourceMomentY, 0);
  assert.ok(metrics.meanLaplaceResidual < 1e-5);
  for (let y = 1; y < rows - 1; y += 1) for (let x = 1; x < columns - 1; x += 1) {
    const index = y * columns + x;
    const hx = solid[index] ? 0 : -0.4 * (expected[index + 1] - expected[index - 1]);
    const hy = solid[index] ? 0 : -0.5 * (expected[index + columns] - expected[index - columns]);
    assert.ok(Math.abs(actual.fieldX[index] - hx) < 1e-12);
    assert.ok(Math.abs(actual.fieldY[index] - hy) < 1e-12);
  }
  assert.equal(Kernels.counters.magneticSolves, beforeSolve + 1);
  assert.equal(Kernels.counters.magneticMeasures, beforeMeasure + 1);
  solver.dispose();
});

test("Rust stencils advance cut cells, fixed walls, and local excitation", () => {
  const active = Uint8Array.from([0, 0, 0, 1, 1, 0, 0, 0, 0]);
  const temperature = Float32Array.from([0, 0, 0, 0.8, 0.2, 0, 0, 0, 0]);
  const east = new Float32Array(9), south = new Float32Array(9), rates = new Float32Array(9).fill(0.2);
  east[3] = 0.5;
  const heat = Kernels.createHeatSolver({ columns: 3, rows: 3, active,
    tags: new Uint8Array(9), temperature, totalSteps: 20, east, south, cellRate: rates });
  heat.advance(0, 1);
  assert.ok(Math.abs(temperature[3] - 0.74) < 1e-7 && Math.abs(temperature[4] - 0.26) < 1e-7);
  heat.advance(1, 1);
  assert.ok(Math.abs(temperature[3] - 0.692) < 1e-7);
  heat.dispose();

  const source = new Float64Array(9);
  source[4] = 1;
  const wave = Kernels.createWaveSolver({ columns: 3, rows: 3, active, source, coefficient: 0.115,
    damping: 0, fixedZero: true });
  wave.advance(0.2);
  wave.advance(0);
  assert.ok(Math.abs(wave.current()[4] - 0.308) < 1e-7);
  assert.ok(Math.abs(wave.current()[3] - 0.023) < 1e-7);
  wave.dispose();

  const u = new Float32Array(9), v = new Float32Array(9);
  const reaction = Kernels.createReactionSolver({ columns: 3, rows: 3, active, u, v, diffusion: 0.55 });
  reaction.setStimulus([4]);
  reaction.advance(2.25);
  reaction.snapshot();
  assert.ok(Math.abs(u[4] - 0.27) < 1e-7 && u[3] === 0);
  reaction.setStimulus([]);
  reaction.advance(2.25);
  reaction.snapshot();
  assert.ok(Math.abs(u[3] - 0.0170136) < 1e-7);
  reaction.dispose();
});

test("Rust electrostatics matches the reference anisotropic Laplace solve", () => {
  const Core = require("../src/core.js");
  const columns = 15, rows = 11;
  const solid = new Uint8Array(columns * rows);
  for (const index of [80, 81, 95, 96]) solid[index] = 1;
  const initial = Float32Array.from(solid, material => material ? 0 : 1);
  const input = { columns, rows, solid, dx: 0.06, dy: 0.09 };
  const potential = initial.slice(), reference = initial.slice();
  const rust = Kernels.solveElectricField({ ...input, potential });
  const js = Core.solveElectrostaticField({ ...input, potential: reference });
  assert.ok(maximumDifference(potential, reference) < 2e-6);
  assert.ok(maximumDifference(rust.fieldX, js.fieldX) < 2e-5);
  assert.ok(maximumDifference(rust.fieldY, js.fieldY) < 2e-5);
});

test("Rust matrix-free truss equilibrium preserves prescribed displacement and reaction force", () => {
  const displacement = new Float64Array([1, 0, 0, 0]);
  const product = new Float64Array(4);
  const stats = Kernels.solveTruss({
    elements: [{ a: 0, b: 2, xx: 3, xy: 0, yy: 0 }],
    diagonal: new Float64Array([3, 0, 3, 0]),
    force: new Float64Array([0, 0, 6, 0]), fixed: new Uint8Array([1, 1, 0, 1]),
    displacement, product, limit: 5, tolerance: 1e-12
  });
  assert.deepEqual([...displacement], [1, 0, 3, 0]);
  assert.deepEqual([...product], [-6, 0, 6, 0]);
  assert.equal(stats.residualNorm2, 0);
});
