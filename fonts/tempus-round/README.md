# Tempus Round

[centerlines.svg](centerlines.svg) is the editable master for the clock numerals. Each path traces the center of a round cutter. The SVG root's stroke width sets the cutter diameter. The group translations arrange the preview.

The default `8` has a shared opening. Both pockets reach the surrounding plate through the same opening, while the solid digit remains connected. The diagonal, centered, and rounded rectangular variants are available through OpenType sets `ss01`, `ss02`, and `ss03`. The SVG root defines the tabular digit advance (825 units) and blank group separator advance (280 units) on a 925-unit em. The `1` keeps its fixed slot position and uses a nearly balanced right foot for a stable base. These fixed positions keep unchanged digits registered during rollovers.

After editing the master, rebuild the checked-in font from the repository root.

```sh
python3 -m venv .venv
.venv/bin/python -m pip install -r fonts/tempus-round/requirements.txt
.venv/bin/python fonts/tempus-round/build.py
.venv/bin/python fonts/tempus-round/build.py --check
.venv/bin/python fonts/tempus-round/export-contours.py
.venv/bin/python fonts/tempus-round/export-contours.py --check
```

Commit the SVG, rebuilt TTF, and exported curves together. The browser loads this TTF for the clock readout and simulation canvas. The macOS build copies the same file into its web resources.
