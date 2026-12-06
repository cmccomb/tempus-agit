# Tempus Round

[centerlines.svg](centerlines.svg) is the editable master for the clock numerals. Each path traces the center of a round cutter. The SVG root's stroke width sets the cutter diameter. The group translations arrange the preview.

The default `8` has a shared opening. Both pockets reach the surrounding plate through the same opening, while the solid digit remains connected. The diagonal, centered, and rounded rectangular variants are available through OpenType sets `ss01`, `ss02`, and `ss03`. All digits advance 875 units on a 925-unit em. The blank hour–minute separator advances 312 units.

After editing the master, rebuild the checked-in font from the repository root.

```sh
python3 -m venv .venv
.venv/bin/python -m pip install -r fonts/tempus-round/requirements.txt
.venv/bin/python fonts/tempus-round/build.py
.venv/bin/python fonts/tempus-round/build.py --check
```

Commit the SVG and rebuilt TTF together. The browser loads this TTF for the clock readout and simulation canvas. The macOS build copies the same file into its web resources.
