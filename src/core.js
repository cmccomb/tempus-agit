(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.ChronoCore = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const TAU = Math.PI * 2;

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
    experimentDuration: "minute",
    view: "museum"
  });

  const CADENCES = Object.freeze(["second", "minute", "hour", "day"]);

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
    if (cadence === "second") return 1000;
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
    if (cadence === "second") return `${minuteKey}:${pad(date.getSeconds())}`;
    throw new Error(`Unknown cadence: ${cadence}`);
  }

  function localDayStartMs(nowMs) {
    const date = new Date(nowMs);
    return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  }

  function progressFor(nowMs, cadence) {
    const date = new Date(nowMs);
    if (cadence === "second") return date.getMilliseconds() / 1000;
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

  function resolveDuration(duration, selectionCadence) {
    if (duration === "sync") {
      return CADENCES.includes(selectionCadence) ? selectionCadence : "minute";
    }
    return CADENCES.includes(duration) ? duration : "minute";
  }

  function experimentState(nowMs, duration, selectionCadence, progressOverride) {
    const resolved = resolveDuration(duration, selectionCadence);
    const suppliedProgress = Number(progressOverride);
    const progress = progressOverride == null || !Number.isFinite(suppliedProgress)
      ? progressFor(nowMs, resolved)
      : clamp(suppliedProgress);
    const date = new Date(nowMs);
    const durationMs = resolved === "day"
      ? new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1).getTime() - localDayStartMs(nowMs)
      : intervalMs(resolved);
    return {
      cadence: resolved,
      durationMs,
      progress,
      elapsedMs: progress * durationMs,
      rapid: rapidPhase(progress)
    };
  }

  function rapidPhase(progress) {
    const p = clamp(progress);
    if (p < 0.14) return { name: "charge", local: p / 0.14 };
    if (p < 0.68) return { name: "act", local: (p - 0.14) / 0.54 };
    if (p < 0.9) return { name: "settle", local: (p - 0.68) / 0.22 };
    return { name: "reset", local: (p - 0.9) / 0.1 };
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
    if (cadence === "second") return `${seconds.toFixed(2)} s`;
    if (cadence === "minute") return `${Math.floor(seconds).toString().padStart(2, "0")} s`;
    if (cadence === "hour") return `${Math.floor(seconds / 60).toString().padStart(2, "0")} min`;
    const hours = Math.floor(seconds / 3600);
    return `${hours.toString().padStart(2, "0")} h`;
  }

  function granularMeter(progress, count) {
    const total = Math.max(0, Math.floor(count));
    const p = clamp(progress);
    const transferred = clamp(p / 0.92);
    const released = Math.min(total, Math.floor(total * transferred));
    const streamCapacity = Math.ceil(total * 0.055 * (1 - smoothstep(0.92, 0.985, p)));
    const stream = Math.min(released, streamCapacity);
    return {
      total,
      top: total - released,
      stream,
      bottom: Math.max(0, released - stream)
    };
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
    const thicknessM = 0.012;
    const areaM2 = widthM * thicknessM;
    const secondMomentM4 = widthM * Math.pow(thicknessM, 3) / 12;
    const criticalLoadN = Math.PI * Math.PI * elasticModulusPa * secondMomentM4 / (lengthM * lengthM);
    const load = smoothstep(0, 1, p);
    const loadRatio = load * 1.35;
    const loadN = criticalLoadN * loadRatio;
    const axialStrain = loadN / (areaM2 * elasticModulusPa);
    const bucklingAmplitudeM = lengthM * 0.018 * Math.sqrt(Math.max(0, loadRatio - 1));
    return {
      load,
      loadN,
      loadRatio,
      criticalLoadN,
      axialStrain,
      bucklingAmplitudeM,
      compression: clamp(axialStrain * 700),
      lateral: clamp(bucklingAmplitudeM / lengthM * 12)
    };
  }

  function heatKernelTemperature(distanceM, timeS, diffusivityM2S) {
    const time = Math.max(1e-9, Number(timeS));
    const diffusivity = Math.max(1e-12, Number(diffusivityM2S));
    const radius = Math.max(0, Number(distanceM));
    return Math.exp(-(radius * radius) / (4 * diffusivity * time)) / (4 * Math.PI * diffusivity * time);
  }

  function waveDisplacement(distanceM, timeS, amplitudeM, wavelengthM, waveSpeedMS, attenuationM = 0) {
    const radius = Math.max(1e-6, Number(distanceM));
    const wavelength = Math.max(1e-6, Number(wavelengthM));
    const wavenumber = TAU / wavelength;
    const angularFrequency = wavenumber * Number(waveSpeedMS);
    const spreading = 1 / Math.sqrt(Math.max(1, radius / wavelength));
    return Number(amplitudeM)
      * spreading
      * Math.exp(-Math.max(0, Number(attenuationM)) * radius)
      * Math.cos(wavenumber * radius - angularFrequency * Number(timeS));
  }

  function solveKepler(meanAnomalyRad, eccentricity) {
    const eccentricityClamped = clamp(Number(eccentricity), 0, 0.95);
    const mean = ((Number(meanAnomalyRad) % TAU) + TAU) % TAU;
    let eccentricAnomaly = eccentricityClamped < 0.8 ? mean : Math.PI;
    for (let iteration = 0; iteration < 8; iteration += 1) {
      const residual = eccentricAnomaly - eccentricityClamped * Math.sin(eccentricAnomaly) - mean;
      eccentricAnomaly -= residual / (1 - eccentricityClamped * Math.cos(eccentricAnomaly));
    }
    return eccentricAnomaly;
  }

  function keplerState(semiMajorAxis, eccentricity, meanAnomalyRad, gravitationalParameter = 1) {
    const axis = Math.max(1e-9, Number(semiMajorAxis));
    const e = clamp(Number(eccentricity), 0, 0.95);
    const mu = Math.max(1e-12, Number(gravitationalParameter));
    const eccentricAnomaly = solveKepler(meanAnomalyRad, e);
    return {
      x: axis * (Math.cos(eccentricAnomaly) - e),
      y: axis * Math.sqrt(1 - e * e) * Math.sin(eccentricAnomaly),
      eccentricAnomaly,
      specificEnergy: -mu / (2 * axis),
      meanMotion: Math.sqrt(mu / Math.pow(axis, 3))
    };
  }

  function cylinderVelocity(x, y, freeStreamSpeed, radius) {
    const px = Number(x);
    const py = Number(y);
    const speed = Number(freeStreamSpeed);
    const cylinderRadius = Math.max(1e-9, Number(radius));
    const r2 = Math.max(cylinderRadius * cylinderRadius, px * px + py * py);
    const theta = Math.atan2(py, px);
    const ratio = cylinderRadius * cylinderRadius / r2;
    const radial = speed * (1 - ratio) * Math.cos(theta);
    const tangential = -speed * (1 + ratio) * Math.sin(theta);
    return {
      x: radial * Math.cos(theta) - tangential * Math.sin(theta),
      y: radial * Math.sin(theta) + tangential * Math.cos(theta)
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
      experimentDuration: ["sync", ...CADENCES].includes(value.experimentDuration)
        ? value.experimentDuration : DEFAULTS.experimentDuration,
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
    resolveDuration,
    experimentState,
    rapidPhase,
    pickMode,
    formatClock,
    formatElapsed,
    granularMeter,
    fractureDamage,
    fractureState,
    structuralLoad,
    heatKernelTemperature,
    waveDisplacement,
    solveKepler,
    keplerState,
    cylinderVelocity,
    cohesiveDamage,
    beverlooMassFlow,
    electricField,
    sanitizeSettings
  };
});
