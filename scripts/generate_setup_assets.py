#!/usr/bin/env python3
"""
Deterministic build-time visual asset generator for Zoar Setup (M6-01 Liquid Aurora).

Generates lightweight, zero-runtime-dependency visual assets bundled inside the
Zoar Setup graphical installer:
  1. 1440 seamlessly looping Liquid Aurora fluid samples (Dark & Light themes)
     inspired by folded glossy indigo/purple/lavender fluid with restrained
     rose-pink highlights.
  2. 24 perspective-projected 3D extruded & beveled Hidden Path emblem frames
     rendered directly from the untouched official zoar-hidden-path-color.svg
     (#403858 Deep Purple & #A99CD0 Lavender) using an exact Euclidean SDF and
     physically-inspired studio key + aurora rim lighting.

Runtime dependencies for Zoar Setup remain strictly standard Ubuntu Python 3 +
GTK4/GSK4 (PyGObject) — no numpy, PIL, OpenGL, or Blender required at runtime.
"""

from __future__ import annotations

import argparse
import io
import math
import pathlib
import sys
import xml.etree.ElementTree as ET
import zipfile

import numpy as np
from PIL import Image

import gi

gi.require_version("GdkPixbuf", "2.0")
from gi.repository import GdkPixbuf

PRODUCT_ROOT = pathlib.Path(__file__).resolve().parent.parent
LOGO_SVG = PRODUCT_ROOT / "branding" / "unofficial" / "content" / "zoar-hidden-path-color.svg"
ASSETS_DIR = PRODUCT_ROOT / "packaging" / "linux" / "setup" / "assets"

# Sample the continuous deformation at 60 Hz even during the slower 24 s
# ambient loop. Bake intermediate shapes, normals and lighting before encoding.
AURORA_FRAMES = 1440
AURORA_W = 340
AURORA_H = 260

LOGO3D_FRAMES = 24
LOGO3D_SS = 440  # 2x supersampled internal render
LOGO3D_OUT = 220


# ---------------------------------------------------------------------------
# 1. Seamless Periodic Liquid Aurora Fluid Generator
# ---------------------------------------------------------------------------
def _fbm_warp(
    x: np.ndarray,
    y: np.ndarray,
    ct: float,
    st: float,
    octaves: list[tuple[float, float, float, float, float, float]],
) -> np.ndarray:
    """Periodic multi-harmonic curl/FBM field that loops cleanly over [0, 2pi)."""
    out = np.zeros_like(x, dtype=np.float32)
    for fx, fy, amp, ph, tmul_c, tmul_s in octaves:
        arg = x * fx + y * fy + ph + ct * tmul_c + st * tmul_s
        out += amp * np.sin(arg)
    return out


def _palette_lerp(
    val: np.ndarray,
    stops: list[tuple[float, tuple[float, float, float]]],
) -> np.ndarray:
    """Piecewise smooth RGB gradient lookup over normalized [0, 1] field."""
    v = np.clip(val, 0.0, 1.0).astype(np.float32)
    rgb = np.zeros(v.shape + (3,), dtype=np.float32)
    for i in range(len(stops) - 1):
        p0, c0 = stops[i]
        p1, c1 = stops[i + 1]
        if i == len(stops) - 2:
            mask = (v >= p0) & (v <= p1)
        else:
            mask = (v >= p0) & (v < p1)
        if not np.any(mask):
            continue
        u = (v[mask] - p0) / max(1e-6, p1 - p0)
        # Smooth cubic interpolation for silky liquid transitions
        u = u * u * (3.0 - 2.0 * u)
        for ch in range(3):
            rgb[mask, ch] = c0[ch] + (c1[ch] - c0[ch]) * u
    return rgb


