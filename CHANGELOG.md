# Changelog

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
