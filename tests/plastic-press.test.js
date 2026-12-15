const test = require("node:test");
const assert = require("node:assert/strict");

const Press = require("../src/plastic-press.js");

test("bilinear return mapping yields and retains plastic strain after elastic unloading", () => {
  const elastic = Press.monotonicResponse(0.01);
  assert.equal(elastic.yielded, false);
  assert.equal(elastic.plasticStrain, 0);
  assert.equal(elastic.stressMPa, 11);

  const peak = Press.materialResponse(Press.LOAD_END);
  const released = Press.materialResponse(1);
  assert.equal(peak.yielded, true);
  assert.ok(peak.stressMPa > Press.MATERIAL.yieldStressMPa);
  assert.ok(peak.plasticStrain > 0.06);
  assert.equal(released.phase, "PERMANENT SET");
  assert.equal(released.stressMPa, 0);
  assert.equal(released.elasticStrain, 0);
  assert.equal(released.totalStrain, peak.plasticStrain);
  assert.equal(released.plasticStrain, peak.plasticStrain);
});

test("unloading follows the elastic modulus without changing accumulated plastic strain", () => {
  const peak = Press.materialResponse(Press.LOAD_END);
  const unloading = Press.materialResponse(0.73);
  assert.equal(unloading.phase, "ELASTIC UNLOADING");
  assert.equal(unloading.plasticStrain, peak.plasticStrain);
  assert.ok(unloading.stressMPa > 0 && unloading.stressMPa < peak.stressMPa);
  assert.ok(Math.abs(unloading.stressMPa
    - Press.MATERIAL.elasticModulusMPa * unloading.elasticStrain) < 1e-12);
  assert.ok(unloading.totalStrain < peak.totalStrain);
  assert.ok(unloading.totalStrain > unloading.plasticStrain);
});

test("the unloaded ram retracts continuously while contact force remains zero", () => {
  const release = Press.materialResponse(Press.RELEASE_END);
  const lifting = Press.materialResponse(0.92);
  const clear = Press.materialResponse(1);
  assert.equal(release.stressMPa, 0);
  assert.equal(lifting.stressMPa, 0);
  assert.equal(clear.stressMPa, 0);
  assert.equal(release.ramRetractionFraction, 0);
  assert.ok(lifting.ramRetractionFraction > 0 && lifting.ramRetractionFraction < 1);
  assert.equal(clear.ramRetractionFraction, 1);
});

test("the platens close the row gaps before material compression begins", () => {
  const initial = Press.materialResponse(0);
  const sliding = Press.materialResponse(Press.ASSEMBLY_END * 0.5);
  const packed = Press.materialResponse(Press.ASSEMBLY_END);
  const compressing = Press.materialResponse((Press.ASSEMBLY_END + Press.LOAD_END) * 0.5);
  assert.equal(initial.phase, "ROW ASSEMBLY");
  assert.equal(initial.assemblyFraction, 0);
  assert.equal(initial.totalStrain, 0);
  assert.ok(sliding.assemblyFraction > 0 && sliding.assemblyFraction < 1);
  assert.equal(sliding.totalStrain, 0);
  assert.equal(packed.assemblyFraction, 1);
  assert.equal(packed.totalStrain, 0);
  assert.equal(compressing.phase, "ROW COMPRESSION");
  assert.equal(compressing.assemblyFraction, 1);
  assert.ok(compressing.totalStrain > 0);
});

test("packing layout preserves one row center while closing every inter-numeral gap", () => {
  const regions = [
    { left: 0, right: 20, top: 0, bottom: 50 },
    { left: 32, right: 52, top: 2, bottom: 52 },
    { left: 65, right: 90, top: -1, bottom: 49 },
    { left: 104, right: 126, top: 1, bottom: 51 }
  ];
  const row = Press.packingLayout(regions, 5);
  assert.equal(row.regions.length, 4);
  assert.deepEqual(row.initialGaps, [12, 13, 14]);
  assert.ok(row.targetGap < Math.min(...row.initialGaps));
  assert.ok(row.packedWidth < row.initialWidth);
  assert.ok(Math.abs((row.regions[0].targetLeft + row.regions.at(-1).targetRight) * 0.5
    - row.centerX) < 1e-12);
  for (let index = 1; index < row.regions.length; index++) {
    assert.ok(Math.abs(row.regions[index].targetLeft
      - row.regions[index - 1].targetRight - row.targetGap) < 1e-12);
  }
});

test("vertical tributary-width contact forces are distributed across side nodes and balance the anvil", () => {
  const nodes = [
    { x: 0, y: 0 }, { x: 0, y: 12 }, { x: 0, y: 30 },
    { x: 40, y: 0 }, { x: 40, y: 10 }, { x: 40, y: 30 }
  ];
  const contact = Press.distributedContact(nodes, [{ left: [0, 1, 2], right: [3, 4, 5] }], 240, 4);
  assert.equal(contact.appliedLoads.length, 3);
  assert.equal(contact.reactionLoads.length, 3);
  assert.ok(new Set(contact.appliedLoads.map(load => load.forceN)).size > 1);
  assert.ok(contact.appliedLoads.every(load => load.forceN > 0));
  assert.ok(contact.reactionLoads.every(load => load.forceN < 0));
  assert.ok(Math.abs(contact.residualN) < 1e-9);
  assert.ok(Math.abs(contact.appliedLoads.reduce((sum, load) => sum + load.forceN, 0)
    + contact.reactionLoads.reduce((sum, load) => sum + load.forceN, 0)) < 1e-9);

  const pose = {
    x: Float64Array.from(nodes, node => node.x),
    y: Float64Array.from(nodes, node => node.y)
  };
  const appliedArrows = Press.horizontalLoadArrows(contact.appliedLoads, pose,
    load => load.forceN, { reference: 100 });
  const reactionArrows = Press.horizontalLoadArrows(contact.reactionLoads, pose,
    load => load.forceN, { reference: 100 });
  assert.ok(appliedArrows.every(arrow => arrow.fx > 0 && arrow.headAtContact));
  assert.ok(reactionArrows.every(arrow => arrow.fx < 0 && arrow.headAtContact));
});

test("released material keeps its horizontal shortening and transverse barreling", () => {
  const response = Press.materialResponse(1);
  const region = { left: 0, right: 200, top: 0, bottom: 100 };
  const entry = { region, packDx: 0 };
  const row = { centerX: 100, packedWidth: 200, top: 0, bottom: 100 };
  const left = Press.deformation(entry, row, response, 0, 50);
  const middle = Press.deformation(entry, row, response, 100, 100);
  const right = Press.deformation(entry, row, response, 200, 50);
  assert.ok(left.dx > 6);
  assert.ok(middle.dy > 2);
  assert.ok(right.dx < -6);
  assert.ok(Math.abs(left.dx + right.dx) < 1e-12);
  assert.equal(response.stressMPa, 0);
});
