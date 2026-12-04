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
    if (cadence === "day") {
      return `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`;
    }
    return Math.floor(nowMs / intervalMs(cadence));
  }

  function localDayStartMs(nowMs) {
    const date = new Date(nowMs);
    return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  }

  function progressFor(nowMs, cadence) {
    if (cadence === "day") {
      return clamp((nowMs - localDayStartMs(nowMs)) / intervalMs("day"));
    }
    const duration = intervalMs(cadence);
    return ((nowMs % duration) + duration) % duration / duration;
  }

  function resolveDuration(duration, selectionCadence) {
    if (duration === "sync") {
      return CADENCES.includes(selectionCadence) ? selectionCadence : "minute";
    }
    return CADENCES.includes(duration) ? duration : "minute";
  }

  function experimentState(nowMs, duration, selectionCadence, progressOverride) {
    const resolved = resolveDuration(duration, selectionCadence);
    const progress = progressOverride == null
      ? progressFor(nowMs, resolved)
      : clamp(Number(progressOverride));
    const durationMs = intervalMs(resolved);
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
    const released = Math.min(total, Math.floor(total * p));
    const stream = Math.min(released, Math.ceil(total * 0.055));
    return {
      total,
      top: total - released,
      stream,
      bottom: Math.max(0, released - stream)
    };
  }

  function fractureDamage(progress) {
    const p = clamp(progress);
    const incubation = smoothstep(0.08, 0.34, p) * 0.16;
    const propagation = smoothstep(0.3, 0.88, p) * 0.68;
    const finalFailure = smoothstep(0.84, 1, p) * 0.16;
    return clamp(incubation + propagation + finalFailure);
  }

  function structuralLoad(progress) {
    const p = clamp(progress);
    return {
      load: smoothstep(0, 1, p),
      compression: Math.pow(p, 1.35),
      lateral: Math.pow(p, 1.8)
    };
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
    structuralLoad,
    sanitizeSettings
  };
});
