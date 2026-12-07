const test = require("node:test");
const assert = require("node:assert/strict");
const TankALEMesh = require("../src/tank-ale-mesh");
const TankALETransport = require("../src/tank-ale-transport");

test("rotating and lifting an ALE obstacle preserves cell volumes in the swept-face balance", () => {
  const columns = 40, rows = 28, dx = 0.02, dy = 0.02;
  const owners = Uint8Array.from({ length: columns * rows }, (_, i) => {
    const x = i % columns, y = Math.floor(i / columns);
    return Number(x >= 17 && x < 23 && y >= 12 && y < 16);
  });
  const body = { x: 0.4, y: 0.28, angle: 0 };
  const mesh = TankALEMesh.create({ columns, rows, dx, dy, owners, bodies: [body] });
  const areaRest = mesh.area.slice();
  for (let frame = 1; frame <= 16; frame++) {
    const q = frame / 16;
    assert.ok(TankALEMesh.advance(mesh, [{ x: body.x + q * 0.013, y: body.y - q * 0.023, angle: q * 0.1 }]));
    const swept = new Float64Array(owners.length);
    for (const { a, b, swept: volume, distance } of mesh.faces) {
      assert.ok(distance > 0);
      swept[a] += volume;
      if (b >= 0) swept[b] -= volume;
    }
    for (let i = 0; i < owners.length; i++) {
      const actual = owners[i] ? mesh.area[i] - areaRest[i] : mesh.area[i] - mesh.areaOld[i] - swept[i];
      assert.ok(Math.abs(actual) < 1e-13);
    }
  }
  const last = mesh.area.slice();
  assert.equal(TankALEMesh.advance(mesh, [{ x: 0, y: 0, angle: 1 }]), false);
  assert.deepEqual(mesh.area, last);
});

test("relative ALE flux advects both inventories through an expanding control volume", () => {
  const mesh = {
    active: Uint8Array.of(1, 1), areaOld: Float64Array.of(1, 1), area: Float64Array.of(0.9, 1.1),
    faces: [{ a: 0, b: 1, relativeFlux: 0.2 }]
  };
  const state = TankALETransport.create(mesh);
  state.water.set([0.2, 0.9]);
  state.gasMass.set([0.8, 0.12]);
  assert.ok(TankALETransport.transport(state, 0.5));
  assert.ok(Math.abs(state.water[0] * 0.9 - 0.18) < 1e-13);
  assert.ok(Math.abs(state.water[1] * 1.1 - 0.92) < 1e-13);
  assert.ok(Math.abs(state.gasMass[0] - 0.72) < 1e-13);
  assert.ok(Math.abs(state.gasMass[1] - 0.20) < 1e-13);
  assert.equal(state.waterIn + state.waterOut + state.gasIn + state.gasOut, 0);
});

test("ALE transport rejects pressure flux that cannot fit a shrinking closed cell", () => {
  const mesh = {
    active: Uint8Array.of(1), areaOld: Float64Array.of(1), area: Float64Array.of(0.89), faces: []
  };
  const state = TankALETransport.create(mesh);
  state.water[0] = 0.9;
  const initialGas = state.gasMass[0];
  assert.equal(TankALETransport.transport(state, 0.1), false);
  assert.equal(state.water[0], 0.9);
  assert.equal(state.gasMass[0], initialGas);
});

test("a water-only diffuser cannot silently turn a rejected water flux into atmospheric gas", () => {
  const mesh = {
    active: Uint8Array.of(1), areaOld: Float64Array.of(1), area: Float64Array.of(1),
    faces: [{ a: 0, b: -1, relativeFlux: -0.2, port: { inflow: 0.2, fill: 1 } }]
  };
  const state = TankALETransport.create(mesh);
  state.water[0] = 0.95;
  const initialGas = state.gasMass[0];
  assert.equal(TankALETransport.transport(state, 0.5), false);
  assert.equal(state.water[0], 0.95);
  assert.equal(state.gasMass[0], initialGas);
  assert.equal(state.gasIn, 0);
});