def render_liquid_aurora_frame(frame_idx: int, total_frames: int, dark: bool) -> Image.Image:
    """
    Synthesizes one frame of a seamless periodic Liquid Aurora fluid texture:
    multi-stage domain-warped organic liquid folds with layered depth, directional
    glossy reflections, and restrained pink/lavender highlights.
    """
    theta = math.tau * (frame_idx % total_frames) / total_frames
    # The first two harmonics interpolate the motion in domain space across
    # the entire loop. Evaluate the folds and their reflections at that phase
    # so intermediate frames actually move the surface and its highlights.
    ct = math.cos(theta)
    st = math.sin(theta)
    ct2 = math.cos(2.0 * theta)
    st2 = math.sin(2.0 * theta)

    xs = np.linspace(-1.85, 1.85, AURORA_W, dtype=np.float32)
    ys = np.linspace(-1.42, 1.42, AURORA_H, dtype=np.float32)
    X, Y = np.meshgrid(xs, ys)

    # First-stage broad swirling liquid currents (periodic in theta)
    qx = _fbm_warp(
        X, Y, ct, st,
        [
            (1.25, 0.95, 0.62, 0.3, 0.85, 0.40),
            (-1.05, 1.55, 0.40, 1.8, -0.50, 0.80),
            (2.25, -1.35, 0.20, 3.1, 0.65, -0.55),
        ],
    )
    qy = _fbm_warp(
        X, Y, ct, st,
        [
            (-1.10, 1.20, 0.60, 1.1, -0.45, 0.85),
            (1.70, 1.05, 0.38, 2.7, 0.80, 0.45),
            (-2.15, -1.50, 0.19, 4.4, -0.60, -0.50),
        ],
    )

    # Second-stage folded silk domain warp (sculpts rich marbled liquid folds like the PO reference)
    wx = X + 1.05 * qx + 0.16 * np.sin(Y * 2.2 + ct2 * 0.40)
    wy = Y + 1.05 * qy + 0.16 * np.cos(X * 2.0 + st2 * 0.40)

    rx = _fbm_warp(
        wx, wy, ct, st,
        [
            (1.85, -1.40, 0.50, 0.7, 0.70, -0.60),
            (1.25, 2.25, 0.34, 2.3, -0.65, 0.55),
            (-2.65, 1.70, 0.18, 4.0, 0.45, 0.70),
        ],
    )
    ry = _fbm_warp(
        wx, wy, ct, st,
        [
            (1.50, 1.90, 0.48, 1.6, -0.55, -0.65),
            (-2.20, 1.15, 0.32, 3.4, 0.75, 0.40),
            (2.45, -2.05, 0.17, 5.0, -0.40, 0.65),
        ],
    )

    # Multi-layered folded liquid marble height field (creates sweeping multi-band ribbons)
    fx = X + 1.18 * rx + 0.42 * qx
    fy = Y + 1.18 * ry + 0.42 * qy
    wave_a = np.sin(fx * 2.65 + fy * 1.95 + 0.55 * ct)
    wave_b = np.cos(fx * 1.95 - fy * 2.85 + 0.50 * st)
    wave_c = np.sin((fx * 1.35 + fy * 1.65) * 2.45 - 0.45 * ct + 0.40 * st)
    raw = 0.50 * wave_a + 0.32 * wave_b + 0.18 * wave_c
    # Secondary folded marble contour modulation for rich layered depth
    fold = 0.5 + 0.5 * np.sin(raw * 2.65 + 0.45 * (rx - ry))
    base_h = 0.5 + 0.5 * np.tanh(raw * 1.55)
    field = np.clip(0.58 * base_h + 0.42 * fold, 0.0, 1.0)

    # Compute surface normals from height field for glossy liquid reflections
    gy, gx = np.gradient(field)
    nx = -gx * 19.0
    ny = -gy * 19.0
    nz = np.ones_like(nx, dtype=np.float32)
    inv_len = 1.0 / np.sqrt(nx * nx + ny * ny + nz * nz)
    nx *= inv_len
    ny *= inv_len
    nz *= inv_len

    # Primary soft overhead-left reflection + secondary lavender rim reflection
    l1x, l1y, l1z = -0.40, -0.58, 0.71
    ndotl1 = np.clip(nx * l1x + ny * l1y + nz * l1z, 0.0, 1.0)
    spec1 = np.power(ndotl1, 6.5)

    l2x, l2y, l2z = 0.55, 0.32, 0.77
    ndotl2 = np.clip(nx * l2x + ny * l2y + nz * l2z, 0.0, 1.0)
    spec2 = np.power(ndotl2, 4.5)

    # Glossy ribbon crests & restrained orchid-pink highlights strictly along upper liquid folds
    ridge_lav = np.exp(-np.square((field - 0.68) / 0.11))
    ribbon_pink = np.exp(-np.square((field - 0.87) / 0.075)) * (0.45 + 0.55 * ndotl1)

    # Subtle radial depth vignette framing the central Hidden Path focal theater
    rad = np.sqrt((X * 0.52) ** 2 + (Y * 0.64) ** 2)
    vignette = np.clip(1.0 - 0.34 * np.power(rad, 1.9), 0.58, 1.0)

    if dark:
        stops = [
            (0.00, (0.022, 0.016, 0.068)),  # Midnight obsidian-indigo trough
            (0.20, (0.055, 0.042, 0.245)),  # Deep electric royal indigo
            (0.42, (0.145, 0.105, 0.485)),  # Rich luminous indigo-violet fold
            (0.60, (0.275, 0.215, 0.520)),  # Zoar Deep Purple (#403858 enriched)
            (0.76, (0.545, 0.420, 0.835)),  # Luminous lavender-violet ribbon
            (0.89, (0.760, 0.625, 0.955)),  # Iridescent creamy lavender crest
            (1.00, (0.935, 0.575, 0.815)),  # Restrained glossy orchid-pink ridge highlight
        ]
        rgb = _palette_lerp(field, stops)
        rgb[:, :, 0] += ribbon_pink * 0.26 + spec1 * 0.13 + ridge_lav * 0.05
        rgb[:, :, 1] += ribbon_pink * 0.07 + spec1 * 0.10 + spec2 * 0.06
        rgb[:, :, 2] += ribbon_pink * 0.17 + spec1 * 0.19 + spec2 * 0.12
        rgb *= vignette[:, :, None]
    else:
        stops = [
            (0.00, (0.815, 0.785, 0.955)),  # Rich soft iris-indigo valley
            (0.24, (0.745, 0.700, 0.935)),  # Periwinkle-lavender liquid ribbon
            (0.48, (0.680, 0.615, 0.895)),  # Zoar Lavender-violet sculptural fold
            (0.68, (0.835, 0.780, 0.960)),  # Luminous lilac silk
            (0.86, (0.945, 0.870, 0.968)),  # Soft pearl-orchid sheen
            (1.00, (0.985, 0.825, 0.915)),  # Restrained glossy rose-blush crest
        ]
        rgb = _palette_lerp(field, stops)
        rgb[:, :, 0] += ribbon_pink * 0.07 + spec1 * 0.09
        rgb[:, :, 1] += ribbon_pink * 0.02 + spec1 * 0.08
        rgb[:, :, 2] += ribbon_pink * 0.05 + spec1 * 0.10
        light_vig = 0.94 + 0.06 * vignette
        rgb *= light_vig[:, :, None]

    arr = np.clip(rgb * 255.0, 0, 255).astype(np.uint8)
    return Image.fromarray(arr, mode="RGB")


