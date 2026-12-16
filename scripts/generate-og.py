#!/usr/bin/env python3
"""
Render the BlazeZoneX social card (Open Graph / Twitter) as public/og.png.

The card mirrors the home stage: a black field where code characters gather into
flowers, the BlazeZoneX wordmark dead centre, and the tagline underneath.

Reproducible on purpose — the flower layout uses a fixed seed, so regenerating
gives the same card. Fonts are read from `--fonts` (IBM Plex Sans + IBM Plex
Mono, both *Complete* TTFs) and are NOT vendored into the repository: only the
rendered PNG is committed.

    pip install pillow
    python3 scripts/generate-og.py --fonts /path/to/plex/ttf --out public/og.png
"""

from __future__ import annotations

import argparse
import math
import random
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

W, H = 1200, 630
SS = 2  # supersampling factor: render big, downsample for crisp hairlines

BG = (0, 0, 0)
WHITE = (255, 255, 255)
MUTED = (161, 161, 166)
DIM = (110, 110, 115)
LINE = (255, 255, 255, 34)

GLYPHS = list("{}[]<>/\\;:=+*01#%&@~^|$")
TINTS = [(255, 255, 255), (226, 228, 240), (203, 209, 255)]


def load(fonts: Path, name: str, size: int) -> ImageFont.FreeTypeFont:
    return ImageFont.truetype(str(fonts / name), size)


# --------------------------------------------------------------------- flowers


def petal_points(radius: float, petals: int, spin: float, rng: random.Random):
    """Same geometry as src/lib/code-flowers-engine.ts (x, y, scale)."""
    points = []
    petal_length = radius * 0.46
    petal_width = radius * 0.21
    per_petal = max(8, round((math.pi * (petal_length + petal_width)) / (radius * 0.045 + 3.2)))

    for p in range(petals):
        angle = spin + (p / petals) * math.tau + (rng.random() - 0.5) * 0.16
        ux, uy = math.cos(angle), math.sin(angle)
        vx, vy = -uy, ux
        cx, cy = ux * radius * 0.58, uy * radius * 0.58
        for i in range(per_petal):
            theta = (i / per_petal) * math.tau
            jitter = 0.9 + rng.random() * 0.2
            lx = math.cos(theta) * petal_length * jitter
            ly = math.sin(theta) * petal_width * jitter
            points.append((cx + ux * lx + vx * ly, cy + uy * lx + vy * ly))

    stamens = max(10, round(radius / 5))
    for i in range(stamens):
        theta = (i / stamens) * math.tau * 1.6
        r = radius * (0.06 + (i / stamens) * 0.14)
        points.append((math.cos(theta) * r, math.sin(theta) * r))

    return points


def draw_flowers(base: Image.Image, fonts: Path, rng: random.Random) -> None:
    layer = Image.new("RGBA", base.size, (0, 0, 0, 0))
    draw = ImageDraw.Draw(layer)

    # (centre x, centre y, radius, petals, spin, opacity)
    blooms = [
        (0.02, 0.74, 0.32, 6, 0.6, 1.0),
        (0.99, 0.22, 0.29, 7, 2.1, 0.9),
        (0.78, 1.06, 0.24, 5, 4.0, 0.7),
        (0.22, 0.0, 0.21, 6, 1.1, 0.65),
        (0.50, 1.10, 0.17, 5, 3.3, 0.55),
    ]

    for fx, fy, fr, petals, spin, opacity in blooms:
        cx = fx * W * SS
        cy = fy * H * SS
        radius = fr * min(W, H) * SS
        glyph_font = load(fonts, "IBMPlexMono-Regular.ttf", max(9, int(radius * 0.075)))
        glyph_font_light = load(fonts, "IBMPlexMono-Light.ttf", max(9, int(radius * 0.075)))

        for x, y in petal_points(radius, petals, spin, rng):
            glyph = GLYPHS[rng.randrange(len(GLYPHS))]
            tint = TINTS[rng.randrange(len(TINTS))]
            alpha = int(255 * opacity * (0.2 + rng.random() * 0.32))
            font = glyph_font_light if rng.random() < 0.45 else glyph_font
            draw.text((cx + x, cy + y), glyph, font=font, fill=(*tint, alpha), anchor="mm")

    base.alpha_composite(layer)


def add_glow(base: Image.Image) -> None:
    """Soft top glow + centre scrim, matching the site's background and stage."""
    small = Image.new("L", (150, 80))
    px = small.load()
    for y in range(80):
        for x in range(150):
            nx = (x / 149 - 0.5) * 2
            ny = (y / 79 - 0.5) * 2
            top = max(0.0, 1 - (math.hypot(nx * 0.7, (ny + 0.9) * 1.1))) ** 2
            centre = max(0.0, 1 - math.hypot(nx * 0.56, ny * 0.84) / 1.06) ** 1.7
            px[x, y] = int(min(255, top * 46 + centre * 118))
    scrim = small.resize(base.size, Image.BICUBIC)
    black = Image.new("RGBA", base.size, (0, 0, 0, 255))
    black.putalpha(scrim)
    base.alpha_composite(black)


