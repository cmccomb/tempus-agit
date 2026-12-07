# Simulation library

`src/modes.js` is the shared catalog. It lists each stable mode ID, display name, measured quantity, and rendering geometry. The browser loads it as `ChronoModes`. The Node preview and test scripts can load the same CommonJS module.

## Adding a mode

1. Add the catalog entry at the end. The order controls default rotation and settings order. Existing saved settings refer to mode IDs.
2. Add the solver and renderer, then bind its drawing function in `DRAWERS` in `src/simulations.js`. That map must match the catalog. A renderer module with a separate file must load before `src/simulations.js` in `index.html`. The macOS build currently stages JavaScript files from the top level of `src/`.
3. Provide a physical readout and, where appropriate, telemetry. The frame input carries the numeral mask, drawing contexts, minute progress and seed. Simulation state and constitutive rules belong to the individual experiment.
4. Supply the representation the solver and renderer share when a mode needs a transition handoff. The catalog's geometry selects calibration and transition styling. Field solvers use boundary-cut control volumes whose material/exterior elements partition the canonical Tempus Round contour; those same cells produce the rendered field. Structural solvers fit their boundary nodes to that contour, while particle and ray modes use it directly as their physical wall. Do not add a Cartesian display grid, a second rounded clip mesh, or a transition-only outline. `src/transitions.js` captures the solver-owned geometry.
5. Supply either a draw-time scale derived from the rendered values or a key for meaningful visual marks. Use `env.legend` in direct drawers or return `legend` alongside telemetry in experiment drawers. The shared footer uses those values and hides the legend during mixed-mode transitions.
6. Add the technical readout signature to `scripts/smoke.mjs`. Run the browser smoke check, review the mode, and confirm it plays from the bundled web resources.

The application derives its settings controls, eligible modes, and labels from the catalog. The browser smoke and review tools also use the catalog. `src/core.js` retains the CommonJS clock and scheduling helpers. The renderers use browser canvas and app-owned state. The repository entry points are the browser and macOS clock.

## Reproducible previews

Review and capture use the catalog order unless an explicit comma-separated mode list is supplied. A mixed list retains supported IDs in the requested order. An explicit list with no supported IDs fails before starting the browser. Saved app settings continue to use the app's playable fallback.

Default previews use 12:34 on January 1, 2026 in America/New_York. Set the browser context time zone as well as the start timestamp. Solver seeds include the local minute and its UTC offset. Warm up inside the minute, wait for playback readiness, and pin each recorded frame with the app's capture hook. Capture transitions use the same time zone for both the browser and the Node clock formatter when choosing a rollover.

The [v0.9.1 development gallery](gallery.md) uses the same mode IDs with an explicit fixed clock and recorded runtime fingerprint. The [capture manifest](media/tempus-agit-animated-contact.manifest.md) records its per-mode sampler and byte hashes.

## Follow-up priorities

1. **Runtime asset staging.** Treat the browser entry resources as the native build's staging contract. The native shell script currently copies known root files and top-level JavaScript independently of the page, so another runtime directory can work in browser previews and be missing in the app.
2. **Preview setup.** Share the static HTTP startup and readiness checks across the capture and review commands. Preserve their existing output contracts.
3. **Frame and transition inputs.** Keep testing that every simulation reports exactly one solver-owned geometry and that transitions consume it without introducing a display-only mesh. Isolate shared control-volume, lattice, and contour operations without splitting physical and rendered boundaries.