# ---------------------------------------------------------------------------
# 2. Exact Euclidean Distance Transform (Felzenszwalb & Huttenlocher, pure numpy)
# ---------------------------------------------------------------------------
def _edt_1d(f: np.ndarray) -> np.ndarray:
    """1D squared Euclidean distance transform for a single row (vectorized-safe)."""
    n = f.shape[0]
    v = np.zeros(n, dtype=np.int32)
    z = np.zeros(n + 1, dtype=np.float64)
    k = 0
    v[0] = 0
    z[0] = -1e20
    z[1] = 1e20
    for q in range(1, n):
        fq = float(f[q])
        while True:
            vk = v[k]
            s = ((fq + q * q) - (float(f[vk]) + vk * vk)) / (2.0 * (q - vk))
            if s <= z[k]:
                k -= 1
            else:
                break
        k += 1
        v[k] = q
        z[k] = s
        z[k + 1] = 1e20
    out = np.empty(n, dtype=np.float32)
    k = 0
    for q in range(n):
        while z[k + 1] < q:
            k += 1
        d = q - v[k]
        out[q] = d * d + f[v[k]]
    return out


def euclidean_distance_inside(mask: np.ndarray) -> np.ndarray:
    """Computes exact Euclidean distance to outside pixels for a boolean mask."""
    inf = np.float32(1e12)
    grid = np.where(mask, inf, np.float32(0.0))
    h, w = grid.shape
    tmp = np.empty_like(grid)
    for y in range(h):
        tmp[y] = _edt_1d(grid[y])
    out = np.empty_like(grid)
    for x in range(w):
        out[:, x] = _edt_1d(tmp[:, x])
    return np.sqrt(np.maximum(0.0, out)).astype(np.float32)


