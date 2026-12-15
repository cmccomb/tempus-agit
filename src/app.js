(function () {
  "use strict";

  const Core = window.ChronoCore;
  const Transitions = window.ChronoTransitions;
  const Simulations = window.ChronoSimulations;
  const canvas = document.getElementById("simulation");
  const ctx = canvas.getContext("2d", { alpha: false, desynchronized: true });
  const foreground = document.getElementById("foreground");
  const fg = foreground.getContext("2d", { alpha: true, desynchronized: true });
  const transitionCanvas = document.getElementById("transition");
  const transitionCtx = transitionCanvas.getContext("2d", { alpha: true, desynchronized: true });
  const stage = document.getElementById("stage");
  const clockFont = getComputedStyle(document.documentElement).getPropertyValue("--clock-font").trim();
  const clock = document.getElementById("clock");
  const modeName = document.getElementById("mode-name");
  const telemetry = document.getElementById("telemetry");
  const progressBar = document.getElementById("progress-bar");
  const phaseLabel = document.getElementById("phase-label");
  const elapsedLabel = document.getElementById("elapsed-label");
  const technicalReadout = document.getElementById("technical-readout");
  const settingsPanel = document.getElementById("settings");
  const settingsToggle = document.getElementById("settings-toggle");
  const settingsClose = document.getElementById("settings-close");
  const colorSchemeSelect = document.getElementById("color-scheme");
  const paletteRoles = document.getElementById("palette-roles");
  const resetPalette = document.getElementById("reset-palette");
  const colorPickers = new Map();
  const rotationMinutesInput = document.getElementById("rotation-minutes");
  const modeOptions = document.getElementById("mode-options");
  const modeSelectionCount = document.getElementById("mode-selection-count");

  const legend = window.ChronoLegends.mount(document.getElementById("simulation-legend"));
  const fullscreenHint = document.getElementById("fullscreen-hint");
  const nativeFullscreenBridge = window.webkit?.messageHandlers?.fullscreen;
  let nativeFullscreen = window.__tempusNativeFullscreen === true;
  const params = new URLSearchParams(window.location.search);
  const technical = params.get("view") === "technical";
  const interpolate = params.get("interpolate") !== "0";
  const STORAGE_KEY = "tempus-agit:v0.8:settings";
  const PREVIOUS_STORAGE_KEY = "tempus-agit:v0.7:settings";
  const LEGACY_STORAGE_KEY = "chronophysics:v0.6:settings";
  const forcedMode = Core.MODES.includes(params.get("mode")) ? params.get("mode") : null;

  let settings = loadSettings();
  let width = 0;
  let height = 0;
  let dpr = 1;
  let maskCache = null;
  const digitAtlas = NumeralVoxels.atlas(NumeralGeometry.contours);
  let currentMaskKey = "";
  let lastClockText = "";
  let lastMode = "";
  let lastFrame = performance.now();
  let lastRenderedNowMs = -Infinity;
  let uiTimer = null;
  let lastPointerMove = performance.now();
  let renderedFrames = 0;
  let playbackReported = false;
  let manualNowMs = null;
  let selectionBucket = null;
  let selectionContract = "";
  let selectedMode = "";
  let lastScene = null;
  let transitionState = null;
  let steadyEdge = null;
  let plannedSelection = null;
  let nativeFrameOffsetMs = null;
  let wallClockOffsetMs = null;
  let experimentClock = null;
  let startupEnvelope = null;
  let fractureRecovery = null;
  const fractureRecoveryMs = 3600;
  const fractureModes = new Set(["fracture", "voidfracture", "softfracture", "softvoidfracture"]);

  const runtimeStart = performance.now();
  const suppliedStart = Date.parse(params.get("start") || "");
  const suppliedRate = Number(params.get("rate"));
  const timeRate = Number.isFinite(suppliedRate) && suppliedRate > 0 ? suppliedRate : 1;
  const suppliedProgress = Number(params.get("p"));
  const progressOverride = params.has("p") && Number.isFinite(suppliedProgress)
    ? Core.clamp(suppliedProgress)
    : null;
  if (!params.has("start") && progressOverride === null) startupEnvelope = { startFrameTime: null };

  window.__chronoCaptureFrame = (nextNowMs) => new Promise((resolve) => {
    manualNowMs = Number.isFinite(Number(nextNowMs)) ? Number(nextNowMs) : null;
    requestAnimationFrame(() => requestAnimationFrame(resolve));
  });
  window.__tempusOpenSettings = () => {
    setSettingsOpen(true);
    return true;
  };

  applyQueryOverrides();
  applyColorScheme();
  buildColorOptions();
  buildPaletteEditor();
  buildModeOptions();
  syncControls();
  resize();
  installEvents();
  window.ChronoNumeralSnake.prewarm();
  function animate(frameTime) {
    frame(frameTime);
    requestAnimationFrame(animate);
  }
  // Give the first simulation frame the same glyphs as the on-screen clock.
  document.fonts.load(`400 1em ${clockFont}`, "0123456789").then(faces => {
    if (!faces.some(face => face.family.replace(/["']/g, "") === "Tempus Round")) {
      console.warn("Tempus Round could not load. The canonical numeral geometry remains active.");
    }
  }).catch(error => {
    console.warn("Tempus Round could not load. Using the fallback clock font.", error);
  }).then(() => {
    if (window.__tempusNativeDisplayLink || window.__tempusNativeScreenSaver) {
      const advanceNativeFrame = (displayTimeMs) => {
        const displayTick = Number(displayTimeMs);
        let frameTime = performance.now();
        if (Number.isFinite(displayTick)) {
          if (nativeFrameOffsetMs === null) nativeFrameOffsetMs = frameTime - displayTick;
          frameTime = displayTick + nativeFrameOffsetMs;
        }
        frame(frameTime);
        return renderedFrames;
      };
      window.__tempusAdvanceNativeFrame = advanceNativeFrame;
      if (window.__tempusNativeScreenSaver) window.__tempusAdvanceScreenSaver = advanceNativeFrame;
      return;
    }
    requestAnimationFrame(animate);
    window.setInterval(() => {
      const now = performance.now();
      if (now - lastFrame > 250) frame(now);
    }, 100);
  });

  function loadSettings() {
    try {
      const stored = localStorage.getItem(STORAGE_KEY)
        || localStorage.getItem(PREVIOUS_STORAGE_KEY)
        || localStorage.getItem(LEGACY_STORAGE_KEY)
        || "{}";
      return Core.sanitizeSettings({ ...JSON.parse(stored), enabledModes: Core.MODES });
    } catch (_) {
      return Core.sanitizeSettings(Core.DEFAULTS);
    }
  }

  function saveSettings() {
    const { colorScheme, rotationMinutes, paletteOverrides } = settings;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ colorScheme, rotationMinutes, paletteOverrides }));
    } catch (_) {
      // Storage policy or quota can prevent persistence. Keep session controls usable.
    }
  }

  function applyQueryOverrides() {
    const query = {};
    if (params.get("cadence") === "minute") query.rotationMinutes = 1;
    if (params.get("cadence") === "hour") query.rotationMinutes = 60;
    if (params.get("cadence") === "day") query.rotationMinutes = 1440;
    settings = Core.sanitizeSettings({ ...settings, ...query });
    if (params.get("ui") === "0") document.body.classList.add("ui-hidden");
  }

  function buildColorOptions() {
    for (const [name, { label }] of Object.entries(Core.PALETTES)) {
      colorSchemeSelect.add(new Option(label, name));
    }
  }

  function buildPaletteEditor() {
    for (const [group, roles] of Core.COLOR_ROLES) {
      const fields = document.createElement("fieldset");
      const legend = document.createElement("legend");
      legend.textContent = group;
      fields.append(legend);
      for (const [role, name] of roles) {
        const row = document.createElement("div");
        row.className = "palette-role";
        const label = document.createElement("label");
        label.htmlFor = `palette-${role}`;
        label.textContent = name;
        const picker = document.createElement("input");
        picker.type = "color";
        picker.id = label.htmlFor;
        const hex = document.createElement("input");
        hex.type = "text";
        hex.spellcheck = false;
        hex.maxLength = 7;
        hex.pattern = "#[0-9a-fA-F]{6}";
        hex.setAttribute("aria-label", `${name} hex`);
        picker.addEventListener("input", () => setColorOverride(role, picker.value));
        hex.addEventListener("change", () => {
          const value = Core.normalizeColor(hex.value.trim());
          if (value) setColorOverride(role, value);
          else hex.value = picker.value;
        });
        row.append(label, picker, hex);
        fields.append(row);
        colorPickers.set(role, { picker, hex });
      }
      paletteRoles.append(fields);
    }
  }

  function syncPaletteEditor() {
    for (const [role, { picker, hex }] of colorPickers) {
      picker.value = hex.value = Simulations.COLORS[role];
    }
    resetPalette.setAttribute("aria-disabled", String(!settings.paletteOverrides[settings.colorScheme]));
  }

  function setColorOverride(role, value) {
    const name = settings.colorScheme;
    settings.paletteOverrides = Core.sanitizePaletteOverrides({
      ...settings.paletteOverrides,
      [name]: { ...settings.paletteOverrides[name], [role]: value }
    });
    updatePalette();
  }

  function updatePalette() {
    applyColorScheme();
    syncPaletteEditor();
    saveSettings();
  }

  function buildModeOptions() {
    modeOptions.innerHTML = "";
    const groups = [
      ["internal-domain", "Inside the numerals"],
      ["external-field", "Around the numerals"],
      ["proxy-object", "Structures & mechanisms"]
    ];
    const containers = new Map();
    for (const [geometry, title] of groups) {
      const section = document.createElement("section");
      section.className = "mode-option-group";
      section.dataset.geometry = geometry;
      const heading = document.createElement("h2");
      heading.className = "mode-group-title";
      heading.textContent = title;
      const options = document.createElement("div");
      options.className = "mode-group-options";
      section.append(heading, options);
      modeOptions.append(section);
      containers.set(geometry, options);
    }
    for (const mode of Core.MODES) {
      const label = document.createElement("label");
      label.className = "mode-option";
      const input = document.createElement("input");
      input.type = "checkbox";
      input.name = "enabled-mode";
      input.value = mode;
      const text = document.createElement("span");
      text.textContent = Simulations.META[mode].name.replace("–", "-");
      label.append(input, text);
      const geometry = Simulations.META[mode].geometry;
      (containers.get(geometry) || modeOptions).append(label);
    }
  }

  function syncControls() {
    colorSchemeSelect.value = settings.colorScheme;
    syncPaletteEditor();
    rotationMinutesInput.value = String(settings.rotationMinutes);
    const inputs = [...modeOptions.querySelectorAll('input[name="enabled-mode"]')];
    for (const input of inputs) input.checked = settings.enabledModes.includes(input.value);
    modeSelectionCount.value = `${settings.enabledModes.length} of ${Core.MODES.length} selected`;
  }

  function applyColorScheme() {
    const previousOutline = Simulations.COLORS.outline;
    const applied = Simulations.setColorScheme(settings.colorScheme, settings.paletteOverrides[settings.colorScheme]);
    const root = document.documentElement;
    root.dataset.colorScheme = applied;
    const colors = Simulations.COLORS;
    const { ui } = Core.PALETTES[applied];
    const rgb = hex => hex.match(/[a-f0-9]{2}/gi).map(part => parseInt(part, 16)).join(", ");
    for (const [role, value] of Object.entries({
      ink: colors.ink, outline: colors.outline,
      "ramp-low": colors.rampLow, "ramp-neutral": colors.rampNeutral, "ramp-high": colors.rampHigh,
      paper: colors.paper, "paper-rgb": rgb(colors.paper), "ink-rgb": rgb(colors.ink),
      muted: ui.muted, panel: `rgba(${rgb(ui.panel)}, 0.94)`, "panel-rgb": rgb(ui.panel),
      control: ui.control, accent: colors[ui.accent], "stage-glow": `rgba(${rgb(ui.glow)}, 0.25)`
    })) root.style.setProperty(`--${role}`, value);
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content", colors.ink);
    if (colors.outline !== previousOutline) Transitions.recolorOutline(transitionState, steadyEdge, colors.outline);
  }

  function installEvents() {
    window.addEventListener("resize", resize);
    settingsToggle.addEventListener("click", () => setSettingsOpen(settingsPanel.hidden));
    settingsClose.addEventListener("click", () => setSettingsOpen(false));
    colorSchemeSelect.addEventListener("change", () => {
      settings.colorScheme = colorSchemeSelect.value;
      updatePalette();
    });
    resetPalette.addEventListener("click", () => {
      delete settings.paletteOverrides[settings.colorScheme];
      updatePalette();
    });
    rotationMinutesInput.addEventListener("change", updateFromControls);
    modeOptions.addEventListener("change", updateFromControls);
    document.getElementById("select-all-modes").addEventListener("click", () => setAllModes(true));
    document.getElementById("select-no-modes").addEventListener("click", () => setAllModes(false));
    window.addEventListener("pointermove", () => {
      lastPointerMove = performance.now();
      document.body.classList.remove("ui-hidden");
      scheduleUiHide();
    }, { passive: true });
    window.addEventListener("keydown", onKeyDown);
    document.addEventListener("fullscreenchange", syncFullscreenHint);
    syncFullscreenHint();
    scheduleUiHide();
  }

  window.__tempusSetNativeFullscreen = active => {
    nativeFullscreen = active === true;
    syncFullscreenHint();
  };

  function syncFullscreenHint() {
    fullscreenHint.hidden = !(nativeFullscreen || document.fullscreenElement) || !settingsPanel.hidden;
  }

  function onKeyDown(event) {
    if (event.metaKey && event.key === ",") {
      event.preventDefault();
      setSettingsOpen(true);
      return;
    }
    const isEditing = event.target instanceof Element && event.target.closest("input, select, textarea");
    if (!isEditing && event.key.toLowerCase() === "s") {
      setSettingsOpen(settingsPanel.hidden);
      return;
    }
    if (event.key === "Escape") {
      if (!settingsPanel.hidden) {
        event.preventDefault();
        setSettingsOpen(false);
      } else if (nativeFullscreen && nativeFullscreenBridge) {
        event.preventDefault();
        nativeFullscreenBridge.postMessage(false);
      } else if (document.fullscreenElement) {
        event.preventDefault();
        document.exitFullscreen?.();
      }
      return;
    }
    if (!isEditing && event.key.toLowerCase() === "f") {
      if (nativeFullscreenBridge) nativeFullscreenBridge.postMessage(!nativeFullscreen);
      else if (!document.fullscreenElement) stage.requestFullscreen?.();
      else document.exitFullscreen?.();
    }
  }

  function setSettingsOpen(open) {
    settingsPanel.hidden = !open;
    settingsToggle.setAttribute("aria-expanded", String(open));
    document.body.dataset.settingsOpen = String(open);
    syncFullscreenHint();
    if (open) {
      document.body.classList.remove("ui-hidden");
      window.clearTimeout(uiTimer);
    } else {
      scheduleUiHide();
    }
  }

  function scheduleUiHide() {
    window.clearTimeout(uiTimer);
    if (params.get("ui") === "1" || !settingsPanel.hidden) return;
    uiTimer = window.setTimeout(() => {
      if (performance.now() - lastPointerMove >= 2700) document.body.classList.add("ui-hidden");
    }, 2800);
  }

  function setAllModes(enabled) {
    for (const input of modeOptions.querySelectorAll('input[name="enabled-mode"]')) input.checked = enabled;
    updateFromControls();
  }

  function updateFromControls() {
    const enabledModes = [...modeOptions.querySelectorAll('input[name="enabled-mode"]:checked')]
      .map(input => input.value);
    settings = Core.sanitizeSettings({
      ...settings,
      enabledModes,
      rotationMinutes: rotationMinutesInput.value
    });
    saveSettings();
    syncControls();
    lastMode = "";
    currentMaskKey = "";
    selectionBucket = null;
    selectionContract = "";
    invalidateScene();
  }

  function resize() {
    const rect = stage.getBoundingClientRect();
    width = Math.max(1, Math.round(rect.width));
    height = Math.max(1, Math.round(rect.height));
    dpr = Math.min(window.devicePixelRatio || 1, 1.6);
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    foreground.width = Math.round(width * dpr);
    foreground.height = Math.round(height * dpr);
    transitionCanvas.width = Math.round(width * dpr);
    transitionCanvas.height = Math.round(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    fg.setTransform(dpr, 0, 0, dpr, 0, 0);
    currentMaskKey = "";
    invalidateScene();
  }

  function invalidateScene() {
    endTransition();
    fractureRecovery = null;
    experimentClock = null;
    plannedSelection = null;
    lastScene = null;
    steadyEdge = null;
  }

  function virtualNow(frameTime) {
    if (Number.isFinite(manualNowMs)) return manualNowMs;
    if (Number.isFinite(suppliedStart)) return suppliedStart + (frameTime - runtimeStart) * timeRate;
    // Use the display timestamp for motion. Arrival times can vary as the
    // frame callback crosses into WebKit. Re-sync after a wall-clock change.
    const offset = Date.now() - performance.now();
    if (wallClockOffsetMs === null || Math.abs(offset - wallClockOffsetMs) > 250) {
      wallClockOffsetMs = offset;
    }
    return wallClockOffsetMs + frameTime;
  }

  function bucketAt(time) {
    return forcedMode
      ? `forced:${forcedMode}`
      : Core.rotationBucketFor(time, settings.rotationMinutes);
  }

  function chooseMode(time) {
    return forcedMode
      || Core.pickEnabledMode(time, settings.rotationMinutes, settings.enabledModes);
  }

  function frame(frameTime) {
    const nowMs = virtualNow(frameTime);
    if (nowMs < lastRenderedNowMs) invalidateScene();
    const date = new Date(nowMs);
    const physicalClock = Core.formatClock(date, "hhmm");
    const physicalText = Core.formatDisplayClock(date, "hhmm");
    if (physicalText !== lastClockText) {
      clock.textContent = physicalText;
      clock.setAttribute("aria-label", `Current time ${physicalText}`);
      lastClockText = physicalText;
    }
    const clockOnly = settings.enabledModes.length === 0;
    document.body.classList.toggle("is-clock-only", clockOnly);
    telemetry.hidden = clockOnly;
    if (clockOnly) {
      startupEnvelope = null;
      stage.style.opacity = "";
      selectedMode = "";
      legend(null, null);
      technicalReadout.hidden = true;
      publishFrame(frameTime, nowMs, physicalClock, null);
      return;
    }
    const nextContract = forcedMode
      ? `forced:${forcedMode}`
      : `${settings.rotationMinutes}:${settings.enabledModes.join(",")}`;
    const bucket = bucketAt(nowMs);
    const changedBucket = selectionBucket !== null
      && (bucket !== selectionBucket || nextContract !== selectionContract);
    if (bucket !== selectionBucket || nextContract !== selectionContract) {
      selectedMode = plannedSelection?.bucket === bucket
        && plannedSelection.contract === nextContract
        ? plannedSelection.mode : chooseMode(nowMs);
      selectionBucket = bucket;
      selectionContract = nextContract;
      plannedSelection = null;
    }

    const minute = Math.floor(nowMs / 60_000) * 60_000;
    const upcoming = minute + 60_000;
    let startupActive = false;
    if (startupEnvelope) {
      if (startupEnvelope.startFrameTime === null) startupEnvelope.startFrameTime = frameTime;
      const startupElapsed = Math.max(0, frameTime - startupEnvelope.startFrameTime);
      if (startupElapsed < Transitions.startupDurationMs) {
        startupActive = true;
        const opacity = Core.smoothstep(Transitions.freezeMs, Transitions.startupDurationMs, startupElapsed);
        stage.style.opacity = String(opacity);
        document.body.dataset.startupPhase = startupElapsed < Transitions.freezeMs ? "hold" : "reveal";
      } else {
        experimentClock = { minute, startMs: nowMs };
        startupEnvelope = null;
        stage.style.opacity = "";
        delete document.body.dataset.startupPhase;
      }
    }
    if (transitionState && (nowMs < transitionState.startMs
      || nowMs >= transitionState.startMs + transitionState.durationMs)) endTransition();
    if (lastScene && !transitionState && !forcedMode
      && lastScene.selectionContract === selectionContract) {
      if (changedBucket && lastScene.mode !== selectedMode
        && lastScene.nowMs >= minute - 60_000 && nowMs - minute < Transitions.revealMs) {
        beginTransition(minute, minute, lastScene, selectedMode);
      } else if (upcoming - nowMs <= Transitions.revealMs
        && lastScene.mode === selectedMode && !fractureModes.has(selectedMode)) {
        const nextBucket = bucketAt(upcoming);
        if (!plannedSelection && nextBucket !== bucket) {
          plannedSelection = {
            bucket: nextBucket,
            contract: selectionContract,
            mode: chooseMode(upcoming)
          };
          if (plannedSelection.mode !== selectedMode) {
            beginTransition(upcoming - Transitions.revealMs, upcoming, lastScene, plannedSelection.mode);
          }
        }
      }
    }
    if (lastScene && !transitionState && lastScene.mode === selectedMode
      && lastScene.selectionContract === selectionContract
      && lastScene.nowMs >= minute - 60_000 && lastScene.nowMs < minute
      && nowMs - minute < Transitions.digitMorphMs) {
      beginTransition(minute, minute, lastScene, selectedMode, physicalText);
    }

    const elapsed = transitionState ? nowMs - transitionState.startMs : 0;
    const mode = transitionState?.toMode || selectedMode;
    if (steadyEdge?.mode !== mode) steadyEdge = null;
    // A transition owns the experiment clock until every visual fade is
    // complete. The incoming solver renders its motionless initial condition
    // beneath the reveal and begins advancing afterward.
    const sceneTime = startupActive ? minute : transitionState?.boundaryMs ?? nowMs;
    const sceneMinute = Math.floor(sceneTime / 60_000) * 60_000;
    const fracture = fractureModes.has(mode);
    const windowStart = experimentClock?.minute === sceneMinute ? experimentClock.startMs : sceneMinute;
    const windowEnd = sceneMinute + 60_000 - (fracture ? fractureRecoveryMs
      : chooseMode(sceneMinute + 60_000) !== mode ? Transitions.revealMs : 0);
    const experiment = Core.experimentState(sceneTime, progressOverride, { start: windowStart, end: windowEnd });
    const recoveryProgress = fracture && !transitionState && progressOverride === null
      ? Core.clamp((sceneTime - windowEnd) / (fractureRecoveryMs - 250)) : 0;
    const sceneText = sceneTime === nowMs
      ? physicalText : Core.formatDisplayClock(new Date(sceneTime), "hhmm");

    // The incoming initial condition was rendered once when the target digit
    // was captured. Reuse that frame throughout withdrawal, motion, and
    // reveal: it keeps the cross-fade light and guarantees that no solver can
    // advance behind the transition.
    const cachedDigitTransition = Boolean(transitionState?.digits && transitionState.target
      && transitionState.initialSceneReady && elapsed < transitionState.durationMs);
    if (cachedDigitTransition) {
      renderTransition(lastScene, elapsed);
      const entrance = Core.smoothstep(transitionState.revealMs, transitionState.durationMs, elapsed);
      transitionCanvas.style.opacity = transitionOpacity(entrance);
      const withdrawing = 1 - Core.smoothstep(
        Transitions.freezeMs, Transitions.withdrawalEnd(transitionState), elapsed);
      const apparatusOpacity = withdrawing + entrance;
      stage.style.setProperty("--apparatus-opacity", String(apparatusOpacity));
      const quiet = apparatusOpacity === 0;
      document.body.classList.toggle("transition-outlines-only", quiet);
      if (elapsed >= transitionState.revealMs) {
        legend(mode, lastScene.legend);
        updateTelemetry(mode, experiment, lastScene.readout);
      } else if (quiet) legend(null, null);
      document.body.dataset.renderProfile = "digit-transition";
      publishFrame(frameTime, nowMs, physicalClock, experiment.cadence);
      return;
    }
    delete document.body.dataset.renderProfile;

    // Solvers receive a new seed each real minute regardless of rotation dwell.
    const experimentBucket = Core.bucketFor(sceneTime, "minute");
    const seed = Core.hashString(`${mode}:${experimentBucket}:${sceneText}`);
    if (recoveryProgress > 0 && fractureRecovery?.seed === seed) {
      renderFractureRecovery(recoveryProgress, experiment);
      publishFrame(frameTime, nowMs, physicalClock, experiment.cadence);
      return;
    }
    if (fractureRecovery) {
      fractureRecovery = null;
      endTransition();
    }

    const mask = digitMask(sceneText);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = Simulations.COLORS.ink;
    ctx.fillRect(0, 0, width, height);
    fg.setTransform(dpr, 0, 0, dpr, 0, 0);
    fg.clearRect(0, 0, width, height);

    const entrance = transitionState
      ? Core.smoothstep(transitionState.revealMs, transitionState.durationMs, elapsed) : 1;
    const scene = {
      ctx,
      fg,
      w: width,
      h: height,
      dpr,
      nowMs: progressOverride === null ? sceneMinute + experiment.elapsedMs : sceneTime,
      deltaMs: Math.min(50, frameTime - lastFrame),
      progress: experiment.progress,
      durationMs: experiment.durationMs,
      mask,
      displayText: sceneText,
      seed,
      mode,
      cadence: "minute",
      selectionContract,
      interpolate,
      seek: manualNowMs !== null || progressOverride !== null,
      edgeContinuity: steadyEdge,
      sharedRim: true,
      geometry: {}
    };
    const readout = Simulations.draw(mode, scene);
    scene.readout = readout;
    Transitions.paintSteadyEdge(scene, steadyEdge, Simulations.COLORS);
    if (transitionState) {
      renderTransition(scene, elapsed);
      transitionCanvas.style.opacity = transitionOpacity(entrance);
    }
    const visibleMode = transitionState && elapsed < transitionState.revealMs
      ? transitionState.fromMode : mode;
    if (visibleMode !== lastMode) {
      modeName.textContent = Simulations.META[visibleMode].name;
      lastMode = visibleMode;
    }

    const withdrawing = transitionState
      ? 1 - Core.smoothstep(Transitions.freezeMs, Transitions.withdrawalEnd(transitionState), elapsed) : 0;
    const apparatusOpacity = transitionState ? withdrawing + entrance : 1;
    const quiet = Boolean(transitionState && apparatusOpacity === 0);
    stage.style.setProperty("--apparatus-opacity", String(apparatusOpacity));
    document.body.classList.toggle("transition-outlines-only", quiet);
    if (!transitionState || elapsed >= transitionState.revealMs) {
      legend(mode, scene.legend);
      updateTelemetry(mode, experiment, readout);
    } else if (quiet) {
      legend(null, null);
    }
    lastScene = scene;
    if (recoveryProgress > 0) {
      fractureRecovery = { seed, ...Transitions.captureFracture(scene) };
      renderFractureRecovery(recoveryProgress, experiment);
    }
    if (transitionState?.digits) transitionState.initialSceneReady = true;
    publishFrame(frameTime, nowMs, physicalClock, experiment.cadence);
  }

  function publishFrame(frameTime, nowMs, physicalClock, cadence) {
    document.body.dataset.frameNow = String(Math.round(nowMs));
    document.body.dataset.physicalClock = physicalClock;
    document.body.dataset.selectedMode = selectedMode;
    document.body.dataset.selectionBucket = selectionBucket === null ? "" : String(selectionBucket);
    document.body.dataset.rotationMinutes = String(settings.rotationMinutes);
    document.body.dataset.enabledModes = settings.enabledModes.join(",");
    document.body.dataset.colorScheme = settings.colorScheme;
    renderedFrames += 1;
    if (!playbackReported && renderedFrames >= 6) {
      document.body.dataset.playbackReady = "true";
      const handler = window.webkit?.messageHandlers?.playback;
      if (handler) {
        handler.postMessage({
          version: "0.9.0",
          clock: physicalClock,
          mode: selectedMode,
          width,
          height,
          experimentCadence: cadence
        });
      }
      playbackReported = true;
    }
    lastRenderedNowMs = nowMs;
    lastFrame = frameTime;
  }

  function renderFractureRecovery(progress, experiment) {
    transitionCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const opacity = Transitions.paintFracture(transitionCtx, fractureRecovery, progress, width, height, Simulations.COLORS);
    transitionCanvas.style.opacity = String(opacity);
    if (opacity === 1) legend(null, null);
    updateTelemetry(lastScene.mode, experiment, lastScene.readout, true);
  }

  function beginTransition(startMs, boundaryMs, outgoing, toMode, nextText) {
    const fracture = fractureModes.has(outgoing.mode);
    const source = fractureRecovery?.shape || Transitions.capture(outgoing, { rest: fracture });
    fractureRecovery = null;
    const snapshot = document.createElement("canvas");
    snapshot.width = canvas.width;
    snapshot.height = canvas.height;
    const layer = snapshot.getContext("2d", { alpha: false });
    if (fracture) {
      // A skipped display tick still starts the handoff from the same
      // canonical outline that ends the reassembly.
      layer.setTransform(dpr, 0, 0, dpr, 0, 0);
      Transitions.paintOutline(layer, source, width, height, Simulations.COLORS);
    } else {
      layer.drawImage(canvas, 0, 0);
      layer.drawImage(foreground, 0, 0);
    }
    const digits = Boolean(nextText);
    transitionState = {
      snapshot, startMs, boundaryMs, fromMode: outgoing.mode, toMode, source, digits,
      edgeContinuity: digits ? steadyEdge : null,
      revealMs: digits ? Transitions.digitMorphMs : Transitions.revealMs,
      durationMs: digits ? Transitions.digitDurationMs : Transitions.durationMs,
      sourceColors: Transitions.sampleBoundaryColors(source, [snapshot], width, height, Simulations.COLORS, true)
    };
    experimentClock = {
      minute: boundaryMs,
      startMs: startMs + transitionState.durationMs
    };
    if (!digits) {
      document.body.classList.add("is-transitioning");
      document.body.dataset.transitionFrom = outgoing.mode;
      document.body.dataset.transitionTo = toMode;
    }
  }

  function renderTransition(scene, elapsed) {
    if (!transitionState.target) {
      transitionState.target = Transitions.capture(scene);
      const state = transitionState;
      state.targetColors = Transitions.sampleBoundaryColors(state.target, [canvas, foreground], width, height, Simulations.COLORS, true);
      Transitions.plan(state, () => captureNewDigits(scene, state));
      steadyEdge = Transitions.prepareSteadyEdge(state, width, height, dpr, Simulations.COLORS) || steadyEdge;
    }
    transitionCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    transitionCtx.clearRect(0, 0, width, height);
    const phase = Transitions.paint(transitionCtx, transitionState, elapsed, width, height, Simulations.COLORS);
    if (transitionState.digits) document.body.dataset.digitTransition = transitionState.representation;
    else {
      document.body.dataset.transitionRepresentation = transitionState.representation;
      document.body.dataset.transitionPhase = phase;
      document.body.dataset.transitionProgress = (elapsed / transitionState.durationMs * 100).toFixed(1);
      if (transitionState.cross) {
        document.body.dataset.transitionStage = transitionState.stage;
        document.body.dataset.transitionIdentity = transitionState.cross.numerals.representation;
      }
    }
  }

  function transitionOpacity(entrance) {
    // Hand the digits directly from the outline to the structural lattice.
    return transitionState.toMode === "structural" && entrance > 0 ? "0" : String(1 - entrance);
  }

  function captureNewDigits(scene, state) {
    function detachedContext() {
      const layer = document.createElement("canvas");
      layer.width = scene.w;
      layer.height = scene.h;
      return layer.getContext("2d");
    }
    const mode = state.fromMode;
    const minute = Core.bucketFor(state.boundaryMs, "minute");
    const bridge = {
      ...scene, ctx: detachedContext(), fg: detachedContext(), dpr: 1, mode, geometry: {}, rimShape: null,
      nowMs: state.boundaryMs, deltaMs: 0, progress: 0, seek: false,
      seed: Core.hashString(`${mode}:${minute}:${scene.displayText}`)
    };
    Simulations.draw(mode, bridge);
    return Transitions.capture(bridge);
  }

  function endTransition() {
    transitionState = null;
    transitionCtx.setTransform(1, 0, 0, 1, 0, 0);
    transitionCtx.clearRect(0, 0, transitionCanvas.width, transitionCanvas.height);
    transitionCanvas.style.opacity = "";
    stage.style.removeProperty("--apparatus-opacity");
    document.body.classList.remove("is-transitioning", "transition-outlines-only");
    delete document.body.dataset.transitionFrom;
    delete document.body.dataset.transitionTo;
    delete document.body.dataset.transitionPhase;
    delete document.body.dataset.transitionProgress;
    delete document.body.dataset.transitionRepresentation;
    delete document.body.dataset.transitionStage;
    delete document.body.dataset.transitionIdentity;
    delete document.body.dataset.digitTransition;
    delete document.body.dataset.renderProfile;
  }

  function updateTelemetry(mode, experiment, readout, recovering = false) {
    const percent = experiment.progress * 100;
    progressBar.style.width = `${percent.toFixed(3)}%`;
    let label = "EXPERIMENT";
    let measuredPercent = percent;
    if (mode === "structural") {
      label = "COMPRESSION";
      measuredPercent = Core.smoothstep(0, 1, experiment.progress) * 100;
    }
    if (mode === "fracture") {
      label = "TENSION";
      measuredPercent = Core.smoothstep(0, 1, experiment.progress) * 100;
    }
    if (mode === "granular") {
      label = "DISCHARGED";
      measuredPercent = Simulations.getTelemetry?.(mode)?.dischargedPercent ?? 0;
    }
    if (mode === "solidification" || mode === "solidificationfield") {
      label = "SOLIDIFIED";
      measuredPercent = Simulations.getTelemetry(mode)?.solidPercent ?? 0;
    }
    const soft = mode.startsWith("soft") ? Simulations.getTelemetry(mode) : null;
    if (soft && (mode === "softvoidcompression" || mode === "softstructural")) {
      label = soft.boundaryControl ? "FACE LOAD" : "COMPRESSION";
      measuredPercent = soft.load * 100;
    }
    if (soft && mode.endsWith("fracture")) {
      label = "OPEN INTERFACE";
      measuredPercent = soft.seamLength ? 100 * soft.openLength / soft.seamLength : 0;
    }
    const press = mode === "plasticpress" ? Simulations.getTelemetry(mode) : null;
    if (press) {
      label = press.phase === "LOADING" ? "SIDE-RAM LOAD"
        : press.phase === "ELASTIC UNLOADING" ? "SIDE-RAM RELEASE" : "HORIZONTAL SET";
      measuredPercent = press.phase === "PERMANENT SET"
        ? press.permanentShorteningPercent : press.loadFraction * 100;
    }
    phaseLabel.textContent = recovering ? "REASSEMBLING" : `${label} ${Math.round(measuredPercent)}%`;
    elapsedLabel.textContent = `${Core.formatElapsed(experiment.elapsedMs, experiment.cadence)} / ${Core.formatElapsed(experiment.durationMs, experiment.cadence)}`;
    technicalReadout.hidden = !technical;
    if (technical) {
      technicalReadout.textContent = `${readout}\nINTERVAL  ONE FULL MINUTE`;
    }
  }

  function digitMask(text) {
    const fontSize = Math.min(height * 0.35, width * 0.19, 360);
    const key = `${width}:${height}:${text}:${fontSize.toFixed(1)}`;
    if (maskCache && key === currentMaskKey) return maskCache;

    const offscreen = document.createElement("canvas");
    offscreen.width = width;
    offscreen.height = height;
    const maskCtx = offscreen.getContext("2d", { willReadFrequently: true });
    maskCtx.clearRect(0, 0, width, height);
    maskCtx.fillStyle = "#fff";
    maskCtx.textAlign = "center";
    maskCtx.textBaseline = "middle";
    maskCtx.font = `400 ${fontSize}px ${clockFont}`;
    maskCtx.fillText(text, width * 0.5, height * 0.49);
    const pixels = maskCtx.getImageData(0, 0, width, height).data;
    const cache = new Map();

    let left = width;
    let right = 0;
    let top = height;
    let bottom = 0;
    const scanStep = 4;
    for (let y = 0; y < height; y += scanStep) {
      for (let x = 0; x < width; x += scanStep) {
        if (pixels[(y * width + x) * 4 + 3] > 42) {
          left = Math.min(left, x);
          right = Math.max(right, x);
          top = Math.min(top, y);
          bottom = Math.max(bottom, y);
        }
      }
    }
    if (right <= left) {
      left = width * 0.25;
      right = width * 0.75;
      top = height * 0.36;
      bottom = height * 0.64;
    }

    const bounds = {
      left,
      right,
      top,
      bottom,
      width: right - left,
      height: bottom - top,
      cx: (left + right) * 0.5,
      cy: (top + bottom) * 0.5
    };

    function points(step) {
      const roundedStep = Math.max(3, Math.round(step));
      if (cache.has(roundedStep)) return cache.get(roundedStep);
      const result = [];
      let gy = 0;
      for (let y = Math.floor(roundedStep / 2); y < height; y += roundedStep, gy += 1) {
        let gx = 0;
        for (let x = Math.floor(roundedStep / 2); x < width; x += roundedStep, gx += 1) {
          if (pixels[(Math.floor(y) * width + Math.floor(x)) * 4 + 3] > 42) result.push({ x, y, gx, gy });
        }
      }
      cache.set(roundedStep, result);
      return result;
    }

    const textLeft = (width - maskCtx.measureText(text).width) / 2;
    let leftEdge = textLeft;
    let digitIndex = 0;
    const slots = Array.from(text, (char, index) => {
      const right = textLeft + maskCtx.measureText(text.slice(0, index + 1)).width;
      const slot = { char, left: leftEdge, right, index: char === " " ? null : digitIndex++ };
      leftEdge = right;
      return slot;
    });
    const slotAt = x => (slots.find(slot => x < slot.right) || slots.at(-1)).index;
    const middleAscent = maskCtx.measureText(text).actualBoundingBoxAscent;
    maskCtx.textBaseline = "alphabetic";
    const baseline = height * 0.49 + maskCtx.measureText(text).actualBoundingBoxAscent - middleAscent;
    const contours = NumeralGeometry.contours(slots, fontSize, baseline);
    const contains = NumeralGeometry.prepareContains(contours);
    const contourPoints = contours.flat();
    if (contourPoints.length) {
      const xs = contourPoints.map(point => point.x);
      const ys = contourPoints.map(point => point.y);
      Object.assign(bounds, {
        left: Math.min(...xs), right: Math.max(...xs),
        top: Math.min(...ys), bottom: Math.max(...ys)
      });
      bounds.width = bounds.right - bounds.left;
      bounds.height = bounds.bottom - bounds.top;
      bounds.cx = (bounds.left + bounds.right) * 0.5;
      bounds.cy = (bounds.top + bounds.bottom) * 0.5;
    }
    maskCtx.clearRect(0, 0, width, height);
    maskCtx.fillStyle = "#fff";
    NumeralGeometry.trace(maskCtx, contours, width, height);
    maskCtx.fill("evenodd");
    maskCache = {
      canvas: offscreen, bounds, points, contains, slotAt, slots, text, fontSize, contours,
      voxels: digitAtlas.layout(slots, fontSize, baseline),
      font: maskCtx.font, pitch: maskCtx.measureText("0").width, baseline
    };
    currentMaskKey = key;
    return maskCache;
  }
})();
