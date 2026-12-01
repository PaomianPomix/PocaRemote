#!/usr/bin/env python3
"""Regenerate every PocaRemote brand icon from one source raster.

The only hand-made asset is ``assets/branding/source/poca-mark.png``. Everything
else (vector mark, tile icon, Windows ICO, tray bitmap, web/PWA icons, Android
launcher mipmaps) is derived here so the brand cannot drift between the Windows
host, the Android client and the docs. Run ``python tools/generate-icons.py``
after touching the source art, and ``python tools/generate-icons.py --check`` in
CI to prove the committed outputs still match it.

Pipeline:
  1. classify source pixels against the three flat palette colors (paper, brand
     green, brand orange) and keep the two ink masks;
  2. trace each mask into closed loops (unit-edge boundary graph, sharpest-right
     rule at diagonal pinches) so holes survive;
  3. simplify the pixel staircase with Ramer-Douglas-Peucker; arcs stay as
     polylines that remain smooth well past 512 px;
  4. emit SVG paths and rasterize the same polygons at every size (even-odd
     scanline at 4x-64x supersampling, box-filtered down), so PNG/ICO pixels are
     exactly the SVG geometry and flat fills stay halo-free on transparency.

Exit codes: 0 ok, 1 generated output differs from disk (--check).
"""

from __future__ import annotations

import argparse
import hashlib
import io
import math
import struct
import sys
from pathlib import Path

import numpy as np
from PIL import Image

# Windows 控制台默认 cp1252；中文提示会抛 UnicodeEncodeError，统一按 UTF-8 输出。
for stream in (sys.stdout, sys.stderr):
    try:
        stream.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass

ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / "assets" / "branding" / "source" / "poca-mark.png"
BRANDING = ROOT / "assets" / "branding"
WEB_PUBLIC = ROOT / "host" / "poca-console" / "web" / "public"
CONSOLE_BRAND = ROOT / "host" / "poca-console" / "brand"
SERVER_PANEL = ROOT / "server" / "internal" / "panel" / "static"

# Flat palette measured from the source art (mode colors, not averages).
PAPER = (255, 255, 255)
GREEN = (130, 203, 110)
ORANGE = (255, 120, 80)

GREEN_HEX = "#82cb6e"
ORANGE_HEX = "#ff7850"
PAPER_HEX = "#ffffff"
COLORS = {"green": GREEN, "orange": ORANGE}

# The art is used as-is: no invented backing plate, no recolouring. Transparent
# canvases keep the original white paper only where a platform demands an opaque
# square (Android legacy launcher icons, maskable web icons).
MARK_PADDING = 0.860         # transparent icons: bbox / canvas edge
WHITE_MARK = 0.745           # white-backed tiles: a little more breathing room
MASKABLE_MARK = 0.600        # inside the maskable safe zone (80% circle)
FOREGROUND_MARK = 0.600      # Android adaptive foreground safe zone (66 of 108)
RADIUS = 0.204               # rounded-corner radius, only for backed tiles

ICO_SIZES = (16, 20, 24, 32, 40, 48, 64, 128, 256)
WEB_SIZES = (16, 32, 48, 64, 96, 128, 192, 256, 384, 512)
ANDROID_DENSITIES = {
    "mdpi": (48, 108),
    "hdpi": (72, 162),
    "xhdpi": (96, 216),
    "xxhdpi": (144, 324),
    "xxxhdpi": (192, 432),
}


# --------------------------------------------------------------------------- #
# tracing
# --------------------------------------------------------------------------- #
def classify(rgb: np.ndarray) -> dict[str, np.ndarray]:
    """Split the source into brand-color masks by nearest palette entry."""
    palette = np.array([PAPER, GREEN, ORANGE], dtype=np.int32)
    dist = ((rgb[:, :, None, :].astype(np.int32) - palette[None, None, :, :]) ** 2).sum(axis=3)
    nearest = dist.argmin(axis=2)
    return {"green": nearest == 1, "orange": nearest == 2, "paper": nearest == 0}


