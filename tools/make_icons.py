"""Resize logo.png -> ext/icons/icon{16,32,48,128}.png

Usage: python chess-cheat/tools/make_icons.py [src]
Default src = chess-cheat/logo.png
"""
import os
import sys

from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = sys.argv[1] if len(sys.argv) > 1 else os.path.join(ROOT, "logo.png")
OUT = os.path.join(ROOT, "ext", "icons")
SIZES = (16, 32, 48, 128)

if not os.path.exists(SRC):
    sys.exit("missing source image: %s" % SRC)

im = Image.open(SRC).convert("RGBA")
w, h = im.size
if w != h:  # centre-crop to square
    s = min(w, h)
    im = im.crop(((w - s) // 2, (h - s) // 2, (w + s) // 2, (h + s) // 2))
    print("cropped %dx%d -> %dx%d" % (w, h, s, s))

os.makedirs(OUT, exist_ok=True)
for n in SIZES:
    im.resize((n, n), Image.LANCZOS).save(os.path.join(OUT, "icon%d.png" % n))
    print("wrote icons/icon%d.png" % n)
