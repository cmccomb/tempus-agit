"""Export the checked-in font's digit curves for the canvas and mesh renderers."""

from io import StringIO
import json
from pathlib import Path
import sys
from xml.etree import ElementTree

from fontTools.pens.basePen import BasePen
from fontTools.svgLib.path import parse_path
from fontTools.ttLib import TTFont

HERE = Path(__file__).resolve().parent
TARGET = HERE.parents[1] / "src" / "numeral-curves.js"
SVG = "{http://www.w3.org/2000/svg}"
DIGIT_NAMES = "zero one two three four five six seven eight nine".split()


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


class CenterlinePen:
    def __init__(self):
        self.commands = []

    def moveTo(self, point):
        self.commands.append(["M", *point])

    def lineTo(self, point):
        self.commands.append(["L", *point])

    def curveTo(self, *points):
        if len(points) != 3:
            raise ValueError(f"Expected one cubic segment, got {len(points)}")
        self.commands.append(["C", *(coordinate for point in points for coordinate in point)])

    def qCurveTo(self, *points):
        if len(points) != 2 or points[-1] is None:
            raise ValueError(f"Expected one quadratic segment, got {points}")
        self.commands.append(["Q", *(coordinate for point in points for coordinate in point)])

    def closePath(self):
        self.commands.append(["Z"])

    def endPath(self):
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
    output.write("},\n")
    root = ElementTree.parse(HERE / "centerlines.svg").getroot()
    output.write(f"strokeWidth: {float(root.attrib['stroke-width']):g}, centerlines: {{\n")
    groups = {group.attrib["id"]: group for group in root.findall(f"{SVG}g")}
    for digit, name in zip("0123456789", DIGIT_NAMES):
        output.write(f"  {digit}: [\n")
        for element in groups[name].findall(f"{SVG}path"):
            pen = CenterlinePen()
            parse_path(element.attrib["d"], pen)
            output.write(f"    {json.dumps(pen.commands, separators=(',', ':'))},\n")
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
