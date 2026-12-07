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

  for (const [width, height, clock, minimumBottom, sideExits] of [
    [2240, 1260, "17:03", 22, 0],
    [1280, 720, "14:48", 22, 1],
    [640, 380, "08:08", 25, 0]
  ]) {
    await page.setViewportSize({ width, height });
    const { streamlineSeedCount, streamlineEndings } = await visit("aerodynamics", 1, clock);
    if (streamlineSeedCount !== 27 || streamlineEndings.bottom < minimumBottom
        || streamlineEndings.left + streamlineEndings.right !== sideExits || streamlineEndings.budget !== 0
        || Object.values(streamlineEndings).reduce((sum, count) => sum + count, 0) !== streamlineSeedCount) {
      throw new Error(`Aerodynamic streamlines failed to follow visible outlets at ${width} × ${height}`);
    }
    console.log(`aerodynamics ${width} × ${height}, ${clock}: ${JSON.stringify(streamlineEndings)}`);
  }
  await page.setViewportSize({ width: 1280, height: 720 });

  const resolvedNarrowerBores = (bores, strokes) => bores.length === 4 && strokes.length === 4
    && bores.every((bore, index) => bore >= 2 && bore <= 3 && bore < strokes[index]);
  const internalFlow = await visit("internalflow", 1);
  if (internalFlow?.pipeCount !== 4
    || internalFlow.edgeConnectedPipeCount !== 1
    || internalFlow.networkComponentCount !== 1
    || internalFlow.manifoldTopology !== "one-supply-four-distal-digit-branches-one-return"
    || internalFlow.inletEdgeCellCount < 5
    || internalFlow.outletEdgeCellCount < 5
    || internalFlow.inletMeanSpeed <= 1e-4
    || internalFlow.outletMeanSpeed <= 1e-4
    || internalFlow.returnTrunkMeanSpeed <= 1e-4
    || internalFlow.branchInletVisibleSeedCount < internalFlow.pipeCount * 2
    || internalFlow.lowerReturnVisibleSeedCount < internalFlow.pipeCount
    || internalFlow.geodesicConnectionDistancesCells.some((distance) => distance < 20)
    || internalFlow.branchInletMassFluxes.some((flux) => flux <= 0.005)
    || internalFlow.branchOutletMassFluxes.some((flux) => flux <= 0.005)
    || internalFlow.trunkSupplyMassFlux <= 0.005
    || internalFlow.trunkReturnMassFlux <= 0.005
    || internalFlow.portFluxBasis !== "single-state density-weighted section flux rho*u_y"
    || internalFlow.globalMassConservationVerified !== false
    || internalFlow.boundaryScheme !== "halfway-bounce-back"
    || internalFlow.manifoldHeaderProtrusionCells?.length !== 2
    || internalFlow.manifoldHeaderProtrusionCells.some(count => count !== 0)
    || internalFlow.manifoldCornerStyle !== "square-grid"
    || !resolvedNarrowerBores(internalFlow.branchInletWidthsCells, internalFlow.inletLocalStrokeWidthsCells)
    || !resolvedNarrowerBores(internalFlow.branchOutletWidthsCells, internalFlow.outletLocalStrokeWidthsCells)
    || internalFlow.punctuationCellCount !== 0
    || internalFlow.punctuationFluidOverlap !== 0
    || internalFlow.separatorRendered !== false) {
    throw new Error(`One supply and return must connect all four distal numeral paths with no separator mesh: ${JSON.stringify(internalFlow)}`);
  }
  console.log("internalflow", JSON.stringify(internalFlow));
  const loopedInternalFlow = await visit("internalflow", 1, "08:08");
  if (loopedInternalFlow?.networkComponentCount !== 1
    || loopedInternalFlow.pipeCount !== 4
    || !resolvedNarrowerBores(loopedInternalFlow.branchInletWidthsCells, loopedInternalFlow.inletLocalStrokeWidthsCells)
    || !resolvedNarrowerBores(loopedInternalFlow.branchOutletWidthsCells, loopedInternalFlow.outletLocalStrokeWidthsCells)
    || loopedInternalFlow.geodesicConnectionDistancesCells.some((distance) => distance < 20)
    || loopedInternalFlow.branchInletMassFluxes.some((flux) => flux <= 0.005)
    || loopedInternalFlow.branchOutletMassFluxes.some((flux) => flux <= 0.005)
    || loopedInternalFlow.trunkReturnMassFlux <= 0.005
    || loopedInternalFlow.punctuationCellCount !== 0) {
    throw new Error(`Looped numerals must remain connected to the common return: ${JSON.stringify(loopedInternalFlow)}`);
  }
  console.log("internalflow-08:08", JSON.stringify(loopedInternalFlow));

  const reaction = await visit("reaction", 0.95);
  if (!reaction?.restartCounts?.length || reaction.restartCounts.some((count) => count < 1)) {
    throw new Error(`Each reaction component must restart: ${JSON.stringify(reaction)}`);
  }
  if (!reaction.restartEvents.some((event) => event.otherActive)) {
    throw new Error(`Expected a restart while another character remains active: ${JSON.stringify(reaction)}`);
  }
  console.log("reaction", JSON.stringify(reaction));

  for (const clock of ["12:34", "08:06", "20:58"]) {
    const reactionFieldRest = await visit("reactionfield", 0, clock);
    const reactionFieldContact = await visit("reactionfield", 0.25, clock);
    const reactionFieldLate = await visit("reactionfield", 0.92, clock);
    const reactionFieldStates = [reactionFieldRest, reactionFieldContact, reactionFieldLate];
    if (reactionFieldStates.some((state) => !state?.seedInConnectedExterior
        || state.seedDistanceCells < 3 || state.seedDistanceCells > 7
        || state.seedXNormalized < 0.25 || state.seedXNormalized > 0.75
        || state.seedYNormalized < 0.25 || state.seedYNormalized > 0.75
        || state.localizedSeedCellCount < 4 || state.localizedSeedCellCount > 24
        || state.numeralObstacleCellCount <= 0
        || state.exteriorCellCount <= state.numeralObstacleCellCount
        || state.boundaryStimulusCount !== 0
        || state.separatorObstacleCellCount !== 0
        || state.filledFontOverlay !== false)
      || reactionFieldRest.excitedCellCount !== 0
      || reactionFieldRest.firstInteractionSeconds !== null
      || reactionFieldContact.firstInteractionSeconds == null
      || reactionFieldContact.firstInteractionSeconds > 10
      || reactionFieldLate.excitedCellCount <= 0) {
      throw new Error(`External reaction must use one local exterior seed and remain active at ${clock}: ${JSON.stringify({ reactionFieldRest, reactionFieldContact, reactionFieldLate })}`);
    }
    console.log(`reactionfield-${clock}`, JSON.stringify({ reactionFieldRest, reactionFieldContact, reactionFieldLate }));
  }

  const waveScatteringRest = await visit("wavescattering", 0, "12:08");
  const waveScattering = await visit("wavescattering", 0.5, "12:08");
  if (waveScatteringRest?.maximumPressure !== 0
    || waveScatteringRest.energy !== 0
    || waveScattering?.sourceKind !== "top-edge-incident-ricker"
    || waveScattering.sourceLocalization !== "top-boundary-only"
    || waveScattering.topBoundarySourceCellCount <= 0
    || waveScattering.drivenDigitBoundaryCellCount !== 0
    || waveScattering.topProbeFirstArrivalSeconds == null
    || waveScattering.lowerProbeFirstArrivalSeconds == null
    || waveScattering.topProbeFirstArrivalSeconds >= waveScattering.lowerProbeFirstArrivalSeconds
    || waveScattering.solidCellCount <= 0
    || waveScattering.boundaryEdgeCount <= 0
    || waveScattering.filledFontOverlay !== false) {
    throw new Error(`Incident scattering must travel from the top probe to the lower probe around passive outlined numerals: ${JSON.stringify({ waveScatteringRest, waveScattering })}`);
  }
  console.log("wavescattering", JSON.stringify({ rest: waveScatteringRest, active: waveScattering }));

  const drivenWaveRest = await visit("drivenwave", 0, "12:08");
  const drivenWave = await visit("drivenwave", 0.45, "12:08");
  const drivenWaveLate = await visit("drivenwave", 0.98, "12:08");
  if (drivenWaveRest?.maximumPressure !== 0
    || drivenWaveRest.energy !== 0
    || drivenWave?.sourceKind !== "vibrating-numeral-boundary"
    || drivenWave.sourceLocalization !== "numeral-boundaries-only"
    || drivenWave.topBoundarySourceCellCount !== 0
    || drivenWave.boundarySourceCellCount <= 0
    || drivenWave.openingBoundarySourceCellCount <= 0
    || drivenWave.openingProbeCellCount <= 0
    || drivenWave.solidComponentCount !== 4
    || drivenWave.drivenComponentCount !== 4
    || drivenWave.drivenComponentSourceCounts.some((count) => count <= 0)
    || drivenWave.periodSeconds < 2 || drivenWave.periodSeconds > 3
    || drivenWave.nearProbeFirstArrivalSeconds == null
    || drivenWave.farProbeFirstArrivalSeconds == null
    || drivenWave.nearProbeFirstArrivalSeconds >= drivenWave.farProbeFirstArrivalSeconds
    || drivenWave.maximumPressure <= 0
    || drivenWave.outsideEnergy <= 0
    || drivenWave.openingEnergy <= 0
    || drivenWave.boundaryEdgeCount <= 0
    || drivenWave.filledFontOverlay !== false
    || !Number.isFinite(drivenWaveLate.maximumPressure)
    || !Number.isFinite(drivenWaveLate.energy)
    || drivenWaveLate.maximumPressure <= 0
    || drivenWaveLate.energy <= 0
    || drivenWaveLate.openingEnergy <= 0) {
    throw new Error(`Numeral-driven waves must radiate from all four digit boundaries into the exterior and numeral openings with no incident front: ${JSON.stringify({ drivenWaveRest, drivenWave, drivenWaveLate })}`);
  }
  console.log("drivenwave", JSON.stringify({ rest: drivenWaveRest, active: drivenWave, late: drivenWaveLate }));

  for (const [width, height, clock] of [[1280, 720, "14:48"], [1280, 720, "08:08"], [640, 380, "11:11"]]) {
    await page.setViewportSize({ width, height });
    const first = await visit("thermal", 0.125, clock);
    const between = await visit("thermal", 0.25, clock);
    const second = await visit("thermal", 0.375, clock);
    const expectingPeaks = [[first, 0], [second, 1]];
    if (expectingPeaks.some(([state, warm]) => state?.siteRule !== "geodesic-double-sweep-tip-pairs"
      || state.componentCount !== 4
      || state.patchCellCounts.some(count => count < 32)
      || state.periodSeconds !== 30
      || state.boundaryTemperatures[warm] < 0.99
      || state.boundaryTemperatures[1 - warm] > 0.081
      || state.sites.some(site => site.geodesicDistance < 20 || site.separationToSpan < 0.55
        || site.tipTemperatures[warm] < 0.99
        || site.tipTemperatures[1 - warm] > 0.081
        || site.inboardTemperatures[warm] <= 0.09
        || site.tipTemperatures[warm] <= site.inboardTemperatures[warm]))
      || between.boundaryTemperatures.some(t => t > 0.081)
      || between.sites.some(site => site.inboardTemperatures[0] < 0.09)) {
      throw new Error(`Each thermal pair must alternate, with a delayed inboard response at ${width} × ${height}, ${clock}: ${JSON.stringify({ first, between, second })}`);
    }
    console.log(`thermal-tips-${width}-${clock}`, JSON.stringify({ first, between, second }));
  }
  await page.setViewportSize({ width: 1280, height: 720 });

  const distalSiteClocks = ["12:34", "01:23", "04:56", "07:08", "09:18"];
  for (const clock of distalSiteClocks) {
    const wave = await visit("wave", 0.12, clock);
    if (wave?.sourceKind !== "distal-point-interior-ricker"
      || wave.sourceDomain !== "numeral-interior-only"
      || wave.exteriorActiveCellCount !== 0
      || wave.exteriorEnergy !== 0
      || wave.siteRule !== "farthest-material-path-from-inboard-mid-stroke"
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
    console.log(`distal-sites-${clock}`, JSON.stringify(wave));
  }
  const quietWave = await visit("wave", 0, "12:34");
  if (quietWave.energy !== 0 || quietWave.maximumDisplacement !== 0
    || quietWave.sourceDomain !== "numeral-interior-only"
    || quietWave.exteriorEnergy !== 0) {
    throw new Error(`The internal wave domain must be quiet before its distal pulse: ${JSON.stringify(quietWave)}`);
  }

  async function seismicPaint() {
    return page.evaluate(() => new Promise(resolve => {
      const api = window.ChronoSimulations;
      const original = api.draw;
      api.draw = (mode, env) => {
        const fill = env.ctx.fillRect;
        const styles = [];
        env.ctx.fillRect = function (...args) {
          styles.push(this.fillStyle);
          return fill.apply(this, args);
        };
        let readout;
        try {
          readout = original(mode, env);
        } finally {
          env.ctx.fillRect = fill;
          api.draw = original;
        }
        const samples = [];
        let next = 0;
        const { active, current, colorDisplacementRange } = env.geometry.grid;
        for (let cell = 0; cell < active.length; cell++) {
          if (!active[cell]) continue;
          const level = Math.max(-1, Math.min(1, current[cell] / colorDisplacementRange));
          const match = styles[next++].match(/[\d.]+/g).map(Number);
          samples.push({ level, match });
        }
        samples.sort((a, b) => a.level - b.level);
        resolve({ samples: [samples[0], samples.find(sample => sample.level === 0), samples.at(-1)],
          colors: { neutral: api.COLORS.rampNeutral, negative: api.COLORS.rampLow, positive: api.COLORS.rampHigh },
          stops: env.legend.stops, ticks: env.legend.ticks, title: env.legend.title });
        return readout;
      };
    }));
  }

  const seismicRest = await visit("seismic", 0);
  const restPaint = await seismicPaint();
  const seismic = await visit("seismic", 0.5);
  const activePaint = await seismicPaint();
  const seismicOppositePhase = await visit("seismic", 0.508);
  const reversePaint = await seismicPaint();
  const rgb = hex => [1, 3, 5].map(i => Number.parseInt(hex.slice(i, i + 2), 16));
  for (const paint of [restPaint, activePaint, reversePaint]) {
    if (paint.title !== "Lateral displacement (model mm)" || paint.ticks[1] !== "0"
        || !paint.ticks[0].startsWith("≤ −") || !paint.ticks[2].startsWith("≥ +")) {
      throw new Error(`Shake Table needs a signed displacement legend: ${JSON.stringify(paint)}`);
    }
    const ramp = [paint.colors.negative, paint.colors.neutral, paint.colors.positive];
    if (paint.stops.length !== ramp.length || paint.stops.some(([at, color], index) => {
      const components = color.match(/[\d.]+/g).map(Number);
      return at !== index / 2 || rgb(ramp[index]).some((component, i) => components[i] !== component);
    })) {
      throw new Error(`Shake Table legend does not match the signed paint roles: ${JSON.stringify(paint)}`);
    }
    for (const { level, match } of paint.samples) {
      const neutral = rgb(paint.colors.neutral);
      const endpoint = rgb(level < 0 ? paint.colors.negative : paint.colors.positive);
      const expected = neutral.map((channel, i) => Math.round(channel + (endpoint[i] - channel) * Math.abs(level)));
      if (expected.some((channel, i) => Math.abs(channel - match[i]) > 1)
          || Math.abs(0.22 + 0.48 * Math.abs(level) - match[3]) > 0.006) {
        throw new Error(`Shake Table paint differs from its solved displacement: ${JSON.stringify({ level, match, expected })}`);
      }
    }
  }
  if (seismicRest.minimumMm !== 0 || seismicRest.maximumMm !== 0
      || Math.abs(seismic.minimumMm - seismic.signedResponseMinimum * seismic.modelMmPerPx) > 1e-12
      || Math.abs(seismicOppositePhase.maximumMm - seismicOppositePhase.signedResponseMaximum * seismicOppositePhase.modelMmPerPx) > 1e-12
      || Math.abs(seismic.colorScaleMm - seismicRest.colorScaleMm) > 1e-12) {
    throw new Error("Shake Table model millimeters or fixed display range do not match the solver");
  }
  if (Math.abs(seismic.driveFrequencyHz - seismic.freeDecayFrequencyHz) > 0.12
    || seismic.driveFrequencyHz !== 1
    || seismic.highFrequencyAmplitudeRatio !== 0
    || seismic.signedColorQuantity !== "relativeDisplacement"
    || seismic.signedColorRange <= 0
    || seismic.signedColorNeutral !== 0
    || Math.abs(seismic.signedColorRange - seismicOppositePhase.signedColorRange) > 1e-9
    || Math.min(seismic.signedResponseMinimum, seismicOppositePhase.signedResponseMinimum) >= -0.05
    || Math.max(seismic.signedResponseMaximum, seismicOppositePhase.signedResponseMaximum) <= 0.05) {
    throw new Error(`Shake-table dynamics and signed color scale failed: ${JSON.stringify({ seismic, seismicOppositePhase })}`);
  }
  console.log("seismic", JSON.stringify({ seismic, seismicOppositePhase }));

  for (const mode of ["seismic", "softseismic"]) {
    const samples = [];
    for (let sample = 0; sample <= 16; sample += 1) {
      const time = 8 + sample / 4;
      const motion = await visit(mode, (time + 0.002) / 60);
      if (motion?.driveFrequencyHz !== 1 || !Number.isFinite(motion.baseDisplacement)) {
        throw new Error(`${mode} is missing the prescribed 1 Hz base displacement`);
      }
      samples.push(motion.baseDisplacement);
    }
    for (let i = 0; i <= samples.length - 5; i += 1) {
      if (Math.abs(samples[i] - samples[i + 4]) > 1e-12
          || Math.abs(samples[i] + samples[i + 2]) > 1e-12
          || Math.abs(Math.hypot(samples[i], samples[i + 1]) - 0.11) > 1e-12) {
        throw new Error(`${mode} does not have a repeating 1 Hz sinusoidal base motion: ${samples}`);
      }
    }
    const crossings = [];
    for (let i = 1; i < samples.length; i += 1) {
      if (samples[i - 1] <= 0 && samples[i] > 0) {
        crossings.push(8 + 0.25 * (i - 1 - samples[i - 1] / (samples[i] - samples[i - 1])));
      }
    }
    if (crossings.length < 3
        || crossings.slice(1).some((crossing, i) => Math.abs(crossing - crossings[i] - 1) > 1e-12)) {
      throw new Error(`${mode} does not cross zero once each second: ${crossings}`);
    }
    console.log(`${mode} base-motion upward zero crossings (s)`, crossings);
  }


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
  await page.setViewportSize({ width: 1920, height: 720 });
  const electrostaticWide = await visit("electrostatics", 0.9);
  await page.setViewportSize({ width: 1280, height: 720 });
  if (!(Math.abs(electrostaticLate.cellWidthM - 0.0015) < 1e-10)
    || !(Math.abs(electrostaticLate.cellHeightM - 0.0015) < 1e-10)
    || !(Math.abs(electrostaticWide.cellWidthM - 0.0015) < 1e-10)
    || !(Math.abs(electrostaticWide.cellHeightM - 0.00125) < 1e-10)
    || electrostaticWide.modelWidthM !== 0.24
    || electrostaticWide.conductorPotentialV !== 0
    || !(electrostaticWide.maximumFieldVPerM > 0)) {
    throw new Error(`Electrostatics must calibrate both cell spacings to the same viewport scale: ${JSON.stringify({ electrostaticLate, electrostaticWide })}`);
  }
  console.log("electrostatics", JSON.stringify({ electrostaticZero, electrostaticMid, electrostaticLate, electrostaticWide }));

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
  const risingMixed = await visit("magneticfield", 1 / 3);
  const fallingMixed = await visit("magneticfield", 5 / 6);
  if ([risingMixed, fallingMixed].some(state => state.digitMagnetization.length !== 4
      || state.gapLineCount < 3 || Math.abs(state.netMagneticCharge) > 1e-8 || state.meanLaplaceResidual > 1e-4)
    || risingMixed.digitMagnetization[0] < 0.5 || risingMixed.digitMagnetization[3] > -0.5
    || fallingMixed.digitMagnetization[0] > -0.5 || fallingMixed.digitMagnetization[3] < 0.5) {
    throw new Error(`External field must trace the gaps while soft and hard digits oppose one another: ${JSON.stringify({ risingMixed, fallingMixed })}`);
  }
  console.log("magneticfield", JSON.stringify({ magneticNegative, magneticPositive, magneticReturn, risingMixed, fallingMixed }));

  const fracturePixelsConnect = () => page.evaluate(() => {
    // The Mineral 12:08 plate at 1280 × 720 occupies this crop between
    // its grips. Classify material above the backdrop in the drawn canvas.
    const width = 952;
    const height = 314;
    const pixels = document.getElementById("simulation").getContext("2d")
      .getImageData(184, 180, width, height).data;
    const visited = new Uint8Array(width * height);
    const queue = [];
    function add(index) {
      if (visited[index] || pixels[index * 4 + 1] < 22 || pixels[index * 4 + 2] < 22) return;
      visited[index] = 1;
      queue.push(index);
    }
    for (let x = 0; x < width; x += 1) add(x);
    for (let index = 0; index < queue.length; index += 1) {
      const cell = queue[index];
      const column = cell % width;
      if (cell >= width * (height - 1)) return true;
      if (column > 0) add(cell - 1);
      if (column < width - 1) add(cell + 1);
      if (cell >= width) add(cell - width);
      add(cell + width);
    }
    return false;
  });
  const voidFractureRest = await visit("voidfracture", 0, "12:08");
  const restPixelsConnected = await fracturePixelsConnect();
  const voidFractureIsolated = await visit("voidfracture", 0.205, "12:08");
  const isolatedPixelsConnected = await fracturePixelsConnect();
  const voidFractureProgressive = await visit("voidfracture", 0.6, "12:08");
  const progressivePixelsConnected = await fracturePixelsConnect();
  const voidFractureLoaded = await visit("voidfracture", 0.999, "12:08");
  const loadedPixelsConnected = await fracturePixelsConnect();
  if (!restPixelsConnected || !isolatedPixelsConnected
      || !voidFractureProgressive.gripConnected || voidFractureProgressive.failedBondCount <= 1
      || !progressivePixelsConnected || loadedPixelsConnected) {
    throw new Error(`Fracture pixels must preserve the surviving material until grip disconnection: ${JSON.stringify({
      restPixelsConnected, isolatedPixelsConnected, progressivePixelsConnected, loadedPixelsConnected
    })}`);
  }
  if (voidFractureRest?.maximumApertureDisplacement !== 0
    || voidFractureRest.failedFraction !== 0
    || voidFractureRest.failedBondCount !== 0
    || voidFractureRest.failedFaceCount !== 0
    || voidFractureRest.failureEvents.length !== 0
    || voidFractureRest.firstSnapSeconds !== null
    || voidFractureRest.firstThroughCrackSeconds !== null
    || !voidFractureRest.gripConnected
    || voidFractureRest.throughCrack
    || voidFractureRest.renderedCrackBondCount !== 0
    || voidFractureRest.fullyErodedFaceCount !== 0
    || voidFractureRest.topReactionN !== 0
    || voidFractureRest.bottomReactionN !== 0
    || voidFractureRest.forceEquilibriumResidual !== 0
    || voidFractureRest.cohesiveStrengthScale !== 1
    || voidFractureRest.seededWeakBondCount <= 0
    || voidFractureIsolated.failedBondCount !== 1
    || voidFractureIsolated.failedPerimeterBondCount !== 1
    || voidFractureIsolated.renderedCrackBondCount !== 1
    || voidFractureIsolated.isolatedFailedBondCount !== 1
    || !voidFractureIsolated.gripConnected
    || voidFractureIsolated.throughCrack
    || voidFractureIsolated.maximumRenderedCrackOpening <= 0.1
    || voidFractureIsolated.fullyErodedFaceCount !== 0
    || voidFractureIsolated.reactionBalanceResidual >= 0.02
    || voidFractureIsolated.forceEquilibriumResidual >= 0.05
    || voidFractureIsolated.linearSolverResidual >= 1e-3
    || voidFractureLoaded?.maximumApertureDisplacement <= 0.1
    || voidFractureLoaded.materialFaceCount < 10
    || voidFractureLoaded.failedFraction <= 0
    || voidFractureLoaded.failedPerimeterBondCount <= 0
    || voidFractureLoaded.renderedCrackBondCount !== voidFractureLoaded.failedBondCount
    || voidFractureLoaded.gripConnected
    || !voidFractureLoaded.throughCrack
    || voidFractureLoaded.firstThroughCrackSeconds == null
    || voidFractureLoaded.firstThroughCrackSeconds <= voidFractureLoaded.firstSnapSeconds
    || voidFractureLoaded.maximumRenderedCrackOpening <= 1
    || voidFractureLoaded.fullyErodedFaceCount !== 0
    || Math.abs(voidFractureLoaded.topReactionN) >= 1
    || Math.abs(voidFractureLoaded.bottomReactionN) >= 1
    || voidFractureLoaded.forceEquilibriumResidual >= 1e-6
    || voidFractureLoaded.cohesiveStrengthScale >= 0.01
    || voidFractureLoaded.failedFaceCount <= 0
    || voidFractureLoaded.largestTearFaceCount < 2
    || voidFractureLoaded.failureEvents.length <= 0
    || voidFractureLoaded.firstSnapSeconds == null
    || voidFractureLoaded.firstSnapSeconds <= 0) {
    throw new Error(`Fracture apertures must deform and separate: rest=${JSON.stringify(voidFractureRest)} loaded=${JSON.stringify(voidFractureLoaded)}`);
  }
  console.log("voidfracture", JSON.stringify({
    rest: voidFractureRest,
    isolated: voidFractureIsolated,
    progressive: voidFractureProgressive,
    loaded: voidFractureLoaded
  }));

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

  const liveFracturePage = await browser.newPage({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });
  try {
    await liveFracturePage.addInitScript(() => {
      const pending = [];
      window.requestAnimationFrame = callback => pending.push(callback);
      window.takePlaybackFrame = () => {
        const now = performance.now();
        pending.splice(0).forEach(callback => callback(now));
        return window.ChronoSimulations.getTelemetry("voidfracture");
      };
    });
    const lateStart = encodeURIComponent("2026-01-01T12:08:36");
    await liveFracturePage.goto(`http://127.0.0.1:${port}/?mode=voidfracture&rate=0.000001&ui=0&start=${lateStart}`);
    const entry = await liveFracturePage.evaluate(async () => {
      await document.fonts.ready;
      return window.takePlaybackFrame();
    });
    if (!entry?.catchingUp || entry.solvedThroughSeconds !== 0 || entry.failedBondCount !== 0
        || !entry.gripConnected || entry.topReactionN !== 0) {
      throw new Error(`Late live fracture entry must immediately show the intact initial equilibrium: ${JSON.stringify(entry)}`);
    }
    const recovered = await liveFracturePage.evaluate(() => {
      let previous = 0;
      for (let frame = 0; frame < 72; frame++) {
        const next = window.takePlaybackFrame();
        if (next.solvedThroughSeconds <= previous) throw new Error("Live fracture did not advance the equilibrium");
        if (!next.catchingUp) return next;
        previous = next.solvedThroughSeconds;
      }
      throw new Error("Live fracture did not catch up within one frame per mechanical step");
    });
    if (recovered.solvedThroughSeconds !== voidFractureProgressive.solvedThroughSeconds
        || recovered.failedBondCount !== voidFractureProgressive.failedBondCount
        || recovered.gripConnected !== voidFractureProgressive.gripConnected
        || Math.abs(recovered.topReactionN - voidFractureProgressive.topReactionN) > 1e-6) {
      throw new Error("Live fracture must recover the same complete equilibrium as a direct seek");
    }
  } finally {
    await liveFracturePage.close();
  }

  for (const mode of ["structural", "granular", "granularflow"]) {
    const viewport = { width: 640, height: 380 };
    const livePage = await browser.newPage({ viewport, deviceScaleFactor: 1 });
    try {
      await livePage.addInitScript(() => {
        const pending = [];
        window.requestAnimationFrame = callback => pending.push(callback);
        window.takePlaybackFrame = () => {
          const now = performance.now();
          pending.splice(0).forEach(callback => callback(now));
        };
      });
      const phase = 4;
      const liveStart = encodeURIComponent("2026-01-01T08:08:04");
      await livePage.goto(`http://127.0.0.1:${port}/?mode=${mode}&rate=0.000001&ui=0&start=${liveStart}`);
      const { entry, recovered } = await livePage.evaluate(async name => {
        await document.fonts.ready;
        window.takePlaybackFrame();
        const entry = window.ChronoSimulations.getTelemetry(name);
        let previous = entry.solvedThroughSeconds;
        for (let frame = 0; frame < 240; frame++) {
          window.takePlaybackFrame();
          const recovered = window.ChronoSimulations.getTelemetry(name);
          if (recovered.solvedThroughSeconds <= previous) throw new Error("Live solver did not advance a whole step");
          if (!recovered.catchingUp) return { entry, recovered };
          previous = recovered.solvedThroughSeconds;
        }
        throw new Error("Live solver did not reach its late-entry target");
      }, mode);
      await page.setViewportSize(viewport);
      const direct = await visit(mode, phase / 60, "08:08");
      if (!entry.catchingUp || entry.solvedThroughSeconds !== 0
          || JSON.stringify(recovered) !== JSON.stringify(direct)) {
        throw new Error(`Bounded live steps must preserve direct-seek telemetry: ${mode}`);
      }
    } finally {
      await livePage.close();
      await page.setViewportSize({ width: 1280, height: 720 });
    }
  }

  async function checkHourglass(clock) {
    const startMs = new Date(`2026-01-01T${clock}:00`).getTime();
    const start = encodeURIComponent(new Date(startMs).toISOString());
    await page.goto(
      `http://127.0.0.1:${port}/?mode=granular&start=${start}&rate=0.000001&view=technical&ui=0`,
      { waitUntil: "networkidle", timeout: 180_000 }
    );
    await page.evaluate(() => document.fonts.ready);

    const minContourSegments = Math.min(500, Math.floor(page.viewportSize().width * 0.75));
    const samples = [];
    for (const seconds of [0, 6, 15, 30, 45, 54, 59.96]) {
      await page.evaluate(time => window.__chronoCaptureFrame(time), startMs + seconds * 1000);
      const sample = await page.evaluate(() => window.ChronoSimulations.getTelemetry("granular"));
      const { counts, mass, initialMass, particleCount, outletCount } = sample;
      const totalCount = Object.values(counts).reduce((sum, n) => sum + n, 0);
      const totalMass = Object.values(mass).reduce((sum, m) => sum + m, 0);
      if (outletCount !== 4 || particleCount < 120 || totalCount !== particleCount
        || Math.abs(totalMass - initialMass) > 1e-7
        || sample.invalidCount || sample.bypassedOutletCount || counts.boundaryExit
        || sample.wallGeometry !== "smooth-mask-contour"
        || sample.reservoirGeometry !== "glyph-mask-only"
        || sample.outletGeometry !== "openings-in-lowest-exterior-glyph-contour"
        || sample.guideWallCount !== 0 || sample.auxiliaryChannelCount !== 0
        || sample.hiddenRoutingForce !== false || sample.floorRole !== "receiver-only"
        || sample.outlineRenderOrder !== "after-particles"
        || sample.persistentOutlineAlpha < 0.18 || sample.contourSegmentCount < minContourSegments
        || sample.openContourSegmentCount < 4
        || sample.openContourSegmentCount > sample.contourSegmentCount * 0.08
        || sample.outlets.some((outlet) => (
          outlet.placement !== "lowest-exterior-glyph-contour"
          || outlet.y < outlet.componentBottom - sample.meanGrainDiameter * 4
          || outlet.x < outlet.componentLeft || outlet.x > outlet.componentRight
          || outlet.width < sample.meanGrainDiameter * 2.4
          || outlet.width > sample.meanGrainDiameter * 4.2
        ))) {
        throw new Error(`Granular conservation or geometry at ${clock} +${seconds}s: ${JSON.stringify(sample)}`);
      }
      const previous = samples.at(-1);
      if (previous && (counts.retained > previous.retained || counts.collected < previous.collected
        || particleCount !== previous.particleCount)) {
        throw new Error(`Granular transport reversed at ${clock} +${seconds}s`);
      }
      samples.push({
        seconds,
        particleCount,
        ...counts,
        byComponent: sample.byComponent,
        firstEscapeSeconds: sample.firstEscapeSeconds,
        lastEscapeSeconds: sample.lastEscapeSeconds,
        lastArrivalSeconds: sample.lastArrivalSeconds,
        wallContactCount: sample.wallContactCount
      });
    }
    const [startSample, startup, early, middle, late, beforeEnd, end] = samples;
    const charge = startSample.particleCount;
    const componentFractions = Object.entries(end.byComponent).map(([component, countsByComponent]) => {
      const componentCharge = Object.values(countsByComponent).reduce((sum, count) => sum + count, 0);
      return { component, fraction: countsByComponent.collected / Math.max(1, componentCharge) };
    });
    const dischargeSpread = Math.max(...componentFractions.map(({ fraction }) => fraction))
      - Math.min(...componentFractions.map(({ fraction }) => fraction));
    const hasDifferentDigits = new Set(clock.replace(":", "")).size > 1;
    // The numeral itself meters the flow. Some glyph pockets may remain
    // occupied at reset; the solver must neither funnel nor delete them.
    if (startSample.retained !== charge || startup.retained >= charge
      || early.retained > charge * 0.96 || middle.collected < charge * 0.12
      || middle.falling < 1 || late.collected <= middle.collected
      || beforeEnd.retained >= late.retained || end.retained >= beforeEnd.retained
      || end.retained < charge * 0.08 || end.collected < charge * 0.2
      || end.lastEscapeSeconds < 54 || end.lastArrivalSeconds < 45
      || end.wallContactCount < 1 || (hasDifferentDigits && dischargeSpread < 0.04)) {
      throw new Error(`Glyph-only granular pacing at ${clock}: ${JSON.stringify({ samples, componentFractions })}`);
    }
    console.log(`granular-${page.viewportSize().width}x${page.viewportSize().height}-${clock}`, JSON.stringify(samples));
  }

  for (const clock of ["12:34", "20:58", "01:11", "08:08", "23:59", "00:00"]) {
    await checkHourglass(clock);
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await checkHourglass("01:11");
  await page.setViewportSize({ width: 390, height: 520 });
  for (const clock of ["11:11", "08:08"]) await checkHourglass(clock);
  await page.setViewportSize({ width: 640, height: 360 });
  await checkHourglass("08:08");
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
  const foamDensityFixtures = [
    { clock: "12:34", releasedInitial: 44 },
    { clock: "11:11", releasedInitial: 28 },
    { clock: "08:08", releasedInitial: 55 }
  ];
  for (const { clock, releasedInitial } of foamDensityFixtures) {
    const initialFoam = await visit("foam", 0, clock);
    const earlyFoam = await visit("foam", 0.1, clock);
    if (initialFoam.initial < releasedInitial * 4 || initialFoam.initial > releasedInitial * 8
      || initialFoam.bubbles !== initialFoam.initial
      || initialFoam.visibleBubbles !== initialFoam.initial
      || initialFoam.chambers !== 4
      || initialFoam.initialByChamber.length !== 4
      || initialFoam.initialByChamber.some((count) => count < 20)
      || initialFoam.areaByChamber.reduce((sum, count) => sum + count, 0) !== initialFoam.area
      || earlyFoam.bubbles < initialFoam.initial * 0.55
      || earlyFoam.bubbles >= initialFoam.bubbles
      || Math.abs(earlyFoam.gas - earlyFoam.initialGas) > 1e-8) {
      throw new Error(`Dense physical foam regression at ${clock}: ${JSON.stringify({ initialFoam, earlyFoam })}`);
    }
    console.log(`foam-density-${clock}`, JSON.stringify({
      releasedInitial,
      initial: initialFoam.initial,
      ratio: initialFoam.initial / releasedInitial,
      afterSixSeconds: earlyFoam.bubbles,
      initialByChamber: initialFoam.initialByChamber
    }));
  }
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

  for (const clock of ["12:48", "08:06"]) {
    const warmMelt = await visit("solidification", 0.025, clock);
    const early = await visit("solidification", 0.2, clock);
    const middle = await visit("solidification", 0.52, clock);
    const frozen = await visit("solidification", 0.96, clock);
    if (warmMelt.solid !== 0 || early.rimNuclei <= 0 || early.wallSolidFraction <= 0.5 || early.coreSolidFraction !== 0
      || middle.wallSolidFraction < 0.99 || middle.coreSolidFraction > 0.30
      || middle.deepestSolid > middle.coolingFront || middle.solidPercent <= early.solidPercent
      || frozen.solidPercent !== 100 || frozen.boundaryEdges <= middle.boundaryEdges) {
      throw new Error(`The cold-mold front must advance from walls to cores and retain grain boundaries at ${clock}: ${JSON.stringify({ early, middle, frozen })}`);
    }
  }
  const midwayMold = await visit("solidification", 29 / 60, "14:48");
  const lateMold = await visit("solidification", 0.8, "08:08");
  if (midwayMold.solidPercent < 50 || midwayMold.solidPercent > 80
      || lateMold.solidPercent < 75 || lateMold.solidPercent >= 98) {
    throw new Error("The visible solidification front must continue through the latter half of the minute");
  }
  console.log("solidification: liquid start, cold walls first, warm cores last, and visible late progression");
  const warmBath = await visit("solidificationfield", 0.015, "08:06");
  const chillGrains = await visit("solidificationfield", 0.17, "08:06");
  const frozenBath = await visit("solidificationfield", 0.98, "08:06");
  if (warmBath.solid !== 0 || chillGrains.rimNuclei < 30 || chillGrains.deepestSolid > chillGrains.coolingFront
    || chillGrains.counterChambers !== 0 || frozenBath.solidPercent !== 100
    || frozenBath.boundaryEdges <= chillGrains.boundaryEdges) {
    throw new Error("The external melt must nucleate at the cold walls, fill the open pockets, and preserve grain boundaries");
  }
  console.log("external solidification: cold-wall nucleation, connected Tempus Round pockets, and full bath capture");
  for (const width of [2240, 640]) {
    await page.setViewportSize({ width, height: width === 2240 ? 1260 : 380 });
    for (const progress of [0, 0.98]) {
      await visit("solidificationfield", progress, "18:08");
      const hasMeltAtCorners = await page.evaluate(() => {
        const canvas = document.querySelector("#simulation");
        const ctx = canvas.getContext("2d");
        const ink = window.ChronoSimulations.COLORS.ink.match(/[0-9a-f]{2}/gi).map(value => parseInt(value, 16));
        return [[0, 0], [canvas.width - 1, 0], [0, canvas.height - 1], [canvas.width - 1, canvas.height - 1]]
          .every(([x, y]) => ctx.getImageData(x, y, 1, 1).data.some((value, i) =>
            i < 3 && Math.abs(value - ink[i]) >= 8));
      });
      if (!hasMeltAtCorners) throw new Error(`Exterior melt leaves an uncovered corner at ${width}px, progress ${progress}`);
    }
  }
  for (const viewport of [{ width: 800, height: 600 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(viewport);
    const cutout = await visit("voidcompression", 0.35, "06:48");
    const solid = await visit("structural", 0.35, "06:48");
    if (cutout?.islandCount !== 0 || cutout.strutCount !== 0 || solid?.loadedSpanCount !== 4) {
      throw new Error(`Compact numeral mesh failed at ${viewport.width}px: ${JSON.stringify({ cutout, solid })}`);
    }
  }

  for (const [width, height, clock] of [[1280, 720, "08:08"], [2240, 1260, "12:48"], [640, 380, "14:01"], [1280, 720, "14:48"]]) {
    await page.setViewportSize({ width, height });
    for (const mode of (clock === "14:48" ? ["waterfill"] : ["waterfill", "watertank"])) {
      const start = new Date(2026, 0, 1, ...clock.split(":").map(Number), 0).getTime();
      const url = new URL(`http://127.0.0.1:${port}/`);
      url.search = new URLSearchParams({ mode, start: new Date(start).toISOString(), ui: "0" });
      if (mode === "waterfill") url.searchParams.set("rate", "0.000001");
      await page.goto(url.href, { waitUntil: "networkidle", timeout: 120_000 });
      const frames = await page.evaluate(async ({ start, mode }) => {
        const api = window.ChronoSimulations;
        const draw = api.draw;
        let contrast;
        api.draw = (selectedMode, scene) => {
          const readout = draw(selectedMode, scene);
          // The left-hand zero of 08 08 has an open counter. Sample at its
          // center and in the ambient field, in the mode's actual coordinates.
          const slot = scene.mask.slots[0];
          if (scene.displayText === "08 08" && scene.progress > 0.97) {
            const x = (slot.left + slot.right) / 2;
            const y = (scene.mask.bounds.top + scene.mask.bounds.bottom) / 2;
            const { dx, dy } = scene.geometry.plateDisplacement?.(0, x, y) || { dx: 0, dy: 0 };
            const color = (px, py) => Array.from(scene.ctx.getImageData(
              Math.floor(px * scene.dpr), Math.floor(py * scene.dpr), 1, 1).data).join(",");
            contrast = { open: !scene.mask.contains(x, y), matchesField: color(x + dx, y + dy) === color(19, y + dy) };
          }
          return readout;
        };
        try {
          const result = [];
          const phases = mode === "waterfill" ? [0, 8, 20, 35, 50, 59.95]
            : Array.from({ length: 121 }, (_, i) => Math.min(i / 2, 59.95));
          for (const seconds of phases) {
            await window.__chronoCaptureFrame(start + seconds * 1000);
            result.push({ seconds, contrast, ...api.getTelemetry(mode) });
          }
          return result;
        } finally {
          api.draw = draw;
        }
      }, { start, mode });
      const first = frames[0];
      const last = frames.at(-1);
      if (clock === "08:08" && (!last.contrast?.open || !last.contrast?.matchesField)) {
        throw new Error(`${mode} flooded numeral material across an open counter: ${JSON.stringify(last.contrast)}`);
      }
      if (mode === "waterfill") {
        const after8s = frames[1];
        const after20s = frames[2];
        if (first.amount > 0.05 || first.gasPockets.length !== 0 || first.gasPressureMaxKPa !== 101.325
            || first.dryOutlets !== 4
            || first.airModel !== "isothermal-air-water-volume-fraction"
            || first.outletType !== "atmospheric-hydrophobic-membrane"
            || !(first.maximumLiquidHeadAtOutlet < first.membraneWaterEntryGaugeKPa)
            || after8s.occupiedFraction <= first.occupiedFraction || after20s.occupiedFraction <= after8s.occupiedFraction
            || last.occupiedFraction <= after20s.occupiedFraction || last.occupiedFraction >= 0.99
            || last.retainedAirFraction <= 0.005 || last.gasPressureMaxKPa <= 130 || last.gasPressureMaxKPa >= 186
            || last.escapedGasMass <= 0.03
            || frames.some(f => f.inletCount !== 4 || f.outletCount !== 4 || f.outsideAmount !== 0
              || Math.abs(f.waterResidualM3) > 1e-8 || Math.abs(f.gasResidualKg) > 1e-8
              || f.fractionError > 1e-5 || !Number.isFinite(f.maximumSpeedMPerS)
              || Math.abs(f.perDigitOutlet.reduce((mass, outlet) => mass + outlet.gasExhausted, 0) - f.escapedGasMass) > 1e-8
              || f.perDigitOutlet.some(outlet => outlet.liquidDischarge !== 0))) {
          throw new Error(`Conservation, phase-selective vent or pressure-driven numerical filling failed at ${width}px, ${clock}`);
        }
        if (clock === "14:48") {
          if (!last.gasPockets.some(p => p.digit > 0 && p.volume > 8 && p.pressure > 135)) {
            throw new Error("A looped or branched numeral must retain a resolved, compressed gas region");
          }
          for (const frame of frames) {
            const [, a, b] = frame.perDigitOutlet;
            const [, first4, second4] = frame.perDigitAir;
            if (a.vesselCells !== b.vesselCells || a.inletFaceCount !== b.inletFaceCount
                || a.physicalFeedWidthM !== b.physicalFeedWidthM || a.ventBelowInletM !== b.ventBelowInletM
                || a.flooded !== b.flooded || Math.abs(first4.inletRateFraction - second4.inletRateFraction) > 0.002
                || Math.abs(first4.retainedFraction - second4.retainedFraction) > 0.004
                || Math.abs(frame.perDigitFill[1] - frame.perDigitFill[2]) > 0.004) {
              throw new Error(`Translated copies of the same gauge and glyph must resolve matched geometry and retention at ${frame.seconds} s`);
            }
          }
        }
        console.log(`waterfill ${width}px, ${clock}: ${(100 * last.occupiedFraction).toFixed(1)}% water, ${(100 * last.retainedAirFraction).toFixed(1)}% trapped air, ${last.gasPressureMaxKPa.toFixed(2)} kPa abs peak`);
      } else {
        if (first.volume !== 0 || first.bodies.some(b => !b.floorContact || b.risePx !== 0 || b.tension !== 0)
            || last.bodies.some(b => b.floorContact || b.risePx < last.pitchPx * 0.14 || b.tension <= 0)
            || frames[20].bodies.some(b => b.tension !== 0)
            || last.surfacePx >= height * 0.22 || Math.abs(last.massResidual) > 1e-7
            || frames.some((f, i) => Math.abs(f.massResidual) > 1e-7
              || (i && frames[i - 1].volume > f.volume)
              || f.bodies.some((b, slot) => !Number.isFinite(b.angle) || Math.abs(b.angle) > 0.24
                || b.floorGapPx < -0.35 || b.tetherPx > b.limitPx + 0.02
                || (b.tetherPx < b.limitPx - 0.08 && b.tension > 0)
                || (slot && f.bodies[slot - 1].rightPx >= b.leftPx)))) {
          throw new Error(`Tank fill, rigid-body bounds or unilateral tether failed at ${width}px, ${clock}`);
        }
        const motion = frames.flatMap(f => f.bodies).map(b => b.vyPitchPerS);
        if (Math.min(...motion) > -0.015 || Math.max(...motion) < 0.002) {
          throw new Error(`Tank needs an actual upward and return motion at ${width}px, ${clock}`);
        }
        console.log(`watertank ${width}px, ${clock}: surface ${first.surfacePx} → ${last.surfacePx}px; four taut tethers`);
      }
    }
  }

  await page.setViewportSize({ width: 1280, height: 720 });
  const tankStart = new Date(2026, 0, 1, 14, 48).getTime();
  const tankURL = new URL(`http://127.0.0.1:${port}/`);
  tankURL.search = new URLSearchParams({ mode: "watertank", start: new Date(tankStart).toISOString(),
    rate: "0.000001", ui: "0" });
  await page.goto(tankURL.href, { waitUntil: "networkidle" });
  const [matched, overflowing, flooded] = await page.evaluate(async start => {
    const frames = [];
    for (const seconds of [29, 40, 48]) {
      await window.__chronoCaptureFrame(start + seconds * 1000);
      frames.push(window.ChronoSimulations.getTelemetry("watertank"));
    }
    return frames;
  }, tankStart);
  const [one, four, , eight] = matched.bodies;
  const oneLate = flooded.bodies[0].pockets[0];
  const atmosphericCups = [four, eight].every(body => body.pockets.length === 1
    && body.pockets[0].type === "cup" && body.pockets[0].status === "atmospheric through mouth"
    && body.pockets[0].pressurePa === 101325 && body.pockets[0].waterPitch2 === 0);
  if (!atmosphericCups || Math.abs(four.depthPitch - one.depthPitch) > 0.02
      || Math.abs(eight.depthPitch - one.depthPitch) > 0.02
      || four.retainedAirLiftOverWeight < 3 * one.retainedAirLiftOverWeight
      || eight.retainedAirLiftOverWeight < 1.5 * four.retainedAirLiftOverWeight
      || overflowing.bodies[1].pockets[0].status !== "flooded"
      || overflowing.bodies[3].pockets[0].status !== "overflow and bubble vent"
      || overflowing.bodies[3].pockets[0].waterPitch2 <= 0
      || flooded.bodies[3].pockets[0].status !== "flooded"
      || oneLate.status !== "liquid-sealed" || oneLate.pressurePa <= 101325
      || Math.abs(oneLate.pressurePa * oneLate.volumePitch2 - oneLate.pvPaPitch2) > 0.001) {
    throw new Error("The 14:48 tank must reproduce matched-depth atmospheric cup lift, overtopping, and sealed serif compression");
  }
  console.log("watertank 14:48: measured dry cup lift on 4 and 8, staggered overtopping, and pressure–volume closure on 1");

  await browser.close();
  console.log("Tempus Agit targeted physics checks passed");
} finally {
  server.kill("SIGTERM");
}