def boundary_edges(mask: np.ndarray) -> dict[tuple[int, int], list[tuple[int, int]]]:
    """Oriented unit edges of the mask boundary, interior on the right."""
    padded = np.pad(mask, 1, constant_values=False)
    up = ~padded[0:-2, 1:-1]
    down = ~padded[2:, 1:-1]
    left = ~padded[1:-1, 0:-2]
    right = ~padded[1:-1, 2:]
    ys, xs = np.nonzero(padded[1:-1, 1:-1])

    edges: dict[tuple[int, int], list[tuple[int, int]]] = {}
    for selector, start, end in (
        (up, lambda x, y: (x, y), lambda x, y: (x + 1, y)),
        (right, lambda x, y: (x + 1, y), lambda x, y: (x + 1, y + 1)),
        (down, lambda x, y: (x + 1, y + 1), lambda x, y: (x, y + 1)),
        (left, lambda x, y: (x, y + 1), lambda x, y: (x, y)),
    ):
        sel = selector[ys, xs]
        for x, y in zip(xs[sel].tolist(), ys[sel].tolist()):
            edges.setdefault(start(x, y), []).append(end(x, y))
    return edges


def walk_loops(edges: dict[tuple[int, int], list[tuple[int, int]]]) -> list[list[tuple[int, int]]]:
    """Chain oriented edges into closed loops; sharpest-right turn at pinches."""
    unused = {start: list(ends) for start, ends in edges.items()}
    loops: list[list[tuple[int, int]]] = []
    while True:
        start = next((v for v, ends in unused.items() if ends), None)
        if start is None:
            return loops
        loop = [start]
        cur = start
        nxt = unused[start].pop()
        prev = (nxt[0] - cur[0], nxt[1] - cur[1])
        while nxt != start:
            loop.append(nxt)
            cur = nxt
            candidates = unused.get(cur) or []
            if not candidates:
                break
            best, best_turn = 0, None
            for index, cand in enumerate(candidates):
                step = (cand[0] - cur[0], cand[1] - cur[1])
                turn = math.atan2(prev[0] * step[1] - prev[1] * step[0], prev[0] * step[0] + prev[1] * step[1])
                if best_turn is None or turn < best_turn:
                    best_turn, best = turn, index
            nxt = candidates.pop(best)
            prev = (nxt[0] - cur[0], nxt[1] - cur[1])
        if len(loop) > 2:
            loops.append(loop)


def _rdp(points: np.ndarray, eps: float) -> np.ndarray:
    """Ramer-Douglas-Peucker on an open polyline."""
    if len(points) < 3:
        return points
    start, end = points[0], points[-1]
    span = end - start
    norm = math.hypot(span[0], span[1])
    if norm == 0:
        dist = np.hypot(*(points - start).T)
    else:
        dist = np.abs(span[0] * (points[:, 1] - start[1]) - span[1] * (points[:, 0] - start[0])) / norm
    index = int(dist.argmax())
    if dist[index] <= eps:
        return np.array([start, end])
    left = _rdp(points[: index + 1], eps)
    right = _rdp(points[index:], eps)
    return np.vstack([left[:-1], right])


def simplify(loop: list[tuple[int, int]], eps: float) -> np.ndarray:
    """Close and simplify one traced loop, starting at its farthest vertex."""
    pts = np.array(loop, dtype=np.float64)
    centroid = pts.mean(axis=0)
    anchor = int(np.hypot(*(pts - centroid).T).argmax())
    pts = np.roll(pts, -anchor, axis=0)
    return _rdp(np.vstack([pts, pts[:1]]), eps)[:-1]


def trace(mask: np.ndarray, eps: float) -> list[np.ndarray]:
    return [simplify(loop, eps) for loop in walk_loops(boundary_edges(mask))]


