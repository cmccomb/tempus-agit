# Tempus Agit

Tempus Agit is a physical clock. Every minute, the four digits become part of a simulation. Waves scatter off their edges, heat diffuses through their strokes, and loaded structures bend or fracture around their outlines.

[Download for macOS](https://github.com/cmccomb/tempus-agit/releases/latest) · [Run in a browser](#run-in-a-browser) · [Animated gallery](docs/gallery.md) · [Experiment guide](docs/guide.md)

<img src="docs/media/tempus-agit-wave-scattering-hero.gif" width="960" alt="Wave fronts travel downward and scatter around four clock digits">

## Experiments in motion

[Open the gallery](docs/gallery.md) to choose an individual animation from the 26 experiments in the public v0.9.0 release.

<a href="docs/gallery.md"><img src="docs/media/tempus-agit-animated-contact.gif" width="1080" alt="Animated grid of all 26 Tempus Agit v0.9.0 experiments, labeled by mode. Open the gallery to view an individual animation."></a>

## Install on macOS

1. Open the [latest public release](https://github.com/cmccomb/tempus-agit/releases/latest) and download the macOS universal ZIP.
2. Unzip it, move **Tempus Agit.app** to Applications, and open it. The app supports Apple silicon and Intel Macs running macOS 13 or later.

The public download is the standalone full-screen app. It is signed locally and has no Apple notarization. If macOS prompts you on first launch, see [Apple's guide to opening downloaded apps](https://support.apple.com/en-us/102445).

## Watch and adjust

The digits show the local time. Each simulation runs for one clock minute, and its legend identifies the quantities on screen. Use **Settings** (⌘,) to choose experiments, set how many minutes a mode stays on screen, and change the palette. One selected mode repeats. Select none to show only the clock. Press **Esc** to close Settings and **⌘Q** to quit the Mac app.

## Run in a browser

From a local checkout, serve the repository and visit [localhost:4173](http://localhost:4173).

```sh
python3 -m http.server 4173
```

The browser needs no runtime dependencies. The [experiment and build guide](docs/guide.md) covers model assumptions, reproducible URLs, tests, and building the Mac app. See [release notes](CHANGELOG.md) and the [MIT license](LICENSE).
