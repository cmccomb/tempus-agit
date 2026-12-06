(function (root, factory) {
  const catalog = typeof module === "object" && module.exports
    ? require("./modes.js") : root.ChronoModes;
  const api = factory(catalog);
  if (typeof module === "object" && module.exports) module.exports = api;
  root.ChronoCore = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (Catalog) {
  "use strict";

  const { MODES } = Catalog;

  // These paint roles are shared by the simulations, transitions, legends and page controls.
  const PALETTES = Object.freeze({
    mineral: Object.freeze({
      label: "Mineral",
      colors: Object.freeze({
        paper: "#e7ecee",
        cyan: "#9bbfca",
        cyanDim: "#54747d",
        blue: "#6689a2",
        orange: "#d9925b",
        red: "#b96350",
        sand: "#cbb88d",
        sandDark: "#806f50",
        violet: "#a59abc",
        ink: "#080b0e"
      }),
      ui: Object.freeze({ muted: "#8e9aa0", panel: "#0c1013", control: "#11171a", glow: "#1f272b", accent: "cyan" })
    }),
    oxide: Object.freeze({
      label: "Oxide",
      colors: Object.freeze({
        paper: "#eee7de",
        cyan: "#a3b7b1",
        cyanDim: "#526b68",
        blue: "#748e9a",
        orange: "#c98555",
        red: "#a95745",
        sand: "#c8aa79",
        sandDark: "#765c3f",
        violet: "#9e8eaa",
        ink: "#0c0908"
      }),
      ui: Object.freeze({ muted: "#a08f82", panel: "#140e0b", control: "#211711", glow: "#452a1d", accent: "orange" })
    }),
    nocturne: Object.freeze({
      label: "Nocturne",
      colors: Object.freeze({
        paper: "#e5e7f1",
        cyan: "#8fb8ca",
        cyanDim: "#4c687a",
        blue: "#758ec1",
        orange: "#d69b64",
        red: "#b76662",
        sand: "#bcae92",
        sandDark: "#6c6557",
        violet: "#aa98ca",
        ink: "#060812"
      }),
      ui: Object.freeze({ muted: "#8e94b1", panel: "#090c1c", control: "#151b30", glow: "#242d52", accent: "cyan" })
    }),
    blueprint: Object.freeze({
      label: "Blueprint",
      colors: Object.freeze({
        paper: "#e5f3ff",
        cyan: "#80d8ff",
        cyanDim: "#3e7398",
        blue: "#6b9cff",
        orange: "#ffbd69",
        red: "#ef807d",
        sand: "#ecdb9f",
        sandDark: "#7c744e",
        violet: "#a9a5f2",
        ink: "#071529"
      }),
      ui: Object.freeze({ muted: "#91b2d0", panel: "#0b1d34", control: "#142d49", glow: "#164d7d", accent: "cyan" })
    }),
    verdigris: Object.freeze({
      label: "Verdigris",
      colors: Object.freeze({
        paper: "#e7f5e9",
        cyan: "#87d9b3",
        cyanDim: "#437c66",
        blue: "#70b4ac",
        orange: "#efaf78",
        red: "#dc7c69",
        sand: "#d9d58d",
        sandDark: "#717543",
        violet: "#adb6df",
        ink: "#091912"
      }),
      ui: Object.freeze({ muted: "#9ebca8", panel: "#10251b", control: "#19382a", glow: "#255d41", accent: "cyan" })
    }),
    plum: Object.freeze({
      label: "Plum",
      colors: Object.freeze({
        paper: "#f7ebf5",
        cyan: "#c7b6ef",
        cyanDim: "#705c98",
        blue: "#879ed8",
        orange: "#ffad8b",
        red: "#e781a0",
        sand: "#e3cb9a",
        sandDark: "#865c5b",
        violet: "#ce93c8",
        ink: "#1b0d20"
      }),
      ui: Object.freeze({ muted: "#c0a7bc", panel: "#29132d", control: "#3b2340", glow: "#673d66", accent: "cyan" })
    })
  });
  const COLOR_SCHEMES = Object.freeze(Object.keys(PALETTES));

  const DEFAULTS = Object.freeze({
    clockFormat: "hhmm",
    view: "museum",
    colorScheme: "mineral",
    enabledModes: MODES,
    rotationMinutes: 1
  });

  const CADENCES = Object.freeze(["minute", "hour", "day"]);

  function clamp(value, low = 0, high = 1) {
    return Math.max(low, Math.min(high, value));
  }

  // Adjacent samples bracketing this presentation time. The stepped view
  // uses the same source time for direct motion comparisons.
  function presentationSample(progress, steps, interpolate = true) {
    const position = clamp(progress) * steps;
    const lower = Math.floor(position);
    const fraction = interpolate ? position - lower : 0;
    return { lower, upper: fraction > 0 ? lower + 1 : lower, fraction };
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
    if (cadence === "fixed") return MODES.includes(fixedMode) ? fixedMode : "structural";
    const bucket = bucketFor(nowMs, cadence);
    const index = hashString(`tempus-agit:${cadence}:${bucket}`) % MODES.length;
    return MODES[index];
  }

  function sanitizeEnabledModes(input, fallbackMode) {
    const supplied = Array.isArray(input) ? input : [];
    if (Array.isArray(input) && input.length === 0) return [];
    const enabled = MODES.filter((mode) => supplied.includes(mode));
    if (enabled.length) return enabled;
    if (MODES.includes(fallbackMode)) return [fallbackMode];
    return [...MODES];
  }

  function sanitizeRotationMinutes(value, legacyCadence) {
    const supplied = Number(value);
    if (Number.isFinite(supplied) && supplied > 0) {
      return Math.max(1, Math.min(1440, Math.round(supplied)));
    }
    if (legacyCadence === "hour") return 60;
    if (legacyCadence === "day") return 1440;
    return DEFAULTS.rotationMinutes;
  }

  function rotationIntervalMs(minutes) {
    return sanitizeRotationMinutes(minutes) * intervalMs("minute");
  }

  function rotationBucketFor(nowMs, minutes) {
    return Math.floor(Number(nowMs) / rotationIntervalMs(minutes));
  }

  function rotationBoundaryMs(nowMs, minutes) {
    return rotationBucketFor(nowMs, minutes) * rotationIntervalMs(minutes);
  }

  function pickEnabledMode(nowMs, minutes, enabledModes) {
    const enabled = sanitizeEnabledModes(enabledModes);
    const rotationMinutes = sanitizeRotationMinutes(minutes);
    const bucket = rotationBucketFor(nowMs, rotationMinutes);
    if (enabled.length <= 1) return enabled[0] ?? null;
    const cycle = Math.floor(bucket / enabled.length);
    const position = ((bucket % enabled.length) + enabled.length) % enabled.length;
    const anchorIndex = hashString(`tempus-agit:rotation:${rotationMinutes}:${enabled.join(",")}`)
      % enabled.length;
    const anchor = enabled[anchorIndex];
    const rest = enabled.filter(mode => mode !== anchor).sort((a, b) => {
      const delta = hashString(`tempus-agit:rotation:${rotationMinutes}:${cycle}:${a}`)
        - hashString(`tempus-agit:rotation:${rotationMinutes}:${cycle}:${b}`);
      return delta || a.localeCompare(b);
    });
    return [anchor, ...rest][position];
  }

  function pad(value) {
    return String(value).padStart(2, "0");
  }

  function formatClock(date, format) {
    const base = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
    return format === "hhmmss" ? `${base}:${pad(date.getSeconds())}` : base;
  }

  function formatDisplayClock(date, format) {
    return formatClock(date, format).replaceAll(":", " ");
  }

  function formatElapsed(milliseconds, cadence) {
    const seconds = Math.max(0, milliseconds / 1000);
    if (cadence === "minute") return `${Math.floor(seconds).toString().padStart(2, "0")} s`;
    if (cadence === "hour") return `${Math.floor(seconds / 60).toString().padStart(2, "0")} min`;
    const hours = Math.floor(seconds / 3600);
    return `${hours.toString().padStart(2, "0")} h`;
  }

  function cohesiveDamage(strain, onsetStrain, failureStrain) {
    const onset = Number(onsetStrain);
    const failure = Math.max(onset + 1e-12, Number(failureStrain));
    return smoothstep(onset, failure, Number(strain));
  }

  function rcStepResponse(elapsedSeconds, timeConstantSeconds) {
    const elapsed = Math.max(0, Number(elapsedSeconds) || 0);
    const timeConstant = Math.max(1e-6, Number(timeConstantSeconds) || 0);
    return clamp(1 - Math.exp(-elapsed / timeConstant));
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

  function solveElectrostaticField({ columns, rows, solid, potential, dx, dy }) {
    const inverseDxSquared = 1 / (dx * dx);
    const inverseDySquared = 1 / (dy * dy);
    const weightSum = 2 * (inverseDxSquared + inverseDySquared);
    const horizontalWeight = inverseDxSquared / weightSum;
    const verticalWeight = inverseDySquared / weightSum;
    const relaxation = 1.72;
    let solverIterations = 0;

    // The supplied perimeter and conductor potentials are fixed.
    for (let iteration = 0; iteration < 900; iteration += 1) {
      let maximumDelta = 0;
      for (let y = 1; y < rows - 1; y += 1) {
        for (let x = 1; x < columns - 1; x += 1) {
          const cell = y * columns + x;
          if (solid[cell]) continue;
          const target = horizontalWeight * (potential[cell - 1] + potential[cell + 1])
            + verticalWeight * (potential[cell - columns] + potential[cell + columns]);
          const updated = potential[cell] + relaxation * (target - potential[cell]);
          maximumDelta = Math.max(maximumDelta, Math.abs(updated - potential[cell]));
          potential[cell] = updated;
        }
      }
      solverIterations = iteration + 1;
      if (iteration > 180 && maximumDelta < 1e-6) break;
    }

    const fieldX = new Float32Array(potential.length);
    const fieldY = new Float32Array(potential.length);
    let maximumFieldGradient = 0;
    for (let y = 0; y < rows; y += 1) {
      for (let x = 0; x < columns; x += 1) {
        const cell = y * columns + x;
        if (solid[cell]) continue;
        // Use a one-sided difference on the perimeter and centered differences inside.
        const left = x > 0 ? cell - 1 : cell;
        const right = x < columns - 1 ? cell + 1 : cell;
        const above = y > 0 ? cell - columns : cell;
        const below = y < rows - 1 ? cell + columns : cell;
        fieldX[cell] = (potential[left] - potential[right]) / ((right - left) * dx);
        fieldY[cell] = (potential[above] - potential[below]) / ((below - above) / columns * dy);
        maximumFieldGradient = Math.max(maximumFieldGradient, Math.hypot(fieldX[cell], fieldY[cell]));
      }
    }
    return { fieldX, fieldY, maximumFieldGradient, solverIterations };
  }

  function sanitizeSettings(input) {
    const value = input || {};
    const legacyCadence = ["fixed", ...CADENCES].includes(value.selectionCadence)
      ? value.selectionCadence : "minute";
    const enabledModes = Array.isArray(value.enabledModes)
      ? sanitizeEnabledModes(value.enabledModes)
      : legacyCadence === "fixed"
        ? sanitizeEnabledModes([value.fixedMode], "structural")
        : [...MODES];
    return {
      clockFormat: DEFAULTS.clockFormat,
      view: DEFAULTS.view,
      colorScheme: COLOR_SCHEMES.includes(value.colorScheme)
        ? value.colorScheme : DEFAULTS.colorScheme,
      enabledModes,
      rotationMinutes: sanitizeRotationMinutes(value.rotationMinutes, legacyCadence)
    };
  }

  return {
    MODES,
    COLOR_SCHEMES,
    PALETTES,
    DEFAULTS,
    CADENCES,
    clamp,
    presentationSample,
    smoothstep,
    hashString,
    random01,
    intervalMs,
    bucketFor,
    progressFor,
    experimentState,
    pickMode,
    sanitizeEnabledModes,
    sanitizeRotationMinutes,
    rotationIntervalMs,
    rotationBucketFor,
    rotationBoundaryMs,
    pickEnabledMode,
    formatClock,
    formatDisplayClock,
    formatElapsed,
    cohesiveDamage,
    rcStepResponse,
    electricField,
    solveElectrostaticField,
    sanitizeSettings
  };
});
