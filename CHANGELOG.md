# Changelog

## 0.7.0 — Tempus Agit

- Renamed Chronophysics to Tempus Agit: *time acts*.
- Organized the renderer around three geometry relationships: internal domains, external fields, and physical proxies.
- Added complementary external thermal, wave-scattering, reaction-field, and granular-flow experiments.
- Added internal numeral-pipe CFD using the same D2Q9 lattice–Boltzmann kernel as external aerodynamics.
- Added base-excited shake-table dynamics as a damped shear-wave continuum with prescribed numeral-base motion.
- Added negative-space compression and cohesive fracture of plates containing numeral-shaped voids.
- Replaced black minute resets with a 1.45-second direct field handoff between outgoing and incoming experiments.
- Rebuilt electrostatics as a successive-over-relaxation solution of the Dirichlet Laplace field around grounded numeral conductors, driven from 0 to 120 V without decorative ripple.
- Added a shared bilinear, midpoint-integrated field-line tracer; CFD streamlines are smoother and no longer carry decorative moving particles.
- Added Fourier heat-flux paths selected automatically for internal and external thermal fields.
- Added a start-from-rest inlet ramp to internal numeral-pipe flow so the solved field develops across the minute.
- Connected all four numeral pipes to screen-edge inlets and outlets while keeping the colon as dry punctuation.
- Drew acoustic-scattering and structural boundaries directly from solver cells and joints, including distributed load/support fixtures and no decorative mechanics bounding box.
- Added explicit, labeled deformation magnification to compression and fracture while preserving solved strains and reactions.
- Expanded deterministic browser, frame, and video review across all 17 modes.
- Added a stale-frame fallback for WKWebView hosts that suspend `requestAnimationFrame`, with native playback receipts for installed-build verification.
- Added a labeled 17-mode README contact sheet, universal Intel/Apple-silicon packaging, CI, secret scanning, and a security policy.

## 0.6.1

- Expanded thermal diffusion to a 192-column physical grid with a time-varying top platen and two complete heating/cooling cycles across the minute.
- Increased the wave solve to 320 columns, slowed propagation, and introduced two Ricker pulses so high-resolution wavefronts remain legible throughout the interval.
- Replaced the stationary Gray–Scott patterns with a FitzHugh–Nagumo excitable reaction–diffusion medium and four timed stimuli that produce traveling fronts across the numeral topology.
- Strengthened the orbital gravity experiment with a visible sampled potential field, acceleration vectors, longer velocity-Verlet trajectories, and sustained collisionless test-particle motion.
- Changed every individual mode preview from an eight-second time-lapse to a true 60-second, one-to-one MP4 capture.

## 0.6.0

- Replaced aerodynamic ray reflection with a D2Q9 lattice–Boltzmann CFD solve using top-to-bottom inflow, bottom outflow, lateral periodicity, and no-slip numeral bounce-back.
- Replaced the scalar structural overlay with a geometrically nonlinear spring-network relaxation on the actual triangulated numeral topology.
- Rebuilt fracture on that same equilibrated lattice with separate digit grips, initial notches, heterogeneous cohesive thresholds, and irreversible failed bonds.
- Replaced scheduled granular density samples with a 2D hard-disk discrete-element solve including gravity, finite-radius contact, restitution, Coulomb friction, numeral-wall collision, open outlets, and collision-built piles.
- Removed obsolete reduced-order helpers and tests that no longer drove the rendered application; browser smoke tests now verify each active solver signature.
- Corrected the orbital and wave readouts so they no longer overstate fixed-source gravity or displacement magnitude as N-body dynamics or modal energy.
- Added dedicated CFD and mechanics previews plus a regenerated all-mode video.

## 0.5.4

- Rebuilt fracture mechanics as independently gripped numeral coupons under vertical tension.
- Confined every cohesive crack and fragment displacement to its source digit while leaving punctuation unloaded.
- Replaced the granular dot lattice with thousands of irregular continuous-density samples.
- Added gravity integration, numeral-wall restitution, Beverloo-timed emission, and repose-limited deposition to granular flow.
- Added a deterministic all-mode video renderer covering all nine simulations in one sequence.

## 0.5.3

- Replaced the imposed structural bend with a displacement-controlled, initially imperfect pinned beam-column solved by Rayleigh–Ritz energy minimization.
- Applied the solved buckling mode independently to each load-bearing numeral component while leaving punctuation unloaded.
- Extended numeral hourglasses through a mass-conserving lower outlet state and visible constant-gravity sand trails.
- Added external angle-of-repose collection piles so discharged grains remain visible below their source numerals.
- Added invariant tests for beam-column force balance, axial/geometric shortening, Beverloo inversion, ballistic fall, and five-state grain conservation.
- Removed per-second simulation switching and rapid experiments; every physical cycle now occupies one full minute.
- Aligned the granular model time with that literal minute, including gravity-derived internal and outlet flight times.
- Decoupled optional header seconds from the simulated `HH:MM` numeral geometry so solvers remain continuous for the whole minute.

## 0.5.2

- Removed the dominant white clock layer and its dark readability halo.
- Retained a compact header timestamp while allowing simulated fields to form the main time display.
- Made a heavier monospaced numeral mask the physical domain or boundary in every mode.
- Rebuilt granular mechanics so each numeral's upper and lower strokes are the hourglass chambers.
- Reworked thermal, wave, reaction, orbital, aerodynamic, and electrostatic modes around numeral geometry.
- Re-reviewed all nine modes and both minute and second cadence without the foreground clock.

## 0.5.1

- Replaced decorative field logic with reduced-order governing models across all nine modes.
- Added equation and invariant tests for diffusion, waves, Kepler motion, potential flow, Euler buckling, cohesive fracture, Beverloo discharge, and Coulomb fields.
- Rebalanced foreground mechanics overlays to preserve clock hierarchy.
- Replaced the fracture mesh overlay with controlled crack paths and displaced fragments.
- Increased restrained field contrast in thermal, reaction, orbital, and electrostatic modes.
- Added a fully settled hourglass phase before interval reset.
- Aligned hour and day progress to local calendar boundaries, including DST-length days.
- Made preview capture deterministic and corrected physical telemetry labels.
- Declared the macOS 13 deployment target in the native build.

## 0.5.0

- Added optional seconds to the clock.
- Decoupled clock format, simulation-selection cadence, and physical experiment duration.
- Added reproducible random selection per second, minute, hour, or day, plus fixed selection.
- Made one full minute the default experiment and added distinct rapid phases for one-second operation.
- Reworked granular mechanics as a grain-conserving hourglass with metered flow.
- Reworked fracture mechanics around gradual weakening, controlled tensile load, progressive bond failure, and fragment motion.
- Reworked structural mechanics around monotonic compression, an undeformed reference, visible displacement, supports, and applied-load arrows.
- Reduced glow and decorative clutter while preserving a high-contrast, tabular clock.
- Added deterministic browser review, MP4 capture, numerical tests, and a native macOS display wrapper.
