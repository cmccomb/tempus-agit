# Chronophysics

Chronophysics is a clock whose physical experiment communicates the passage of time. Version 0.5.3 gives every experiment one complete minute for a legible loading, failure, diffusion, or transfer cycle.

## v0.5 controls

- **Clock:** `HH:MM` or `HH:MM:SS`.
- **Simulation selection:** fixed, or reproducibly randomized each minute, hour, or day.
- **Experiment duration:** one full minute.
- **View:** restrained museum mode or technical annotations.

The default is `HH:MM`, a new random experiment each minute, and a complete one-minute physical cycle. Optional seconds affect only the compact header; the simulated numeral domain remains `HH:MM` and never switches or resets each second.

## Simulations

The release includes nine simulation modes:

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

- Structural mechanics applies displacement-controlled compression to initially imperfect pinned beam-columns. A Rayleigh–Ritz energy solution produces the amplified lateral mode as the commanded shortening crosses the ideal Euler threshold.
- Fracture mechanics separates gradual material damage from applied tensile loading, emphasizes weak paths and a starter notch, then shows controlled bond failures and fragment motion.
- Granular mechanics uses each numeral as a two-stage hourglass. Grain conservation is explicit: material leaves the upper chamber, passes through the neck, dwells in the lower chamber, then follows a ballistic outlet stream into an angle-of-repose pile below the numeral.

## Physics models and assumptions

Every mode evolves from a governing physical model rather than a decorative motion rule. They are reduced-order experiments intended for real-time display, not engineering-validation or design-certification solvers.

| Mode | Governing model | Explicit assumption |
| --- | --- | --- |
| Thermal diffusion | Explicit finite-difference heat equation | Numeral strokes are the solid domain with insulated boundaries |
| Wave propagation | Finite-difference 2D wave equation | Numeral strokes are fixed-boundary vibrating membranes |
| Reaction–diffusion | Finite-difference Gray–Scott PDE integration | Each connected numeral region is a no-flux reaction domain; `F = 0.035`, `k = 0.062` |
| Orbital mechanics | Velocity-Verlet integration in a softened many-body gravity field | Sampled numeral pixels form the distributed gravitating mass |
| Aerodynamics | Free-molecular trajectories with energy-conserving specular reflection | Numeral strokes are solid collision boundaries in a rarefied flow |
| Structural mechanics | Imperfect pinned beam-column solved by Rayleigh–Ritz energy minimization, with `Pcr = π²EI/L²` | Equivalent aluminum columns; displacement is amplified ×8 onscreen |
| Fracture mechanics | Mode-I LEFM driving ratio `K/KIC` plus a heterogeneous cohesive spring lattice | Quasi-static tensile loading of a notched polymer specimen |
| Granular mechanics | Beverloo discharge, constant-gravity ballistic fall, and angle-of-repose deposition | Literal 60 s model; upper and lower numeral halves are serial hoppers; rendered markers are representative parcels |
| Electrostatics | Coulomb superposition with field lines integrated along `E/|E|` | Sampled numeral pixels are distributed positive and negative electrodes |

The technical readout exposes parameters and units from the active model. Color and geometric displacement may be normalized or amplified for legibility, but the evolving state comes from the equations above. In every mode, the numeral is the physical domain, boundary, obstacle, mass, lattice, vessel, or electrode—not a passive foreground label. Only a compact header timestamp remains as a reference.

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

The review and capture scripts drive the actual app in Chromium. Review frames sample the start, quarter, midpoint, three-quarter, and end of each mechanics experiment. MP4 captures use explicit virtual-time stepping so full-minute experiments cannot drift across interval boundaries while screenshots are encoded.

## macOS display app

```sh
npm run build:mac
open build/Chronophysics.app
```

The native wrapper uses WKWebView, fills the current display, and exits with Escape. It is a stand-alone display app rather than a ScreenSaverEngine plug-in.

## Reproducible review URLs

The app accepts query parameters for validation and capture:

- `mode=granular`
- `cadence=minute|hour|day|fixed`
- `format=hhmm|seconds`
- `view=museum|technical`
- `p=0.5` to freeze experiment progress
- `start=2026-01-01T12:34:00&rate=7.5` for accelerated wall-clock playback

## License

MIT
