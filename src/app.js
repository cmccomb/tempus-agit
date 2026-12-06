(function () {
  "use strict";

  const Core = window.ChronoCore;
  const Simulations = window.ChronoSimulations;
  const canvas = document.getElementById("simulation");
  const ctx = canvas.getContext("2d", { alpha: false, desynchronized: true });
  const foreground = document.getElementById("foreground");
  const fg = foreground.getContext("2d", { alpha: true, desynchronized: true });
  const transitionCanvas = document.getElementById("transition");
  const transitionCtx = transitionCanvas.getContext("2d", { alpha: true, desynchronized: true });
  const stage = document.getElementById("stage");
  const clock = document.getElementById("clock");
  const modeName = document.getElementById("mode-name");
  const progressBar = document.getElementById("progress-bar");
  const phaseLabel = document.getElementById("phase-label");
  const elapsedLabel = document.getElementById("elapsed-label");
  const technicalReadout = document.getElementById("technical-readout");
  const settingsPanel = document.getElementById("settings");
  const settingsToggle = document.getElementById("settings-toggle");
  const settingsClose = document.getElementById("settings-close");
  const clockFormatSelect = document.getElementById("clock-format");
  const cadenceSelect = document.getElementById("selection-cadence");
  const fixedModeSelect = document.getElementById("fixed-mode");
  const viewSelect = document.getElementById("view-mode");

  const params = new URLSearchParams(window.location.search);
  const STORAGE_KEY = "tempus-agit:v0.7:settings";
  const LEGACY_STORAGE_KEY = "chronophysics:v0.6:settings";
  const modeLabels = Object.fromEntries(Object.entries(Simulations.META).map(([key, value]) => [key, value.name]));

  let settings = loadSettings();
  let width = 0;
  let height = 0;
  let dpr = 1;
  let maskCache = null;
  let currentMaskKey = "";
  let lastClockText = "";
  let lastMode = "";
  let lastFrame = performance.now();
  let uiTimer = null;
  let lastPointerMove = performance.now();
  let renderedFrames = 0;
  let playbackReported = false;
  let manualNowMs = null;
  let selectionBucket = null;
  let selectedMode = "";
  let lastVisualStateKey = "";
  let lastRenderedMode = "";
  let transitionState = null;
  const transitionDurationMs = 1450;
  const runtimeStart = performance.now();
  const suppliedStart = Date.parse(params.get("start") || "");
  const suppliedRate = Number(params.get("rate"));
  const timeRate = Number.isFinite(suppliedRate) && suppliedRate > 0 ? suppliedRate : 1;
  const suppliedProgress = Number(params.get("p"));
  const progressOverride = params.has("p") && Number.isFinite(suppliedProgress)
    ? Core.clamp(suppliedProgress)
    : null;

  window.__chronoCaptureFrame = (nextNowMs) => new Promise((resolve) => {
    manualNowMs = Number.isFinite(Number(nextNowMs)) ? Number(nextNowMs) : null;
    requestAnimationFrame(() => requestAnimationFrame(resolve));
  });

  applyQueryOverrides();
  buildModeOptions();
  syncControls();
  resize();
  installEvents();
  requestAnimationFrame(frame);
  window.setInterval(() => {
    const now = performance.now();
    if (now - lastFrame > 250) frame(now);
  }, 100);

  function loadSettings() {
    try {
      const stored = localStorage.getItem(STORAGE_KEY) || localStorage.getItem(LEGACY_STORAGE_KEY) || "{}";
      return Core.sanitizeSettings(JSON.parse(stored));
    } catch (_) {
      return { ...Core.DEFAULTS };
    }
  }

  function saveSettings() {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  }

  function applyQueryOverrides() {
    const query = {};
    if (params.has("format")) query.clockFormat = params.get("format") === "seconds" ? "hhmmss" : params.get("format");
    if (params.has("cadence")) query.selectionCadence = params.get("cadence");
    if (params.has("mode")) {
      query.fixedMode = params.get("mode");
      query.selectionCadence = "fixed";
    }
    if (params.has("view")) query.view = params.get("view");
    settings = Core.sanitizeSettings({ ...settings, ...query });
    if (params.get("ui") === "0") document.body.classList.add("ui-hidden");
  }

  function buildModeOptions() {
    fixedModeSelect.innerHTML = "";
    for (const mode of Core.MODES) {
      const option = document.createElement("option");
      option.value = mode;
      option.textContent = modeLabels[mode].replace("–", "-");
      fixedModeSelect.append(option);
    }
  }

  function syncControls() {
    clockFormatSelect.value = settings.clockFormat;
    cadenceSelect.value = settings.selectionCadence;
    fixedModeSelect.value = settings.fixedMode;
    viewSelect.value = settings.view;
    fixedModeSelect.disabled = settings.selectionCadence !== "fixed";
  }

  function installEvents() {
    window.addEventListener("resize", resize);
    settingsToggle.addEventListener("click", () => setSettingsOpen(settingsPanel.hidden));
    settingsClose.addEventListener("click", () => setSettingsOpen(false));
    clockFormatSelect.addEventListener("change", updateFromControls);
    cadenceSelect.addEventListener("change", updateFromControls);
    fixedModeSelect.addEventListener("change", updateFromControls);
    viewSelect.addEventListener("change", updateFromControls);
    window.addEventListener("pointermove", () => {
      lastPointerMove = performance.now();
      document.body.classList.remove("ui-hidden");
      scheduleUiHide();
    }, { passive: true });
    window.addEventListener("keydown", onKeyDown);
    scheduleUiHide();
  }

  function onKeyDown(event) {
    if (event.key.toLowerCase() === "s") {
      setSettingsOpen(settingsPanel.hidden);
      return;
    }
    if (event.key === "Escape" && !settingsPanel.hidden) {
      setSettingsOpen(false);
      return;
    }
    if (event.key.toLowerCase() === "f") {
      if (!document.fullscreenElement) stage.requestFullscreen?.();
      else document.exitFullscreen?.();
      return;
    }
    if (event.code === "Space" && settings.selectionCadence === "fixed" && settingsPanel.hidden) {
      event.preventDefault();
      const index = (Core.MODES.indexOf(settings.fixedMode) + 1) % Core.MODES.length;
      settings.fixedMode = Core.MODES[index];
      saveSettings();
      syncControls();
      lastMode = "";
      selectionBucket = null;
    }
  }

  function setSettingsOpen(open) {
    settingsPanel.hidden = !open;
    settingsToggle.setAttribute("aria-expanded", String(open));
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

  function updateFromControls() {
    settings = Core.sanitizeSettings({
      clockFormat: clockFormatSelect.value,
      selectionCadence: cadenceSelect.value,
      fixedMode: fixedModeSelect.value,
      view: viewSelect.value
    });
    saveSettings();
    syncControls();
    lastMode = "";
    currentMaskKey = "";
    selectionBucket = null;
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
    transitionCtx.setTransform(1, 0, 0, 1, 0, 0);
    transitionCtx.clearRect(0, 0, transitionCanvas.width, transitionCanvas.height);
    transitionState = null;
    clearTransitionMetadata();
    currentMaskKey = "";
  }

  function virtualNow(frameTime) {
    if (Number.isFinite(manualNowMs)) return manualNowMs;
    if (Number.isFinite(suppliedStart)) return suppliedStart + (frameTime - runtimeStart) * timeRate;
    return Date.now();
  }

  function frame(frameTime) {
    const nowMs = virtualNow(frameTime);
    const date = new Date(nowMs);
    const text = Core.formatClock(date, settings.clockFormat);
    const physicalText = Core.formatClock(date, "hhmm");
    const nextBucket = settings.selectionCadence === "fixed"
      ? "fixed"
      : Core.bucketFor(nowMs, settings.selectionCadence);
    if (nextBucket !== selectionBucket) {
      const candidate = Core.pickMode(nowMs, settings.selectionCadence, settings.fixedMode);
      selectedMode = candidate === selectedMode && settings.selectionCadence !== "fixed"
        ? Core.MODES[(Core.MODES.indexOf(candidate) + 1) % Core.MODES.length]
        : candidate;
      selectionBucket = nextBucket;
    }
    const mode = selectedMode;
    const experiment = Core.experimentState(nowMs, progressOverride);
    const experimentBucket = Core.bucketFor(nowMs, experiment.cadence);
    const visualStateKey = `${experimentBucket}:${mode}:${physicalText}`;
    if (lastVisualStateKey && visualStateKey !== lastVisualStateKey && renderedFrames > 0) {
      beginTransition(nowMs, lastRenderedMode || mode, mode);
    }
    lastVisualStateKey = visualStateKey;

    if (text !== lastClockText) {
      clock.textContent = text;
      clock.setAttribute("aria-label", `Current time ${text}`);
      clock.classList.toggle("seconds", settings.clockFormat === "hhmmss");
      lastClockText = text;
    }
    const mask = digitMask(physicalText);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = Simulations.COLORS.ink;
    ctx.fillRect(0, 0, width, height);
    fg.setTransform(dpr, 0, 0, dpr, 0, 0);
    fg.clearRect(0, 0, width, height);

    const bucket = settings.selectionCadence === "fixed"
      ? Core.bucketFor(nowMs, experiment.cadence)
      : Core.bucketFor(nowMs, settings.selectionCadence);
    const seed = Core.hashString(`${mode}:${bucket}:${physicalText}`);
    const readout = Simulations.draw(mode, {
      ctx,
      fg,
      w: width,
      h: height,
      dpr,
      nowMs,
      deltaMs: Math.min(50, frameTime - lastFrame),
      progress: experiment.progress,
      durationMs: experiment.durationMs,
      mask,
      seed,
      mode
    });

    const transition = renderTransition(nowMs);
    const visibleMode = transition && transition.progress < 0.52 ? transition.fromMode : mode;
    if (visibleMode !== lastMode) {
      modeName.textContent = Simulations.META[visibleMode].name;
      lastMode = visibleMode;
    }

    updateTelemetry(mode, experiment, readout);
    document.body.dataset.frameNow = String(Math.round(nowMs));
    document.body.dataset.physicalClock = physicalText;
    renderedFrames += 1;
    if (!playbackReported && renderedFrames >= 6) {
      document.body.dataset.playbackReady = "true";
      const handler = window.webkit?.messageHandlers?.playback;
      if (handler) {
        handler.postMessage({
          version: "0.7.0",
          clock: text,
          mode,
          width,
          height,
          experimentCadence: experiment.cadence
        });
      }
      playbackReported = true;
    }
    lastRenderedMode = mode;
    lastFrame = frameTime;
    requestAnimationFrame(frame);
  }

  function beginTransition(nowMs, fromMode, toMode) {
    const snapshot = document.createElement("canvas");
    snapshot.width = canvas.width;
    snapshot.height = canvas.height;
    const snapshotCtx = snapshot.getContext("2d", { alpha: false });
    snapshotCtx.drawImage(canvas, 0, 0);
    snapshotCtx.drawImage(foreground, 0, 0);
    transitionState = {
      snapshot,
      startMs: nowMs,
      fromMode,
      toMode,
      profile: Simulations.profileFor(fromMode),
      seed: Core.hashString(`${fromMode}:${toMode}:${Math.round(nowMs / 60_000)}`)
    };
    document.body.classList.add("is-transitioning");
    document.body.dataset.transitionFrom = fromMode;
    document.body.dataset.transitionTo = toMode;
  }

  function renderTransition(nowMs) {
    transitionCtx.setTransform(1, 0, 0, 1, 0, 0);
    transitionCtx.clearRect(0, 0, transitionCanvas.width, transitionCanvas.height);
    if (!transitionState) return null;

    const progress = Core.clamp((nowMs - transitionState.startMs) / transitionDurationMs);
    if (progress >= 1) {
      transitionState = null;
      clearTransitionMetadata();
      return null;
    }

    const source = transitionState.snapshot;
    const widthPx = transitionCanvas.width;
    const heightPx = transitionCanvas.height;
    const verticalBands = transitionState.profile.transitionAxis !== "horizontal";
    const extent = verticalBands ? widthPx : heightPx;
    const bandWidth = Math.max(24, Math.round(42 * dpr));
    const sweep = Core.smoothstep(0, 0.78, progress) * extent * 0.5;
    for (let position = 0, band = 0; position < extent; position += bandWidth, band += 1) {
      const drawWidth = Math.min(bandWidth + 1, extent - position);
      const centerDistance = Math.abs((position + drawWidth * 0.5) / extent - 0.5) * 2;
      const jitter = Core.random01(transitionState.seed + band * 7919);
      const delay = centerDistance * 0.18 + jitter * 0.035;
      const local = Core.clamp((progress - delay) / Math.max(0.001, 1 - delay));
      const alpha = 1 - Core.smoothstep(0, 1, local);
      const displacement = Math.sin(local * Math.PI) * (jitter - 0.5)
        * transitionState.profile.displacement * dpr;
      transitionCtx.globalAlpha = alpha;
      if (verticalBands) {
        transitionCtx.drawImage(source, position, 0, drawWidth, heightPx, position, displacement, drawWidth, heightPx);
      } else {
        transitionCtx.drawImage(source, 0, position, widthPx, drawWidth, displacement, position, widthPx, drawWidth);
      }
    }

    const center = extent * 0.5;
    const lineAlpha = Math.sin(progress * Math.PI) * 0.2;
    transitionCtx.globalAlpha = lineAlpha;
    transitionCtx.fillStyle = Simulations.COLORS.cyan;
    transitionCtx.fillStyle = Simulations.COLORS.orange;
    if (verticalBands) {
      transitionCtx.fillStyle = Simulations.COLORS.cyan;
      transitionCtx.fillRect(center - sweep, 0, Math.max(1, dpr), heightPx);
      transitionCtx.fillStyle = Simulations.COLORS.orange;
      transitionCtx.fillRect(center + sweep, 0, Math.max(1, dpr), heightPx);
    } else {
      transitionCtx.fillStyle = Simulations.COLORS.cyan;
      transitionCtx.fillRect(0, center - sweep, widthPx, Math.max(1, dpr));
      transitionCtx.fillStyle = Simulations.COLORS.orange;
      transitionCtx.fillRect(0, center + sweep, widthPx, Math.max(1, dpr));
    }
    transitionCtx.globalAlpha = 1;
    document.body.dataset.transitionProgress = (progress * 100).toFixed(1);
    return { ...transitionState, progress };
  }

  function clearTransitionMetadata() {
    document.body.classList.remove("is-transitioning");
    delete document.body.dataset.transitionFrom;
    delete document.body.dataset.transitionTo;
    delete document.body.dataset.transitionProgress;
  }

  function updateTelemetry(mode, experiment, readout) {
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
    phaseLabel.textContent = `${label} ${Math.round(measuredPercent)}%`;
    elapsedLabel.textContent = `${Core.formatElapsed(experiment.elapsedMs, experiment.cadence)} / ${Core.formatElapsed(experiment.durationMs, experiment.cadence)}`;
    const technical = settings.view === "technical";
    technicalReadout.hidden = !technical;
    if (technical) {
      technicalReadout.textContent = `${readout}\nINTERVAL  ONE FULL MINUTE`;
    }
  }

  function digitMask(text) {
    const fontSize = text.length > 5
      ? Math.min(height * 0.31, width * 0.134, 258)
      : Math.min(height * 0.35, width * 0.19, 360);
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
    maskCtx.font = `700 ${fontSize}px "SF Mono", Menlo, "Roboto Mono", ui-monospace, monospace`;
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
      const roundedStep = Math.max(5, Math.round(step));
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

    function contains(x, y) {
      const px = Math.floor(x);
      const py = Math.floor(y);
      if (px < 0 || px >= width || py < 0 || py >= height) return false;
      return pixels[(py * width + px) * 4 + 3] > 42;
    }

    maskCache = {
      canvas: offscreen, bounds, points, contains, text,
      font: maskCtx.font,
      pitch: maskCtx.measureText(text).width / text.length,
      centerX: width * 0.5,
      baseline: height * 0.49
    };
    currentMaskKey = key;
    return maskCache;
  }
})();