# --------------------------------------------------------------------------- #
# rasterizing
# --------------------------------------------------------------------------- #
def scanline_fill(loops: list[np.ndarray], width: int, height: int) -> np.ndarray:
    """Even-odd scanline fill with pixel-center sampling (no PIL fill rules)."""
    rows = np.arange(height, dtype=np.float64) + 0.5
    diff = np.zeros((height, width + 1), dtype=np.int32)
    for loop in loops:
        pts = np.vstack([loop, loop[:1]])
        x0, y0 = pts[:-1, 0], pts[:-1, 1]
        x1, y1 = pts[1:, 0], pts[1:, 1]
        keep = y0 != y1
        x0, y0, x1, y1 = x0[keep], y0[keep], x1[keep], y1[keep]
        if not len(x0):
            continue
        low = np.minimum(y0, y1)[:, None]
        high = np.maximum(y0, y1)[:, None]
        span = (rows[None, :] > low) & (rows[None, :] <= high)
        if not span.any():
            continue
        slope = (x1 - x0) / (y1 - y0)
        xs = x0[:, None] + (rows[None, :] - y0[:, None]) * slope[:, None]
        edge_idx, row_idx = np.nonzero(span)
        cross = xs[edge_idx, row_idx]
        cols = np.ceil(cross - 0.5).astype(np.int64)
        cols = np.clip(cols, 0, width)
        np.add.at(diff, (row_idx, cols), 1)
    parity = np.cumsum(diff, axis=1)[:, :width] & 1
    return parity.astype(bool)


def rounded_tile_mask(size: int, radius: float) -> np.ndarray:
    """Anti-aliasing is handled by supersampling; here the tile is hard-edged."""
    grid = (np.arange(size, dtype=np.float64) + 0.5) / size
    u = grid[None, :] - 0.5
    v = grid[:, None] - 0.5
    half = 0.5 - radius
    qx = np.abs(u) - half
    qy = np.abs(v) - half
    outside = np.hypot(np.maximum(qx, 0), np.maximum(qy, 0))
    inside = np.minimum(np.maximum(qx, qy), 0)
    return (outside + inside - radius) <= 0


def downsample(rgba: np.ndarray, size: int, ss: int) -> Image.Image:
    """Block-average a supersampled RGBA array and un-premultiply."""
    block = rgba.reshape(size, ss, size, ss, 4).mean(axis=(1, 3))
    alpha = block[:, :, 3:4]
    rgb = np.divide(
        block[:, :, :3] * 255.0,
        np.maximum(alpha, 1e-6),
        out=np.zeros_like(block[:, :, :3]),
        where=alpha > 0,
    )
    out = np.concatenate([np.clip(rgb, 0, 255), np.clip(alpha, 0, 255)], axis=2).round().astype(np.uint8)
    return Image.fromarray(out, "RGBA")


def supersample(size: int) -> int:
    return max(4, math.ceil(1024 / size))


def mark_bbox(loops_by_color: dict[str, list[np.ndarray]]) -> tuple[float, float, float, float]:
    xs = np.concatenate([loop[:, 0] for loops in loops_by_color.values() for loop in loops])
    ys = np.concatenate([loop[:, 1] for loops in loops_by_color.values() for loop in loops])
    return float(xs.min()), float(ys.min()), float(xs.max()), float(ys.max())


def fit(loops_by_color: dict[str, list[np.ndarray]], size: int, fraction: float) -> tuple[float, float, float]:
    """Scale/translate so the mark's bounding box covers ``fraction`` of the canvas."""
    x0, y0, x1, y1 = mark_bbox(loops_by_color)
    scale = fraction * size / max(x1 - x0, y1 - y0)
    cx, cy = (x0 + x1) / 2, (y0 + y1) / 2
    return scale, size / 2 - scale * cx, size / 2 - scale * cy