def _rasterize_svg_alpha(svg_bytes: bytes, size_px: int) -> np.ndarray:
    loader = GdkPixbuf.PixbufLoader.new_with_type("svg")
    loader.set_size(size_px, size_px)
    loader.write(svg_bytes)
    loader.close()
    pb = loader.get_pixbuf()
    w, h = pb.get_width(), pb.get_height()
    nch = pb.get_n_channels()
    stride = pb.get_rowstride()
    raw = np.frombuffer(pb.get_pixels(), dtype=np.uint8).reshape((h, stride))
    img = raw[:, : w * nch].reshape((h, w, nch))
    return img[:, :, 3].astype(np.float32) / 255.0


def _load_official_svg_part_masks(size_px: int) -> tuple[np.ndarray, np.ndarray]:
    """
    Rasterizes the two untouched paths of zoar-hidden-path-color.svg:
      - left_alpha: Deep Purple (#403858)
      - right_alpha: Lavender (#A99CD0)
    Zero geometry modification.
    """
    raw = LOGO_SVG.read_bytes()
    ns = "http://www.w3.org/2000/svg"
    ET.register_namespace("", ns)
    root = ET.fromstring(raw)
    view_box = root.attrib.get("viewBox", "0 0 360 360")
    paths = [el for el in root if el.tag.endswith("path")]
    assert len(paths) >= 2, "Official zoar-hidden-path-color.svg must have 2 paths"

    def wrap(path_el: ET.Element) -> bytes:
        doc = ET.Element(f"{{{ns}}}svg", {"width": "360", "height": "360", "viewBox": view_box})
        doc.append(ET.fromstring(ET.tostring(path_el)))
        return ET.tostring(doc, encoding="utf-8")

    return _rasterize_svg_alpha(wrap(paths[0]), size_px), _rasterize_svg_alpha(wrap(paths[1]), size_px)


def _build_3d_logo_data(size_px: int):
    """Precomputes exact front-face geometry, smooth chamfered bevel height, normals, and albedo."""
    left_a, right_a = _load_official_svg_part_masks(size_px)
    left_mask = left_a > 0.35
    right_mask = right_a > 0.35
    both_mask = left_mask | right_mask

    dist_l = euclidean_distance_inside(left_mask)
    dist_r = euclidean_distance_inside(right_mask)
    dist = np.where(left_mask, dist_l, np.where(right_mask, dist_r, 0.0))

    # Smooth quarter-ellipse 3D bevel along every curved edge of the Hidden Path
    from PIL import ImageFilter
    bevel_r = size_px * 0.044  # ~19px smooth architectural chamfer in 440px space
    u = np.clip(dist / bevel_r, 0.0, 1.0)
    bevel_h = np.sqrt(np.maximum(0.0, 1.0 - (1.0 - u) ** 2))
    dome = np.clip(dist / (size_px * 0.22), 0.0, 1.0)
    raw_h = np.where(both_mask, bevel_h * 0.90 + 0.10 * np.sqrt(dome), 0.0).astype(np.float32)
    # Optically smooth height field before differentiating normals (eliminates raster bevel ripples)
    h_img = Image.fromarray(np.clip(raw_h * 255.0, 0, 255).astype(np.uint8), mode="L")
    smooth_h = np.asarray(h_img.filter(ImageFilter.GaussianBlur(radius=2.6)), dtype=np.float32) / 255.0
    height_map = np.where(both_mask, smooth_h, 0.0).astype(np.float32)

    # Surface normals for front face + satin-polished beveled edges
    gy, gx = np.gradient(height_map * 10.5)
    nx = -gx
    ny = -gy
    nz = np.ones_like(nx, dtype=np.float32)
    inv_n = 1.0 / np.sqrt(nx * nx + ny * ny + nz * nz)
    nx *= inv_n
    ny *= inv_n
    nz *= inv_n

    # Exact official colors: Deep Purple #403858 & Lavender #A99CD0
    deep_purple = np.array([0x40 / 255.0, 0x38 / 255.0, 0x58 / 255.0], dtype=np.float32)
    lavender = np.array([0xA9 / 255.0, 0x9C / 255.0, 0xD0 / 255.0], dtype=np.float32)

    # Anti-aliased front coverage & base albedo
    alpha = np.clip(left_a + right_a, 0.0, 1.0)
    w_l = left_a / np.maximum(1e-5, left_a + right_a)
    albedo = w_l[:, :, None] * deep_purple[None, None, :] + (1.0 - w_l[:, :, None]) * lavender[None, None, :]

    # Ambient occlusion inside the central winding Hidden Path channel (soft shadow between forms)
    dist_outside_l = euclidean_distance_inside(~left_mask)
    dist_outside_r = euclidean_distance_inside(~right_mask)
    gap_proximity = np.where(
        left_mask,
        np.exp(-dist_outside_r / (size_px * 0.055)),
        np.where(right_mask, np.exp(-dist_outside_l / (size_px * 0.055)), 0.0),
    )
    ao = np.clip(1.0 - 0.28 * gap_proximity, 0.68, 1.0).astype(np.float32)

    return {
        "alpha": alpha,
        "left_mask": left_mask,
        "right_mask": right_mask,
        "both_mask": both_mask,
        "dist": dist,
        "height": height_map,
        "nx": nx,
        "ny": ny,
        "nz": nz,
        "albedo": albedo,
        "ao": ao,
    }


