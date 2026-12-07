"""Export the checked-in font's digit curves for the canvas and mesh renderers."""

from io import StringIO
import json
from pathlib import Path
import sys

from fontTools.pens.basePen import BasePen
from fontTools.ttLib import TTFont

HERE = Path(__file__).resolve().parent
TARGET = HERE.parents[1] / "src" / "numeral-curves.js"


class CurvePen(BasePen):
    def __init__(self, glyph_set):
        super().__init__(glyph_set)
        self.contours = []

    def _moveTo(self, point):
        self.contours.append([["M", *point]])

    def _lineTo(self, point):
        self.contours[-1].append(["L", *point])

    def _qCurveToOne(self, control, point):
        self.contours[-1].append(["Q", *control, *point])

    def _closePath(self):
        pass


def export():
    font = TTFont(HERE / "TempusRound-Regular.ttf")
    cmap = font.getBestCmap()
    glyph_set = font.getGlyphSet()
    output = StringIO()
    output.write("// Generated from TempusRound-Regular.ttf by fonts/tempus-round/export-contours.py.\n")
    output.write(f"globalThis.ChronoNumeralCurves = {{ unitsPerEm: {font['head'].unitsPerEm}, digits: {{\n")
    for digit in "0123456789":
        pen = CurvePen(glyph_set)
        glyph_set[cmap[ord(digit)]].draw(pen)
        output.write(f"  {digit}: [\n")
        for contour in pen.contours:
            output.write("    [\n")
            for i in range(0, len(contour), 4):
                group = ", ".join(json.dumps(command, separators=(",", ":")) for command in contour[i:i+4])
                output.write(f"      {group},\n")
            output.write("    ],\n")
        output.write("  ],\n")
    output.write("} };\n")
    return output.getvalue()


if __name__ == "__main__":
    source = export()
    if sys.argv[1:] == ["--check"]:
        if TARGET.read_text() != source:
            sys.exit(f"{TARGET} is out of date. Re-export the digit curves.")
    else:
        TARGET.write_text(source)
