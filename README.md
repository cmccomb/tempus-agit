# Chronophysics

Chronophysics is a clock whose physical experiment communicates the passage of time. Version 0.6.1 gives every experiment one complete minute and makes the numeral geometry part of every solved domain, obstacle, lattice, vessel, or source distribution.

## v0.6 controls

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

The v0.6 mechanics modes are purposefully legible without their labels:

- Aerodynamics sends a solved flow from top to bottom so wakes and vorticity develop around the numeral walls and through their gaps.
- Structural mechanics compresses the actual numeral spring lattice between independent supports and load platens; geometric imperfection lets the solved network displace laterally under increasing load.
- Fracture mechanics pulls each digit between its own top and bottom grips. Strain-driven cohesive damage irreversibly removes failed lattice bonds, so the visible gaps are failed connections rather than a drawn crack overlay. Punctuation is unloaded.
- Granular mechanics fills the numeral strokes with finite-radius DEM grains. Gravity, grain contacts, wall contacts, restitution, and friction create the bottom trails, jams, and deposited piles.

## Physics models and assumptions

Every mode evolves from a governing physical model rather than a decorative motion rule. They are reduced-order experiments intended for real-time display, not engineering-validation or design-certification solvers.

| Mode | Governing model | Explicit assumption |
| --- | --- | --- |
| Thermal diffusion | Explicit finite-difference heat equation | Numeral strokes are the solid domain; a time-varying top platen drives two heating/cooling cycles over the minute |
| Wave propagation | High-resolution finite-difference 2D wave equation | Numeral strokes are fixed-boundary vibrating membranes driven by two Ricker pulses |
| Reaction–diffusion | Finite-difference FitzHugh–Nagumo excitable-medium PDE integration | Each connected numeral region is a no-flux reaction domain driven by four bounded stimulus pulses |
| Orbital mechanics | Velocity-Verlet integration of collisionless test bodies in a fixed softened gravity field | Sampled numeral pixels are fixed source masses; this is a restricted field, not mutually interacting N-body dynamics |
| Aerodynamics | D2Q9 BGK lattice–Boltzmann CFD with halfway bounce-back | A 2D, low-Mach lattice flow enters at the top, exits at the bottom, wraps laterally, and treats numeral cells as no-slip solids |
| Structural mechanics | Geometrically nonlinear spring-network relaxation under prescribed end shortening | Each digit uses its actual triangulated numeral topology; it is a qualitative quasi-static lattice model, not a calibrated finite-element design analysis |
| Fracture mechanics | The same equilibrated lattice with heterogeneous irreversible cohesive bond damage | Each digit is an independently gripped notched coupon; failure thresholds are illustrative material parameters |
| Granular mechanics | 2D hard-disk discrete-element dynamics with gravity, impulse contact, restitution, and Coulomb friction | 800–1100 visible disks are representative macro-grains; trapped grains remain where the numeral geometry physically jams them |
| Electrostatics | Coulomb superposition with field lines integrated along `E/|E|` | Sampled numeral pixels are prescribed positive and negative point charges, not a conductor-equilibrium solve |

The technical readout names the active solver and reports its state. Color is normalized for legibility, but the evolving state comes from the equations above. These are honest real-time reduced models, not engineering-validation solvers. In every mode, the numeral is the physical domain, boundary, obstacle, mass, lattice, vessel, or source distribution—not a passive foreground label. Only a compact header timestamp remains as a reference.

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
npm run capture:all
```

The review and capture scripts drive the actual app in Chromium. Review frames sample the start, quarter, midpoint, three-quarter, and end of each mechanics experiment. Each individual MP4 is 60 seconds long and uses explicit one-to-one virtual-time stepping, so a full-minute experiment cannot drift across interval boundaries while screenshots are encoded.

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