def _rot_matrix(yaw_deg: float, pitch_deg: float, roll_deg: float) -> np.ndarray:
    cy, sy = math.cos(math.radians(yaw_deg)), math.sin(math.radians(yaw_deg))
    cp, sp = math.cos(math.radians(pitch_deg)), math.sin(math.radians(pitch_deg))
    cr, sr = math.cos(math.radians(roll_deg)), math.sin(math.radians(roll_deg))
    ry = np.array([[cy, 0.0, sy], [0.0, 1.0, 0.0], [-sy, 0.0, cy]], dtype=np.float32)
    rx = np.array([[1.0, 0.0, 0.0], [0.0, cp, -sp], [0.0, sp, cp]], dtype=np.float32)
    rz = np.array([[cr, -sr, 0.0], [sr, cr, 0.0], [0.0, 0.0, 1.0]], dtype=np.float32)
    return rz @ rx @ ry


def _sample_bilinear(arr: np.ndarray, sx: np.ndarray, sy: np.ndarray) -> np.ndarray:
    h, w = arr.shape[:2]
    x0 = np.floor(sx).astype(np.int32)
    y0 = np.floor(sy).astype(np.int32)
    fx = (sx - x0).astype(np.float32)
    fy = (sy - y0).astype(np.float32)
    x1 = np.clip(x0 + 1, 0, w - 1)
    y1 = np.clip(y0 + 1, 0, h - 1)
    x0c = np.clip(x0, 0, w - 1)
    y0c = np.clip(y0, 0, h - 1)
    valid = (sx >= 0.0) & (sx <= w - 1.001) & (sy >= 0.0) & (sy <= h - 1.001)

    if arr.ndim == 2:
        v = (
            arr[y0c, x0c] * (1 - fx) * (1 - fy)
            + arr[y0c, x1] * fx * (1 - fy)
            + arr[y1, x0c] * (1 - fx) * fy
            + arr[y1, x1] * fx * fy
        )
        return np.where(valid, v, 0.0)
    else:
        v = (
            arr[y0c, x0c] * ((1 - fx) * (1 - fy))[:, :, None]
            + arr[y0c, x1] * (fx * (1 - fy))[:, :, None]
            + arr[y1, x0c] * ((1 - fx) * fy)[:, :, None]
            + arr[y1, x1] * (fx * fy)[:, :, None]
        )
        return np.where(valid[:, :, None], v, 0.0)


