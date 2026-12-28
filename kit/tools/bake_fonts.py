#!/usr/bin/env python3
"""Bake font atlases for kit/runtime/canvas.js (the head unit has no font
rasteriser available to apps, so glyphs are pre-rendered here at build time).

Output: kit/runtime/fonts/<family>.json  =  {"sizes": [{size, ascent, descent,
atlasW, atlasH, alpha: base64(zlib(8-bit alpha)), glyphs: {code: [x,y,w,h,ox,oy,adv]}}]}
ox/oy = glyph bitmap offset from (pen x, baseline y).

Needs Pillow (custom-apps/.venv). Free fonts only: the Ubuntu font family, and Barlow SemiBold (SIL OFL
1.1, https://github.com/google/fonts/tree/main/ofl/barlow) for the gear on Redline's M layouts.

  python3 bake_fonts.py              every family
  python3 bake_fonts.py gear_barlow  only the families named
  FONTDIR=/path/to/ttfs python3 ...  where the .ttf files are (default: the Ubuntu fonts' folder)

An app that shows names and texts of the user's own (Movies: films, subtitles) carries wider atlases in its own
fonts/ folder (fonts.js uses them for a text the usual atlas has not every letter of):

  OUT=../../apps/movies/fonts python3 bake_fonts.py wide wide_bold      (needs python3-fonttools too, and
  fonts-dejavu-core for the music notes, which the Ubuntu font has not)
"""
import base64, json, os, sys, zlib
from PIL import Image, ImageDraw, ImageFont

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.environ.get('OUT') or os.path.join(HERE, '..', 'runtime', 'fonts')
FONTDIR = os.environ.get('FONTDIR', '/usr/share/fonts/truetype/ubuntu')

TEXT = ''.join(chr(c) for c in range(32, 127)) + '°μ│·–—…×±²³€↑↓→←✓✕'
DIGITS = '0123456789.,:-+%°/ ' + 'kmhKMHrpmbarpsiVNCFgsxµRPDSWLOT'
GEAR = '0123456789NRPDSM-'
_span = lambda *r: ''.join(chr(c) for a, b in r for c in range(a, b + 1))
# Western, Central and Eastern European, Turkish, Greek and Cyrillic letters, typographic quotes, music notes
WIDE = TEXT + _span((0xA1, 0xAC), (0xAE, 0xFF), (0x100, 0x17F), (0x218, 0x21B), (0x386, 0x3CE), (0x400, 0x45F), (0x490, 0x491),
                    (0x2013, 0x2015), (0x2018, 0x201E), (0x2020, 0x2022), (0x2039, 0x203A)) + '\u1e9e\u2116\u2122'
NOTES = '\u266a\u266b'       # from DejaVu Sans
NOTEFONT = os.environ.get('NOTEFONT', '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf')

FAMILIES = {
    # family: (file, variation(wdth,wght) or None, [(size, charset)])
    'label': ('Ubuntu[wdth,wght].ttf', (85, 400), [(18, TEXT), (24, TEXT), (32, TEXT), (44, TEXT)]),
    'bold':  ('Ubuntu[wdth,wght].ttf', (85, 700), [(24, TEXT), (32, TEXT), (44, TEXT), (64, TEXT)]),
    'num':   ('Ubuntu[wdth,wght].ttf', (75, 500), [(40, TEXT), (64, DIGITS), (96, DIGITS), (150, DIGITS)]),
    'light': ('Ubuntu[wdth,wght].ttf', (85, 300), [(32, TEXT), (64, TEXT), (110, DIGITS)]),
    'gear':  ('Ubuntu[wdth,wght].ttf', (75, 700), [(200, GEAR), (300, GEAR)]),
    # not in the kit's own fonts folder: for an app's own (see above)
    'wide':  ('Ubuntu[wdth,wght].ttf', (85, 400), [(24, WIDE), (44, WIDE)]),
    'wide_bold': ('Ubuntu[wdth,wght].ttf', (85, 700), [(36, WIDE)]),
    'gear_barlow': ('Barlow-SemiBold.ttf', None, [(200, GEAR), (300, GEAR)]),
}


def load(fname, var, size):
    f = ImageFont.truetype(os.path.join(FONTDIR, fname), size)
    if var:
        try:
            f.set_variation_by_axes(list(var))
        except Exception as e:  # static font
            print('  (no variations:', e, ')')
    return f


def covered(fname, charset):
    """charset without the characters the font has no glyph for (it would draw them as empty boxes)."""
    from fontTools.ttLib import TTFont
    cmap = TTFont(os.path.join(FONTDIR, fname)).getBestCmap()
    return ''.join(c for c in charset if ord(c) in cmap)


def bake(fname, var, size, charset, notes=''):
    main = font = load(fname, var, size)
    ascent, descent = font.getmetrics()
    glyphs, imgs = {}, []
    for ch in dict.fromkeys(charset + notes):
        font = main if ch not in notes else ImageFont.truetype(NOTEFONT, size)
        try:
            bbox = font.getbbox(ch, anchor='ls')       # relative to baseline
        except Exception:
            continue
        adv = font.getlength(ch)
        w, h = max(0, bbox[2] - bbox[0]), max(0, bbox[3] - bbox[1])
        if w and h:
            im = Image.new('L', (w, h), 0)
            ImageDraw.Draw(im).text((-bbox[0], -bbox[1]), ch, font=font, fill=255, anchor='ls')
        else:
            im = None
        imgs.append((ch, im, bbox, adv))
    # shelf-pack
    W = 1024
    x = y = rowh = 0
    place = {}
    for ch, im, bbox, adv in imgs:
        if im is None:
            place[ch] = (0, 0, 0, 0)
            continue
        if x + im.width > W:
            x, y, rowh = 0, y + rowh + 1, 0
        place[ch] = (x, y, im.width, im.height)
        x += im.width + 1
        rowh = max(rowh, im.height)
    H = y + rowh + 1
    atlas = Image.new('L', (W, H), 0)
    for ch, im, bbox, adv in imgs:
        px, py, pw, ph = place[ch]
        if im is not None:
            atlas.paste(im, (px, py))
        glyphs[ord(ch)] = [px, py, pw, ph, bbox[0], bbox[1], round(adv, 2)]
    return {'size': size, 'ascent': ascent, 'descent': descent, 'atlasW': W, 'atlasH': H,
            'alpha': base64.b64encode(zlib.compress(atlas.tobytes(), 9)).decode(), 'glyphs': glyphs}


def main():
    os.makedirs(OUT, exist_ok=True)
    only = sys.argv[1:]
    for fam, (fname, var, sizes) in FAMILIES.items():
        if (only and fam not in only) or (not only and fam.startswith('wide')):
            continue
        extra = {}
        if fam.startswith('wide'):
            sizes = [(s, covered(fname, cs)) for s, cs in sizes]
            extra = {'cacheKey': fam + '1'}
        data = {'family': fam, 'source': fname, **extra, 'sizes': [bake(fname, var, s, cs, NOTES if extra else '') for s, cs in sizes]}
        p = os.path.join(OUT, fam + '.json')
        json.dump(data, open(p, 'w', encoding='utf-8', newline='\n'), separators=(',', ':'))
        print(f'{fam}: {[s for s, _ in sizes]} -> {os.path.getsize(p) // 1024} KiB')


if __name__ == '__main__':
    main()
