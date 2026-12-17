const test = require("node:test");
const assert = require("node:assert/strict");
const Press = require("../src/plastic-press.js");
require("../src/numeral-curves");
require("../src/numeral-geometry");

test("bilinear response reaches yield continuously and then hardens", () => {
  const { elasticModulusMPa, yieldStressMPa, hardeningModulusMPa } = Press.MATERIAL;
  const elastic = Press.monotonicResponse(0.01);
  assert.equal(elastic.yielded, false);
  assert.equal(elastic.plasticStrain, 0);
  assert.equal(elastic.stressMPa, 11);
  const onset = yieldStressMPa / elasticModulusMPa;
  assert.ok(Math.abs(Press.monotonicResponse(onset).stressMPa - yieldStressMPa) < 1e-10);
  const yielded = Press.monotonicResponse(0.105);
  assert.ok(yielded.yielded && yielded.plasticStrain > 0.06);
  assert.ok(Math.abs(yielded.stressMPa - yieldStressMPa
    - hardeningModulusMPa * yielded.plasticStrain) < 1e-10);
});

test("numeral bodies settle, transmit platen load and retain plastic set on unloading", () => {
  const contours = [0, 38, 76, 114].map(x => [
    { x, y: 0 }, { x: x + 24, y: 0 }, { x: x + 26, y: 46 }, { x, y: 50 }
  ]);
  const mask = { contours, contains: globalThis.NumeralGeometry.prepareContains(contours),
    bounds: { left: 0, right: 140, top: 0, bottom: 50, height: 50, width: 140, cx: 70, cy: 25 } };
  const state = Press.create(mask, 2, 213);
  const initial = Press.frameAt(state, 0);
  const settled = Press.frameAt(state, 0.16);
  const loaded = Press.frameAt(state, 0.61);
  const released = Press.frameAt(state, 1);
  assert.ok(initial.bodies.length === 4 && initial.contacts.length === 0);
  assert.ok(settled.contacts.some(contact => contact.kind === "floor"));
  assert.ok(settled.bodies.every(body => body.y > body.originY));
  assert.ok(settled.bodies.some(body => Math.abs(body.angle) > 0.02));
  assert.ok(loaded.width < settled.width && released.width > loaded.width);
  assert.ok(loaded.loadPath && loaded.strain.stressMPa > 0 && loaded.strain.plasticStrain > 0.02);
  const loadedBodies = loaded.bodies.map((pose, index) => ({ ...state.bodies[index], ...pose }));
  const measured = state.solver.relax({ ...state, bodies: loadedBodies }, loaded.width, loaded.strain, 0);
  const digitPairs = new Set(measured.filter(contact => contact.kind === "digit")
    .map(({ a, b }) => `${loadedBodies.indexOf(a)}-${loadedBodies.indexOf(b)}`));
  assert.deepEqual(digitPairs, new Set(["0-1", "1-2", "2-3"]));
  assert.ok(measured.every(contact => Math.abs(contact.depth) < 0.05));
  assert.ok(released.strain.plasticStrain >= loaded.strain.plasticStrain);
  assert.equal(released.strain.stressMPa, 0);
  assert.deepEqual(Press.frameAt(state, 0.16), settled);
});

test("a digit can sit inside a concavity without transmitting load across the empty space", () => {
  const contours = [
    [[0, 0], [44, 0], [44, 8], [10, 8], [10, 42], [44, 42], [44, 50], [0, 50]],
    [[18, 12], [30, 12], [30, 38], [18, 38]]
  ].map(loop => loop.map(([x, y]) => ({ x, y })));
  const mask = { contours, contains: globalThis.NumeralGeometry.prepareContains(contours),
    bounds: { left: 0, right: 44, top: 0, bottom: 50, height: 50, width: 44, cx: 22, cy: 25 } };
  const state = Press.create(mask, 1, 213);
  const strain = Press.monotonicResponse(0);
  const contacts = () => state.solver.relax(state, state.openWidth, strain, 0)
    .filter(contact => contact.kind === "digit");
  assert.equal(contacts().length, 0);
  state.bodies[1].y -= 4.1;
  const hit = contacts()[0];
  assert.ok(hit && hit.ny > 0.99);
  assert.ok(Math.abs(hit.depth - 0.1) < 0.01);
  assert.ok(Math.abs(hit.y - 7.95) < 0.01);
});