def render_3d_logo_frame(data: dict, frame_idx: int, total_frames: int) -> Image.Image:
    """
    Renders a perspective-projected, bevel-extruded 3D Hidden Path logo frame
    using true layered ray-slice extrusion (back-to-front depth composition),
    studio key light, iridescent aurora rim reflections, cast shadow, and smooth
    settle into the exact official front-facing flat brand mark.
    """
    u = frame_idx / float(max(1, total_frames - 1))
    # Smooth quintic deceleration into exact front-facing orientation
    ease = u * u * u * (u * (u * 6.0 - 15.0) + 10.0)
    # 3D presence stays strong through frames 0..17, then calmly settles to exact flat logo
    settle_flat = max(0.0, min(1.0, (u - 0.74) / 0.26))
    settle_flat = settle_flat * settle_flat * (3.0 - 2.0 * settle_flat)
    depth_scale = 1.0 - 0.88 * settle_flat
    lighting_3d = 1.0 - settle_flat

    # Gentle sculptural 3D rotation settling cleanly to (0, 0, 0)
    yaw = -30.0 * (1.0 - ease) + 4.5 * math.sin(ease * math.pi) * (1.0 - settle_flat)
    pitch = 19.0 * (1.0 - ease) - 2.5 * math.sin(ease * math.pi) * (1.0 - settle_flat)
    roll = -5.5 * (1.0 - ease)

    R = _rot_matrix(yaw, pitch, roll)
    R_inv = R.T

    S = LOGO3D_SS
    half = S * 0.5
    focal = S * 2.15  # Natural cinematic 55mm-equivalent perspective lens

    # Screen coordinates centered at origin
    grid = np.linspace(-half, half, S, dtype=np.float32)
    SX, SY = np.meshgrid(grid, grid)

    # Moving studio key light sweeping gracefully across the 3D bevels
    light_angle = -0.75 + u * 1.15
    L_key = np.array([math.sin(light_angle) * 0.65, -0.58, 0.72], dtype=np.float32)
    L_key /= np.linalg.norm(L_key)
    L_rim = np.array([0.62, 0.42, 0.55], dtype=np.float32)
    L_rim /= np.linalg.norm(L_rim)
    V_dir = np.array([0.0, 0.0, 1.0], dtype=np.float32)
    H_key = L_key + V_dir
    H_key /= np.linalg.norm(H_key)

    # Helper to project a local Z-plane onto screen via inverse perspective ray-plane intersection
    def intersect_z_plane(z_local: float):
        # Ray in camera space: O=(0,0,-focal), D=(SX, SY, focal)
        # Transform O and D into logo local space: O_l = R^T * O, D_l = R^T * D
        o_l = R_inv @ np.array([0.0, 0.0, -focal], dtype=np.float32)
        dx = R_inv[0, 0] * SX + R_inv[0, 1] * SY + R_inv[0, 2] * focal
        dy = R_inv[1, 0] * SX + R_inv[1, 1] * SY + R_inv[1, 2] * focal
        dz = R_inv[2, 0] * SX + R_inv[2, 1] * SY + R_inv[2, 2] * focal
        t_hit = (z_local - o_l[2]) / np.where(np.abs(dz) < 1e-5, 1e-5, dz)
        lx = o_l[0] + t_hit * dx
        ly = o_l[1] + t_hit * dy
        return lx + half, ly + half

    canvas_rgb = np.zeros((S, S, 3), dtype=np.float32)
    canvas_a = np.zeros((S, S), dtype=np.float32)

    def composite_over(src_rgb: np.ndarray, src_a: np.ndarray):
        nonlocal canvas_rgb, canvas_a
        sa = np.clip(src_a, 0.0, 1.0)
        inv = 1.0 - sa
        canvas_rgb = src_rgb * sa[:, :, None] + canvas_rgb * inv[:, :, None]
        canvas_a = sa + canvas_a * inv

    # 1. Soft floating ambient drop shadow underneath the 3D object
    if lighting_3d > 0.02:
        sh_x, sh_y = intersect_z_plane(-28.0 * depth_scale)
        # Slight downward-right offset for soft studio drop shadow
        sh_a = _sample_bilinear(data["alpha"], sh_x - 7.0, sh_y - 14.0)
        # Blur shadow softly with PIL
        sh_img = Image.fromarray(np.clip(sh_a * 255.0, 0, 255).astype(np.uint8), mode="L")
        from PIL import ImageFilter
        sh_blur = np.asarray(sh_img.filter(ImageFilter.GaussianBlur(radius=14)), dtype=np.float32) / 255.0
        sh_col = np.zeros((S, S, 3), dtype=np.float32)
        sh_col[:, :, 0] = 0.04
        sh_col[:, :, 1] = 0.02
        sh_col[:, :, 2] = 0.10
        composite_over(sh_col, sh_blur * 0.42 * lighting_3d)

    # 2. True 3D Extruded Side Walls (22 back-to-front depth slices with metallic-satin edge shading)
    extrude_depth = 28.0 * depth_scale
    num_slices = 22
    if extrude_depth > 0.8:
        for s_idx in range(num_slices):
            frac = s_idx / float(num_slices)  # 0=back, 1=just behind front bevel
            z_plane = -extrude_depth * (1.0 - frac)
            lx, ly = intersect_z_plane(z_plane)
            sl_a = _sample_bilinear(data["alpha"], lx, ly)
            if not np.any(sl_a > 0.01):
                continue
            sl_alb = _sample_bilinear(data["albedo"], lx, ly)
            # Side-wall lighting gradient: rich dark plum/indigo depth brightening smoothly toward bevel
            # plus soft lavender & restrained rose-pink aurora bounce along the extruded side
            wall_shade = 0.36 + 0.48 * (frac ** 0.75)
            side_rgb = sl_alb * wall_shade
            # Subtle specular highlight band along the upper-left extruded edge
            edge_rim = np.power(frac, 2.6) * 0.24 * lighting_3d
            side_rgb[:, :, 0] += edge_rim * 0.88
            side_rgb[:, :, 1] += edge_rim * 0.68
            side_rgb[:, :, 2] += edge_rim * 1.00
            composite_over(np.clip(side_rgb, 0.0, 1.0), sl_a)

    # 3. Sculpted 3D Beveled Front Face (Exact Official Geometry & Colors #403858 + #A99CD0)
    lx, ly = intersect_z_plane(0.0)
    f_a = _sample_bilinear(data["alpha"], lx, ly)
    f_alb = _sample_bilinear(data["albedo"], lx, ly)
    f_ao = _sample_bilinear(data["ao"], lx, ly)
    f_nx = _sample_bilinear(data["nx"], lx, ly)
    f_ny = _sample_bilinear(data["ny"], lx, ly)
    f_nz = _sample_bilinear(data["nz"], lx, ly)
    f_h = _sample_bilinear(data["height"], lx, ly)

    # Rotate surface normals into camera space
    wnx = R[0, 0] * f_nx + R[0, 1] * f_ny + R[0, 2] * f_nz
    wny = R[1, 0] * f_nx + R[1, 1] * f_ny + R[1, 2] * f_nz
    wnz = R[2, 0] * f_nx + R[2, 1] * f_ny + R[2, 2] * f_nz
    inv_wn = 1.0 / np.maximum(1e-5, np.sqrt(wnx * wnx + wny * wny + wnz * wnz))
    wnx *= inv_wn
    wny *= inv_wn
    wnz *= inv_wn

    ndotl = np.clip(wnx * L_key[0] + wny * L_key[1] + wnz * L_key[2], 0.0, 1.0)
    ndoth = np.clip(wnx * H_key[0] + wny * H_key[1] + wnz * H_key[2], 0.0, 1.0)
    rim_l = np.clip(wnx * L_rim[0] + wny * L_rim[1] + wnz * L_rim[2], 0.0, 1.0)
    fresnel = np.power(np.clip(1.0 - np.abs(wnz), 0.0, 1.0), 2.4)

    # Specular bevel glint + subtle satin face reflection + aurora rim reflection
    # Preserves unmistakable official #403858 Deep Purple & #A99CD0 Lavender face tones
    bevel_band = np.clip(1.0 - f_h * 0.92, 0.0, 1.0)
    spec_bevel = np.power(ndoth, 30.0) * (0.35 + 0.85 * bevel_band)
    spec_soft = np.power(ndoth, 7.0) * 0.075
    diffuse_3d = np.clip((0.78 + 0.26 * ndotl) * f_ao, 0.62, 1.04)

    lit_rgb = f_alb * diffuse_3d[:, :, None]
    # Studio key highlight (crisp pearl-white specular concentrated on curved bevels)
    lit_rgb[:, :, 0] += spec_bevel * 0.78 + spec_soft * 0.35
    lit_rgb[:, :, 1] += spec_bevel * 0.72 + spec_soft * 0.30
    lit_rgb[:, :, 2] += spec_bevel * 0.90 + spec_soft * 0.45
    # Restrained Liquid Aurora rim bounce (lavender & subtle rose-pink reflection on edges)
    rim_glow = (fresnel * 0.34 + np.power(rim_l, 4.5) * 0.12) * (0.25 + 0.75 * bevel_band)
    lit_rgb[:, :, 0] += rim_glow * 0.88
    lit_rgb[:, :, 1] += rim_glow * 0.56
    lit_rgb[:, :, 2] += rim_glow * 0.96

    # Smoothly settle from dimensional 3D PBR shading -> exact official flat #403858 & #A99CD0 colors
    final_front = f_alb * (1.0 - lighting_3d) + np.clip(lit_rgb, 0.0, 1.0) * lighting_3d
    composite_over(final_front, f_a)

    # Convert to premultiplied-safe straight RGBA and Lanczos-downsample 2x -> 220x220
    rgba = np.zeros((S, S, 4), dtype=np.uint8)
    safe_a = np.maximum(1e-5, canvas_a)
    straight_rgb = np.where(
        canvas_a[:, :, None] > 1e-4,
        np.clip(canvas_rgb / safe_a[:, :, None], 0.0, 1.0),
        0.0,
    )
    rgba[:, :, :3] = np.round(straight_rgb * 255.0).astype(np.uint8)
    rgba[:, :, 3] = np.round(np.clip(canvas_a, 0.0, 1.0) * 255.0).astype(np.uint8)
    img = Image.fromarray(rgba, mode="RGBA")
    return img.resize((LOGO3D_OUT, LOGO3D_OUT), Image.Resampling.LANCZOS)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--aurora-only", action="store_true", help="Keep the approved 3D logo frames")
    args = parser.parse_args()
    ASSETS_DIR.mkdir(parents=True, exist_ok=True)

    for theme in ("dark", "light"):
        print(f"[assets] Generating {AURORA_FRAMES} Liquid Aurora samples for {theme}...")
        bundle = ASSETS_DIR / f"aurora-{theme}.zip"
        pending = bundle.with_suffix(".tmp")
        # JPEG handles image compression. Store samples independently in a
        # deterministic random-access archive for bounded decoding at runtime.
        with zipfile.ZipFile(pending, "w") as frames:
            for i in range(AURORA_FRAMES):
                with io.BytesIO() as jpg:
                    render_liquid_aurora_frame(i, AURORA_FRAMES, dark=theme == "dark").save(
                        jpg, format="JPEG", quality=92, optimize=True
                    )
                    frames.writestr(zipfile.ZipInfo(f"{i:04d}.jpg"), jpg.getvalue())
        pending.replace(bundle)
        for old in ASSETS_DIR.glob(f"aurora-{theme}-*.jpg"):
            old.unlink()

    if not args.aurora_only:
        print(f"[assets] Generating {LOGO3D_FRAMES} 3D extruded Hidden Path emblem frames from official SVG...")
        logo_data = _build_3d_logo_data(LOGO3D_SS)
        for i in range(LOGO3D_FRAMES):
            img_3d = render_3d_logo_frame(logo_data, i, LOGO3D_FRAMES)
            img_3d.save(ASSETS_DIR / f"logo3d-{i:02d}.png", format="PNG", optimize=True)

    total_bytes = sum(p.stat().st_size for p in ASSETS_DIR.iterdir() if p.is_file())
    print(f"[assets] Complete! {len(list(ASSETS_DIR.iterdir()))} files, {total_bytes / 1024.0:.1f} KiB total in {ASSETS_DIR}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
