"""Build the clock font by sweeping a round cutter along the SVG paths."""

from io import BytesIO
from pathlib import Path
import sys
from xml.etree import ElementTree

import pathops
from fontTools.feaLib.builder import addOpenTypeFeaturesFromString
from fontTools.fontBuilder import FontBuilder
from fontTools.pens.cu2quPen import Cu2QuPen
from fontTools.pens.ttGlyphPen import TTGlyphPen
from fontTools.svgLib.path import parse_path

HERE = Path(__file__).resolve().parent
SVG = "{http://www.w3.org/2000/svg}"
FONT_FILE = HERE / "TempusRound-Regular.ttf"
DIGITS = "zero one two three four five six seven eight nine".split()


def glyph_from_paths(group, diameter):
    outline = pathops.Path()
    for element in group:
        part = pathops.Path()
        if element.tag == f"{SVG}path":
            parse_path(element.attrib["d"], part.getPen())
            part.stroke(diameter, pathops.LineCap.ROUND_CAP, pathops.LineJoin.ROUND_JOIN, 4)
        elif element.tag == f"{SVG}circle":
            x, y, radius = (float(element.attrib[key]) for key in ("cx", "cy", "r"))
            # Build a closed circle as two half arcs from the left edge.
            parse_path(
                f"M {x-radius} {y} a {radius} {radius} 0 1 0 {2*radius} 0 "
                f"a {radius} {radius} 0 1 0 {-2*radius} 0 Z",
                part.getPen(),
            )
        else:
            raise ValueError(f"Unexpected element in {group.attrib['id']}: {element.tag}")
        outline.addPath(part)

    outline.convertConicsToQuads(0.1)
    outline.simplify()
    is_colon = group.attrib["id"] == "colon"
    if len(list(outline.contours)) != (2 if is_colon else 1):
        raise ValueError(f"Unexpected contour count in {group.attrib['id']}")

    # The translations in the SVG arrange the specimen. Use local glyph coordinates.
    outline = outline.transform(1, 0, 0, -1, 0 if is_colon else 35, 920)
    if not outline.clockwise:
        outline.reverse()
    pen = TTGlyphPen(None)
    outline.draw(Cu2QuPen(pen, 0.35))
    return pen.glyph(), round(outline.bounds[0])


def build():
    root = ElementTree.parse(HERE / "centerlines.svg").getroot()
    diameter = float(root.attrib["stroke-width"])
    digit_advance = int(root.attrib["data-digit-advance"])
    space_advance = int(root.attrib["data-space-advance"])
    glyphs = {name: TTGlyphPen(None).glyph() for name in (".notdef", "space")}
    metrics = {".notdef": (digit_advance, 0), "space": (space_advance, 0)}
    features = ["languagesystem DFLT dflt;", "languagesystem latn dflt;"]
    for group in root.findall(f"{SVG}g"):
        name = group.attrib["id"]
        glyphs[name], left = glyph_from_paths(group, diameter)
        metrics[name] = (int(group.get("data-advance", digit_advance)), left)
        if feature := group.get("data-feature"):
            features.append(f"feature {feature} {{ sub eight by {name}; }} {feature};")

    builder = FontBuilder(925, isTTF=True)
    builder.setupGlyphOrder(list(glyphs))
    cmap = {ord(character): name for character, name in zip("0123456789", DIGITS)}
    builder.setupCharacterMap({**cmap, 32: "space", 58: "colon"})
    builder.setupGlyf(glyphs)
    builder.setupHorizontalMetrics(metrics)
    builder.setupHorizontalHeader(ascent=950, descent=-100)
    builder.setupNameTable({
        "familyName": "Tempus Round",
        "styleName": "Regular",
        "fullName": "Tempus Round Regular",
        "psName": "TempusRound-Regular",
        "uniqueFontIdentifier": "TempusRound-Regular-1.0",
        "version": "Version 1.000",
    })
    builder.setupOS2(sTypoAscender=950, sTypoDescender=-100, usWinAscent=950, usWinDescent=100)
    builder.setupPost()
    addOpenTypeFeaturesFromString(builder.font, "\n".join(features))
    # Use a fixed timestamp so the same sources rebuild byte-for-byte.
    builder.font.recalcTimestamp = False
    builder.font["head"].created = builder.font["head"].modified = 3_879_705_600
    buffer = BytesIO()
    builder.save(buffer)
    return buffer.getvalue()


if __name__ == "__main__":
    output = build()
    if sys.argv[1:] == ["--check"]:
        if not FONT_FILE.exists() or FONT_FILE.read_bytes() != output:
            sys.exit(f"{FONT_FILE.name} is out of date. Run python3 {__file__} to rebuild it.")
    else:
        FONT_FILE.write_bytes(output)
