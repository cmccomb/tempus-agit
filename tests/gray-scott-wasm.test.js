const test = require("node:test");
const assert = require("node:assert/strict");

require("../src/gray-scott-wasm.js");
const Kernel = require("../src/gray-scott-kernel.js");

function neighbor(field, active, columns, rows, x, y, center) {
  if (x < 0 || x >= columns || y < 0 || y >= rows) return center;
  const index = y * columns + x;
  return active[index] ? field[index] : center;
}

function laplacian(field, active, columns, rows, x, y, center) {
  const cardinal = neighbor(field, active, columns, rows, x - 1, y, center)
    + neighbor(field, active, columns, rows, x + 1, y, center)
    + neighbor(field, active, columns, rows, x, y - 1, center)
    + neighbor(field, active, columns, rows, x, y + 1, center);
  const diagonal = neighbor(field, active, columns, rows, x - 1, y - 1, center)
    + neighbor(field, active, columns, rows, x + 1, y - 1, center)
    + neighbor(field, active, columns, rows, x - 1, y + 1, center)
    + neighbor(field, active, columns, rows, x + 1, y + 1, center);
  return cardinal * 0.2 + diagonal * 0.05 - center;
}

function reference(initialU, initialV, active, columns, rows, parameters, steps) {
  let u = Float32Array.from(initialU);
  let v = Float32Array.from(initialV);
  for (let step = 0; step < steps; step += 1) {
    const nextU = new Float32Array(u.length);
    const nextV = new Float32Array(v.length);
    for (let y = 0; y < rows; y += 1) {
      for (let x = 0; x < columns; x += 1) {
        const index = y * columns + x;
        if (!active[index]) continue;
        const reaction = u[index] * v[index] * v[index];
        nextU[index] = Math.max(0, Math.min(1.25,
          u[index] + parameters.diffusionU * laplacian(u, active, columns, rows, x, y, u[index])
            - reaction + parameters.feed * (1 - u[index])));
        nextV[index] = Math.max(0, Math.min(1.25,
          v[index] + parameters.diffusionV * laplacian(v, active, columns, rows, x, y, v[index])
            + reaction - (parameters.feed + parameters.kill) * v[index]));
      }
    }
    u = nextU;
    v = nextV;
  }
  return { u, v };
}

test("the Rust/WASM Gray-Scott kernel matches the JavaScript no-flux reference", () => {
  assert.equal(Kernel.available, true, Kernel.initializationError);
  const columns = 12;
  const rows = 8;
  const active = new Uint8Array(columns * rows).fill(1);
  for (let y = 2; y <= 5; y += 1) {
    for (let x = 5; x <= 6; x += 1) active[y * columns + x] = 0;
  }
  const u = new Float32Array(active.length);
  const v = new Float32Array(active.length);
  for (let index = 0; index < active.length; index += 1) {
    if (!active[index]) continue;
    u[index] = 1 - (index % 7) * 0.001;
    v[index] = 0.004 + (index % 5) * 0.001;
  }
  for (const center of [2 * columns + 2, 5 * columns + 9]) {
    u[center] = 0.48;
    v[center] = 0.27;
  }
  const parameters = {
    columns, rows, diffusionU: 0.16, diffusionV: 0.08, feed: 0.03, kill: 0.057
  };
  const expected = reference(u, v, active, columns, rows, parameters, 80);
  const state = Kernel.create(active, u, v);
  const actual = state.advance(80, parameters);
  state.dispose();
  let maximumError = 0;
  for (let index = 0; index < active.length; index += 1) {
    maximumError = Math.max(maximumError,
      Math.abs(actual.u[index] - expected.u[index]),
      Math.abs(actual.v[index] - expected.v[index]));
  }
  assert.ok(maximumError < 0.0003, `maximum field error ${maximumError}`);
});

test("the Rust/WASM Gray-Scott kernel replays deterministically", () => {
  const columns = 7;
  const rows = 5;
  const active = new Uint8Array(columns * rows).fill(1);
  const u = new Float32Array(active.length).fill(1);
  const v = new Float32Array(active.length);
  u[10] = 0.48;
  v[10] = 0.27;
  const parameters = {
    columns, rows, diffusionU: 0.16, diffusionV: 0.08, feed: 0.022, kill: 0.051
  };
  const first = Kernel.create(active, u, v);
  const second = Kernel.create(active, u, v);
  const a = first.advance(120, parameters);
  const b = second.advance(120, parameters);
  first.dispose();
  second.dispose();
  assert.deepEqual(a.u, b.u);
  assert.deepEqual(a.v, b.v);
});
