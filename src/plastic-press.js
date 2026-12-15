(function (root, factory) {
  const api = factory(
    typeof module === "object" && module.exports ? require("./core.js") : root.ChronoCore,
    typeof module === "object" && module.exports ? require("./soft-structures.js") : root.SoftStructures,
    typeof module === "object" && module.exports ? require("./force-arrows.js") : root.ChronoForces
  );
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.PlasticPress = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (Core, SoftStructures, Forces) {
  "use strict";

  const MATERIAL = Object.freeze({
    elasticModulusMPa: 1100,
    yieldStressMPa: 24,
    hardeningModulusMPa: 90,
    elasticPoisson: 0.38,
    thicknessMm: 12,
    modelLengthScaleMmPerPx: 1,
    peakCompressiveStrain: 0.105
  });
  const LOAD_END = 0.58;
  const RELEASE_END = 0.84;
  const scenes = new WeakMap();

  function monotonicResponse(totalStrain, material = MATERIAL) {
    const strain = Math.max(0, totalStrain);
    const { elasticModulusMPa: elastic, yieldStressMPa: yieldStress,
      hardeningModulusMPa: hardening } = material;
    const trialStress = elastic * strain;
    if (trialStress <= yieldStress) {
      return { totalStrain: strain, elasticStrain: strain, plasticStrain: 0,
        equivalentPlasticStrain: 0, stressMPa: trialStress, yielded: false };
    }
    // One-dimensional return mapping for linear isotropic hardening. The
    // plastic multiplier is the trial overstress divided by E + H.
    const plasticStrain = (trialStress - yieldStress) / (elastic + hardening);
    const stressMPa = elastic * (strain - plasticStrain);
    return { totalStrain: strain, elasticStrain: stressMPa / elastic, plasticStrain,
      equivalentPlasticStrain: plasticStrain, stressMPa, yielded: true };
  }

  function materialResponse(progress, material = MATERIAL) {
    const p = Core.clamp(progress);
    const peak = monotonicResponse(material.peakCompressiveStrain, material);
    if (p <= LOAD_END) {
      const loadFraction = Core.smoothstep(0, LOAD_END, p);
      return { ...monotonicResponse(material.peakCompressiveStrain * loadFraction, material),
        phase: "LOADING", loadFraction, ramRetractionFraction: 0 };
    }
    if (p < RELEASE_END) {
      const released = Core.smoothstep(LOAD_END, RELEASE_END, p);
      const stressMPa = peak.stressMPa * (1 - released);
      const elasticStrain = stressMPa / material.elasticModulusMPa;
      return {
        totalStrain: peak.plasticStrain + elasticStrain,
        elasticStrain,
        plasticStrain: peak.plasticStrain,
        equivalentPlasticStrain: peak.equivalentPlasticStrain,
        stressMPa,
        yielded: true,
        phase: "ELASTIC UNLOADING",
        loadFraction: stressMPa / peak.stressMPa,
        ramRetractionFraction: 0
      };
    }
    return {
      totalStrain: peak.plasticStrain,
      elasticStrain: 0,
      plasticStrain: peak.plasticStrain,
      equivalentPlasticStrain: peak.equivalentPlasticStrain,
      stressMPa: 0,
      yielded: true,
      phase: "PERMANENT SET",
      loadFraction: 0,
      ramRetractionFraction: Core.smoothstep(RELEASE_END, 1, p)
    };
  }

  function faceNodes(nodes, ids, fallbackWidth) {
    const ordered = [...ids].sort((a, b) => nodes[a].y - nodes[b].y);
    if (ordered.length === 1) return [{ id: ordered[0], width: fallbackWidth }];
    return ordered.map((id, index) => {
      const left = ordered[Math.max(0, index - 1)];
      const right = ordered[Math.min(ordered.length - 1, index + 1)];
      return { id, width: Math.max(0, (nodes[right].y - nodes[left].y) * 0.5) };
    }).filter(node => node.width > 1e-8);
  }

  function distributedContact(nodes, fixtures, pressureNPerPx, fallbackWidth = 1) {
    const applied = fixtures.flatMap(fixture => faceNodes(nodes, fixture.left, fallbackWidth));
    const reactions = fixtures.flatMap(fixture => faceNodes(nodes, fixture.right, fallbackWidth));
    const appliedHeight = applied.reduce((sum, node) => sum + node.width, 0);
    const reactionHeight = reactions.reduce((sum, node) => sum + node.width, 0);
    const resultantN = pressureNPerPx * appliedHeight;
    const appliedLoads = applied.map(node => ({ ...node, forceN: pressureNPerPx * node.width }));
    const reactionLoads = reactions.map(node => ({ ...node,
      forceN: reactionHeight > 0 ? -resultantN * node.width / reactionHeight : 0 }));
    const residualN = [...appliedLoads, ...reactionLoads].reduce((sum, load) => sum + load.forceN, 0);
    return { appliedLoads, reactionLoads, appliedHeight, reactionHeight, resultantN, residualN };
  }

  function create(mask, spacing) {
    const mesh = SoftStructures.create(mask, spacing);
    const fixtures = mesh.fixtures.map(({ region }) => {
      const left = region.ids.filter(id => mesh.nodes[id].x <= region.left + spacing * 0.18);
      const right = region.ids.filter(id => mesh.nodes[id].x >= region.right - spacing * 0.18);
      return { region, left, right };
    }).filter(fixture => fixture.left.length && fixture.right.length)
      .sort((a, b) => a.region.left - b.region.left);
    return { ...mesh, fixtures, pressRegions: fixtures.map(fixture => fixture.region) };
  }

  function regionForPoint(state, x, y) {
    const within = state.pressRegions.find(region => x >= region.left - state.spacing
      && x <= region.right + state.spacing && y >= region.top - state.spacing
      && y <= region.bottom + state.spacing);
    if (within) return within;
    return state.pressRegions.reduce((best, region) => {
      const distance = Math.abs(x - (region.left + region.right) * 0.5);
      return !best || distance < best.distance ? { region, distance } : best;
    }, null)?.region;
  }

  function deformation(region, response, x, y, material = MATERIAL) {
    if (!region) return { dx: 0, dy: 0 };
    const width = Math.max(1, region.right - region.left);
    const z = Core.clamp((x - region.left) / width);
    // Partial slip leaves some transverse plastic flow at the platens while
    // the stronger end constraint makes the middle flow farther outward.
    const barreling = 0.3 + 0.7 * Math.sin(Math.PI * z) ** 2;
    const plasticLateral = response.plasticStrain / Math.max(0.5, 1 - response.plasticStrain);
    const lateralStrain = material.elasticPoisson * response.elasticStrain
      + plasticLateral * barreling;
    const center = (region.top + region.bottom) * 0.5;
    return {
      dx: (region.right - x) * response.totalStrain,
      dy: (y - center) * lateralStrain * barreling
    };
  }

  function colorChannels(hex) {
    const value = Number.parseInt(hex.slice(1), 16);
    return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
  }

  function mixColor(from, to, amount, alpha) {
    const a = colorChannels(from), b = colorChannels(to), t = Core.clamp(amount);
    const channels = a.map((value, index) => Math.round(value + (b[index] - value) * t));
    return `rgba(${channels.join(", ")}, ${alpha})`;
  }

  function plasticColor(colors, fraction, alpha = 0.82) {
    if (fraction < 0.5) return mixColor(colors.rampLow, colors.rampNeutral, fraction * 2, alpha);
    return mixColor(colors.rampNeutral, colors.rampHigh, (fraction - 0.5) * 2, alpha);
  }

  function paintMaterial(ctx, state, response, pose, colors, peakPlasticStrain) {
    for (const { ids } of state.elements) {
      const z = ids.reduce((sum, id) => {
        const region = regionForPoint(state, state.nodes[id].x, state.nodes[id].y);
        return sum + (state.nodes[id].x - region.left) / Math.max(1, region.right - region.left);
      }, 0) / ids.length;
      const localPlastic = response.plasticStrain * (0.78 + 0.22 * Math.sin(Math.PI * z) ** 2);
      ctx.beginPath();
      ctx.moveTo(pose.x[ids[0]], pose.y[ids[0]]);
      ctx.lineTo(pose.x[ids[1]], pose.y[ids[1]]);
      ctx.lineTo(pose.x[ids[2]], pose.y[ids[2]]);
      ctx.closePath();
      ctx.fillStyle = plasticColor(colors, localPlastic / peakPlasticStrain, 0.55 + 0.35 * localPlastic / peakPlasticStrain);
      ctx.fill();
    }
    ctx.beginPath();
    for (const { ids } of state.elements) {
      ctx.moveTo(pose.x[ids[0]], pose.y[ids[0]]);
      ctx.lineTo(pose.x[ids[1]], pose.y[ids[1]]);
      ctx.lineTo(pose.x[ids[2]], pose.y[ids[2]]);
      ctx.closePath();
    }
    ctx.strokeStyle = mixColor(colors.ink, colors.outline, 0.72, 0.18);
    ctx.lineWidth = 0.45;
    ctx.stroke();
    ctx.beginPath();
    for (const [from, to] of state.boundary) {
      ctx.moveTo(pose.x[from], pose.y[from]);
      ctx.lineTo(pose.x[to], pose.y[to]);
    }
    ctx.strokeStyle = colors.outline;
    ctx.globalAlpha = 0.82;
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.globalAlpha = 1;
  }

  function paintPress(ctx, state, response, pose, colors) {
    const releasedGap = response.ramRetractionFraction * Math.min(18, state.spacing * 2.5);
    const platens = state.fixtures.map(fixture => {
      const ids = fixture.region.ids;
      const leftContact = Math.min(...fixture.left.map(id => pose.x[id]));
      const rightContact = Math.max(...fixture.right.map(id => pose.x[id]));
      const top = Math.min(...ids.map(id => pose.y[id])) - 5;
      const bottom = Math.max(...ids.map(id => pose.y[id])) + 5;
      return {
        leftContact,
        rightContact,
        ramX: leftContact - 5 - releasedGap,
        anvilX: rightContact + 5,
        top,
        bottom
      };
    });
    const top = Math.min(...platens.map(platen => platen.top)) - 10;
    const bottom = Math.max(...platens.map(platen => platen.bottom)) + 10;
    const ramBack = Math.min(...platens.map(platen => platen.ramX)) - 19;
    const reactionBack = Math.max(...platens.map(platen => platen.anvilX)) + 19;
    const center = (top + bottom) * 0.5;
    ctx.save();
    ctx.fillStyle = mixColor(colors.ink, colors.paper, 0.50, 0.78);
    ctx.strokeStyle = colors.paper;
    ctx.globalAlpha = 0.72;
    ctx.lineWidth = 0.85;
    for (const platen of platens) {
      ctx.fillRect(ramBack + 3.5, platen.top + 1,
        Math.max(0, platen.ramX - ramBack - 7), 3);
      ctx.fillRect(platen.ramX - 3.5, platen.top, 7, platen.bottom - platen.top);
      ctx.strokeRect(platen.ramX - 3.5, platen.top, 7, platen.bottom - platen.top);
      ctx.fillRect(platen.anvilX - 3.5, platen.top, 7, platen.bottom - platen.top);
      ctx.strokeRect(platen.anvilX - 3.5, platen.top, 7, platen.bottom - platen.top);
      ctx.fillRect(platen.anvilX + 3.5, platen.bottom - 4,
        Math.max(0, reactionBack - platen.anvilX - 7), 3);
    }
    ctx.fillRect(ramBack - 3.5, top, 7, bottom - top);
    ctx.strokeRect(ramBack - 3.5, top, 7, bottom - top);
    ctx.fillRect(ramBack - 38, center - 24, 34.5, 48);
    ctx.strokeRect(ramBack - 38, center - 24, 34.5, 48);
    ctx.fillRect(reactionBack - 3.5, top, 7, bottom - top);
    ctx.strokeRect(reactionBack - 3.5, top, 7, bottom - top);
    ctx.restore();
    return {
      ramSide: "left",
      reactionSide: "right",
      ramBack,
      reactionBack,
      top,
      bottom,
      releasedGap,
      platenCount: platens.length,
      platens
    };
  }

  function horizontalLoadArrows(loads, pose, forceAt, style) {
    const ordered = [...loads].sort((a, b) => pose.y[a.id] - pose.y[b.id]);
    if (!ordered.length) return [];
    const span = pose.y[ordered.at(-1).id] - pose.y[ordered[0].id];
    const spacing = Math.max(17, span / 20);
    const arrows = [];
    let previousY = -Infinity;
    for (const load of ordered) {
      const y = pose.y[load.id];
      if (y - previousY < spacing) continue;
      const fx = forceAt(load);
      if (Number.isFinite(fx) && fx !== 0) {
        arrows.push({ ...style, x: pose.x[load.id], y, fx, headAtContact: true });
      }
      previousY = y;
    }
    return arrows;
  }

  function draw(env, colors) {
    const { mask, progress, ctx, fg, geometry, w, h } = env;
    let state = scenes.get(mask);
    if (!state) {
      const spacing = Math.max(4.2, mask.bounds.height / 27);
      state = create(mask, spacing);
      scenes.set(mask, state);
    }
    const response = materialResponse(progress);
    const peak = monotonicResponse(MATERIAL.peakCompressiveStrain);
    const pose = { x: new Float64Array(state.nodes.length), y: new Float64Array(state.nodes.length) };
    let maximumDisplacementPx = 0;
    for (let id = 0; id < state.nodes.length; id++) {
      const node = state.nodes[id];
      const offset = deformation(regionForPoint(state, node.x, node.y), response, node.x, node.y);
      pose.x[id] = node.x + offset.dx;
      pose.y[id] = node.y + offset.dy;
      maximumDisplacementPx = Math.max(maximumDisplacementPx, Math.hypot(offset.dx, offset.dy));
    }

    ctx.save();
    paintMaterial(ctx, state, response, pose, colors, peak.plasticStrain);
    ctx.restore();
    const apparatus = paintPress(fg || ctx, state, response, pose, colors);

    const pressureNPerPx = response.stressMPa * MATERIAL.thicknessMm
      * MATERIAL.modelLengthScaleMmPerPx;
    const contact = distributedContact(state.nodes, state.fixtures, pressureNPerPx, state.spacing);
    const reference = Math.max(1, pressureNPerPx * state.spacing);
    const appliedArrows = horizontalLoadArrows(contact.appliedLoads, pose, load => load.forceN, {
      reference, color: colors.forceApplied, ink: colors.ink
    });
    const reactionArrows = horizontalLoadArrows(contact.reactionLoads, pose, load => load.forceN, {
      reference, color: colors.forceReaction, ink: colors.ink
    });
    const maximumArrowLength = Forces.lengthLimit(w, h);
    for (const arrow of [...appliedArrows, ...reactionArrows]) {
      Forces.draw(fg || ctx, { ...arrow, maxLength: maximumArrowLength });
    }

    if (geometry) Object.assign(geometry, {
      continuum: true,
      contourLoops: mask.contours,
      plateDisplacement: (_, x, y) => deformation(regionForPoint(state, x, y), response, x, y)
    });

    const residualStrain = peak.plasticStrain;
    const values = {
      constitutiveModel: "one-dimensional-bilinear-isotropic-hardening-return-map",
      boundaryControl: "horizontal-flat-platen-displacement-with-vertical-tributary-width-nodal-contact",
      loadPath: "monotonic-compression-elastic-unloading-residual-hold",
      loadingAxis: "horizontal-x",
      fixtureArrangement: "ganged-side-platens-per-authored-contour",
      ramSide: "left",
      reactionSide: "right",
      phase: response.phase,
      loadFraction: response.loadFraction,
      ramRetractionFraction: response.ramRetractionFraction,
      stressMPa: response.stressMPa,
      totalCompressiveStrain: response.totalStrain,
      elasticCompressiveStrain: response.elasticStrain,
      equivalentPlasticStrain: response.equivalentPlasticStrain,
      residualStrain,
      permanentShorteningPercent: 100 * residualStrain,
      permanentHorizontalShorteningPercent: 100 * residualStrain,
      yielded: response.yielded,
      elasticModulusMPa: MATERIAL.elasticModulusMPa,
      yieldStressMPa: MATERIAL.yieldStressMPa,
      hardeningModulusMPa: MATERIAL.hardeningModulusMPa,
      modelLengthScaleMmPerPx: MATERIAL.modelLengthScaleMmPerPx,
      contactPressureNPerPx: pressureNPerPx,
      contactBoundaryNodeCount: contact.appliedLoads.length,
      contactNodeCount: response.stressMPa > 0 ? contact.appliedLoads.length : 0,
      contactArrowCount: appliedArrows.length,
      reactionArrowCount: reactionArrows.length,
      contactResultantN: contact.resultantN,
      reactionResultantN: -contact.reactionLoads.reduce((sum, load) => sum + load.forceN, 0),
      forceBalanceResidualN: contact.residualN,
      nodalContactForcesN: contact.appliedLoads.map(load => load.forceN),
      nodalReactionForcesN: contact.reactionLoads.map(load => load.forceN),
      maximumDisplacementPx,
      apparatus,
      elements: state.elements.length,
      fixtures: state.fixtures.length
    };
    const legend = Forces.legend({
      title: "Equivalent plastic strain",
      stops: [[0, plasticColor(colors, 0, 0.82)], [0.5, plasticColor(colors, 0.5, 0.82)],
        [1, plasticColor(colors, 1, 0.90)]],
      ticks: ["0", `${(50 * residualStrain).toFixed(1)}%`, `≥ ${(100 * residualStrain).toFixed(1)}%`],
      note: "Plastic strain persists after ram release"
    }, colors, "Applied force · left-ram nodal contact · N", "Reaction force · right-anvil nodal contact · N");
    const readout = `BILINEAR ELASTOPLASTIC HORIZONTAL HYDRAULIC PRESS · E ${(MATERIAL.elasticModulusMPa / 1000).toFixed(2)} GPa · σY ${MATERIAL.yieldStressMPa.toFixed(1)} MPa · H ${MATERIAL.hardeningModulusMPa.toFixed(0)} MPa\n`
      + `${response.phase} · X-AXIS σ ${response.stressMPa.toFixed(1)} MPa · εP ${(100 * response.plasticStrain).toFixed(2)} % · HORIZONTAL PERMANENT SET ${(100 * residualStrain).toFixed(2)} %\n`
      + `LEFT-RAM NODAL CONTACT ${values.contactNodeCount}/${values.contactBoundaryNodeCount} · RIGHT REACTION · RESULTANT ${(contact.resultantN / 1000).toFixed(1)} kN · BALANCE ${Math.abs(contact.residualN).toExponential(1)} N`;
    return { values, legend, readout };
  }

  return { MATERIAL, monotonicResponse, materialResponse, faceNodes, distributedContact,
    create, deformation, horizontalLoadArrows, draw };
});
