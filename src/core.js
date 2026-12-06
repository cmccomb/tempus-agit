(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.ChronoCore = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const MODES = Object.freeze([
    "thermal",
    "wave",
    "reaction",
    "orbital",
    "aerodynamics",
    "structural",
    "fracture",
    "granular",
    "electrostatics"
  ]);

  const DEFAULTS = Object.freeze({
    clockFormat: "hhmm",
    selectionCadence: "minute",
    fixedMode: "structural",
    view: "museum"
  });

  const CADENCES = Object.freeze(["minute", "hour", "day"]);

  function clamp(value, low = 0, high = 1) {
    return Math.max(low, Math.min(high, value));
  }

  function smoothstep(edge0, edge1, value) {
    const t = clamp((value - edge0) / (edge1 - edge0));
    return t * t * (3 - 2 * t);
  }

  function hashString(value) {
    let hash = 2166136261;
    const text = String(value);
    for (let index = 0; index < text.length; index += 1) {
      hash ^= text.charCodeAt(index);
      hash = Math.imul(hash, 16777619);
    }
    return hash >>> 0;
  }

  function random01(seed) {
    let state = seed >>> 0;
    state += 0x6d2b79f5;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  }

  function intervalMs(cadence) {
    if (cadence === "minute") return 60_000;
    if (cadence === "hour") return 3_600_000;
    if (cadence === "day") return 86_400_000;
    throw new Error(`Unknown cadence: ${cadence}`);
  }

  function bucketFor(nowMs, cadence) {
    const date = new Date(nowMs);
    const dateKey = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
    if (cadence === "day") return dateKey;
    const offsetKey = String(date.getTimezoneOffset());
    const hourKey = `${dateKey}T${pad(date.getHours())}@${offsetKey}`;
    if (cadence === "hour") return hourKey;
    const minuteKey = `${hourKey}:${pad(date.getMinutes())}`;
    if (cadence === "minute") return minuteKey;
    throw new Error(`Unknown cadence: ${cadence}`);
  }

  function localDayStartMs(nowMs) {
    const date = new Date(nowMs);
    return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  }

  function progressFor(nowMs, cadence) {
    const date = new Date(nowMs);
    if (cadence === "minute") {
      return (date.getSeconds() * 1000 + date.getMilliseconds()) / intervalMs("minute");
    }
    if (cadence === "hour") {
      return (
        date.getMinutes() * intervalMs("minute")
        + date.getSeconds() * 1000
        + date.getMilliseconds()
      ) / intervalMs("hour");
    }
    if (cadence === "day") {
      const start = localDayStartMs(nowMs);
      const next = new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1).getTime();
      return clamp((nowMs - start) / (next - start));
    }
    throw new Error(`Unknown cadence: ${cadence}`);
  }

  function experimentState(nowMs, progressOverride) {
    const suppliedProgress = Number(progressOverride);
    const progress = progressOverride == null || !Number.isFinite(suppliedProgress)
      ? progressFor(nowMs, "minute")
      : clamp(suppliedProgress);
    const durationMs = intervalMs("minute");
    return {
      cadence: "minute",
      durationMs,
      progress,
      elapsedMs: progress * durationMs
    };
  }

  function pickMode(nowMs, cadence, fixedMode) {
    if (cadence === "fixed") return MODES.includes(fixedMode) ? fixedMode : DEFAULTS.fixedMode;
    const bucket = bucketFor(nowMs, cadence);
    const index = hashString(`chronophysics:${cadence}:${bucket}`) % MODES.length;
    return MODES[index];
  }

  function pad(value) {
    return String(value).padStart(2, "0");
  }

  function formatClock(date, format) {
    const base = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
    return format === "hhmmss" ? `${base}:${pad(date.getSeconds())}` : base;
  }

  function formatElapsed(milliseconds, cadence) {
    const seconds = Math.max(0, milliseconds / 1000);
    if (cadence === "minute") return `${Math.floor(seconds).toString().padStart(2, "0")} s`;
    if (cadence === "hour") return `${Math.floor(seconds / 60).toString().padStart(2, "0")} min`;
    const hours = Math.floor(seconds / 3600);
    return `${hours.toString().padStart(2, "0")} h`;
  }

  const GRANULAR_PHASES = Object.freeze({
    releaseEnd: 0.88,
    internalTransit: Math.sqrt(2 * 0.09 / 9.81) / 60,
    lowerResidence: 3.6 / 60,
    outletTransit: Math.sqrt(2 * 0.28 / 9.81) / 60
  });

  function granularGrainPhase(progress, index, count) {
    const total = Math.max(1, Math.floor(count));
    const grain = clamp(Math.floor(index), 0, total - 1);
    const p = clamp(progress);
    const release = ((grain + 0.5) / total) * GRANULAR_PHASES.releaseEnd;
    const internalEnd = release + GRANULAR_PHASES.internalTransit;
    const residenceEnd = internalEnd + GRANULAR_PHASES.lowerResidence;
    const outletEnd = residenceEnd + GRANULAR_PHASES.outletTransit;
    if (p < release) return { name: "top", local: clamp(p / Math.max(release, 1e-9)), release };
    if (p < internalEnd) {
      return { name: "internal", local: clamp((p - release) / GRANULAR_PHASES.internalTransit), release };
    }
    if (p < residenceEnd) {
      return { name: "lower", local: clamp((p - internalEnd) / GRANULAR_PHASES.lowerResidence), release };
    }
    if (p < outletEnd) {
      return { name: "outlet", local: clamp((p - residenceEnd) / GRANULAR_PHASES.outletTransit), release };
    }
    return { name: "collected", local: 1, release };
  }

  function granularMeter(progress, count) {
    const total = Math.max(0, Math.floor(count));
    const state = { total, top: 0, internal: 0, bottom: 0, outlet: 0, collected: 0 };
    for (let index = 0; index < total; index += 1) {
      const phase = granularGrainPhase(progress, index, total).name;
      if (phase === "top") state.top += 1;
      else if (phase === "internal") state.internal += 1;
      else if (phase === "lower") state.bottom += 1;
      else if (phase === "outlet") state.outlet += 1;
      else state.collected += 1;
    }
    state.stream = state.internal + state.outlet;
    state.released = total - state.top;
    return state;
  }

  function fractureDamage(progress) {
    return fractureState(progress).nominalDamage;
  }

  function fractureState(progress) {
    const load = smoothstep(0, 1, clamp(progress));
    const elasticModulusPa = 3e9;
    const strain = 0.006 * load;
    const stressPa = elasticModulusPa * strain;
    const initialCrackM = 0.004;
    const toughnessPaSqrtM = 1.05e6;
    const stressIntensityPaSqrtM = 1.12 * stressPa * Math.sqrt(Math.PI * initialCrackM);
    const drivingRatio = stressIntensityPaSqrtM / toughnessPaSqrtM;
    const crackProgress = smoothstep(0.72, 1.75, drivingRatio);
    const cohesive = cohesiveDamage(strain, 0.0014, 0.0048);
    return {
      load,
      strain,
      stressPa,
      initialCrackM,
      toughnessPaSqrtM,
      stressIntensityPaSqrtM,
      drivingRatio,
      crackProgress,
      nominalDamage: clamp(cohesive * 0.25 + crackProgress * 0.75)
    };
  }

  function structuralLoad(progress) {
    const p = clamp(progress);
    const elasticModulusPa = 69e9;
    const lengthM = 1.4;
    const widthM = 0.18;
    const thicknessM = 0.05;
    const areaM2 = widthM * thicknessM;
    const secondMomentM4 = widthM * Math.pow(thicknessM, 3) / 12;
    const criticalLoadN = Math.PI * Math.PI * elasticModulusPa * secondMomentM4 / (lengthM * lengthM);
    const criticalStrain = criticalLoadN / (areaM2 * elasticModulusPa);
    const loadProgram = smoothstep(0, 1, p);
    const commandedStrain = criticalStrain * 1.55 * loadProgram;
    const initialImperfectionM = lengthM / 1000;
    const geometricCoefficient = Math.PI * Math.PI / (4 * lengthM * lengthM);

    // Rayleigh–Ritz solution for an initially imperfect, pinned beam-column.
    // The total centerline is W sin(pi x/L); axial shortening is split between
    // Hookean strain and the geometric arc-length contribution.
    function potentialEnergy(totalAmplitudeM) {
      const bendingIncrementM = totalAmplitudeM - initialImperfectionM;
      const geometricStrain = geometricCoefficient
        * (totalAmplitudeM * totalAmplitudeM - initialImperfectionM * initialImperfectionM);
      const materialStrain = commandedStrain - geometricStrain;
      const axialEnergyJ = 0.5 * elasticModulusPa * areaM2 * lengthM * materialStrain * materialStrain;
      const bendingEnergyJ = elasticModulusPa * secondMomentM4 * Math.pow(Math.PI, 4)
        * bendingIncrementM * bendingIncrementM / (4 * Math.pow(lengthM, 3));
      return axialEnergyJ + bendingEnergyJ;
    }

    let lower = initialImperfectionM;
    let upper = lengthM * 0.08;
    const ratio = (Math.sqrt(5) - 1) / 2;
    let left = upper - ratio * (upper - lower);
    let right = lower + ratio * (upper - lower);
    for (let iteration = 0; iteration < 72; iteration += 1) {
      if (potentialEnergy(left) < potentialEnergy(right)) {
        upper = right;
        right = left;
        left = upper - ratio * (upper - lower);
      } else {
        lower = left;
        left = right;
        right = lower + ratio * (upper - lower);
      }
    }
    const totalLateralAmplitudeM = p === 0
      ? initialImperfectionM
      : (lower + upper) * 0.5;
    const geometricStrain = geometricCoefficient
      * (totalLateralAmplitudeM * totalLateralAmplitudeM - initialImperfectionM * initialImperfectionM);
    const axialStrain = Math.max(0, commandedStrain - geometricStrain);
    const loadN = elasticModulusPa * areaM2 * axialStrain;
    const loadRatio = loadN / criticalLoadN;
    const bucklingAmplitudeM = Math.max(0, totalLateralAmplitudeM - initialImperfectionM);
    return {
      load: clamp(loadRatio),
      loadProgram,
      loadN,
      loadRatio,
      criticalLoadN,
      criticalStrain,
      commandedStrain,
      axialStrain,
      geometricStrain,
      endShorteningM: commandedStrain * lengthM,
      initialImperfectionM,
      totalLateralAmplitudeM,
      bucklingAmplitudeM,
      postCritical: commandedStrain >= criticalStrain,
      compression: clamp(commandedStrain / (criticalStrain * 1.55)),
      lateral: clamp(bucklingAmplitudeM / (lengthM * 0.02))
    };
  }

  function cohesiveDamage(strain, onsetStrain, failureStrain) {
    const onset = Number(onsetStrain);
    const failure = Math.max(onset + 1e-12, Number(failureStrain));
    return smoothstep(onset, failure, Number(strain));
  }

  function beverlooMassFlow(bulkDensityKgM3, gravityMS2, apertureM, grainDiameterM, coefficient = 0.58, shapeFactor = 1.5) {
    const effectiveDiameter = Math.max(0, Number(apertureM) - Number(shapeFactor) * Number(grainDiameterM));
    return Number(coefficient)
      * Number(bulkDensityKgM3)
      * Math.sqrt(Number(gravityMS2))
      * Math.pow(effectiveDiameter, 2.5);
  }

  function beverlooApertureForFlow(massFlowKgS, bulkDensityKgM3, gravityMS2, grainDiameterM, coefficient = 0.58, shapeFactor = 1.5) {
    const scale = Number(coefficient) * Number(bulkDensityKgM3) * Math.sqrt(Number(gravityMS2));
    const effectiveDiameter = Math.pow(Math.max(0, Number(massFlowKgS)) / Math.max(1e-12, scale), 0.4);
    return Number(shapeFactor) * Number(grainDiameterM) + effectiveDiameter;
  }

  function ballisticFallDistance(timeS, gravityMS2 = 9.81) {
    const time = Math.max(0, Number(timeS));
    return 0.5 * Number(gravityMS2) * time * time;
  }

  function electricField(x, y, charges) {
    let fieldX = 0;
    let fieldY = 0;
    for (const charge of charges) {
      const dx = Number(x) - Number(charge.x);
      const dy = Number(y) - Number(charge.y);
      const radius2 = Math.max(1e-12, dx * dx + dy * dy);
      const scale = Number(charge.q) / Math.pow(radius2, 1.5);
      fieldX += dx * scale;
      fieldY += dy * scale;
    }
    return { x: fieldX, y: fieldY, magnitude: Math.hypot(fieldX, fieldY) };
  }

  function sanitizeSettings(input) {
    const value = input || {};
    return {
      clockFormat: ["hhmm", "hhmmss"].includes(value.clockFormat)
        ? value.clockFormat : DEFAULTS.clockFormat,
      selectionCadence: ["fixed", ...CADENCES].includes(value.selectionCadence)
        ? value.selectionCadence : DEFAULTS.selectionCadence,
      fixedMode: MODES.includes(value.fixedMode) ? value.fixedMode : DEFAULTS.fixedMode,
      view: ["museum", "technical"].includes(value.view) ? value.view : DEFAULTS.view
    };
  }

  return {
    MODES,
    DEFAULTS,
    CADENCES,
    clamp,
    smoothstep,
    hashString,
    random01,
    intervalMs,
    bucketFor,
    progressFor,
    experimentState,
    pickMode,
    formatClock,
    formatElapsed,
    GRANULAR_PHASES,
    granularGrainPhase,
    granularMeter,
    fractureDamage,
    fractureState,
    structuralLoad,
    cohesiveDamage,
    beverlooMassFlow,
    beverlooApertureForFlow,
    ballisticFallDistance,
    electricField,
    sanitizeSettings
  };
});
