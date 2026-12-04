# Chronophysics

Chronophysics is a clock whose physical experiment communicates the passage of time. Version 0.5 separates the clock, simulation-selection cadence, and physical experiment duration so a full minute can read as a complete loading, failure, diffusion, or transfer cycle.

## v0.5 controls

- **Clock:** `HH:MM` or `HH:MM:SS`.
- **Simulation selection:** fixed, or reproducibly randomized each second, minute, hour, or day.
- **Experiment duration:** one second, minute, hour, day, or synchronized to the selection cadence.
- **View:** restrained museum mode or technical annotations.

The default is `HH:MM`, a new random experiment each minute, and a complete one-minute physical cycle. One-second experiments use distinct charge, action, settling, and reset phases instead of compressing the minute animation without structure.

## Simulations

The nine-mode library is preserved:

1. Thermal diffusion
2. Wave propagation
3. Reaction–diffusion
4. Orbital mechanics
5. Aerodynamics
6. Structural mechanics
7. Fracture mechanics
8. Granular mechanics
9. Electrostatics

The v0.5 mechanics modes are purposefully legible without their labels:

- Structural mechanics applies a monotonic compressive load, retains an undeformed reference, and shows mesh displacement, stress redistribution, supports, and load arrows.
- Fracture mechanics separates gradual material damage from applied tensile loading, emphasizes weak paths and a starter notch, then shows controlled bond failures and fragment motion.
- Granular mechanics uses a metered hourglass. Grain conservation is explicit: material leaves the upper chamber, passes through the neck, and accumulates in an angle-of-repose pile over the selected interval.

These are illustrative real-time models, not engineering-validated solvers.

## Run

No runtime dependencies are required:

```sh
python3 -m http.server 4173
open http://localhost:4173
```

Press `S` for settings, `F` for browser fullscreen, and Space to advance a fixed simulation.

## Test and review

```sh
npm install
npm test
npm run review
npm run capture
```

The review and capture scripts drive the actual app in Chromium. Review frames sample the start, quarter, midpoint, three-quarter, and end of each mechanics experiment. MP4 captures include three accelerated full-minute experiments and an actual one-second cadence sequence.

## macOS display app

```sh
npm run build:mac
open build/Chronophysics.app
```

The native wrapper uses WKWebView, fills the current display, and exits with Escape. It is a stand-alone display app rather than a legacy ScreenSaverEngine plug-in, which keeps the web implementation testable and compatible with current macOS releases.

## Reproducible review URLs

The app accepts query parameters for validation and capture:

- `mode=granular`
- `cadence=second|minute|hour|day|fixed`
- `duration=second|minute|hour|day|sync`
- `format=hhmm|seconds`
- `view=museum|technical`
- `p=0.5` to freeze experiment progress
- `start=2026-01-01T12:34:00&rate=7.5` for accelerated wall-clock playback

## License

MIT