def render(
    loops_by_color: dict[str, list[np.ndarray]],
    size: int,
    fraction: float,
    background: tuple[int, int, int] | None,
    radius: float = 0.0,
) -> Image.Image:
    """Composite the mark (optionally on a rounded tile) at ``size`` px."""
    ss = supersample(size)
    n = size * ss
    scale, dx, dy = fit(loops_by_color, size, fraction)
    rgba = np.zeros((n, n, 4), dtype=np.float64)
    base = np.ones((n, n), dtype=bool)
    if background is not None:
        base = rounded_tile_mask(n, radius)
        rgba[base, :3] = np.array(background, dtype=np.float64)
        rgba[base, 3] = 255
    for name, loops in loops_by_color.items():
        layer = scanline_fill([(loop * scale + (dx, dy)) * ss for loop in loops], n, n)
        mask = layer & base
        rgba[mask, :3] = np.array(COLORS[name], dtype=np.float64)
        rgba[mask, 3] = 255
    return downsample(rgba, size, ss)


# --------------------------------------------------------------------------- #
# svg
# --------------------------------------------------------------------------- #
def fmt(value: float) -> str:
    text = f"{value:.1f}"
    return text[:-2] if text.endswith(".0") else text


def path_data(
    loops_by_color: dict[str, list[np.ndarray]],
    scale: float = 1.0,
    dx: float = 0.0,
    dy: float = 0.0,
) -> dict[str, str]:
    out = {}
    for name, loops in loops_by_color.items():
        parts = []
        for loop in loops:
            xy = loop * scale + (dx, dy)
            parts.append("M" + " L".join(f"{fmt(x)} {fmt(y)}" for x, y in xy) + "Z")
        out[name] = " ".join(parts)
    return out


def svg_mark(loops_by_color: dict[str, list[np.ndarray]], width: float, height: float) -> str:
    data = path_data(loops_by_color)
    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {fmt(width)} {fmt(height)}" '
        f'width="{fmt(width)}" height="{fmt(height)}" role="img" aria-label="PocaRemote">\n'
        f"  <title>PocaRemote</title>\n"
        f'  <path fill="{GREEN_HEX}" fill-rule="evenodd" d="{data["green"]}"/>\n'
        f'  <path fill="{ORANGE_HEX}" fill-rule="evenodd" d="{data["orange"]}"/>\n'
        f"</svg>\n"
    )


def svg_icon(
    loops_by_color: dict[str, list[np.ndarray]],
    size: int,
    fraction: float,
    background_hex: str | None = None,
    radius: float = 0.0,
) -> str:
    """Square icon: the untouched mark, optionally over a plain backing plate."""
    scale, dx, dy = fit(loops_by_color, size, fraction)
    data = path_data(loops_by_color, scale, dx, dy)
    plate = ""
    if background_hex is not None:
        r = fmt(round(size * radius, 1)) if radius else "0"
        plate = f'  <rect width="{size}" height="{size}" rx="{r}" ry="{r}" fill="{background_hex}"/>\n'
    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {size} {size}" width="{size}" height="{size}" '
        f'role="img" aria-label="PocaRemote">\n'
        f"  <title>PocaRemote</title>\n"
        f"{plate}"
        f'  <path fill="{GREEN_HEX}" fill-rule="evenodd" d="{data["green"]}"/>\n'
        f'  <path fill="{ORANGE_HEX}" fill-rule="evenodd" d="{data["orange"]}"/>\n'
        f"</svg>\n"
    )


# --------------------------------------------------------------------------- #
# outputs
# --------------------------------------------------------------------------- #
class Writer:
    """Track generated bytes so --check can diff them against the worktree."""

    def __init__(self, check: bool) -> None:
        self.check = check
        self.drift: list[Path] = []
        self.written = 0

    def write(self, path: Path, data: bytes) -> None:
        self.written += 1
        if path.is_file() and same_content(path, data):
            return
        if self.check:
            self.drift.append(path)
            return
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)

    def png(self, path: Path, image: Image.Image) -> None:
        buffer = io.BytesIO()
        image.save(buffer, format="PNG", optimize=True)
        self.write(path, buffer.getvalue())


