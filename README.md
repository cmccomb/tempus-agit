# Tempus Agit

Tempus Agit is a clock whose digits shape live physics experiments. Watch waves scatter around the time, heat spread through its strokes, and loaded numerals crack.

[Watch the development gallery](docs/gallery.md) · [Download the v0.9.0 Mac app](https://github.com/cmccomb/tempus-agit/releases/tag/v0.9.0) · [Run this checkout in a browser](#run-in-a-browser)

<img src="docs/media/tempus-agit-wave-scattering-hero.gif" width="960" alt="Wave fronts travel downward and scatter around four clock digits">

## Experiments in motion

Browse 30 experiments captured from the current v0.9.1 checkout. The public v0.9.0 download includes 26 experiments. [Development gallery](docs/gallery.md) · [Public release notes](https://github.com/cmccomb/tempus-agit/releases/tag/v0.9.0)

<a href="docs/gallery.md"><img src="docs/media/tempus-agit-animated-contact.gif" width="1080" alt="Animated grid of all 30 experiments in the current Tempus Agit preview, labeled by mode. Open the gallery to view an individual animation."></a>

## Install on macOS

The public download is a standalone full-screen app for Apple silicon and Intel Macs running macOS 13 or later.

1. Download the macOS universal ZIP from the [v0.9.0 release](https://github.com/cmccomb/tempus-agit/releases/tag/v0.9.0).
2. Unzip it, move **Tempus Agit.app** to Applications, and open it.

The public app is signed locally and has no Apple notarization. If macOS prompts you on first launch, see [Apple's guide to opening downloaded apps](https://support.apple.com/en-us/102445).

To build the current checkout as a native screen saver:

```sh
npm ci
npm run build:saver
mkdir -p "$HOME/Library/Screen Savers"
ditto "build/Tempus Agit.saver" "$HOME/Library/Screen Savers/Tempus Agit.saver"
```

Then select **Tempus Agit** in System Settings → Wallpaper → Screen Saver. The universal bundle supports Apple silicon and Intel Macs running macOS 13 or later.

## Watch and adjust

Open Tempus Agit to see your local time and the legend for the active experiment. Each experiment runs for one clock minute. Press **⌘,** to open Settings, choose experiments and palette, and set how long each mode stays on screen. One selected mode repeats. Press **Esc** to close Settings and **⌘Q** to quit the Mac app.

## Run in a browser

From a local checkout, serve the repository and visit [localhost:4173](http://localhost:4173).

```sh
python3 -m http.server 4173
```

The browser needs no runtime dependencies. The [experiment and build guide](docs/guide.md) covers model assumptions, reproducible URLs, tests, and building the Mac app. See [release notes](CHANGELOG.md) and the [MIT license](LICENSE).
