"""Run after subset-icons.py to package the same Apache-2.0 symbols for Android."""
import json
import os
from pathlib import Path
from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont

os.chdir(Path(__file__).resolve().parent.parent)

font = TTFont("src/keeper-symbols.woff2")
instantiateVariableFont(font, {axis.axisTag: axis.defaultValue for axis in font["fvar"].axes}, inplace=True)
font.flavor = None
font.save("android/app/src/main/res/font/keeper_symbols.ttf")
names = json.loads(Path("src/keeper-symbols.json").read_text())
items = "".join(f"        <item>{name}</item>\n" for name in names)
Path("android/app/src/main/res/values/symbols.xml").write_text(
    '<resources>\n    <string-array name="symbols" translatable="false">\n' +
    items + '    </string-array>\n</resources>\n')
