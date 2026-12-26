"""Run with fonttools and brotli installed when adding icons.

Generate a smaller Material Symbols font from the bundled Apache-2.0 font.
Keep all axes (including FILL) and the original font for custom tag icons.
"""
import json
import os
import re
from pathlib import Path

from fontTools import subset
from fontTools.ttLib import TTFont

os.chdir(Path(__file__).resolve().parent.parent)

components = Path("src/components")
font = TTFont(next(Path("public/fonts").glob("k*.woff2")))
names = set()
for path in components.rglob("*.tsx"):
    if "__tests__" in path.parts:
        continue
    text = path.read_text()
    for icon in re.findall(r'<Icon\s+name=("[^"]+"|\{[^}]+\})', text):
        names.update(re.findall(r"""['"]([a-z0-9_]+)['"]""", icon))
    if path.name == "IconPicker.tsx":
        names.update(re.findall(r"'([a-z0-9_]+)'", text.split("const ICON_LIST = [")[1].split("];")[0]))

# Ligatures use letters, digits and underscores. Subsetting by characters
# alone would pull every symbol back in through the substitution table.
alphabet = "abcdefghijklmnopqrstuvwxyz0123456789_"
cmap = font.getBestCmap()
wanted = {tuple(cmap[ord(c)] for c in name): name for name in names}
included = set()
for table in font["GSUB"].table.LookupList.Lookup[0].SubTable:
    ligatures = table.ExtSubTable.ligatures
    for first, entries in list(ligatures.items()):
        kept = [entry for entry in entries if (first, *entry.Component) in wanted]
        included.update(wanted[(first, *entry.Component)] for entry in kept)
        if kept:
            ligatures[first] = kept
        else:
            del ligatures[first]

subsetter = subset.Subsetter()
subsetter.populate(text=alphabet)
subsetter.subset(font)
font.save("src/keeper-symbols.woff2")
Path("src/keeper-symbols.json").write_text(json.dumps(sorted(included)) + "\n")
print(f"Kept {len(included)} symbols. Using full font for {sorted(names - included)}")
