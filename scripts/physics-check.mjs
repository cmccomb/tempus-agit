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

function controlPlaybackFrames() {
  const pending = [];
  // The renderer watchdog must not advance a page driven by these fixtures.
  window.setInterval = () => 0;
  window.requestAnimationFrame = callback => pending.push(callback);
  window.hasPendingPlaybackFrame = () => pending.length > 0;
  window.takePlaybackFrame = () => {
    const now = performance.now();
    pending.splice(0).forEach(callback => callback(now));
  };
}

try {
  await waitForServer(`http://127.0.0.1:${port}/`);
  const browser = await chromium.launch({ executablePath: chrome, headless: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1, timezoneId: "America/New_York" });
  const visit = async (mode, progress, clock = "12:34") => {
    const start = encodeURIComponent(`2026-01-01T${clock}:00`);
    await page.goto(
      `http://127.0.0.1:${port}/?mode=${mode}&p=${progress}&view=technical&ui=0&start=${start}`,
      { waitUntil: "networkidle", timeout: 180_000 }
    );
    await page.waitForFunction(() => document.body.dataset.playbackReady === "true", null, { timeout: 180_000 });
    const telemetry = await page.evaluate((selectedMode) => window.ChronoSimulations.getTelemetry(selectedMode), mode);
    if (!telemetry?.geometryModel?.startsWith("single-")
      || telemetry.duplicateDisplayMesh !== false
      || telemetry.cartesianGridOverlay !== false) {
      throw new Error(`${mode} exposed more than one geometry: ${JSON.stringify({
        geometryModel: telemetry?.geometryModel,
        duplicateDisplayMesh: telemetry?.duplicateDisplayMesh,
        cartesianGridOverlay: telemetry?.cartesianGridOverlay
      })}`);
    }
    return telemetry;
  };

  const directionClocks = ["00:00", "00:01", "00:04", "00:08"];
  const edgeNames = ["top", "right", "bottom", "left"];
  const incidentEdges = ({ x, y }) => [
    y > 0 ? "top" : "bottom", x > 0 ? "left" : "right"
  ].sort();
  const validHeading = ({ propagationVector: { x, y }, headingDegrees, directionPolicy }) =>
    directionPolicy === "seeded-azimuth-per-minute"
    && Math.abs(x - Math.cos(headingDegrees * Math.PI / 180)) < 1e-10
    && Math.abs(y - Math.sin(headingDegrees * Math.PI / 180)) < 1e-10
    && Math.min(Math.abs(x), Math.abs(y)) > 0.01;
  const aerodynamicInlets = new Set();
  for (const clock of directionClocks) {
    const active = await visit("aerodynamics", 1, clock);
    const upstream = incidentEdges(active.propagationVector);
    const downstream = edgeNames.filter(edge => !upstream.includes(edge)).sort();
    aerodynamicInlets.add(upstream.join(","));
    const outgoing = downstream.reduce((sum, edge) => sum + active.streamlineEndings[edge], 0);
    const incoming = upstream.reduce((sum, edge) => sum + active.streamlineEndings[edge], 0);
    const endingCount = Object.values(active.streamlineEndings).reduce((sum, count) => sum + count, 0);
    if (active.meshRendering !== "single-pass-conforming-volume-union"
      || !validHeading(active)
      || [...active.inletEdges].sort().join() !== upstream.join()
      || [...active.outletEdges].sort().join() !== downstream.join()
      || active.inletProbeCellCount <= 0 || active.outletProbeCellCount <= 0
      || active.inletMeanNormalVelocity < 0.06 || active.outletMeanNormalVelocity < 0.025
      || active.maximumVorticity <= 0 || active.streamlineSeedCount !== 27
      || outgoing < 24 || incoming !== 0 || active.streamlineEndings.budget !== 0
      || active.streamlineEndings.unavailable !== 0 || endingCount !== active.streamlineSeedCount) {
      throw new Error(`Oblique aerodynamics at ${clock}: ${JSON.stringify(active)}`);
    }
    console.log(`aerodynamics ${active.headingDegrees.toFixed(1)}° ${JSON.stringify(active.streamlineEndings)}`);
  }
  if (aerodynamicInlets.size !== 4) throw new Error("Aerodynamics must exercise all four quadrants");

  const aerodynamicReplayStart = Date.parse("2026-01-01T00:04:00-05:00");
  const replayStart = encodeURIComponent(new Date(aerodynamicReplayStart).toISOString());
  await page.goto(
    `http://127.0.0.1:${port}/?mode=aerodynamics&start=${replayStart}&rate=0.000001&view=technical&ui=0`,
    { waitUntil: "networkidle", timeout: 180_000 }
  );
  await page.waitForFunction(() => document.body.dataset.playbackReady === "true", null, { timeout: 180_000 });
  const captureAerodynamics = async seconds => {
    await page.evaluate(time => window.__chronoCaptureFrame(time), aerodynamicReplayStart + seconds * 1000);
    return page.evaluate(() => window.ChronoSimulations.getTelemetry("aerodynamics"));
  };
  const firstForward = await captureAerodynamics(54);
  const backward = await captureAerodynamics(12);
  const replayedForward = await captureAerodynamics(54);
  const aerodynamicReplaySnapshot = telemetry => JSON.stringify({
    directionSelectionSeed: telemetry.directionSelectionSeed,
    headingDegrees: telemetry.headingDegrees,
    inletEdges: telemetry.inletEdges,
    outletEdges: telemetry.outletEdges,
    propagationVector: telemetry.propagationVector,
    inletMeanNormalVelocity: telemetry.inletMeanNormalVelocity,
    outletMeanNormalVelocity: telemetry.outletMeanNormalVelocity,
    maximumVorticity: telemetry.maximumVorticity,
    streamlineEndings: telemetry.streamlineEndings
  });
  if (backward.headingDegrees !== firstForward.headingDegrees
    || backward.inletMeanNormalVelocity >= firstForward.inletMeanNormalVelocity
    || aerodynamicReplaySnapshot(replayedForward) !== aerodynamicReplaySnapshot(firstForward)) {
    throw new Error("Aerodynamics must replay identically after a backward seek");
  }
  console.log("aerodynamics backward seek replays the seeded flow field");

  for (const [width, height] of [[640, 380], [1280, 720], [2560, 720]]) {
    await page.setViewportSize({ width, height });
    const reactions = [];
    for (const progress of [0.15, 0.3, 0.45, 0.6]) {
      const { layout, stopReactionN } = await visit("springchain", progress, "14:48");
      const { walls, links, carriageFootprints, actuatorPiston, actuatorHousingEnd } = layout;
      if (walls[0] !== 0 || walls[1] !== width || links.length !== 5 || links[0].left !== actuatorPiston
          || actuatorPiston <= actuatorHousingEnd || links.at(-1).right !== width
          || links.some(({ left, right, activeLeft, activeRight }, index) => left >= right
            || activeLeft < left || activeRight > right || activeLeft >= activeRight
            || (index > 0 && left !== links[index - 1].right))
          || carriageFootprints.some(([left, right], i) => left < 0 || right > width
            || (i > 0 && left <= carriageFootprints[i - 1][1]))) {
        throw new Error(`The driven chain must connect to both walls without intersecting at ${width} × ${height}`);
      }
      reactions.push(Math.sign(stopReactionN));
    }
    if (!reactions.includes(-1) || !reactions.includes(1)) {
      throw new Error(`The full-width chain lost the reversing wall reaction at ${width} × ${height}`);
    }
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
    || internalFlow.manifoldCornerStyle !== "rectilinear-apparatus-conforming-numeral-ports"
    || internalFlow.numeralWallGeometry !== "canonical-conforming-contour"
    || internalFlow.domainClipGeometry !== "solver-cut-cells-plus-manifold"
    || internalFlow.branchInletTerminalDepthCells.some(depth => depth < 2)
    || internalFlow.branchOutletTerminalDepthCells.some(depth => depth < 2)
    || internalFlow.terminalCapsInsideNumerals.some(inside => !inside)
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

  const turingStart = await visit("turing", 0, "12:34");
  const turingMid = await visit("turing", 0.55, "12:34");
  const turingLate = await visit("turing", 0.95, "12:34");
  if (turingStart?.model !== "gray-scott"
    || !turingStart.conformingMesh || !turingStart.noFluxBoundary
    || turingStart.filledFontOverlay !== false
    || turingStart.diffusivityRatio <= 1
    || turingStart.componentCount <= 0 || turingStart.seedCount < turingStart.componentCount
    || turingMid.patternCellCount <= turingStart.patternCellCount * 3
    || turingMid.activatorVariance <= 0.001
    || turingLate.patternCellCount <= 0 || turingLate.activatorVariance <= 0.001
    || turingMid.regime !== turingStart.regime || turingLate.regime !== turingStart.regime) {
    throw new Error(`Turing mode must grow a diffusion-driven pattern inside the conforming digit domain: ${JSON.stringify({ turingStart, turingMid, turingLate })}`);
  }
  console.log("turing", JSON.stringify({ turingStart, turingMid, turingLate }));

  const turingFieldStart = await visit("turingfield", 0, "12:34");
  const turingFieldMid = await visit("turingfield", 0.55, "12:34");
  const turingFieldLate = await visit("turingfield", 0.95, "12:34");
  if (turingFieldStart?.model !== "gray-scott" || !turingFieldStart.exterior
    || !turingFieldStart.conformingMesh || !turingFieldStart.noFluxBoundary
    || !turingFieldStart.boundarySeeded || turingFieldStart.filledFontOverlay !== false
    || turingFieldStart.diffusivityRatio <= 1
    || turingFieldStart.numeralObstacleCellCount <= 0
    || turingFieldStart.exteriorCellCount <= turingFieldStart.numeralObstacleCellCount
    || turingFieldStart.seedCount <= 0
    || turingFieldStart.boundarySeedCount !== turingFieldStart.seedCount
    || turingFieldMid.patternCellCount <= turingFieldStart.patternCellCount * 1.5
    || turingFieldMid.boundaryPatternCellCount <= 0
    || turingFieldLate.patternCellCount <= 0 || turingFieldLate.activatorVariance <= 0.0001
    || turingFieldMid.regime !== turingFieldStart.regime
    || turingFieldLate.regime !== turingFieldStart.regime) {
    throw new Error(`External Turing mode must organize a conforming morphogen field around passive numeral walls: ${JSON.stringify({ turingFieldStart, turingFieldMid, turingFieldLate })}`);
  }
  console.log("turingfield", JSON.stringify({ turingFieldStart, turingFieldMid, turingFieldLate }));

  for (const clock of ["12:34", "08:06", "20:58"]) {
    const reactionFieldRest = await visit("reactionfield", 0, clock);
    const reactionFieldContact = await visit("reactionfield", 0.25, clock);
    const reactionFieldLate = await visit("reactionfield", 0.92, clock);
    const reactionFieldStates = [reactionFieldRest, reactionFieldContact, reactionFieldLate];
    if (reactionFieldStates.some((state) => !state?.seedInConnectedExterior
        || state.seedDistanceCells < 3 || state.seedDistanceCells > 7
        || state.seedBoundaryClearanceCells < 4
        || state.seedCandidateCount < 2
        || state.localizedSeedCellCount !== 13
        || state.seedCell !== reactionFieldRest.seedCell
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

  await page.setViewportSize({ width: 640, height: 380 });
  const reactionSeeds = [];
  for (const clock of ["11:11", "12:34", "12:35", "12:36", "14:48", "18:08", "20:58", "20:59"]) {
    const fixture = await visit("reactionfield", 0, clock);
    if (!fixture?.seedInConnectedExterior || fixture.localizedSeedCellCount !== 13
        || fixture.seedBoundaryClearanceCells < 4 || fixture.seedDistanceCells < 3 || fixture.seedDistanceCells > 7) {
      throw new Error(`External Reaction Field picked an invalid compact source at ${clock}`);
    }
    reactionSeeds.push(fixture.seedCell);
  }
  const replay = await visit("reactionfield", 0, "11:11");
  const compactContact = await visit("reactionfield", 0.17, "11:11");
  if (new Set(reactionSeeds).size < 7 || replay.seedCell !== reactionSeeds[0]
      || compactContact.seedCell !== reactionSeeds[0] || compactContact.firstInteractionSeconds == null
      || compactContact.firstInteractionSeconds > 10) {
    throw new Error("External Reaction Field needs varied compact seeds and deterministic early contact when replayed");
  }
  await page.setViewportSize({ width: 1280, height: 720 });

  const waveQuadrants = new Set();
  for (const clock of directionClocks) {
    const rest = await visit("wavescattering", 0, clock);
    const active = await visit("wavescattering", 0.78, clock);
    const replay = await visit("wavescattering", 0.78, clock);
    const upstream = incidentEdges(active.propagationVector);
    waveQuadrants.add(upstream.join(","));
    const drivenEdges = Object.entries(active.sourceBoundaryCellCounts)
      .filter(([, count]) => count > 0).map(([edge]) => edge).sort();
    if (rest.maximumPressure !== 0 || rest.energy !== 0
      || rest.headingDegrees !== active.headingDegrees || !validHeading(active)
      || active.sourceKind !== "edge-incident-ricker"
      || active.sourceLocalization !== "upstream-viewport-edges"
      || active.sourceDepthCells !== 1 || active.sourceCellCount <= 0
      || drivenEdges.join() !== upstream.join() || [...active.sourceEdges].sort().join() !== upstream.join()
      || active.drivenDigitBoundaryCellCount !== 0
      || active.entryProbeCellCount <= 0 || active.exitProbeCellCount <= 0
      || active.entryProbeDistanceCells >= active.exitProbeDistanceCells
      || !(active.entryProbeFirstArrivalSeconds > 0
        && active.exitProbeFirstArrivalSeconds > active.entryProbeFirstArrivalSeconds)
      || active.solidCellCount <= 0 || active.boundaryEdgeCount <= 0 || active.filledFontOverlay !== false
      || replay.headingDegrees !== active.headingDegrees
      || replay.entryProbeFirstArrivalSeconds !== active.entryProbeFirstArrivalSeconds
      || replay.exitProbeFirstArrivalSeconds !== active.exitProbeFirstArrivalSeconds
      || replay.maximumPressure !== active.maximumPressure || replay.energy !== active.energy) {
      throw new Error(`Oblique wave scattering at ${clock}: ${JSON.stringify({ rest, active, replay })}`);
    }
    console.log(`wavescattering ${active.headingDegrees.toFixed(1)}° · ${active.sourceEdges.join(" + ")}`);
  }
  if (waveQuadrants.size !== 4) throw new Error("Wave scattering must exercise all four quadrants");

  const reflected = await visit("wavescattering", 0.62, "08:06");
  const openWave = await page.evaluate(async () => {
    const api = ChronoSimulations;
    const draw = api.draw;
    api.draw = (mode, env) => {
      if (mode === "wavescattering") env.legendLayout = { ...env.legendLayout, panelWidth: 0 };
      return draw(mode, env);
    };
    try {
      await window.__chronoCaptureFrame(Number(document.body.dataset.frameNow));
      return api.getTelemetry("wavescattering");
    } finally {
      api.draw = draw;
    }
  });
  if (!reflected.legendObstacle || reflected.legendSolidCellCount < 100
    || openWave.legendSolidCellCount !== 0 || openWave.headingDegrees !== reflected.headingDegrees
    || reflected.legendUpstreamEnergy <= 2 * openWave.legendUpstreamEnergy
    || reflected.legendUpstreamEnergy <= 0.005) {
    throw new Error(`The external wave must reflect toward the incident side of the legend: ${JSON.stringify({ reflected, openWave })}`);
  }
  console.log("external wave: a rigid legend returns pressure to its incident side");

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

  async function seismicPaint(mode, seconds, clock = "08:08") {
    await visit(mode, seconds / 60, clock);
    return page.evaluate(() => new Promise(resolve => {
      const api = window.ChronoSimulations;
      const draw = api.draw;
      api.draw = (mode, env) => {
        const { ctx } = env;
        const { beginPath, clip, drawImage, fillRect, moveTo, lineTo } = ctx;
        const paths = [];
        let path = [], mosaic = 0, texture;
        ctx.beginPath = () => { path = []; beginPath.call(ctx); };
        ctx.clip = rule => { paths.push({ path, rule }); return clip.call(ctx, rule); };
        ctx.drawImage = (...args) => { texture = args[0]; return drawImage.apply(ctx, args); };
        ctx.fillRect = (...args) => { mosaic++; return fillRect.apply(ctx, args); };
        ctx.moveTo = (x, y) => { path.push([[x, y]]); moveTo.call(ctx, x, y); };
        ctx.lineTo = (x, y) => { path.at(-1)?.push([x, y]); lineTo.call(ctx, x, y); };
        let readout;
        try {
          readout = draw(mode, env);
        } finally {
          Object.assign(ctx, { beginPath, clip, drawImage, fillRect, moveTo, lineTo });
          api.draw = draw;
        }
        const shape = window.ChronoTransitions.capture(env);
        const loops = shape.loops.map(loop => ({
          slot: loop.slot, hole: loop.hole,
          rest: loop.points.map(p => [p.x, p.y]),
          points: loop.points.map(p => [p.x + p.dx, p.y + p.dy])
        }));
        const pixels = texture.getContext("2d").getImageData(0, 0, texture.width, texture.height).data;
        const colorsUsed = new Set();
        for (let i = 0; i < pixels.length; i += 16) {
          if (pixels[i + 3]) colorsUsed.add(pixels.slice(i, i + 4).join());
        }
        resolve({ paths, colorsUsed: colorsUsed.size, mosaic, loops, continuum: shape.continuum,
          cells: Boolean(shape.cells), legend: env.legend, colors: api.COLORS, motion: api.getTelemetry(mode) });
        return readout;
      };
    }));
  }

  const calm = await seismicPaint("seismic", 0);
  const forward = await seismicPaint("seismic", 30);
  const quarter = await seismicPaint("seismic", 30.25);
  const reverse = await seismicPaint("seismic", 30.5);
  const fullPeriod = await seismicPaint("seismic", 31);
  const stress = await seismicPaint("softseismic", 30);
  const mixed = await seismicPaint("seismic", 30, "12:47");
  const paintRgb = color => color.match(/[\d.]+/g).map(Number);
  const rgb = hex => [1, 3, 5].map(i => Number.parseInt(hex.slice(i, i + 2), 16));
  const close = (actual, expected, tolerance = 1e-10) => Math.abs(actual - expected) <= tolerance;
  for (const { motion, legend, colors, paths, loops, continuum, cells, mosaic } of [calm, forward, quarter, reverse, fullPeriod, stress, mixed]) {
    const { panels } = motion;
    const expected = [{ path: loops.map(loop => loop.points), rule: "evenodd" }];
    const extents = panels.map(({ slot }) => loops.filter(loop => loop.slot === slot)
      .flatMap(loop => loop.points.map(([x]) => x)));
    if (panels.length !== 4 || loops.length !== 4 || loops.some(loop => loop.hole)
        || !continuum || cells || mosaic || JSON.stringify(paths) !== JSON.stringify(expected)
        || extents.slice(1).some((xs, i) => Math.min(...xs) <= Math.max(...extents[i]))) {
      throw new Error("The shake table must paint its captured moving skin with four clear digit slots");
    }
    // At the clamped foot, the material moves by the table displacement alone.
    for (const { points, rest, slot } of loops) {
      const base = Math.max(...rest.map(([, y]) => y));
      if (rest.some(([x, y], i) => y === base
        && (!close(points[i][0] - x, motion.baseShift) || !close(points[i][1], y)))) {
        throw new Error(`Shake-table digit ${slot} slipped at its clamped foot`);
      }
    }
    if (motion.driveFrequencyHz !== 1 || panels.some(p => !(p.frequency > 0) || !(p.participation > 0))) {
      throw new Error(`Incorrect base drive or modal parameters: ${JSON.stringify(motion)}`);
    }
    if (motion.stressQuantity) continue;
    const ramp = [colors.rampLow, colors.rampNeutral, colors.rampHigh].map(rgb);
    if (legend.title !== "Lateral displacement (%H)" || legend.ticks[1] !== "0"
        || !legend.ticks[0].startsWith("≤ −") || !legend.ticks[2].startsWith("≥ +")
        || motion.signedColorQuantity !== "relativeDisplacement" || motion.signedColorNeutral !== 0
        || legend.stops.some(([at, color], i) => at !== i / 2
          || ramp[i].some((channel, c) => paintRgb(color)[c] !== channel))) {
      throw new Error(`The signed legend failed to retain a fixed neutral/negative/positive scale: ${JSON.stringify(legend)}`);
    }
  }

  const a = forward.motion, b = quarter.motion, opposite = reverse.motion, c = fullPeriod.motion;
  const samplePanel = a.panels[1], qa = samplePanel.displacement, qb = b.panels[1].displacement;
  const phaseLag = Math.atan2(a.baseDisplacement * qb - b.baseDisplacement * qa,
    a.baseDisplacement * qa + b.baseDisplacement * qb);
  const predictedLag = Math.atan2(2 * 0.08 * samplePanel.frequency, samplePanel.frequency ** 2 - 1);
  const distinctModes = new Set(mixed.motion.panels.map(panel => panel.frequency.toFixed(2)));
  const verticalMotion = mixed.loops.some(({ points, rest }) =>
    points.some(([, y], i) => Math.abs(y - rest[i][1]) > 0.5));
  if (calm.motion.signedRelativeMin !== 0 || calm.motion.signedRelativeMax !== 0 || calm.motion.baseShift !== 0
      || calm.colorsUsed !== 1 || forward.colorsUsed < 10 || reverse.colorsUsed < 10
      || !close(a.baseDisplacement, c.baseDisplacement) || !close(a.baseDisplacement, -opposite.baseDisplacement)
      || !close(Math.hypot(a.baseDisplacement, b.baseDisplacement), 0.11 / 240)
      || !close(a.signedColorRange, calm.motion.signedColorRange) || !close(a.signedColorRange, opposite.signedColorRange)
      || !close(a.signedRelativeMax, -opposite.signedRelativeMin, 1e-7)
      || !close(a.signedRelativeMin, -opposite.signedRelativeMax, 1e-7)
      || !close(a.signedRelativeMax, c.signedRelativeMax, 1e-7)
      || !close(phaseLag, predictedLag, 0.08) || distinctModes.size !== 4 || !verticalMotion
      || stress.motion.stressQuantity !== "absoluteShearOverG" || stress.motion.stressMax <= 0
      || stress.legend.title !== "Shear stress |τ| / G"
      || JSON.stringify(stress.loops) !== JSON.stringify(forward.loops)) {
    throw new Error(`Shake-table steady phase, geometry, or color failed: ${JSON.stringify({ a, opposite, phaseLag, predictedLag, distinctModes: [...distinctModes], verticalMotion, colorsUsed: [calm.colorsUsed, forward.colorsUsed, reverse.colorsUsed] })}`);
  }
  console.log(`Shake table: 1.000 Hz, phase lag ${phaseLag.toFixed(3)} rad (model ${predictedLag.toFixed(3)}), independent digit modes and matching displacement and stress poses`);

  const substepSeconds = 30 + 1 / 240;
  const interpolated = (await seismicPaint("seismic", substepSeconds)).motion;
  const stressInterpolated = (await seismicPaint("softseismic", substepSeconds)).motion;
  const nextStep = (await seismicPaint("seismic", 30 + 1 / 120)).motion;
  if (!close(interpolated.sampledSeconds, substepSeconds)
    || !close(interpolated.baseShift, stressInterpolated.baseShift)
    || close(interpolated.baseShift, a.baseShift)
    || interpolated.panels.some(({ displacement }, i) =>
      !close(displacement, (a.panels[i].displacement + nextStep.panels[i].displacement) / 2)
      || !close(displacement, stressInterpolated.panels[i].displacement))
    || interpolated.panels.every(({ displacement }, i) => close(displacement, a.panels[i].displacement))) {
    throw new Error("Shake-table displacement and stress should share a changing pose between solver steps");
  }

  const saverPage = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  try {
    await saverPage.addInitScript(() => { window.__tempusNativeScreenSaver = true; });
    for (const mode of ["seismic", "softseismic"]) {
      await saverPage.goto(`http://127.0.0.1:${port}/?mode=${mode}&ui=0`);
      await saverPage.waitForFunction(() => typeof window.__tempusAdvanceScreenSaver === "function");
      const samples = await saverPage.evaluate(mode => {
        const start = new Date(2026, 0, 1, 8, 8, 30).getTime();
        const monotonicStart = performance.now();
        Date.now = () => start;
        performance.now = () => monotonicStart;
        window.__tempusAdvanceScreenSaver(0);
        const runningStart = window.ChronoTransitions.startupDurationMs + 100;
        const displayTimes = [0, 16.625, 33.25, 66.5, 83.125].map(offset => runningStart + offset);
        const deliveryTimes = [runningStart, runningStart + 25, runningStart + 32,
          runningStart + 81, runningStart + 84];
        return displayTimes.map((displayMs, i) => {
          Date.now = () => start + deliveryTimes[i];
          performance.now = () => monotonicStart + deliveryTimes[i];
          window.__tempusAdvanceScreenSaver(displayMs);
          return { displayMs, sampledSeconds: window.ChronoSimulations.getTelemetry(mode).sampledSeconds };
        });
      }, mode);
      if (samples.some(({ displayMs, sampledSeconds }) =>
        !close(sampledSeconds - samples[0].sampledSeconds,
          (displayMs - samples[0].displayMs) / 1000, 1e-6))) {
        throw new Error(`${mode} pose must follow fractional display timestamps through uneven callbacks: ${JSON.stringify(samples)}`);
      }
    }
  } finally {
    await saverPage.close();
  }

  // Exercise a real rotating clock and spy on the outline path, not a synthetic morph.
  const transitionBoundary = Date.parse("2026-01-01T08:10:00-05:00");
  for (const closedCounter of [false, true]) {
    await page.goto(`http://127.0.0.1:${port}/?ui=0&rate=0.000001&start=${new Date(transitionBoundary - 60_000).toISOString()}`,
      { waitUntil: "networkidle" });
    await page.waitForFunction(() => document.body.dataset.playbackReady === "true");
    const handoff = await page.evaluate(async ({ boundary, closedCounter }) => {
      for (const option of document.querySelectorAll('input[name="enabled-mode"]')) {
        option.checked = ["seismic", "optics"].includes(option.value);
      }
      const interval = document.getElementById("rotation-minutes");
      interval.value = "1";
      interval.dispatchEvent(new Event("change", { bubbles: true }));
      if (closedCounter) {
        // The production font has open counters. Put a small, closed counter
        // inside the first stroke on this fixture to exercise inner-loop capture.
        const geometry = window.NumeralGeometry;
        const contours = geometry.contours;
        geometry.contours = (...args) => {
          const loops = contours(...args);
          const outer = loops[0];
          const top = Math.min(...outer.map(p => p.y)), bottom = Math.max(...outer.map(p => p.y));
          const y = top + 0.43 * (bottom - top);
          const crossings = outer.flatMap((a, i) => {
            const b = outer[(i + 1) % outer.length];
            return (a.y < y) !== (b.y < y) ? [a.x + (b.x - a.x) * (y - a.y) / (b.y - a.y)] : [];
          }).sort((a, b) => a - b);
          const x = (crossings[0] + crossings[1]) / 2;
          const radius = Math.min(4, (crossings[1] - crossings[0]) / 4);
          return [outer, [{ x: x - radius, y: y - 4 }, { x: x - radius, y: y + 4 },
            { x: x + radius, y: y + 4 }, { x: x + radius, y: y - 4 }], ...loops.slice(1)];
        };
      }
      const api = window.ChronoTransitions;
      const start = boundary - api.revealMs;
      await window.__chronoCaptureFrame(start - 1);
      const paint = api.paint;
      const frames = [];
      api.paint = (ctx, state, elapsed, ...args) => {
        const { moveTo, lineTo } = ctx;
        const points = [];
        ctx.moveTo = (x, y) => { points.push({ x, y }); moveTo.call(ctx, x, y); };
        ctx.lineTo = (x, y) => { points.push({ x, y }); lineTo.call(ctx, x, y); };
        try {
          const phase = paint(ctx, state, elapsed, ...args);
          frames.push({ phase, points, source: state.source, from: state.fromMode, to: state.toMode });
          return phase;
        } finally {
          Object.assign(ctx, { moveTo, lineTo });
        }
      };
      try {
        await window.__chronoCaptureFrame(start + api.freezeMs + 1);
        await window.__chronoCaptureFrame(start + api.freezeMs + 2380);
        return [frames.find(frame => frame.phase === "withdraw"), frames.find(frame => frame.phase === "recover")];
      } finally {
        api.paint = paint;
      }
    }, { boundary: transitionBoundary, closedCounter });
    for (const [i, frame] of handoff.entries()) {
      const source = frame?.source;
      if (frame?.from !== "seismic" || frame?.to !== "optics" || !source?.continuum || source.cells
          || source.loops.filter(loop => loop.hole).length !== Number(closedCounter)
          || !source.loops.every(loop => loop.points.some(point => Math.abs(point.dx) > 0.5))) {
        throw new Error("Seismic departure did not capture a rounded continuum with the expected moving boundaries");
      }
      const expected = source.loops.flatMap(({ points }) => [...points, points[0]].map(p => ({
        x: p.x + (i === 0 ? p.dx : 0), y: p.y + (i === 0 ? p.dy : 0)
      })));
      if (frame.points.length !== expected.length || expected.some((point, j) =>
          !close(point.x, frame.points[j].x) || !close(point.y, frame.points[j].y))) {
        throw new Error(`Shake-table outline failed to ${i === 0 ? "start from its deformed material skin" : "return to its rounded rest shape"}`);
      }
    }
  }
  console.log("Shake-table handoff: exact deformed exterior and counters, then exact rounded rest paths");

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

  for (const clock of ["07:32", "12:34", "11:11"]) {
    const initial = await visit("plasticpress", 0, clock);
    const sliding = await visit("plasticpress", 0.32, clock);
    const loaded = await visit("plasticpress", 0.62, clock);
    const held = await visit("plasticpress", 0.65, clock);
    const released = await visit("plasticpress", 1, clock);
    if (loaded.contactModel !== "unilateral-boundary-contact-with-friction"
      || loaded.deformationModel !== "quasi-static-elastoplastic-contact"
      || loaded.numeralCount !== 4 || loaded.apparatus.platenCount !== 2
      || initial.floorContactCount !== 4 || initial.meanPlasticStrain !== 0
      || sliding.floorContactCount !== 4 || sliding.platenContactCount !== 0
      || sliding.meanElasticStrain > 1e-10 || sliding.meanPlasticStrain !== 0
      || sliding.numeralContactCount === 0 || Math.abs(sliding.areaRatio - 1) > 1e-8
      || loaded.apparatus.leftPlatenX <= sliding.apparatus.leftPlatenX
      || loaded.apparatus.rightPlatenX >= sliding.apparatus.rightPlatenX
      || loaded.platenContactCount !== 2 || held.platenContactCount !== 2
      || loaded.contactArrowCount !== 2 || loaded.numeralContactPairs.length < 3
      || loaded.maximumContactPenetrationPx > 1e-4
      || !loaded.platenReactions.every(reaction => reaction > 0)
      || Math.abs(held.apparatus.leftPlatenX - loaded.apparatus.leftPlatenX) > 0.1
      || Math.abs(held.apparatus.rightPlatenX - loaded.apparatus.rightPlatenX) > 0.1
      || loaded.meanPlasticStrain < 0.001
      || loaded.meanElasticStrain <= 0
      || loaded.maximumElasticStrain <= 2 * loaded.meanElasticStrain
      || loaded.yieldingElementCount === 0 || loaded.plasticElementCount >= loaded.elementCount * 0.5
      || Math.abs(loaded.areaRatio - 1) > 0.10
      || loaded.invertedElementCount !== 0 || released.invertedElementCount !== 0
      || released.platenContactCount !== 0 || released.contactArrowCount !== 0
      || !released.platenReactions.every(reaction => reaction === 0)
      || released.meanElasticStrain >= 0.65 * loaded.meanElasticStrain
      || released.meanPlasticStrain < Math.max(0.025, loaded.meanPlasticStrain)
      || released.areaRatio <= loaded.areaRatio
      || released.apparatus.leftPlatenX !== initial.apparatus.leftPlatenX
      || released.apparatus.rightPlatenX !== initial.apparatus.rightPlatenX) {
      throw new Error(`Hydraulic press mechanics at ${clock}: ${JSON.stringify({ initial, sliding, loaded, held, released })}`);
    }
    console.log(`plasticpress ${clock} · ${loaded.numeralContactCount} digit contacts · ${loaded.plasticElementCount}/${loaded.elementCount} elements yielded · elastic strain fell from ${(100 * loaded.meanElasticStrain).toFixed(1)}% to ${(100 * released.meanElasticStrain).toFixed(1)}%`);
  }

  const insideLightStart = await visit("optics", 0, "07:32");
  const insideLightHalf = await visit("optics", 0.5, "07:32");
  const insideLightEnd = await visit("optics", 1, "07:32");
  const outsideLight = await visit("opticsfield", 0.45, "07:32");
  const outsideOtherMinute = await visit("opticsfield", 0.45, "07:33");
  const outsideReplay = await visit("opticsfield", 0.45, "07:32");
  if (insideLightStart.exteriorGlass || !outsideLight.exteriorGlass
    || Math.min(insideLightStart.travel, insideLightEnd.travel) !== 0
    || Math.max(insideLightStart.travel, insideLightEnd.travel) !== 1
    || Math.abs(insideLightHalf.travel - 0.5) > 1e-10
    || insideLightStart.sweepOffset * insideLightEnd.sweepOffset >= 0
    || outsideLight.beamRayCount < 30
    || JSON.stringify(outsideLight.beamDirection) === JSON.stringify(outsideOtherMinute.beamDirection)
    || JSON.stringify(outsideLight.beamDirection) !== JSON.stringify(outsideReplay.beamDirection)
    || outsideLight.sweepOffset !== outsideReplay.sweepOffset) {
    throw new Error(`Glass optics seeded sweep: ${JSON.stringify({ insideLightStart, insideLightHalf, insideLightEnd, outsideLight, outsideOtherMinute, outsideReplay })}`);
  }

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

  const magneticStart = await visit("magneticfield", 0, "12:08");
  const magneticQuarter = await visit("magneticfield", 0.25, "12:08");
  const magneticHalf = await visit("magneticfield", 0.5, "12:08");
  const magneticEnd = await visit("magneticfield", 1, "12:08");
  const magneticStates = [magneticStart, magneticQuarter, magneticHalf, magneticEnd];
  if (magneticStates.some(state => state?.solver !== "magnetic-scalar-potential-poisson"
      || state.solverBackend !== "rust-wasm"
      || Math.abs(state.netMagneticCharge) > 1e-8
      || state.meanLaplaceResidual > 1e-4
      || state.maximumStrayField <= 0
      || state.meanNearField <= state.meanFarField
      || state.fieldLineCount < 8 || state.northToSouthLineCount < 3
      || state.digitPoles.length !== 4
      || state.digitPoles.some(({ north, south }) => north <= 0 || Math.abs(north - south) > 1e-6))) {
    throw new Error(`Each numeral must have equal rotating poles and a source-free exterior: ${JSON.stringify(magneticStates)}`);
  }
  const momentDistance = (a, b) => Math.hypot(a.sourceMomentX - b.sourceMomentX, a.sourceMomentY - b.sourceMomentY);
  if (magneticStart.poleTurn !== 0 || magneticQuarter.poleTurn !== 0.25
    || magneticHalf.poleTurn !== 0.5 || magneticEnd.poleTurn !== 0
    || momentDistance(magneticStart, magneticQuarter) < 10
    || Math.hypot(magneticStart.sourceMomentX + magneticHalf.sourceMomentX,
      magneticStart.sourceMomentY + magneticHalf.sourceMomentY) > 1e-8
    || momentDistance(magneticStart, magneticEnd) > 1e-8) {
    throw new Error(`Rotating poles must change the field, reverse it after half a turn and return after a full turn: ${JSON.stringify(magneticStates)}`);
  }
  const magneticTime = Date.parse("2026-01-01T12:08:00-05:00");
  await page.goto(
    `http://127.0.0.1:${port}/?mode=magneticfield&start=${encodeURIComponent(new Date(magneticTime).toISOString())}&rate=0.000001&view=technical&ui=0`,
    { waitUntil: "networkidle", timeout: 180_000 }
  );
  await page.waitForFunction(() => document.body.dataset.playbackReady === "true", null, { timeout: 180_000 });
  const captureMagnetic = async seconds => {
    await page.evaluate(time => window.__chronoCaptureFrame(time), magneticTime + seconds * 1000);
    return page.evaluate(() => window.ChronoSimulations.getTelemetry("magneticfield"));
  };
  const magneticForward = await captureMagnetic(23.123);
  const magneticBack = await captureMagnetic(4.567);
  const magneticReplay = await captureMagnetic(23.123);
  if (momentDistance(magneticForward, magneticBack) < 10
    || momentDistance(magneticForward, magneticReplay) > 1e-8
    || magneticForward.fieldLineCount !== magneticReplay.fieldLineCount) {
    throw new Error("The magnetic field must replay the same solution after a backward seek");
  }
  console.log("magneticfield", JSON.stringify({ magneticStart, magneticQuarter, magneticHalf, magneticEnd }));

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
  const voidFractureLoaded = await visit("voidfracture", 0.999, "12:08");
  const loadedPixelsConnected = await fracturePixelsConnect();
  if (voidFractureLoaded.firstSnapSeconds == null || voidFractureLoaded.firstThroughCrackSeconds == null) {
    throw new Error("The representative plate must nucleate a local crack and later tear through");
  }
  const firstFrame = (voidFractureLoaded.firstSnapSeconds + 0.2) / 60;
  const middleFrame = (voidFractureLoaded.firstSnapSeconds + voidFractureLoaded.firstThroughCrackSeconds) / 120;
  const voidFractureIsolated = await visit("voidfracture", firstFrame, "12:08");
  const isolatedPixelsConnected = await fracturePixelsConnect();
  const voidFractureProgressive = await visit("voidfracture", middleFrame, "12:08");
  const progressivePixelsConnected = await fracturePixelsConnect();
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
    || voidFractureRest.developingCohesiveBondCount !== 0
    || voidFractureRest.maximumDevelopingCohesiveOpening !== 0
    || voidFractureRest.maximumFaceSeparationProgress !== 0
    || voidFractureRest.fullyErodedFaceCount !== 0
    || voidFractureRest.topReactionN !== 0
    || voidFractureRest.bottomReactionN !== 0
    || voidFractureRest.forceEquilibriumResidual !== 0
    || voidFractureRest.seededWeakBondCount <= 0
    || voidFractureIsolated.failedBondCount !== 1
    || voidFractureIsolated.failedPerimeterBondCount !== 1
    || voidFractureIsolated.renderedCrackBondCount !== 1
    || voidFractureIsolated.isolatedFailedBondCount !== 1
    || !voidFractureIsolated.gripConnected
    || voidFractureIsolated.throughCrack
    || voidFractureIsolated.maximumRenderedCrackOpening <= 0.1
    || voidFractureIsolated.developingCohesiveBondCount <= 0
    || voidFractureIsolated.maximumDevelopingCohesiveOpening <= 0
    || voidFractureIsolated.maximumFaceSeparationProgress <= 0
    || voidFractureIsolated.maximumFaceSeparationProgress >= 1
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
    || voidFractureLoaded.maximumFaceSeparationProgress !== 1
    || voidFractureLoaded.fullyErodedFaceCount !== 0
    || Math.abs(voidFractureLoaded.topReactionN) >= 1
    || Math.abs(voidFractureLoaded.bottomReactionN) >= 1
    || voidFractureLoaded.forceEquilibriumResidual >= 1e-6
    || voidFractureLoaded.failedFaceCount <= 0
    || voidFractureLoaded.largestTearFaceCount < 2
    || voidFractureLoaded.failureEvents.length <= 0
    || voidFractureLoaded.failureEvents.some(event => event.openingStrain < event.failureStrain * 0.92)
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
  const fracture = await visit("fracture", 0.99, "14:48");
  const separatedSpecimens = fracture?.specimens?.filter(specimen => !specimen.gripConnected) || [];
  const connectedSpecimens = fracture?.specimens?.filter(specimen => specimen.gripConnected) || [];
  if (fractureRest?.failedFraction !== 0
    || fractureRest.failureEvents.length !== 0
    || fractureRest.firstSnapSeconds !== null
    || fracture.seededWeakBondCount <= 0
    || !fracture?.failureEvents?.length || fracture.firstSnapSeconds == null
    || fracture.specimens.length !== 4 || separatedSpecimens.length < 2
    || separatedSpecimens.some(specimen => specimen.firstThroughCrackSeconds == null)
    || connectedSpecimens.some(specimen => specimen.firstThroughCrackSeconds !== null)
    || new Set(separatedSpecimens.map(specimen => specimen.firstThroughCrackSeconds)).size < 2
    || !Number.isFinite(fracture.reactionN)
    || (!connectedSpecimens.length && Math.abs(fracture.reactionN) > 1e-6)
    || fracture.forceEquilibriumResidual > 0.02
    || fracture.renderFraction <= 0 || fracture.renderFraction >= 1) {
    throw new Error(`Internal fracture snap telemetry failed: rest=${JSON.stringify(fractureRest)} loaded=${JSON.stringify(fracture)}`);
  }
  console.log("fracture", JSON.stringify({ rest: fractureRest, loaded: fracture }));

  await page.setViewportSize({ width: 640, height: 380 });
  const compactFracture = await visit("fracture", 0.99, "20:08");
  if (compactFracture.specimens.length !== 4
      || compactFracture.specimens.filter(specimen => !specimen.gripConnected).length < 2
      || compactFracture.freeFragments.some(fragment => !Number.isFinite(fragment.releaseSeconds)
        || !Number.isFinite(fragment.vx) || !Number.isFinite(fragment.vy) || !Number.isFinite(fragment.spin))) {
    throw new Error("Compact fracture must separate the loaded glyphs and release valid debris states");
  }
  await page.setViewportSize({ width: 1280, height: 720 });
  const voidFractureLateSeek = await visit("voidfracture", 0.6, "12:08");

  const liveFracturePage = await browser.newPage({
    viewport: { width: 1280, height: 720 },
    deviceScaleFactor: 1,
    timezoneId: "America/New_York"
  });
  try {
    await liveFracturePage.addInitScript(controlPlaybackFrames);
    // 60% of the 56.4 s experiment, before the final reassembly.
    const lateStart = encodeURIComponent("2026-01-01T12:08:33.840");
    await liveFracturePage.goto(`http://127.0.0.1:${port}/?mode=voidfracture&rate=0.000001&ui=0&start=${lateStart}`);
    await liveFracturePage.waitForFunction(() => window.hasPendingPlaybackFrame(), null, { polling: 25 });
    const entry = await liveFracturePage.evaluate(() => {
      window.takePlaybackFrame();
      return window.ChronoSimulations.getTelemetry("voidfracture");
    });
    if (!entry?.catchingUp || entry.solvedThroughSeconds !== 0 || entry.failedBondCount !== 0
        || !entry.gripConnected || entry.topReactionN !== 0) {
      throw new Error(`Late live fracture entry must immediately show the intact initial equilibrium: ${JSON.stringify(entry)}`);
    }
    const recovered = await liveFracturePage.evaluate(() => {
      let previous = 0;
      for (let frame = 0; frame < 72; frame++) {
        window.takePlaybackFrame();
        const next = window.ChronoSimulations.getTelemetry("voidfracture");
        if (next.solvedThroughSeconds <= previous) throw new Error("Live fracture did not advance the equilibrium");
        if (!next.catchingUp) return next;
        previous = next.solvedThroughSeconds;
      }
      throw new Error("Live fracture did not catch up within one frame per mechanical step");
    });
    const reactionDifference = Math.abs(recovered.topReactionN - voidFractureLateSeek.topReactionN);
    if (recovered.solvedThroughSeconds !== voidFractureLateSeek.solvedThroughSeconds
        || recovered.failedBondCount !== voidFractureLateSeek.failedBondCount
        || recovered.gripConnected !== voidFractureLateSeek.gripConnected
        || reactionDifference > 1e-6) {
      throw new Error(`Live fracture must recover the same complete equilibrium: ${JSON.stringify({
        direct: voidFractureLateSeek,
        recovered,
        reactionDifference
      })}`);
    }
    console.log("voidfracture-live-catchup", JSON.stringify({
      direct: voidFractureLateSeek,
      recovered,
      reactionDifference
    }));
  } finally {
    await liveFracturePage.close();
  }

  for (const mode of ["structural", "granular", "granularflow"]) {
    const viewport = { width: 640, height: 380 };
    const livePage = await browser.newPage({ viewport, deviceScaleFactor: 1, timezoneId: "America/New_York" });
    try {
      await livePage.addInitScript(controlPlaybackFrames);
      const phase = 4;
      const liveStart = encodeURIComponent("2026-01-01T08:08:04");
      await livePage.goto(`http://127.0.0.1:${port}/?mode=${mode}&rate=0.000001&ui=0&start=${liveStart}`);
      await livePage.waitForFunction(() => window.hasPendingPlaybackFrame(), null, { polling: 25 });
      const { entry, recovered } = await livePage.evaluate(name => {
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

  const granularFlow = await visit("granularflow", 0.6, "07:32");
  const lateGrains = await visit("granularflow", 0.95, "07:32");
  if (granularFlow.particleCount !== 1500
    || granularFlow.wallGeometry !== "smooth-mask-contour"
    || granularFlow.outlineRenderOrder !== "after-particles"
    || granularFlow.persistentOutlineAlpha < 0.35
    || granularFlow.contourSegmentCount < 500
    || lateGrains.floorY !== 717 || lateGrains.lowestGrainEdge !== lateGrains.floorY
    || lateGrains.depositedCount <= granularFlow.depositedCount || lateGrains.piledAboveFloorCount < 50
    || lateGrains.pileHeight < 12 || !(lateGrains.legendHitCount > 0)) {
    throw new Error(`Granules must collect on the viewport floor and collide with the legend: ${JSON.stringify({ granularFlow, lateGrains })}`);
  }
  console.log("granularflow", JSON.stringify({ granularFlow, lateGrains }));

  const foamDensityFixtures = [
    { clock: "12:34", releasedInitial: 44 },
    { clock: "11:11", releasedInitial: 28 },
    { clock: "08:08", releasedInitial: 55 }
  ];
  for (const { clock, releasedInitial } of foamDensityFixtures) {
    const initialFoam = await visit("foam", 0, clock);
    const earlyFoam = await visit("foam", 0.1, clock);
    if (initialFoam.initial < releasedInitial * 4 || initialFoam.initial > releasedInitial * 10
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
  const ruptureStart = Date.parse("2026-01-01T12:34:00-05:00");
  const foamUrl = new URL(`http://127.0.0.1:${port}/`);
  foamUrl.search = new URLSearchParams({ mode: "foam", start: new Date(ruptureStart).toISOString(), ui: "0" });
  await page.goto(foamUrl.href, { waitUntil: "networkidle" });
  async function foamFrame(seconds, start = ruptureStart) {
    await page.evaluate(time => window.__chronoCaptureFrame(time), start + seconds * 1000);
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
    await page.evaluate(time => window.__chronoCaptureFrame(time), ruptureStart + seconds * 1000);
    return page.evaluate(() => window.ChronoSimulations.getTelemetry("foam"));
  }

  const settledFoam = await foamTelemetry(58);
  const rupture = settledFoam.ruptureEvents.find(event => event.filmLength >= 4);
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

  const foamfieldUrl = new URL(foamUrl);
  const foamStart = Date.parse("2026-01-01T08:08:00-05:00");
  foamfieldUrl.searchParams.set("start", new Date(foamStart).toISOString());
  foamfieldUrl.searchParams.set("mode", "foamfield");
  foamfieldUrl.searchParams.set("rate", "0.000001");
  for (const viewport of [{ width: 640, height: 380 }, { width: 1600, height: 900 }]) {
    await page.setViewportSize(viewport);
    await page.goto(foamfieldUrl.href, { waitUntil: "networkidle" });
    await page.waitForFunction(() => document.body.dataset.playbackReady === "true");
    const fieldTelemetry = () => page.evaluate(() => window.ChronoSimulations.getTelemetry("foamfield"));
    const open = await foamFrame(1.8, foamStart);
    const early = await fieldTelemetry();
    await foamFrame(30, foamStart);
    const middle = await fieldTelemetry();
    await foamFrame(54, foamStart);
    const late = await fieldTelemetry();
    const replayedOpen = open === await foamFrame(1.8, foamStart);
    if (!replayedOpen || early.chambers !== 1
        || early.excludedPocketSites < 150 || early.excludedPocketSites > 250
        || early.area < 4400 || early.area > 5600 || early.initial < 350 || early.initial > 500
        || early.bubbles < 0.88 * early.initial || middle.bubbles >= early.bubbles
        || late.bubbles >= middle.bubbles
        || [early, middle, late].some(state => state.area !== early.area
          || state.excludedPocketSites !== early.excludedPocketSites
          || state.visibleBubbles !== state.bubbles || Math.abs(state.gas - state.initialGas) > 1e-8)) {
      throw new Error(`Exterior foam density, replay, or material balance failed at ${viewport.width} × ${viewport.height}: ${JSON.stringify({ replayedOpen, early, middle, late })}`);
    }

    const paint = await page.evaluate(() => new Promise(resolve => {
      const api = window.ChronoSimulations;
      const original = api.draw;
      api.draw = (mode, env) => {
        const readout = original(mode, env);
        const { ctx, obstacleMask, legendObstacle, w, h } = env;
        const { data, width } = ctx.getImageData(0, 0, w, h);
        const ink = api.COLORS.ink;
        const channels = [1, 3, 5].map(i => Number.parseInt(ink.slice(i, i + 2), 16));
        let solidSamples = 0, solidPaint = 0, exteriorSamples = 0, dryExterior = 0, legendSamples = 0;
        const pixelIsInk = (x, y) => channels.every((c, i) => data[4 * (y * width + x) + i] === c);
        for (let y = 5; y < h - 5; y += 4) {
          for (let x = 5; x < w - 5; x += 4) {
            const nearby = [[0, 0], [-3, 0], [3, 0], [0, -3], [0, 3]].map(([dx, dy]) => obstacleMask.contains(x + dx, y + dy));
            if (nearby.every(Boolean)) {
              solidSamples++;
              if (legendObstacle?.contains(x, y)) legendSamples++;
              if (!pixelIsInk(x, y)) solidPaint++;
            } else if (nearby.every(inside => !inside)) {
              exteriorSamples++;
              if (pixelIsInk(x, y)) dryExterior++;
            }
          }
        }
        api.draw = original;
        resolve({ solidSamples, solidPaint, exteriorSamples, dryExterior, legendSamples, legend: env.legend });
        return readout;
      };
    }));
    if (paint.solidSamples < 50 || paint.legendSamples < 50 || paint.solidPaint || paint.dryExterior / paint.exteriorSamples > 0.001
        || paint.legend.title !== "Bubble count" || paint.legend.note !== `${early.bubbles} of ${early.initial} bubbles`) {
      throw new Error(`Exterior foam painted inside a wall or left a dry patch in the open bath: ${JSON.stringify(paint)}`);
    }
    console.log(`exterior foam ${viewport.width} × ${viewport.height}: ${early.bubbles} → ${middle.bubbles} → ${late.bubbles}, conserved gas, no solid paint`);
  }
  await page.setViewportSize({ width: 1280, height: 720 });

  // A normal rotation withdraws the bath and reserves only the numeral skin
  // for the outline handoff. Lattice sites are neither walls nor morph cells.
  const rotationUrl = new URL(foamfieldUrl);
  rotationUrl.searchParams.delete("mode");
  await page.goto(rotationUrl.href, { waitUntil: "networkidle" });
  await page.waitForFunction(() => document.body.dataset.playbackReady === "true");
  const foamHandoff = await page.evaluate(async start => {
    const modes = ["optics", "foamfield"];
    for (const option of document.querySelectorAll('input[name="enabled-mode"]')) {
      option.checked = modes.includes(option.value);
    }
    const interval = document.getElementById("rotation-minutes");
    interval.value = "1";
    interval.dispatchEvent(new Event("change", { bubbles: true }));
    const core = window.ChronoCore;
    const minute = [start, start + 60_000].find(time => core.pickEnabledMode(time, 1, modes) === "foamfield");
    await window.__chronoCaptureFrame(minute + 55_299);
    const api = window.ChronoTransitions;
    const paint = api.paint;
    let capture;
    api.paint = (ctx, state, elapsed, ...args) => {
      const phase = paint(ctx, state, elapsed, ...args);
      capture = { from: state.fromMode, to: state.toMode, phase, skin: state.source.loops.length,
        cells: Boolean(state.source.cells), lattice: Boolean(state.source.lattice), filled: state.source.plate?.filled };
      return phase;
    };
    try {
      await window.__chronoCaptureFrame(minute + 56_900);
      return { ...capture, outlinesOnly: document.body.classList.contains("transition-outlines-only") };
    } finally {
      api.paint = paint;
    }
  }, foamStart);
  if (foamHandoff.from !== "foamfield" || foamHandoff.to !== "optics" || !foamHandoff.outlinesOnly
      || foamHandoff.skin !== 4 || foamHandoff.cells || foamHandoff.lattice || foamHandoff.filled !== false) {
    throw new Error(`Exterior foam did not hand off the rigid walls as outlines: ${JSON.stringify(foamHandoff)}`);
  }
  console.log("exterior foam: outlines-only handoff with the four rigid numeral walls");

  for (const clock of ["12:48", "08:06"]) {
    const warmMelt = await visit("solidification", 0.025, clock);
    const early = await visit("solidification", 0.2, clock);
    const middle = await visit("solidification", 0.52, clock);
    const frozen = await visit("solidification", 1, clock);
    if (warmMelt.solid !== 0 || early.rimNuclei <= 0 || early.wallSolidFraction <= 0.5 || early.coreSolidFraction !== 0
      || middle.wallSolidFraction < 0.99 || middle.coreSolidFraction > 0.30
      || middle.deepestSolid > middle.coolingFront || middle.solidPercent <= early.solidPercent
      || frozen.solidPercent < 99.9 || frozen.coreSolidFraction < 0.95
      || frozen.boundaryEdges <= middle.boundaryEdges) {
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
  const edgeNuclei = await visit("solidificationfield", 0.075, "08:06");
  const chillGrains = await visit("solidificationfield", 0.17, "08:06");
  const frozenBath = await visit("solidificationfield", 1, "08:06");
  if (warmBath.solid !== 0 || warmBath.legendNuclei !== 0 || !edgeNuclei.legendObstacle
    || edgeNuclei.legendNuclei < 4 || edgeNuclei.rimNuclei <= edgeNuclei.legendNuclei
    || chillGrains.legendNuclei < edgeNuclei.legendNuclei
    || chillGrains.rimNuclei < 30 || chillGrains.deepestSolid > chillGrains.coolingFront
    || chillGrains.counterChambers !== 0 || frozenBath.solidPercent < 99.9
    || frozenBath.boundaryEdges <= chillGrains.boundaryEdges) {
    throw new Error("The external melt must nucleate at the cold walls, fill the open pockets, and preserve grain boundaries");
  }
  console.log("external solidification: digit and legend nucleation, connected pockets, and full bath capture");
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

  await browser.close();
  console.log("Tempus Agit targeted physics checks passed");
} finally {
  server.kill("SIGTERM");
}
