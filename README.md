<div align="center">

# TEMPUS AGIT

### *Time acts.*

[![Tests](https://github.com/cmccomb/tempus-agit/actions/workflows/tests.yml/badge.svg?branch=main)](https://github.com/cmccomb/tempus-agit/actions/workflows/tests.yml)
[![macOS 13 and later](https://img.shields.io/badge/macOS-13%2B-30363d)](#install-on-macos)
[![Code license MIT](https://img.shields.io/badge/code_license-MIT-28613c)](LICENSE)

A physical clock in which numerals become solved fields, domains, vessels, obstacles, and structures.

[Download for macOS](https://github.com/cmccomb/tempus-agit/releases/download/v0.9.0/Tempus-Agit-0.9.0-macOS-universal.zip) · [Run locally](#run) · [Review the physics](#physics-not-effects) · [Build from source](#macos-display-app)

<img src="docs/media/tempus-agit-wave-scattering-hero.gif" width="960" alt="Wave fronts traveling through and scattering around the four numeral obstacles in Tempus Agit">

</div>

### The v0.9.0 experiments, in motion

<p align="center">
  <img src="docs/media/tempus-agit-animated-contact.gif" width="1080" alt="Animated labeled grid showing the 26 simulation modes shipped in Tempus Agit v0.9.0">
</p>

---

## Install on macOS

[Download the universal Mac app](https://github.com/cmccomb/tempus-agit/releases/download/v0.9.0/Tempus-Agit-0.9.0-macOS-universal.zip), unzip it, and open **Tempus Agit**. The same bundle runs on Apple silicon and Intel Macs with macOS 13 or later. Because the public build is locally signed rather than notarized, macOS may require Control-click → **Open** on first launch.

Tempus Agit starts full screen. Press Escape to close Settings or leave full screen. Open Settings with Command-, and quit with Command-Q. Each launch enables the full simulation catalog. Checkbox changes apply for that session, and the app remembers the color scheme and rotation interval. It is currently a stand-alone display app rather than a ScreenSaverEngine plug-in.

## The premise

Most animated clocks place motion behind a conventional time display. Tempus Agit instead makes the displayed numerals part of each governing model. A numeral can be a membrane, a pipe, a field source, a no-slip obstacle, a granular vessel, a spring lattice, or a void in a loaded plate.

Each experiment occupies one complete minute. The physics does not restart every second, and the large foreground clock has been removed. The simulation itself must carry the time.

## Three relationships between time and physics

| Geometry relationship | What the numerals become | Experiments |
| --- | --- | --- |
| **Internal domain** | The region in which the state evolves | heat conduction, membrane waves, excitable reaction media, pipe flow, granular hourglasses, magnetic domains, foam, solidification |
| **External field** | A source, obstacle, or boundary inside a surrounding medium | external heat diffusion, acoustic scattering, reaction fronts, aerodynamic CFD, granular flow, electrostatics, magnetostatics, cold-wall solidification, glass optics |
| **Physical proxy** | The material object, support geometry, or void pattern | compression, cohesive fracture, shake-table dynamics, spring–damper chains, coupled pendulums, negative-space mechanics |

The shared renderer owns framing, numeral presence, transition timing, and geometry profiles. Individual modes supply boundary conditions and governing equations. This keeps complementary experiments visually related without pretending that different physical systems should respond identically.

## Experiments

The current source includes 31 full-minute experiments.

| Family | Internal or positive geometry | External or complementary geometry |
| --- | --- | --- |
| Thermal | transient heat equation with alternating reservoirs at two distant tips per numeral | numeral-shaped Dirichlet heaters diffusing into a surrounding medium |
| Wave | distal pulses travel through the numeral strokes | top-down acoustic pulses scatter around rigid numeral obstacles, and driven numeral boundaries radiate into the exterior field in a separate mode |
| Reaction–diffusion | FitzHugh–Nagumo excitation inside connected numeral domains | excitation fronts propagating around impermeable numeral obstacles |
| Fluid | D2Q9 lattice–Boltzmann flow through four numeral pipes connected to screen-edge inlets and outlets, separated by an unmeshed gap | top-to-bottom D2Q9 CFD around no-slip numerals |
| Free-surface water | pressurized roof inlets drive two-phase air and water flow in the numeral strokes | air and water lift tethered rigid numerals on a moving finite-volume mesh |
| Granular | hard-disk DEM hourglasses inside the numerals | hard-disk DEM falling around numeral obstacles |
| Solid mechanics | nonlinear numeral trusses and cohesive numeral coupons | loaded plates containing numeral-shaped voids |
| Ray optics | — | refraction and total internal reflection through solid glass digits and air-filled counters |
| Coupled pendulums | Four rigid numeral plates exchange energy through three springs, including a spring across the hour–minute gap. Their ink areas and radii of gyration determine mass and inertia. | — |
| Magnetism | — | a Poisson-solved stray field driven by an underlying zero-temperature random-field Ising model of the numeral magnetization |
| Foam | A sealed 2-D lattice foam coarsens through gas exchange and film relaxation. Each stroke confines its own gas. | — |
| Solidification | directional grain growth through the numeral material | chilled numeral walls solidifying an exterior melt |
| Actuated motion | Four glyph-mass carriages coupled by five parallel spring–damper links, driven at the left and anchored at the right. A frequency sweep gives way to free decay. | — |
| Structural dynamics | damped shear-wave continua driven by prescribed numeral-base motion | — |
| Electrostatics | — | grounded numeral conductors inside a solved Dirichlet Laplace field |

## Physics, not effects

Every visible state is produced by a reduced governing model:

- explicit finite-difference heat and wave equations;
- FitzHugh–Nagumo reaction–diffusion integration;
- D2Q9 BGK lattice–Boltzmann fluid dynamics with bounce-back walls;
- planar two-phase air and water flow in the numeral vessels, with conservative liquid volume and gas mass, variable-density pressure projection, isothermal gas compression, and visible gas-only membrane vents;
- a plate-confined, moving-mesh tank with a floor diffuser and a gas-only atmospheric roof vent. Projected two-phase pressure moves the rigid digits, while each geometry update accounts for swept fluid volume. Two tension-only bottom tethers on each digit limit its lift. The 15-model-second experiment plays over one display minute at quarter speed, with fluid phase, gas pressure and model time derived from the calculation;
- geometrically nonlinear spring networks under displacement control, paired with soft plane-stress finite elements for solid numerals and perforated plates;
- tensile fracture of the corresponding soft specimens along an irreversible cohesive interface that can separate into two free faces; the soft plane-stress modes color the computed von Mises stress divided by Young’s modulus;
- a damped first-mode shear response under prescribed base motion, shown as sampled cells and as a deforming continuous surface colored by the magnitude of shear stress divided by shear modulus;
- irreversible cohesive bond damage;
- hard-disk discrete-element dynamics with impulse contact, restitution, gravity, and Coulomb friction;
- successive-over-relaxation solution of the electrostatic Laplace equation with time-varying Dirichlet voltage;
- a Poisson-solved exterior magnetic scalar potential driven by random-field Ising numeral magnetization;
- lattice foam gas exchange and film relaxation with discrete topological rupture;
- cold-mold directional solidification with fine wall grains, competitive inward growth, and persistent grain boundaries;
- Snell-law ray tracing, total internal reflection, and rigid-body coupled dynamics.

These are honest real-time, reduced-order experiments. They are appropriate for visualization and qualitative comparison, not engineering certification or design analysis. The technical view names the active solver, reports its state, and states the primary assumptions.

## Minute boundaries

Experiments still reset on exact minute boundaries, but the screen no longer fades to black. For ordinary mode changes, the geometry-aware handoff begins during the final 4.7 seconds of the outgoing minute, selects the prepared mode at `:00`, and completes its reveal two seconds later. Fracture modes retain their final failed pose through the tick before recovering into the new geometry. A held mode resets its solver directly at the minute boundary.

Electrostatics solves a 160-column Dirichlet problem with the numeral conductors held at ground while the surrounding boundary ramps from 0 to 120 V. Field lines are traced from the solved potential gradient; no decorative ripple or moving charge proxy is added.

Field diagnostics are selected by the governing state rather than added as generic decoration. Vector fields use sparse integral curves (CFD streamlines, electric field lines, and Fourier heat-flux paths); scalar wave and reaction fields remain contour-like; mechanics exposes axial load paths and cohesive failures. The shared tracer uses bilinear field sampling and midpoint integration, and never adds moving marker particles.

## Controls

- **Clock** Four digits in the header, displayed as `HH MM`.
- **Selection:** enable any subset of modes and choose a positive whole number of minutes between reproducible automatic changes. One enabled mode behaves as fixed.
- **Experiment:** always one complete minute.
- **Color:** Mineral, Oxide, or Nocturne; each palette preserves cool/low and warm/high physical values.
- **Keyboard** `S` or `⌘,` opens Settings. `F` toggles full screen and Escape exits it.

The bottom-right legend identifies the quantities and visual cues in the active simulation.

## Run

The browser application has no runtime dependencies:

```sh
python3 -m http.server 4173
open http://localhost:4173
```

## Test and visual review

```sh
npm install
npm test
npm run test:browser
npm run review
npm run capture:all
```

The automated browser test opens every active solver. The review workflow samples early, middle, late, and boundary states for all modes. Video capture drives the actual application with explicit virtual-time stepping so pacing, resets, and the complete minute can be reviewed without wall-clock drift.

Useful deterministic URLs include:

```text
?mode=internalflow&view=technical
?mode=voidfracture&p=0.75&view=technical
?start=2026-01-01T12:34:00&rate=7.5
```

## macOS display app

```sh
npm run build:mac
open "build/Tempus Agit.app"
```

The native wrapper uses WKWebView, fills the active display, exposes a standard macOS Settings command, and exits with Command-Q. It is a stand-alone display application rather than a ScreenSaverEngine plug-in.

## Name

*Tempus agit* means “time acts” or “time drives.” The name shifts the familiar *tempus fugit* away from passive passage: here, the minute applies load, launches waves, moves matter, and changes fields.

## License

MIT