# ------------------------------------------------------------------------ type


def tracked_text(
    draw: ImageDraw.ImageDraw,
    xy: tuple[float, float],
    text: str,
    font: ImageFont.FreeTypeFont,
    fill,
    tracking: float = 0.0,
    stroke_width: int = 0,
    stroke_fill=None,
) -> float:
    """Draw centred-ish text one glyph at a time so letter-spacing is possible."""
    widths = [draw.textlength(ch, font=font) for ch in text]
    total = sum(widths) + tracking * (len(text) - 1)
    x, y = xy[0] - total / 2, xy[1]
    for ch, width in zip(text, widths):
        draw.text(
            (x, y),
            ch,
            font=font,
            fill=fill,
            anchor="ls",
            stroke_width=stroke_width,
            stroke_fill=stroke_fill,
        )
        x += width + tracking
    return total


def compose(fonts: Path, rng: random.Random) -> Image.Image:
    base = Image.new("RGBA", (W * SS, H * SS), (*BG, 255))
    add_glow(base)
    draw_flowers(base, fonts, rng)

    draw = ImageDraw.Draw(base, "RGBA")
    s = SS

    eyebrow_font = load(fonts, "IBMPlexSans-Medium.ttf", 19 * s)
    eyebrow = "ORIGINAL-QUALITY TRANSFER"
    track = 4.4 * s
    width = sum(draw.textlength(c, font=eyebrow_font) for c in eyebrow) + track * (len(eyebrow) - 1)
    dot_x = W * s / 2 - width / 2 - 20 * s
    draw.ellipse(
        [dot_x - 3.4 * s, 74 * s - 3.4 * s, dot_x + 3.4 * s, 74 * s + 3.4 * s],
        fill=(255, 255, 255, 210),
    )
    tracked_text(draw, (W * s / 2 + 7 * s, 82 * s), eyebrow, eyebrow_font, (*DIM, 255), tracking=track)

    # wordmark: bold "Blaze" · hairline "Zone" · outlined italic "X"
    size = 168 * s
    bold = load(fonts, "IBMPlexSans-Bold.ttf", size)
    hair = load(fonts, "IBMPlexSans-ExtraLight.ttf", size)
    italic = load(fonts, "IBMPlexSans-LightItalic.ttf", size)
    tracking = -9 * s

    parts = [
        ("Blaze", bold, (*WHITE, 255), 0, None),
        ("Zone", hair, (214, 214, 222, 255), 0, None),
        ("X", italic, (0, 0, 0, 0), int(2.1 * s), (255, 255, 255, 235)),
    ]
    widths = []
    for text, font, _fill, _stroke, _sfill in parts:
        widths.append(sum(draw.textlength(c, font=font) for c in text) + tracking * (len(text) - 1))
    gap_before_x = 0.055 * size
    total = sum(widths) + tracking * (len(parts) - 1) + gap_before_x

    x = W * s / 2 - total / 2
    baseline = 350 * s
    for (text, font, fill, stroke, stroke_fill), part_width in zip(parts, widths):
        for ch in text:
            draw.text(
                (x, baseline),
                ch,
                font=font,
                fill=fill,
                anchor="ls",
                stroke_width=stroke,
                stroke_fill=stroke_fill,
            )
            x += draw.textlength(ch, font=font) + tracking
        x += tracking
        if text.startswith("Z"):
            x += gap_before_x
        del part_width

    tagline_font = load(fonts, "IBMPlexSans-Regular.ttf", 33 * s)
    tracked_text(
        draw,
        (W * s / 2, 452 * s),
        "Your clips. Full quality. No compromise.",
        tagline_font,
        (*MUTED, 255),
        tracking=0.4 * s,
    )

    rule_y = 512 * s
    draw.line([(W * s / 2 - 220 * s, rule_y), (W * s / 2 + 220 * s, rule_y)], fill=LINE, width=max(1, round(1.1 * s)))

    foot_font = load(fonts, "IBMPlexSans-Medium.ttf", 16 * s)
    tracked_text(
        draw,
        (W * s / 2, 556 * s),
        "400 MB LIVE  ·  12 H SELF-DESTRUCT  ·  SHA-256 VERIFIED",
        foot_font,
        (*DIM, 255),
        tracking=3.6 * s,
    )

    return base.convert("RGB").resize((W, H), Image.LANCZOS)


def main() -> None:
    parser = argparse.ArgumentParser(description="Render the BlazeZoneX social card.")
    parser.add_argument("--fonts", type=Path, required=True, help="directory holding the IBM Plex TTFs")
    parser.add_argument("--out", type=Path, default=Path("public/og.png"))
    parser.add_argument("--seed", type=int, default=20261216)
    args = parser.parse_args()

    card = compose(args.fonts, random.Random(args.seed))
    args.out.parent.mkdir(parents=True, exist_ok=True)
    card.save(args.out, "PNG", optimize=True)
    print(f"wrote {args.out} ({card.width}x{card.height})")


if __name__ == "__main__":
    main()
