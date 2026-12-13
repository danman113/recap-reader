"""Build every app icon from one drawing: art/icon.png (a transparent PNG, ideally 2048 px square).

    pip install pillow
    python3 scripts/icons.py

Writes the Android launcher icons (adaptive, legacy square and round, and the monochrome layer that
Android 13+ uses for themed icons) and the web icons in public/. Rerun it after changing the drawing.
"""
from pathlib import Path

from PIL import Image, ImageChops, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
SOURCE = ROOT / 'art' / 'icon.png'
RES = ROOT / 'android' / 'app' / 'src' / 'main' / 'res'
PUBLIC = ROOT / 'public'
BACKGROUND = (0xF4, 0xEC, 0xD8, 255)  # the sepia paper colour; also ic_launcher_background.xml
DENSITIES = {'mdpi': 1, 'hdpi': 1.5, 'xhdpi': 2, 'xxhdpi': 3, 'xxxhdpi': 4}

art = Image.open(SOURCE).convert('RGBA')
art = art.crop(art.getchannel('A').getbbox())


def place(size, height, background=None):
    """The drawing, `height` (a fraction of `size`) tall, centred on a square canvas."""
    canvas = Image.new('RGBA', (size, size), background or (0, 0, 0, 0))
    h = round(size * height)
    w = round(art.width * h / art.height)
    canvas.alpha_composite(art.resize((w, h), Image.LANCZOS), ((size - w) // 2, (size - h) // 2))
    return canvas


def masked(img, radius):
    """Round the corners (radius as a fraction of the side; 0.5 gives a circle), drawn 4x then reduced."""
    big = img.width * 4
    mask = Image.new('L', (big, big), 0)
    ImageDraw.Draw(mask).rounded_rectangle((0, 0, big - 1, big - 1), radius=round(big * radius), fill=255)
    out = img.copy()
    out.putalpha(ImageChops.multiply(img.getchannel('A'), mask.resize(img.size, Image.LANCZOS)))
    return out


def monochrome(img):
    """Themed-icon layer: the book's silhouette, with its light parts (face, pages) cut out."""
    light = img.convert('L').point(lambda v: 255 if v < 170 else max(0, 255 - (v - 170) * 6))
    out = Image.new('RGBA', img.size, (255, 255, 255, 0))
    out.putalpha(ImageChops.multiply(img.getchannel('A'), light))
    return out


# Android adaptive icon: a 108 dp layer, of which launchers show the middle 72 dp, and only a 66 dp
# circle is safe from every mask. At 0.53 the book's corners reach just past 66 dp but stay inside the
# 72 dp circle that even round launchers show.
FOREGROUND = 0.53
for name, scale in DENSITIES.items():
    folder = RES / f'mipmap-{name}'
    layer = round(108 * scale)
    fg = place(layer, FOREGROUND)
    fg.save(folder / 'ic_launcher_foreground.png', optimize=True)
    monochrome(fg).save(folder / 'ic_launcher_monochrome.png', optimize=True)
    # Pre-Android 8 launchers: the visible 72 dp of the composed icon, as a rounded square and a circle.
    full = place(layer, FOREGROUND, BACKGROUND)
    edge = (layer - round(72 * scale)) // 2
    legacy = full.crop((edge, edge, layer - edge, layer - edge)).resize((round(48 * scale),) * 2, Image.LANCZOS)
    masked(legacy, 0.18).save(folder / 'ic_launcher.png', optimize=True)
    masked(legacy, 0.5).save(folder / 'ic_launcher_round.png', optimize=True)

# Web: the tab icon, the install icons, and the maskable one (whose safe zone is the middle 80% circle).
place(64, 0.94).save(PUBLIC / 'favicon.png', optimize=True)
for size in (192, 512):
    masked(place(size, 0.74, BACKGROUND), 0.22).save(PUBLIC / f'icon-{size}.png', optimize=True)
place(512, 0.62, BACKGROUND).save(PUBLIC / 'icon-maskable-512.png', optimize=True)
place(180, 0.66, BACKGROUND).save(PUBLIC / 'apple-touch-icon.png', optimize=True)
print('icons written')