def ico_frames(data: bytes) -> list[Image.Image]:
    """Decode the PNG frames of an .ico written by :func:`ico_bytes`."""
    count = struct.unpack_from("<H", data, 4)[0]
    frames = []
    for index in range(count):
        size, offset = struct.unpack_from("<II", data, 6 + 16 * index + 8)
        frames.append(Image.open(io.BytesIO(data[offset:offset + size])).convert("RGBA"))
    return frames


def same_pixels(left: Image.Image, right: Image.Image) -> bool:
    return left.size == right.size and np.array_equal(np.array(left.convert("RGBA")), np.array(right.convert("RGBA")))


def same_content(path: Path, data: bytes) -> bool:
    """Compare by decoded pixels for rasters, by bytes for text.

    PNG/ICO bytes depend on the local zlib build, so a byte comparison would
    fail on a different Pillow/zlib version even when the artwork is identical;
    what must stay reproducible is the pixels (which encode the traced geometry).
    """
    suffix = path.suffix.lower()
    try:
        if suffix == ".ico":
            existing = ico_frames(path.read_bytes())
            candidate = ico_frames(data)
            return len(existing) == len(candidate) and all(same_pixels(a, b) for a, b in zip(existing, candidate))
        if suffix == ".png":
            existing = Image.open(path)
            existing.load()
            candidate = Image.open(io.BytesIO(data))
            candidate.load()
            return same_pixels(existing, candidate)
    except Exception:
        return False
    return path.read_bytes() == data


