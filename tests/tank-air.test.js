const test = require("node:test");
const assert = require("node:assert/strict");
const air = require("../src/tank-air.js");

function chamber(type) {
  const mask = {
    bounds: { top: 14, height: 56 },
    contains(x, y) {
      if (x < 22 || x > 78 || y < 14 || y > 70) return false;
      return x < 31 || x > 69 || (type === "cup" ? y > 61 : y < 23);
    }
  };
  const state = air.create(mask, { left: 0, right: 100 }, 0.50, 0.70, 100,
    { left: -0.1, right: 0.1, top: 2, bottom: 2.01 });
  air.pose(state, { angle: 0, y: 1.5 });
  assert.equal(state.pockets.length, 1);
  assert.equal(state.pockets[0].chamber.type, type);
  return state;
}

test("an upright cup displaces water with atmospheric air until the mouth overtops", () => {
  const state = chamber("cup");
  const { lip } = state.pockets[0];
  const surface = lip + 0.10;
  const before = air.evaluate(state, surface).chambers[0];
  assert.equal(before.pressurePa, air.atmosphere);
  assert.ok(before.excluded > 0);
  air.exchange(state, surface, 1, 4.5);
  assert.equal(air.evaluate(state, surface).chambers[0].water, 0);
  const overtopped = lip - 0.08;
  air.exchange(state, overtopped, 1, 4.5);
  const after = air.evaluate(state, overtopped).chambers[0];
  assert.ok(after.water > 0 && after.gasArea < before.gasArea);
  assert.ok(after.pressurePa > air.atmosphere);
  assert.ok(after.pressurePa <= air.atmosphere + air.pascalsPerPitch * 0.08 + 1e-8);
  assert.ok(after.gasPV < before.gasPV);
  assert.ok(Math.abs(after.gasArea + after.water - after.capacity) < 1e-8);
  assert.ok(Math.abs(air.evaluate(state, overtopped).area - after.gasArea) < 1e-8);
});

test("a submerged inverted cup conserves P·V, then reconnects to air as it emerges", () => {
  const state = chamber("bell");
  const { lip } = state.pockets[0];
  air.exchange(state, lip + 0.01, 1 / 60, 4.5);
  const dry = air.evaluate(state, lip + 0.01).chambers[0];
  const shallow = air.evaluate(state, lip - 0.15).chambers[0];
  const deep = air.evaluate(state, lip - 0.40).chambers[0];
  assert.ok(deep.pressurePa > shallow.pressurePa && shallow.pressurePa > dry.pressurePa);
  assert.ok(deep.gasArea < shallow.gasArea && shallow.gasArea < dry.gasArea);
  assert.ok(Math.abs(deep.pressurePa * deep.gasArea - dry.gasPV) < 0.001);
  assert.ok(Math.abs(deep.pressurePa - (air.atmosphere + air.pascalsPerPitch * (deep.inner - deep.surface))) < 1e-8);
  air.exchange(state, lip - 0.40, 1 / 60, 4.5);
  air.exchange(state, lip + 0.01, 1 / 60, 4.5);
  const emerged = air.evaluate(state, lip + 0.01).chambers[0];
  assert.equal(emerged.pressurePa, air.atmosphere);
  assert.equal(emerged.gasArea, dry.gasArea);
  assert.equal(emerged.excluded, 0);
});
