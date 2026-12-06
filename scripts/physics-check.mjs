import { chromium } from "playwright-core";
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const chrome = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const port = Number(process.env.TEMPUS_PHYSICS_PORT || 4182);
const server = spawn("python3", ["-m", "http.server", String(port), "--directory", repo], { stdio: "ignore" });

async function waitForServer(url) {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    try {
      if ((await fetch(url)).ok) return;
    } catch (_) {}
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("Physics-check server did not start");
}

try {
  await waitForServer(`http://127.0.0.1:${port}/`);
  const browser = await chromium.launch({ executablePath: chrome, headless: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });
  const visit = async (mode, progress, clock = "12:34") => {
    const start = encodeURIComponent(`2026-01-01T${clock}:00`);
    await page.goto(
      `http://127.0.0.1:${port}/?mode=${mode}&p=${progress}&view=technical&ui=0&start=${start}`,
      { waitUntil: "networkidle", timeout: 180_000 }
    );
    await page.waitForFunction(() => document.body.dataset.playbackReady === "true", null, { timeout: 180_000 });
    return page.evaluate((selectedMode) => window.ChronoSimulations.getTelemetry(selectedMode), mode);
  };

  const internalFlow = await visit("internalflow", 0.82);
  if (internalFlow?.pipeCount !== 4
    || internalFlow.edgeConnectedPipeCount !== internalFlow.pipeCount
    || internalFlow.inletEdgeCellCount < internalFlow.pipeCount
    || internalFlow.outletEdgeCellCount < internalFlow.pipeCount
    || internalFlow.inletMeanSpeed <= 1e-4
    || internalFlow.outletMeanSpeed <= 1e-4
    || internalFlow.punctuationCellCount !== 0
    || internalFlow.punctuationFluidOverlap !== 0) {
    throw new Error(`Each digit must connect top-to-bottom with no separator mesh: ${JSON.stringify(internalFlow)}`);
  }
  console.log("internalflow", JSON.stringify(internalFlow));

  const reaction = await visit("reaction", 0.95);
  if (!reaction?.restartCounts?.length || reaction.restartCounts.some((count) => count < 1)) {
    throw new Error(`Each reaction component must restart: ${JSON.stringify(reaction)}`);
  }
  if (!reaction.restartEvents.some((event) => event.otherActive)) {
    throw new Error(`Expected a restart while another character remains active: ${JSON.stringify(reaction)}`);
  }
  console.log("reaction", JSON.stringify(reaction));

  const waveScattering = await visit("wavescattering", 0.5, "12:08");
  if (waveScattering?.solidCellCount <= 0
    || waveScattering.boundaryEdgeCount <= 0
    || waveScattering.filledFontOverlay !== false) {
    throw new Error(`Wave scattering must outline its physical obstacle without a filled font overlay: ${JSON.stringify(waveScattering)}`);
  }
  console.log("wavescattering", JSON.stringify(waveScattering));

  const distalSiteClocks = ["12:34", "01:23", "04:56", "07:08", "09:18"];
  for (const clock of distalSiteClocks) {
    const thermal = await visit("thermal", 0.25, clock);
    if (thermal?.siteRule !== "farthest-material-path-from-inboard-mid-stroke"
      || thermal.componentCount !== 4
      || thermal.sourceCellCount < 32
      || thermal.sinkCellCount < 32
      || thermal.periodSeconds !== 30
      || thermal.sourceTemperature < 0.99
      || thermal.sites.some((site) => site.distalOnTopRow
        || site.geodesicDistance < 20
        || site.probeTemperatures.length !== 5
        || site.probeTemperatures[0] <= site.probeTemperatures[1])) {
      throw new Error(`Thermal sources must be localized at intrinsic distal sites for ${clock}: ${JSON.stringify(thermal)}`);
    }
    const wave = await visit("wave", 0.12, clock);
    if (wave?.siteRule !== thermal.siteRule
      || wave.componentCount !== 4
      || wave.sourceCellCount < 60
      || wave.energy <= 1
      || wave.maximumDisplacement <= 0.01
      || wave.sites.some((site) => site.distalOnTopRow
        || site.geodesicDistance < 30
        || site.sourceCellCount < 12
        || site.meanEnergy <= 1e-5)) {
      throw new Error(`Wave pulses must launch from each intrinsic distal site for ${clock}: ${JSON.stringify(wave)}`);
    }
    console.log(`distal-sites-${clock}`, JSON.stringify({ thermal, wave }));
  }
  const thermalCooling = await visit("thermal", 0.5, "12:34");
  if (thermalCooling.sourceTemperature > 0.081
    || thermalCooling.sites.some((site) => site.probeTemperatures[1] <= thermalCooling.sourceTemperature + 0.01)) {
    throw new Error(`Thermal diffusion must lag the cooling source along each connected stroke: ${JSON.stringify(thermalCooling)}`);
  }
  const quietWave = await visit("wave", 0, "12:34");
  if (quietWave.energy !== 0 || quietWave.maximumDisplacement !== 0) {
    throw new Error(`The internal wave domain must be quiet before its distal pulse: ${JSON.stringify(quietWave)}`);
  }

  const seismic = await visit("seismic", 0.5);
  const seismicOppositePhase = await visit("seismic", 0.508);
  if (Math.abs(seismic.driveFrequencyHz - seismic.freeDecayFrequencyHz) > 0.12
    || seismic.driveFrequencyHz < 0.9 || seismic.driveFrequencyHz > 1.05
    || seismic.highFrequencyAmplitudeRatio >= 0.3
    || seismic.signedColorQuantity !== "relativeDisplacement"
    || seismic.signedColorRange <= 0
    || seismic.signedColorNeutral !== 0
    || Math.abs(seismic.signedColorRange - seismicOppositePhase.signedColorRange) > 1e-9
    || Math.min(seismic.signedResponseMinimum, seismicOppositePhase.signedResponseMinimum) >= -0.05
    || Math.max(seismic.signedResponseMaximum, seismicOppositePhase.signedResponseMaximum) <= 0.05) {
    throw new Error(`Shake-table dynamics and signed color scale failed: ${JSON.stringify({ seismic, seismicOppositePhase })}`);
  }
  console.log("seismic", JSON.stringify({ seismic, seismicOppositePhase }));

  const voidCompression = await visit("voidcompression", 0.9, "12:08");
  if (voidCompression?.islandCount !== 0 || voidCompression.strutCount !== 0
    || voidCompression.topJointCount < 2 || voidCompression.bottomJointCount < 2) {
    throw new Error(`The open-counter plate must carry load without isolated centers or added struts: ${JSON.stringify(voidCompression)}`);
  }
  if (voidCompression.boundaryControl !== "uniform-nominal-face-traction"
    || !(voidCompression.topResultantN > 0 && voidCompression.shortening > 0)
    || Math.abs(voidCompression.topResultantN + voidCompression.bottomResultantN) > 1e-8
    || Math.abs(voidCompression.topBoundaryLength - voidCompression.bottomBoundaryLength) > 1e-8
    || Math.abs(voidCompression.netMomentNpx) > 1e-4
    || !(voidCompression.forceResidual < 1e-5
      && voidCompression.stabilizationReactionN / voidCompression.topResultantN < 1e-5)) {
    throw new Error(`Compression must equilibrate balanced uniform face traction: ${JSON.stringify(voidCompression)}`);
  }
  console.log("voidcompression", JSON.stringify(voidCompression));

  const structural = await visit("structural", 0.8);
  if (structural?.loadedSpanCount < 4
    || structural.loadJointCount <= structural.loadedSpanCount
    || structural.supportJointCount <= structural.loadedSpanCount
    || structural.decorativeBoundingBox !== false) {
    throw new Error(`Structural loads and supports must remain distributed across solver joints: ${JSON.stringify(structural)}`);
  }
  console.log("structural", JSON.stringify(structural));

  const electrostaticZero = await visit("electrostatics", 0);
  const electrostaticMid = await visit("electrostatics", 0.35);
  const electrostaticLate = await visit("electrostatics", 0.9);
  if (electrostaticZero?.driveScale !== 0
    || electrostaticZero.maximumFieldVPerM !== 0
    || electrostaticZero.visibleFieldLineCount !== 0
    || electrostaticMid.driveScale <= 0 || electrostaticMid.driveScale >= 1
    || electrostaticLate.driveScale !== 1
    || electrostaticMid.maximumFieldVPerM <= 0
    || electrostaticLate.maximumFieldVPerM <= electrostaticMid.maximumFieldVPerM
    || electrostaticLate.visibleFieldLineCount < 32
    || electrostaticLate.rippleAmplitude !== 0
    || electrostaticLate.fixedSpatialNormalization !== true) {
    throw new Error(`Electrostatic boundary drive must ramp from zero without decorative motion: ${JSON.stringify({ electrostaticZero, electrostaticMid, electrostaticLate })}`);
  }
  console.log("electrostatics", JSON.stringify({ electrostaticZero, electrostaticMid, electrostaticLate }));

  const magneticNegative = await visit("magneticfield", 0, "12:08");
  const magneticPositive = await visit("magneticfield", 0.5, "12:08");
  const magneticReturn = await visit("magneticfield", 0.95, "12:08");
  const magneticStates = [magneticNegative, magneticPositive, magneticReturn];
  if (magneticStates.some((state) => state?.solver !== "magnetic-scalar-potential-poisson"
      || state.solverIterations < 200
      || Math.abs(state.netMagneticCharge) > 1e-8
      || state.maximumStrayField <= 0
      || state.meanLaplaceResidual > 1e-4
      || state.meanNearField <= state.meanFarField
      || state.fieldLineCount < 6
      || Math.sign(state.appliedFieldLattice) !== Math.sign(state.appliedField)
      || state.appliedToSaturationStrayRatio !== 0.08
      || state.unmappedMaterialCellCount !== 0
      || state.sourceMomentX * state.magnetization >= 0)
    || magneticNegative.magnetization > -0.8
    || magneticPositive.magnetization < 0.8
    || magneticReturn.magnetization > -0.8
    || Math.sign(magneticNegative.sourceMomentX) === Math.sign(magneticPositive.sourceMomentX)
    || Math.sign(magneticPositive.sourceMomentX) === Math.sign(magneticReturn.sourceMomentX)) {
    throw new Error(`External magnetostatic field must follow RFIM reversal and remain source-free outside: ${JSON.stringify({ magneticNegative, magneticPositive, magneticReturn })}`);
  }
  console.log("magneticfield", JSON.stringify({ magneticNegative, magneticPositive, magneticReturn }));

  const voidFractureRest = await visit("voidfracture", 0, "12:08");
  const voidFractureLoaded = await visit("voidfracture", 0.9, "12:08");
  if (voidFractureRest?.maximumApertureDisplacement !== 0
    || voidFractureRest.failedFraction !== 0
    || voidFractureRest.failedFaceCount !== 0
    || voidFractureRest.failureEvents.length !== 0
    || voidFractureRest.firstSnapSeconds !== null
    || voidFractureRest.seededWeakBondCount <= 0
    || voidFractureLoaded?.maximumApertureDisplacement <= 0.1
    || voidFractureLoaded.materialFaceCount < 10
    || voidFractureLoaded.failedFraction <= 0
    || voidFractureLoaded.failedFaceCount <= 0
    || voidFractureLoaded.largestTearFaceCount < 2
    || voidFractureLoaded.failureEvents.length <= 0
    || voidFractureLoaded.firstSnapSeconds == null
    || voidFractureLoaded.firstSnapSeconds <= 0) {
    throw new Error(`Fracture apertures must deform and separate: rest=${JSON.stringify(voidFractureRest)} loaded=${JSON.stringify(voidFractureLoaded)}`);
  }
  console.log("voidfracture", JSON.stringify({ rest: voidFractureRest, loaded: voidFractureLoaded }));

  const fractureRest = await visit("fracture", 0);
  const fracture = await visit("fracture", 0.9);
  if (fractureRest?.failedFraction !== 0
    || fractureRest.failureEvents.length !== 0
    || fractureRest.firstSnapSeconds !== null
    || fractureRest.seededWeakBondCount <= 0
    || !fracture?.failureEvents?.length || fracture.firstSnapSeconds == null
    || fracture.renderFraction <= 0 || fracture.renderFraction >= 1) {
    throw new Error(`Internal fracture snap telemetry failed: rest=${JSON.stringify(fractureRest)} loaded=${JSON.stringify(fracture)}`);
  }
  console.log("fracture", JSON.stringify({ rest: fractureRest, loaded: fracture }));

  const granularPacing = [];
  for (const progress of [0.1, 0.25, 0.5, 0.75, 0.9, 0.95, 0.98]) {
    const sample = await visit("granular", progress, "12:34");
    granularPacing.push({ progress, dischargedPercent: sample.dischargedPercent, remainingCount: sample.remainingCount });
  }
  for (let index = 1; index < granularPacing.length; index += 1) {
    if (granularPacing[index].remainingCount > granularPacing[index - 1].remainingCount) {
      throw new Error(`Granular discharge must be monotonic: ${JSON.stringify(granularPacing)}`);
    }
  }
  if (granularPacing[0].remainingCount < 300
    || granularPacing[1].dischargedPercent > 70
    || granularPacing[3].dischargedPercent < 75
    || granularPacing[4].remainingCount < 1
    || granularPacing.at(-1).remainingCount > 20) {
    throw new Error(`Granular flow must remain gradual and active late in the minute: ${JSON.stringify(granularPacing)}`);
  }
  console.log("granular-pacing-12:34", JSON.stringify(granularPacing));

  for (const clock of ["12:34", "20:58", "01:11", "08:08", "23:59"]) {
    const granular = await visit("granular", 1, clock);
    if (granular?.remainingCount !== 0
      || granular.outletCount !== 4
      || granular.wallGeometry !== "smooth-mask-contour"
      || granular.outlineRenderOrder !== "after-particles"
      || granular.persistentOutlineAlpha < 0.18
      || granular.contourSegmentCount < 500
      || granular.openContourSegmentCount < 20) {
      throw new Error(`Persistent granular stragglers at ${clock}: ${JSON.stringify(granular)}`);
    }
    console.log(`granular-${clock}`, JSON.stringify(granular));
  }

  await page.setViewportSize({ width: 1440, height: 900 });
  const tallGranularStems = await visit("granular", 1, "01:11");
  if (tallGranularStems?.remainingCount !== 0 || tallGranularStems.outletCount !== 4) {
    throw new Error(`Tall granular stems must clear by the end of the minute: ${JSON.stringify(tallGranularStems)}`);
  }
  console.log("granular-wide-01:11", JSON.stringify(tallGranularStems));
  await page.setViewportSize({ width: 1280, height: 720 });

  const granularFlow = await visit("granularflow", 0.6);
  if (granularFlow?.particleCount !== 1080
    || granularFlow.wallGeometry !== "smooth-mask-contour"
    || granularFlow.outlineRenderOrder !== "after-particles"
    || granularFlow.persistentOutlineAlpha < 0.35
    || granularFlow.contourSegmentCount < 500) {
    throw new Error(`External grain stream density regression: ${JSON.stringify(granularFlow)}`);
  }
  console.log("granularflow", JSON.stringify(granularFlow));
  const foamStart = new Date(2026, 0, 1, 8, 8, 0).getTime();
  const foamUrl = new URL(`http://127.0.0.1:${port}/`);
  foamUrl.search = new URLSearchParams({ mode: "foam", start: new Date(foamStart).toISOString(), ui: "0" });
  await page.goto(foamUrl.href, { waitUntil: "networkidle" });
  async function foamFrame(seconds) {
    await page.evaluate(time => window.__chronoCaptureFrame(time), foamStart + seconds * 1000);
    return page.locator("#simulation").evaluate(canvas => canvas.toDataURL());
  }

  // Both frames are inside the same solver step, during the old snapshot hold.
  let movingPairs = 0;
  for (const second of [10, 19, 38]) {
    const earlier = await foamFrame(second + 0.064);
    const later = await foamFrame(second + 0.080);
    if (earlier !== later) movingPairs++;
  }
  const first = await foamFrame(19.064);
  await foamFrame(4.011);
  if (movingPairs < 2 || first !== await foamFrame(19.064)) {
    throw new Error("Foam films must move within a solver step and replay consistently after seeking");
  }
  async function foamTelemetry(seconds) {
    await page.evaluate(time => window.__chronoCaptureFrame(time), foamStart + seconds * 1000);
    return page.evaluate(() => window.ChronoSimulations.getTelemetry("foam"));
  }

  const settledFoam = await foamTelemetry(58);
  const rupture = settledFoam.ruptureEvents.find(event => event.filmLength >= 5);
  if (!rupture) throw new Error("Dense foam must produce a visible shared-film rupture");
  const eventSeconds = rupture.step / 12;
  const beforeRupture = await foamTelemetry(eventSeconds - 0.02);
  const afterRupture = await foamTelemetry(eventSeconds + 0.02);
  if (afterRupture.ruptures <= beforeRupture.ruptures || afterRupture.bubbles >= beforeRupture.bubbles
    || afterRupture.visibleBubbles !== afterRupture.bubbles || beforeRupture.visibleBubbles !== beforeRupture.bubbles
    || Math.abs(afterRupture.gas - beforeRupture.gas) > 1e-8) {
    throw new Error("Foam must keep the bubbles visible until an abrupt, gas-conserving merge");
  }
  console.log("foam: continuous films, reproducible seek and abrupt gas-conserving rupture");

  const warmMelt = await visit("solidification", 0.025, "12:48");
  const earlyGrains = await visit("solidification", 0.19, "12:48");
  const middleGrains = await visit("solidification", 0.54, "12:48");
  const fineGrains = await visit("solidification", 0.81, "12:48");
  const frozen = await visit("solidification", 0.94, "12:48");
  if (warmMelt.solid !== 0 || earlyGrains.nuclei <= 0 || earlyGrains.rimNuclei !== 0 || fineGrains.rimNuclei <= middleGrains.rimNuclei
    || fineGrains.deepestSolid > fineGrains.coolingFront || fineGrains.solidPercent <= earlyGrains.solidPercent
    || frozen.solidPercent !== 100 || frozen.boundaryEdges < fineGrains.boundaryEdges) {
    throw new Error("Solidification must form new fine grains in liquid behind the front and retain their boundaries");
  }
  console.log("solidification: liquid start, center-first growth, fine rim, and persistent boundaries");
  const warmBath = await visit("solidificationfield", 0.015, "08:06");
  const chillGrains = await visit("solidificationfield", 0.17, "08:06");
  const frozenBath = await visit("solidificationfield", 0.98, "08:06");
  if (warmBath.solid !== 0 || chillGrains.rimNuclei < 30 || chillGrains.deepestSolid > chillGrains.coolingFront
    || chillGrains.counterChambers !== 0 || frozenBath.solidPercent !== 100
    || frozenBath.boundaryEdges <= chillGrains.boundaryEdges) {
    throw new Error("The external melt must nucleate at the cold walls, fill the open pockets, and preserve grain boundaries");
  }
  console.log("external solidification: cold-wall nucleation, connected Tempus Round pockets, and full bath capture");
  for (const clock of ["12:48", "08:06"]) {
    const guidedRays = await visit("waveguide", 0.1, clock);
    const leakingRays = await visit("waveguide", 0.55, clock);
    if (guidedRays.emitters !== 4 || guidedRays.openingReflections !== 4 || guidedRays.guided < 2
      || leakingRays.openingReflections !== 0 || leakingRays.escaped !== 4) {
      throw new Error(`Internal waveguide must guide or transmit as launch angle changes at ${clock}`);
    }
  }
  console.log("waveguide: internally launched rays reflect or transmit as incidence changes");
  for (const viewport of [{ width: 800, height: 600 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(viewport);
    const cutout = await visit("voidcompression", 0.35, "06:48");
    const solid = await visit("structural", 0.35, "06:48");
    if (cutout?.islandCount !== 0 || cutout.strutCount !== 0 || solid?.loadedSpanCount !== 4) {
      throw new Error(`Compact numeral mesh failed at ${viewport.width}px: ${JSON.stringify({ cutout, solid })}`);
    }
  }
  await browser.close();
  console.log("Tempus Agit targeted physics checks passed");
} finally {
  server.kill("SIGTERM");
}