def ico_bytes(frames: list[Image.Image]) -> bytes:
    """Build a multi-resolution .ico holding the given frames verbatim."""
    images = []
    for frame in frames:
        buffer = io.BytesIO()
        frame.save(buffer, format="PNG", optimize=True)
        images.append((frame.width, frame.height, buffer.getvalue()))
    header = struct.pack("<HHH", 0, 1, len(images))
    offset = 6 + 16 * len(images)
    directory, payload = b"", b""
    for width, height, data in images:
        directory += struct.pack(
            "<BBBBHHII",
            0 if width >= 256 else width,
            0 if height >= 256 else height,
            0,
            0,
            1,
            32,
            len(data),
            offset,
        )
        offset += len(data)
        payload += data
    return header + directory + payload


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="fail when committed icons are stale")
    parser.add_argument("--eps", type=float, default=1.15, help="RDP tolerance in source pixels")
    args = parser.parse_args()

    if not SOURCE.is_file():
        raise SystemExit(f"missing source art: {SOURCE}")
    image = Image.open(SOURCE).convert("RGB")
    masks = classify(np.array(image))

    # A lossless round trip proves every loop (and every hole) is chained right.
    for name in ("green", "orange"):
        rebuilt = scanline_fill(trace(masks[name], 0.0), image.width, image.height)
        if not np.array_equal(rebuilt, masks[name]):
            print(f"trace mismatch for {name}: {int((rebuilt != masks[name]).sum())} px", file=sys.stderr)
            return 1

    loops_by_color = {
        "green": trace(masks["green"], args.eps),
        "orange": trace(masks["orange"], args.eps),
    }

    writer = Writer(args.check)
    mark_svg = svg_mark(loops_by_color, image.width, image.height)
    icon_svg = svg_icon(loops_by_color, 512, MARK_PADDING)
    white_svg = svg_icon(loops_by_color, 512, WHITE_MARK, PAPER_HEX, RADIUS)
    maskable_svg = svg_icon(loops_by_color, 512, MASKABLE_MARK, PAPER_HEX, 0.0)

    def mark(size: int, fraction: float = MARK_PADDING, background=None, radius: float = 0.0) -> Image.Image:
        return render(loops_by_color, size, fraction, background, radius)

    # Canonical brand assets. Transparent everywhere the platform allows it; the
    # only white plates are the ones Android/iOS/PWA render as opaque squares.
    writer.write(BRANDING / "poca-mark.svg", mark_svg.encode())
    writer.write(BRANDING / "poca-icon.svg", icon_svg.encode())
    writer.write(BRANDING / "poca-icon-white.svg", white_svg.encode())
    writer.write(BRANDING / "poca-icon-maskable.svg", maskable_svg.encode())
    writer.write(BRANDING / "windows" / "poca.ico", ico_bytes([mark(size) for size in ICO_SIZES]))
    writer.png(BRANDING / "windows" / "poca-256.png", mark(256))
    writer.png(BRANDING / "windows" / "poca-tray-32.png", mark(32))

    favicon_ico = ico_bytes([mark(size) for size in (16, 32, 48)])
    writer.write(BRANDING / "web" / "favicon.svg", icon_svg.encode())
    writer.write(BRANDING / "web" / "favicon.ico", favicon_ico)
    for size in WEB_SIZES:
        writer.png(BRANDING / "web" / f"icon-{size}.png", mark(size))
    writer.png(BRANDING / "web" / "icon-180.png", mark(180, WHITE_MARK, PAPER, RADIUS))
    writer.png(BRANDING / "web" / "icon-maskable-512.png", mark(512, MASKABLE_MARK, PAPER))

    # Android: legacy launcher icons keep the source's white paper (launchers
    # draw legacy icons as opaque squares), adaptive foregrounds stay
    # transparent over res/values/ic_launcher_background (also white).
    for density, (legacy, foreground) in ANDROID_DENSITIES.items():
        directory = BRANDING / "android" / f"mipmap-{density}"
        writer.png(directory / "ic_launcher.png", mark(legacy, WHITE_MARK, PAPER, RADIUS))
        writer.png(directory / "ic_launcher_foreground.png", mark(foreground, FOREGROUND_MARK))
        writer.png(directory / "ic_pc_scut.png", mark(legacy, WHITE_MARK, PAPER, RADIUS))
        writer.png(directory / "ic_pc_scut_foreground.png", mark(foreground, FOREGROUND_MARK))

    # Consumer copies: the console serves web/public, the tray loads a bitmap.
    writer.write(WEB_PUBLIC / "favicon.svg", icon_svg.encode())
    writer.write(WEB_PUBLIC / "brand-icon.svg", icon_svg.encode())
    writer.write(WEB_PUBLIC / "favicon.ico", favicon_ico)
    writer.write(WEB_PUBLIC / "brand-mark.svg", mark_svg.encode())
    for size in (16, 32, 192, 512):
        writer.png(WEB_PUBLIC / f"icon-{size}.png", mark(size))
    writer.png(WEB_PUBLIC / "icon-180.png", mark(180, WHITE_MARK, PAPER, RADIUS))
    writer.png(WEB_PUBLIC / "icon-maskable-512.png", mark(512, MASKABLE_MARK, PAPER))
    writer.png(CONSOLE_BRAND / "poca-tray-32.png", mark(32))
    writer.write(SERVER_PANEL / "favicon.svg", icon_svg.encode())

    if writer.check:
        if writer.drift:
            print("stale generated icons (run python tools/generate-icons.py):", file=sys.stderr)
            for path in writer.drift:
                print(f"  {path.relative_to(ROOT).as_posix()}", file=sys.stderr)
            return 1
        print(f"icon outputs up to date ({writer.written} files)")
        return 0

    loops = sum(len(v) for v in loops_by_color.values())
    points = sum(len(loop) for v in loops_by_color.values() for loop in v)
    digest = hashlib.sha256(mark_svg.encode()).hexdigest()[:12]
    print(f"wrote {writer.written} files · {loops} loops · {points} points · mark sha256:{digest}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
