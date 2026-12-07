# Tempus Agit experiment and build guide

*Tempus agit* means “time acts” or “time drives.” As the time changes, the digits change the shape of the experiment. Inside a digit, the stroke itself can be a membrane, a pipe, or a conductor. Outside it, the same shape can act as a rigid obstacle, an emitter, or a void in the material.

## Experiments

The [catalog](../src/modes.js) lists the modes, stable URL identifiers, and measured quantities for this checkout. The [animated gallery](gallery.md) shows the current 30-mode v0.9.1 preview. Its [capture manifest](media/tempus-agit-animated-contact.manifest.md) identifies the exact preview source. [Public v0.9.0](https://github.com/cmccomb/tempus-agit/releases/tag/v0.9.0) ships 26 modes. [v0.9.0 guide](https://github.com/cmccomb/tempus-agit/tree/v0.9.0#readme)

| Family | Models |
| --- | --- |
| Thermal and waves | Finite-difference heat conduction within and around the digits, membrane waves, and acoustic scattering from rigid boundaries |
| Reaction and fluids | FitzHugh–Nagumo excitation and D2Q9 lattice–Boltzmann flow around obstacles and through pipes |
| Granular, foam, and solidification | Hard-disk contact with friction and restitution, lattice foam gas exchange and film rupture, and competitive grain growth |
| Structures and motion | Nonlinear spring networks, displacement-controlled cohesive fracture, base-excited structural response, and coupled rigid-body oscillators |
| Fields and optics | Potential solves for electrostatics and magnetostatics, plus Snell-law ray tracing and total internal reflection |

These real-time models reduce the governing physics for visualization and qualitative comparison. Use the legend to distinguish quantities such as temperature, strain, velocity, and damage. The technical view includes solver context and assumptions. The models are intended for visual exploration.

## Preview settings

The v0.9.1 preview starts with all 30 modes enabled. **Select none** leaves the plain `HH MM` clock, and **Select all** restores the complete shuffle. The preview includes Mineral, Oxide, Nocturne, Blueprint, Verdigris, and Plum. Its color editor can adjust the numeral outline and physical color roles such as temperature, grains, and foam films. Palette and interval choices persist across launches.

## Reproducible browser examples

Start the server described in the [README](../README.md#run-in-a-browser). Add these query strings to the local URL. Mode IDs come from [the catalog](../src/modes.js).

```text
?mode=internalflow&view=technical
?mode=voidfracture&p=0.75&view=technical
?start=2026-01-01T12:34:00&rate=7.5
```

The app resets the experiment at the clock-minute boundary even when a mode stays selected for several minutes. The [simulation library notes](simulation-library.md) describe the catalog, rendering inputs, and deterministic recording.

## Build and check

Use these commands from the repository. The macOS build requires a Mac with the Xcode command-line tools. Browser automation uses Google Chrome on macOS by default. Set `CHROME_PATH` to use another Chromium executable.

```sh
npm ci
npm test
npm run test:browser
npm run test:settings
npm run test:physics
npm run build:mac
npm run build:saver
open "build/Tempus Agit.app"
```

Use `npm run review` for early, middle, late, and boundary stills, or `npm run capture:all` to record the app using deterministic virtual time. See [simulation library notes](simulation-library.md) for adding an experiment.
