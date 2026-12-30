#!/usr/bin/env python3
"""
Zoar Setup — Graphical Installation Wizard for Linux x86-64 (Ubuntu GNOME Wayland).

Built with native GTK4 + GSK4 (PyGObject), matching Zoar Browser's Pure Focus
philosophy and official colored Hidden Path visual identity (#403858 & #A99CD0).

Security & isolation guarantees:
  - Refuses execution as root (EUID 0); prefers user-local installation without sudo.
  - Verifies SHA-256 package integrity before extraction.
  - Uses transactional staging + atomic swap + full rollback on cancel or error.
  - Preserves ~/.local/share/zoar-browser/ profiles and never touches ~/.mozilla/firefox.
  - Invokes OS default-browser registration (xdg-settings) only with explicit opt-in consent.
"""

from __future__ import annotations

import argparse
import json
import math
import os
import pathlib
import random
import signal
import subprocess
import sys
import threading
import time
import xml.etree.ElementTree as ET
from typing import Callable, Optional

# Refusal guard before loading any GUI toolkit as root.
if os.geteuid() == 0:
    sys.stderr.write(
        "ERROR: Zoar Setup must not be run as root.\n"
        "Please launch Zoar Setup as your ordinary user account for safe user-local installation.\n"
    )
    sys.exit(2)

import gi

gi.require_version("Gtk", "4.0")
gi.require_version("Gdk", "4.0")
gi.require_version("Gsk", "4.0")
gi.require_version("Gio", "2.0")
gi.require_version("GLib", "2.0")
gi.require_version("Graphene", "1.0")
gi.require_version("GdkPixbuf", "2.0")

from gi.repository import Gdk, GdkPixbuf, Gio, GLib, Graphene, Gsk, Gtk

SCRIPT_DIR = pathlib.Path(__file__).resolve().parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

from installer_core import (
    APP_DISPLAY_NAME,
    InstallCancelled,
    InstallError,
    InstallOptions,
    InstallResult,
    default_desktop_dir,
    default_install_dir,
    default_user_bin_dir,
    default_xdg_data_home,
    detect_existing_installations,
    install_zoar,
    set_default_browser_os,
    validate_install_dir,
)


ZOAR_CSS = """
window.zoar-setup-window {
  background-color: #faf9fe;
  color: #1f1b2e;
  font-family: "Inter", "Ubuntu", "Cantarell", sans-serif;
}

window.zoar-setup-window.dark {
  background-color: #14111d;
  color: #f3effc;
}

headerbar.zoar-header {
  background: transparent;
  box-shadow: none;
  border-bottom: none;
  min-height: 40px;
  padding: 6px 10px 0 10px;
}

.zoar-step-dots {
  margin-top: 2px;
}

.zoar-dot {
  min-width: 8px;
  min-height: 8px;
  border-radius: 999px;
  background-color: rgba(64, 56, 88, 0.20);
  transition: all 180ms ease;
}

.dark .zoar-dot {
  background-color: rgba(169, 156, 208, 0.26);
}

.zoar-dot.active {
  min-width: 24px;
  min-height: 8px;
  background-color: #403858;
}

.dark .zoar-dot.active {
  background-color: #a99cd0;
}

.zoar-dot.done {
  background-color: #a99cd0;
}

.zoar-logo-plate {
  border-radius: 22px;
  padding: 12px;
  background-color: rgba(246, 243, 255, 0.96);
  box-shadow: 0 10px 28px rgba(169, 156, 208, 0.22);
}

.zoar-logo-plate.compact {
  border-radius: 16px;
  padding: 8px;
}

.zoar-title {
  font-size: 28px;
  font-weight: 700;
  letter-spacing: -0.02em;
  color: #1f1b2e;
}

.dark .zoar-title {
  color: #f6f3ff;
}

.zoar-tagline {
  font-size: 16px;
  font-weight: 600;
  color: #403858;
  letter-spacing: 0.01em;
}

.dark .zoar-tagline {
  color: #c9a9ff;
}

.zoar-byline {
  font-size: 13px;
  font-weight: 500;
  color: #6b6382;
}

.dark .zoar-byline {
  color: #a99cd0;
}

.zoar-section-title {
  font-size: 22px;
  font-weight: 700;
  letter-spacing: -0.015em;
}

.zoar-muted {
  font-size: 13px;
  color: #5e5775;
}

.dark .zoar-muted {
  color: #b4aacb;
}

.zoar-card {
  background-color: #ffffff;
  border: 1px solid rgba(64, 56, 88, 0.12);
  border-radius: 16px;
  padding: 16px 18px;
}

.dark .zoar-card {
  background-color: #1c1829;
  border: 1px solid rgba(169, 156, 208, 0.18);
}

.zoar-notice {
  background-color: rgba(169, 156, 208, 0.16);
  border: 1px solid rgba(169, 156, 208, 0.36);
  border-radius: 12px;
  padding: 10px 14px;
  font-size: 12.5px;
  color: #362f4d;
}

.dark .zoar-notice {
  background-color: rgba(169, 156, 208, 0.12);
  border-color: rgba(169, 156, 208, 0.28);
  color: #e4d8ff;
}

.zoar-error-banner {
  background-color: rgba(196, 62, 74, 0.10);
  border: 1px solid rgba(196, 62, 74, 0.35);
  border-radius: 12px;
  padding: 10px 14px;
  font-size: 12.5px;
  color: #8f1d28;
}

.dark .zoar-error-banner {
  background-color: rgba(239, 114, 126, 0.14);
  border-color: rgba(239, 114, 126, 0.36);
  color: #ffc2c8;
}

button.zoar-primary {
  background-image: linear-gradient(135deg, #403858, #574b78);
  color: #ffffff;
  font-weight: 600;
  font-size: 14px;
  border-radius: 999px;
  padding: 11px 26px;
  border: none;
  box-shadow: 0 6px 18px rgba(64, 56, 88, 0.22);
}

button.zoar-primary:hover {
  background-image: linear-gradient(135deg, #4d436a, #65578c);
}

button.zoar-primary:disabled {
  opacity: 0.45;
  box-shadow: none;
}

.dark button.zoar-primary {
  background-image: linear-gradient(135deg, #a99cd0, #c9a9ff);
  color: #14111d;
  box-shadow: 0 6px 20px rgba(169, 156, 208, 0.25);
}

.dark button.zoar-primary:hover {
  background-image: linear-gradient(135deg, #b8ace0, #d8c0ff);
}

button.zoar-secondary {
  background: transparent;
  color: #403858;
  font-weight: 600;
  font-size: 13.5px;
  border-radius: 999px;
  padding: 9px 18px;
  border: 1px solid rgba(64, 56, 88, 0.22);
}

button.zoar-secondary:hover {
  background-color: rgba(64, 56, 88, 0.07);
}

.dark button.zoar-secondary {
  color: #dfd4f8;
  border-color: rgba(169, 156, 208, 0.28);
}

.dark button.zoar-secondary:hover {
  background-color: rgba(169, 156, 208, 0.12);
}

button.zoar-link {
  background: transparent;
  border: none;
  box-shadow: none;
  color: #5a4e7c;
  font-size: 12px;
  padding: 4px 8px;
}

button.zoar-link:hover {
  color: #403858;
  text-decoration: underline;
}

.dark button.zoar-link {
  color: #a99cd0;
}

entry.zoar-entry {
  border-radius: 10px;
  padding: 7px 11px;
  border: 1px solid rgba(64, 56, 88, 0.22);
  background-color: #faf9fe;
  color: #1f1b2e;
  outline-color: #a99cd0;
}

entry.zoar-entry:focus-within {
  border-color: #403858;
  box-shadow: 0 0 0 2px rgba(169, 156, 208, 0.35);
  outline: none;
}

entry.zoar-entry > text > selection {
  background-color: rgba(169, 156, 208, 0.45);
  color: #1f1b2e;
}

.dark entry.zoar-entry {
  border-color: rgba(169, 156, 208, 0.28);
  background-color: #14111d;
  color: #f3effc;
}

.dark entry.zoar-entry:focus-within {
  border-color: #a99cd0;
  box-shadow: 0 0 0 2px rgba(169, 156, 208, 0.28);
}

.dark entry.zoar-entry > text > selection {
  background-color: rgba(169, 156, 208, 0.38);
  color: #ffffff;
}

checkbutton check {
  border-radius: 6px;
  border: 1px solid rgba(64, 56, 88, 0.34);
  background-color: transparent;
}

.dark checkbutton check {
  border-color: rgba(169, 156, 208, 0.38);
}

checkbutton check:checked {
  background-image: none;
  background-color: #403858;
  border-color: #403858;
  color: #ffffff;
}

.dark checkbutton check:checked {
  background-image: none;
  background-color: #a99cd0;
  border-color: #a99cd0;
  color: #14111d;
}

progressbar.zoar-progress trough {
  min-height: 8px;
  border-radius: 999px;
  border: none;
  background-color: rgba(64, 56, 88, 0.14);
}

.dark progressbar.zoar-progress trough {
  background-color: rgba(169, 156, 208, 0.18);
}

progressbar.zoar-progress progress {
  min-height: 8px;
  border-radius: 999px;
  border: none;
  background-image: linear-gradient(90deg, #403858, #a99cd0, #c9a9ff);
}

.zoar-footer {
  font-size: 11.5px;
  color: #776f8e;
}

.dark .zoar-footer {
  color: #8f84ad;
}

.zoar-intro-tagline {
  font-size: 18px;
  font-weight: 600;
  letter-spacing: 0.08em;
  color: #403858;
}

.dark .zoar-intro-tagline {
  color: #e4d3ff;
}
"""


def detect_dark_theme() -> bool:
    env_theme = os.environ.get("ZOAR_SETUP_THEME", "").strip().lower()
    if env_theme == "dark":
        return True
    if env_theme == "light":
        return False
    try:
        settings = Gio.Settings.new("org.gnome.desktop.interface")
        scheme = settings.get_string("color-scheme")
        if "dark" in scheme:
            return True
    except Exception:
        pass
    try:
        gtk_settings = Gtk.Settings.get_default()
        if gtk_settings and gtk_settings.get_property("gtk-application-prefer-dark-theme"):
            return True
    except Exception:
        pass
    return False


def detect_reduced_motion() -> bool:
    if os.environ.get("ZOAR_REDUCED_MOTION", "").strip() in ("1", "true", "yes"):
        return True
    try:
        settings = Gio.Settings.new("org.gnome.desktop.interface")
        if not settings.get_boolean("enable-animations"):
            return True
    except Exception:
        pass
    try:
        gtk_settings = Gtk.Settings.get_default()
        if gtk_settings and not gtk_settings.get_property("gtk-enable-animations"):
            return True
    except Exception:
        pass
    return False


class HiddenPathLogoWidget(Gtk.Box):
    """Renders the exact official zoar-hidden-path-color.svg (#403858 & #A99CD0) natively in GTK4."""

    def __init__(self, svg_path: pathlib.Path, size: int = 84, dark: bool = False):
        super().__init__(orientation=Gtk.Orientation.VERTICAL)
        self.set_halign(Gtk.Align.CENTER)
        self.set_valign(Gtk.Align.CENTER)
        self.set_hexpand(False)
        self.set_vexpand(False)

        inner_size = size
        if dark:
            # Frosted emblem plate so Deep Purple (#403858) keeps crisp contrast on dark background.
            self.add_css_class("zoar-logo-plate")
            if size < 70:
                self.add_css_class("compact")
                inner_size = max(32, size - 16)
            else:
                inner_size = max(56, size - 20)

        img = Gtk.Image.new_from_file(str(svg_path))
        img.set_pixel_size(inner_size)
        img.set_halign(Gtk.Align.CENTER)
        img.set_valign(Gtk.Align.CENTER)
        self.append(img)


def _rgba(r: float, g: float, b: float, a: float) -> Gdk.RGBA:
    c = Gdk.RGBA()
    c.red = r
    c.green = g
    c.blue = b
    c.alpha = a
    return c


def _color_stop(offset: float, r: float, g: float, b: float, a: float) -> Gsk.ColorStop:
    stop = Gsk.ColorStop()
    stop.offset = offset
    stop.color = _rgba(r, g, b, a)
    return stop


class SoftAuroraWaveWidget(Gtk.Widget):
    """
    Subtle Soft Aurora Wave ribbon behind the Installing progress stage.
    Rendered purely with GTK4 GSK4 vector paths & gradients (zero cairo dependency).
    Organic multi-harmonic lavender curves (#B28AE8, #C9A9FF, #E4D3FF).
    Honors reduced motion by rendering a calm static luminous veil with zero timer work.
    """

    def __init__(self, reduced_motion: bool = False, dark: bool = False):
        super().__init__()
        self._reduced_motion = reduced_motion
        self._dark = dark
        self._active = False
        self._phase = 0.0
        self._tick_id: Optional[int] = None
        self.set_size_request(-1, 86)
        self.set_hexpand(True)

    def set_active(self, active: bool):
        self._active = active
        if active and not self._reduced_motion:
            if self._tick_id is None:
                self._tick_id = GLib.timeout_add(33, self._on_tick)
        else:
            if self._tick_id is not None:
                GLib.source_remove(self._tick_id)
                self._tick_id = None
            self.queue_draw()

    def _on_tick(self) -> bool:
        if not self._active:
            self._tick_id = None
            return False
        self._phase += 0.045
        self.queue_draw()
        return True

    def do_snapshot(self, snapshot: Gtk.Snapshot):
        width = float(self.get_width())
        height = float(self.get_height())
        if width <= 2.0 or height <= 2.0:
            return

        bounds = Graphene.Rect().init(0.0, 0.0, width, height)
        rounded = Gsk.RoundedRect()
        rounded.init_from_rect(bounds, 16.0)
        snapshot.push_rounded_clip(rounded)

        # Soft ambient lavender backdrop
        start_pt = Graphene.Point().init(0.0, 0.0)
        end_pt = Graphene.Point().init(width, height)
        if self._dark:
            bg_stops = [
                _color_stop(0.0, 0.25, 0.22, 0.35, 0.42),
                _color_stop(0.5, 0.48, 0.38, 0.72, 0.32),
                _color_stop(1.0, 0.25, 0.22, 0.35, 0.42),
            ]
        else:
            bg_stops = [
                _color_stop(0.0, 0.89, 0.83, 1.00, 0.50),
                _color_stop(0.5, 0.79, 0.66, 1.00, 0.34),
                _color_stop(1.0, 0.89, 0.83, 1.00, 0.50),
            ]
        snapshot.append_linear_gradient(bounds, start_pt, end_pt, bg_stops)

        # Three organic multi-harmonic pastel aurora ribbons
        ribbons = [
            (0.46, 13.0, 1.35, 0.0, (0.698, 0.541, 0.910, 0.46 if not self._dark else 0.52)),  # #B28AE8
            (0.58, 10.0, 1.95, 1.7, (0.788, 0.663, 1.000, 0.50 if not self._dark else 0.46)),  # #C9A9FF
            (0.70, 7.5, 0.95, 3.1, (0.894, 0.827, 1.000, 0.55 if not self._dark else 0.38)),   # #E4D3FF
        ]
        phase = 0.8 if self._reduced_motion else self._phase
        steps = 48

        for base_ratio, amp, freq, offset, rgba in ribbons:
            base_y = height * base_ratio
            pts = []
            for i in range(steps + 1):
                u = i / steps
                x = u * width
                env = math.sin(u * math.pi)
                y = (
                    base_y
                    + env
                    * amp
                    * (
                        0.65 * math.sin(u * math.pi * 2.0 * freq + phase + offset)
                        + 0.35 * math.cos(u * math.pi * 3.1 * freq - phase * 0.7 + offset)
                    )
                )
                pts.append((x, y))

            # Filled translucent wave ribbon
            fill_builder = Gsk.PathBuilder.new()
            fill_builder.move_to(pts[0][0], pts[0][1])
            for x, y in pts[1:]:
                fill_builder.line_to(x, y)
            fill_builder.line_to(width, height)
            fill_builder.line_to(0.0, height)
            fill_builder.close()
            fill_path = fill_builder.to_path()

            snapshot.push_fill(fill_path, Gsk.FillRule.WINDING)
            g_top = Graphene.Point().init(0.0, max(0.0, base_y - amp))
            g_bot = Graphene.Point().init(0.0, height)
            fill_stops = [
                _color_stop(0.0, rgba[0], rgba[1], rgba[2], rgba[3]),
                _color_stop(1.0, rgba[0], rgba[1], rgba[2], 0.04),
            ]
            snapshot.append_linear_gradient(bounds, g_top, g_bot, fill_stops)
            snapshot.pop()

            # Luminous soft crest highlight
            crest_builder = Gsk.PathBuilder.new()
            crest_builder.move_to(pts[0][0], pts[0][1])
            for x, y in pts[1:]:
                crest_builder.line_to(x, y)
            crest_path = crest_builder.to_path()
            stroke = Gsk.Stroke.new(1.8)
            snapshot.append_stroke(
                crest_path,
                stroke,
                _rgba(rgba[0], rgba[1], rgba[2], min(0.90, rgba[3] + 0.30)),
            )

        snapshot.pop()


def _clamp01(v: float) -> float:
    return 0.0 if v < 0.0 else (1.0 if v > 1.0 else v)


def _smoothstep(v: float) -> float:
    t = _clamp01(v)
    return t * t * (3.0 - 2.0 * t)


def _smootherstep(v: float) -> float:
    """Ken Perlin quintic easing for ultra-smooth cinematic deceleration."""
    t = _clamp01(v)
    return t * t * t * (t * (t * 6.0 - 15.0) + 10.0)


def _lerp(a: float, b: float, u: float) -> float:
    return a + (b - a) * u


def _round_stroke(width: float) -> Gsk.Stroke:
    s = Gsk.Stroke.new(width)
    s.set_line_cap(Gsk.LineCap.ROUND)
    s.set_line_join(Gsk.LineJoin.ROUND)
    return s


def _svg_bytes_to_texture(svg_bytes: bytes, size_px: int) -> Optional[Gdk.Texture]:
    try:
        loader = GdkPixbuf.PixbufLoader.new_with_type("svg")
        loader.set_size(size_px, size_px)
        loader.write(svg_bytes)
        loader.close()
        pb = loader.get_pixbuf()
        if pb is None:
            return None
        fmt = Gdk.MemoryFormat.R8G8B8A8 if pb.get_has_alpha() else Gdk.MemoryFormat.R8G8B8
        return Gdk.MemoryTexture.new(
            pb.get_width(),
            pb.get_height(),
            fmt,
            GLib.Bytes.new(pb.get_pixels()),
            pb.get_rowstride(),
        )
    except Exception:
        return None


def _load_hidden_path_textures(
    svg_path: pathlib.Path, size_px: int = 256
) -> tuple[Optional[Gdk.Texture], Optional[Gdk.Texture], Optional[Gdk.Texture]]:
    """
    Loads the exact official zoar-hidden-path-color.svg without modifying its geometry:
      - part 1: untouched Deep Purple (#403858) <path>
      - part 2: untouched Lavender (#A99CD0) <path>
      - full: complete untouched official SVG
    """
    raw = svg_path.read_bytes()
    full_tex = _svg_bytes_to_texture(raw, size_px)
    left_tex = None
    right_tex = None
    try:
        ns = "http://www.w3.org/2000/svg"
        ET.register_namespace("", ns)
        root = ET.fromstring(raw)
        view_box = root.attrib.get("viewBox", "0 0 360 360")
        paths = [el for el in root if el.tag.endswith("path")]
        if len(paths) >= 2:
            def wrap_single(path_el: ET.Element) -> bytes:
                doc = ET.Element(
                    f"{{{ns}}}svg",
                    {"width": "360", "height": "360", "viewBox": view_box},
                )
                doc.append(ET.fromstring(ET.tostring(path_el)))
                return ET.tostring(doc, encoding="utf-8")

            left_tex = _svg_bytes_to_texture(wrap_single(paths[0]), size_px)
            right_tex = _svg_bytes_to_texture(wrap_single(paths[1]), size_px)
    except Exception:
        pass
    return left_tex or full_tex, right_tex or full_tex, full_tex


def find_running_zoar_pids(install_dir: Optional[pathlib.Path] = None) -> list[int]:
    """
    Read-only /proc scan for running Zoar Browser parent processes owned by the
    current user, so upgrades can warn the user instead of silently opening a
    window inside an older in-memory process via Firefox single-instance remoting.
    """
    uid = os.getuid()
    my_pid = os.getpid()
    pids: list[int] = []
    target_prefix = str(install_dir.resolve()) if install_dir else ""
    proc_root = pathlib.Path("/proc")
    if not proc_root.is_dir():
        return pids
    for entry in proc_root.iterdir():
        if not entry.name.isdigit():
            continue
        pid = int(entry.name)
        if pid == my_pid:
            continue
        try:
            if entry.stat().st_uid != uid:
                continue
            raw = (entry / "cmdline").read_bytes()
            if not raw:
                continue
            argv = [part.decode("utf-8", errors="ignore") for part in raw.split(b"\0") if part]
            if not argv or "-contentproc" in argv:
                continue
            exe = argv[0]
            joined = " ".join(argv)
            is_zoar = (
                "--class zoar-browser" in joined
                or "--name zoar-browser" in joined
                or (target_prefix and exe.startswith(target_prefix + "/"))
                or "/zoar-browser/lib/firefox" in exe
            )
            if is_zoar and ("firefox" in pathlib.Path(exe).name):
                pids.append(pid)
        except OSError:
            continue
    return pids


class BrandIntroWidget(Gtk.Widget):
    """
    ~15-second atmospheric cinematic motion-art experience ("The Hidden Path")
    rendered purely with native GTK4/GSK4 (zero cairo, zero audio, zero extra deps):

      - Act I   (0.0–4.0s)  — The Unknown:
            Layered atmospheric clouds with parallax depth, soft purple mist,
            subtle volumetric light shafts, and restrained slow floating motes.
      - Act II  (4.0–8.0s)  — Finding Clarity:
            Gentle aurora veils and silk-like organic flowing energy currents
            emerge smoothly through the parting clouds.
      - Act III (8.0–12.0s) — The Hidden Path:
            Clouds gently clear as luminous silk currents converge into two
            graceful sculpted organic paths framing the center.
      - Act IV  (12.0–15.0s) — Pure Focus:
            Both untouched halves of the exact official colored Hidden Path logo
            (#403858 Deep Purple & #A99CD0 Lavender) emerge at 100% fidelity inside
            a serene diffused aura, followed by "Pure Focus." and a graceful
            crossfade into the Welcome screen.
    """

    DURATION_S = 15.0

    def __init__(
        self,
        svg_path: pathlib.Path,
        dark: bool,
        on_finished: Callable[[], None],
        on_progress: Optional[Callable[[float], None]] = None,
    ):
        super().__init__()
        self._dark = dark
        self._on_finished = on_finished
        self._on_progress = on_progress
        self._left_tex, self._right_tex, self._full_tex = _load_hidden_path_textures(
            svg_path, 256
        )
        self._elapsed = 0.0
        self._start_mono: Optional[float] = None
        self._tick_id: Optional[int] = None
        self._finished = False
        self.set_hexpand(True)
        self.set_vexpand(True)

        # Deterministic atmospheric seed (zero per-frame flicker)
        rng = random.Random(20261231)

        # Layered atmospheric cloud banks across 3 parallax depth planes
        # (depth 0=far/1=mid/2=near, x_frac, y_frac, rx, ry, speed_x, bob_amp, phase,
        #  tone_idx, base_alpha, part_dir_x, part_dir_y)
        self._clouds = [
            # Far deep atmospheric cloud banks (slowest parallax)
            (0, 0.22, 0.28, 280.0, 145.0, 4.5, 8.0, 0.3, 0, 0.44, -1.0, -0.4),
            (0, 0.78, 0.32, 295.0, 155.0, -4.0, 9.0, 1.9, 1, 0.40, 1.0, -0.3),
            (0, 0.48, 0.74, 330.0, 165.0, 3.5, 7.0, 3.4, 0, 0.42, 0.1, 1.0),
            # Mid soft violet mist clouds
            (1, 0.14, 0.56, 225.0, 118.0, 8.5, 11.0, 0.9, 1, 0.34, -1.1, 0.2),
            (1, 0.54, 0.24, 240.0, 112.0, -7.2, 10.0, 2.4, 2, 0.30, 0.2, -1.0),
            (1, 0.86, 0.64, 235.0, 122.0, -8.0, 12.0, 4.1, 1, 0.34, 1.1, 0.3),
            (1, 0.36, 0.46, 210.0, 108.0, 6.8, 9.5, 5.2, 2, 0.26, -0.9, -0.2),
            (1, 0.66, 0.50, 215.0, 106.0, -6.4, 9.0, 1.3, 2, 0.26, 0.9, 0.2),
            # Near translucent mist wisps (fastest gentle parallax)
            (2, 0.28, 0.78, 195.0, 92.0, 12.0, 8.5, 2.8, 3, 0.22, -1.2, 0.6),
            (2, 0.72, 0.22, 185.0, 88.0, -11.5, 8.0, 4.7, 3, 0.20, 1.2, -0.6),
            (2, 0.50, 0.54, 220.0, 100.0, 9.5, 7.5, 0.6, 3, 0.18, 0.0, 0.8),
        ]

        # Restrained floating dust motes (22 serene slow-drifting atmospheric particles)
        # (bx, by, drift_vx, drift_vy, freq, phase, rad, side, path_u, tone_idx)
        self._motes = []
        for i in range(22):
            self._motes.append(
                (
                    rng.uniform(0.08, 0.92),
                    rng.uniform(0.10, 0.88),
                    rng.uniform(-7.0, 7.0),
                    rng.uniform(-5.5, -1.2),
                    rng.uniform(0.55, 1.25),
                    rng.uniform(0.0, math.tau),
                    rng.uniform(1.8, 3.4),
                    i % 2,
                    rng.uniform(0.08, 0.92),
                    i % 3,
                )
            )

        # Allow instant skip via click without forcing users to wait
        click = Gtk.GestureClick.new()
        click.connect("released", lambda *_: self.finish_now())
        self.add_controller(click)

    def start(self):
        self.stop()
        self._finished = False
        self._elapsed = 0.0
        self._start_mono = time.monotonic()
        if self._on_progress:
            self._on_progress(0.0)
        self._tick_id = GLib.timeout_add(16, self._on_tick)
        self.queue_draw()

    def set_time_for_capture(self, seconds: float):
        """Deterministic scrubber for live GTK4 QA captures & frame recording."""
        self.stop()
        self._elapsed = max(0.0, min(self.DURATION_S, seconds))
        if self._on_progress:
            self._on_progress(self._elapsed)
        self.queue_draw()

    def stop(self):
        if self._tick_id is not None:
            GLib.source_remove(self._tick_id)
            self._tick_id = None

    def finish_now(self):
        if self._finished:
            return
        self._finished = True
        self.stop()
        self._on_finished()

    def _on_tick(self) -> bool:
        if self._start_mono is None or self._finished:
            self._tick_id = None
            return False
        self._elapsed = time.monotonic() - self._start_mono
        if self._on_progress:
            self._on_progress(self._elapsed)
        self.queue_draw()
        if self._elapsed >= self.DURATION_S:
            self._tick_id = None
            self.finish_now()
            return False
        return True

    @staticmethod
    def _hidden_path_curve(
        side: int,
        u: float,
        width: float,
        height: float,
        cx: float,
        cy: float,
        converge: float,
        condense: float,
        t: float,
    ) -> tuple[float, float]:
        """
        Evaluates one of two smooth organic cubic Bezier paths (C2 continuous,
        zero sharp bends) that emerge across the mist in Act II, sculpt into the
        twin Hidden Path arcs in Act III, and condense into the exact central
        Hidden Path emblem in Act IV.
        """
        # Smooth organic drift breathing gently along the ribbon
        env = math.sin(u * math.pi)
        breath = env * _lerp(18.0, 2.5, condense) * math.sin(
            u * math.pi * 1.65 - t * 0.55 + side * 2.1
        )
        logo_r = 34.0

        if side == 0:
            # Left Deep Purple Hidden Path arc: sweeps organically from lower-left
            # upward and arches gracefully toward the upper-center seam.
            p0x = _lerp(_lerp(-width * 0.04, width * 0.14, converge), cx - logo_r * 0.78, condense)
            p0y = _lerp(_lerp(height * 0.80, height * 0.74, converge), cy + logo_r * 0.52, condense)
            p1x = _lerp(_lerp(width * 0.18, width * 0.24, converge), cx - logo_r * 0.82, condense)
            p1y = _lerp(_lerp(height * 0.42, height * 0.36, converge), cy - logo_r * 0.54, condense)
            p2x = _lerp(_lerp(width * 0.38, width * 0.44, converge), cx - logo_r * 0.18, condense)
            p2y = _lerp(_lerp(height * 0.26, height * 0.28, converge), cy - logo_r * 0.68, condense)
            p3x = _lerp(_lerp(width * 0.58, cx + 8.0, converge), cx - logo_r * 0.04, condense)
            p3y = _lerp(_lerp(height * 0.44, cy - 10.0, converge), cy - logo_r * 0.18, condense)
        else:
            # Right Lavender Hidden Path arc: sweeps organically from upper-right
            # downward and arches gracefully toward the lower-center seam.
            p0x = _lerp(_lerp(width * 1.04, width * 0.86, converge), cx + logo_r * 0.78, condense)
            p0y = _lerp(_lerp(height * 0.20, height * 0.26, converge), cy - logo_r * 0.48, condense)
            p1x = _lerp(_lerp(width * 0.82, width * 0.76, converge), cx + logo_r * 0.82, condense)
            p1y = _lerp(_lerp(height * 0.58, height * 0.62, converge), cy + logo_r * 0.54, condense)
            p2x = _lerp(_lerp(width * 0.62, width * 0.56, converge), cx + logo_r * 0.18, condense)
            p2y = _lerp(_lerp(height * 0.72, height * 0.66, converge), cy + logo_r * 0.68, condense)
            p3x = _lerp(_lerp(width * 0.42, cx - 8.0, converge), cx + logo_r * 0.04, condense)
            p3y = _lerp(_lerp(height * 0.54, cy + 10.0, converge), cy + logo_r * 0.18, condense)

        inv = 1.0 - u
        b0 = inv * inv * inv
        b1 = 3.0 * inv * inv * u
        b2 = 3.0 * inv * u * u
        b3 = u * u * u
        x = b0 * p0x + b1 * p1x + b2 * p2x + b3 * p3x
        y = b0 * p0y + b1 * p1y + b2 * p2y + b3 * p3y + breath
        return x, y

    @staticmethod
    def _build_tapered_silk_ribbon(
        pts: list[tuple[float, float]], half_width: float
    ) -> Gsk.Path:
        """Builds a smooth variable-width silk ribbon path with tapered ends."""
        n = len(pts)
        left_edge = []
        right_edge = []
        for i in range(n):
            u = i / float(max(1, n - 1))
            taper = math.pow(math.sin(u * math.pi), 0.72)
            hw = max(0.45, half_width * taper)
            prev_p = pts[max(0, i - 1)]
            next_p = pts[min(n - 1, i + 1)]
            tx = next_p[0] - prev_p[0]
            ty = next_p[1] - prev_p[1]
            mag = math.hypot(tx, ty) or 1.0
            nx = -ty / mag
            ny = tx / mag
            px, py = pts[i]
            left_edge.append((px + nx * hw, py + ny * hw))
            right_edge.append((px - nx * hw, py - ny * hw))

        builder = Gsk.PathBuilder.new()
        builder.move_to(left_edge[0][0], left_edge[0][1])
        for x, y in left_edge[1:]:
            builder.line_to(x, y)
        for x, y in reversed(right_edge):
            builder.line_to(x, y)
        builder.close()
        return builder.to_path()

    def do_snapshot(self, snapshot: Gtk.Snapshot):
        width = float(self.get_width())
        height = float(self.get_height())
        if width <= 2.0 or height <= 2.0:
            return

        t = self._elapsed
        bounds = Graphene.Rect().init(0.0, 0.0, width, height)
        cx = width * 0.5
        cy = height * 0.42

        # Smooth quintic act envelopes across the 15.0s choreography
        fade_in = _smootherstep(t / 1.1)
        clarity = _smootherstep((t - 4.0) / 3.6)          # Act II (4–8s): aurora & silk rise
        converge = _smootherstep((t - 7.8) / 3.4)         # Act III (8–12s): twin paths sculpt
        condense = _smootherstep((t - 10.3) / 2.2)        # Late Act III -> Act IV: coalesce to emblem
        cloud_part = _smootherstep((t - 7.6) / 4.2)       # Mist gently parts around center
        outro_exhale = _smootherstep((t - 14.15) / 0.85)  # Calm handoff to Welcome screen

        # ------------------------------------------------------------------
        # 1. Atmospheric Sky Backdrop (soft vertical gradient, dark & light)
        # ------------------------------------------------------------------
        top_pt = Graphene.Point().init(0.0, 0.0)
        bot_pt = Graphene.Point().init(0.0, height)
        if self._dark:
            # Deep obsidian-indigo sky settling smoothly into Zoar dark surface (#14111D)
            settle_bg = _smootherstep((t - 11.2) / 3.0)
            sky_stops = [
                _color_stop(0.0, _lerp(0.042, 0.078, settle_bg), _lerp(0.032, 0.067, settle_bg), _lerp(0.078, 0.114, settle_bg), 1.0),
                _color_stop(0.52, _lerp(0.088, 0.082, settle_bg), _lerp(0.068, 0.070, settle_bg), _lerp(0.155, 0.122, settle_bg), 1.0),
                _color_stop(1.0, _lerp(0.055, 0.078, settle_bg), _lerp(0.042, 0.067, settle_bg), _lerp(0.105, 0.114, settle_bg), 1.0),
            ]
        else:
            settle_bg = _smootherstep((t - 11.2) / 3.0)
            sky_stops = [
                _color_stop(0.0, _lerp(0.922, 0.980, settle_bg), _lerp(0.902, 0.976, settle_bg), _lerp(0.972, 0.996, settle_bg), 1.0),
                _color_stop(0.55, _lerp(0.955, 0.982, settle_bg), _lerp(0.940, 0.978, settle_bg), _lerp(0.990, 0.997, settle_bg), 1.0),
                _color_stop(1.0, _lerp(0.935, 0.980, settle_bg), _lerp(0.918, 0.976, settle_bg), _lerp(0.982, 0.996, settle_bg), 1.0),
            ]
        snapshot.append_linear_gradient(bounds, top_pt, bot_pt, sky_stops)

        # ------------------------------------------------------------------
        # 2. Act I–III: Subtle Volumetric Light Diffusion & Soft Light Shafts
        # ------------------------------------------------------------------
        vol_vis = fade_in * (1.0 - 0.55 * _smootherstep((t - 11.4) / 2.6))
        if vol_vis > 0.004:
            # Central celestial mist horizon bloom
            hor_x = cx + math.sin(t * 0.22) * 28.0 * (1.0 - converge)
            hor_y = cy + _lerp(18.0, 0.0, converge)
            hor_center = Graphene.Point().init(hor_x, hor_y)
            hor_alpha = (0.24 if self._dark else 0.22) * vol_vis
            hor_stops = [
                _color_stop(0.0, 0.72, 0.62, 0.94, hor_alpha),
                _color_stop(0.45, 0.52, 0.43, 0.76, hor_alpha * 0.48),
                _color_stop(1.0, 0.25, 0.22, 0.35, 0.0),
            ]
            snapshot.append_radial_gradient(
                bounds, hor_center, width * 0.46, height * 0.40, 0.0, 1.0, hor_stops
            )

            # Two soft diagonal volumetric light plumes descending through Act I–II clouds
            # (rotated radial ellipses -> C-infinity soft falloff with zero geometric edges)
            shaft_vis = fade_in * (1.0 - _smootherstep((t - 9.2) / 2.8))
            if shaft_vis > 0.004:
                for sx_f, sy_f, angle_deg, rx_s, ry_s, ph in (
                    (0.34, 0.38, -18.0, 125.0, 340.0, 0.4),
                    (0.66, 0.42, 16.0, 135.0, 360.0, 2.3),
                ):
                    sway = math.sin(t * 0.26 + ph) * 24.0
                    px_s = width * sx_f + sway
                    py_s = height * sy_f
                    sa = (0.11 if self._dark else 0.13) * shaft_vis * (0.80 + 0.20 * math.sin(t * 0.42 + ph))
                    plume_rect = Graphene.Rect().init(-rx_s, -ry_s, rx_s * 2.0, ry_s * 2.0)
                    plume_stops = [
                        _color_stop(0.0, 0.85, 0.78, 1.00, sa),
                        _color_stop(0.42, 0.70, 0.62, 0.88, sa * 0.45),
                        _color_stop(0.78, 0.663, 0.612, 0.816, sa * 0.10),
                        _color_stop(1.0, 0.663, 0.612, 0.816, 0.0),
                    ]
                    snapshot.save()
                    snapshot.translate(Graphene.Point().init(px_s, py_s))
                    snapshot.rotate(angle_deg)
                    snapshot.append_radial_gradient(
                        plume_rect,
                        Graphene.Point().init(0.0, 0.0),
                        rx_s,
                        ry_s,
                        0.0,
                        1.0,
                        plume_stops,
                    )
                    snapshot.restore()

        # ------------------------------------------------------------------
        # 3. Layered Atmospheric Clouds (3 Parallax Depth Planes, Soft Mist)
        # ------------------------------------------------------------------
        cloud_tones = (
            [
                (0.251, 0.220, 0.345),  # #403858 Deep Purple mist
                (0.350, 0.285, 0.515),  # Soft twilight violet
                (0.510, 0.435, 0.720),  # Atmospheric plum-lavender
                (0.663, 0.612, 0.816),  # #A99CD0 Official Lavender veil
            ]
            if self._dark
            else [
                (0.663, 0.612, 0.816),  # #A99CD0 soft mist
                (0.750, 0.695, 0.900),  # pale lavender cloud
                (0.825, 0.780, 0.955),  # luminous lilac mist
                (0.520, 0.455, 0.700),  # subtle deep-violet cloud shadow
            ]
        )
        # Clouds remain richly visible through Act I & II, then part gently in Act III
        # leaving a calm ambient horizon in Act IV.
        cloud_env = fade_in * (1.0 - 0.82 * _smootherstep((t - 8.6) / 4.0)) * (1.0 - 0.5 * outro_exhale)
        if cloud_env > 0.004:
            for depth, xf, yf, rx, ry, vx, bob, ph, tone_idx, base_a, pdx, pdy in self._clouds:
                # Layered parallax drift + gentle parting away from center in Act III
                drift_x = math.sin(t * 0.19 + ph) * 28.0 + vx * t * 0.65
                drift_y = math.cos(t * 0.24 + ph * 1.3) * bob
                part_shift_x = pdx * cloud_part * (105.0 + depth * 45.0)
                part_shift_y = pdy * cloud_part * (58.0 + depth * 22.0)
                ox = ((width * xf + drift_x) % (width + rx * 1.6)) - rx * 0.8 + part_shift_x
                oy = height * yf + drift_y + part_shift_y
                col = cloud_tones[tone_idx]
                a = base_a * cloud_env * (1.0 if self._dark else 0.72)

                # Multi-lobe organic cloud puff (3 soft overlapping elliptical gradients)
                for lobe_dx, lobe_dy, sx, sy, la in (
                    (0.0, 0.0, 1.0, 1.0, 1.0),
                    (-rx * 0.36, ry * 0.08, 0.72, 0.78, 0.68),
                    (rx * 0.38, -ry * 0.07, 0.68, 0.74, 0.62),
                ):
                    c_pt = Graphene.Point().init(ox + lobe_dx, oy + lobe_dy)
                    c_stops = [
                        _color_stop(0.0, col[0], col[1], col[2], a * la),
                        _color_stop(0.48, col[0], col[1], col[2], a * la * 0.42),
                        _color_stop(0.82, col[0], col[1], col[2], a * la * 0.10),
                        _color_stop(1.0, col[0], col[1], col[2], 0.0),
                    ]
                    snapshot.append_radial_gradient(
                        bounds, c_pt, rx * sx, ry * sy, 0.0, 1.0, c_stops
                    )

        # ------------------------------------------------------------------
        # 4. Act II (4.0–8.0s) -> Act III: Gentle Aurora Veils Through the Clouds
        # ------------------------------------------------------------------
        aurora_vis = _smootherstep((t - 3.6) / 1.9) * (1.0 - _smootherstep((t - 9.4) / 2.2))
        if aurora_vis > 0.004:
            veil_specs = [
                (0.44, 34.0, 0.85, 0.0, (0.580, 0.465, 0.860), 0.24),  # Deep lavender veil
                (0.54, 28.0, 1.15, 1.7, (0.698, 0.541, 0.910), 0.26),  # #B28AE8 soft aurora
                (0.63, 22.0, 0.72, 3.2, (0.810, 0.715, 0.985), 0.22),  # Pale silk aurora
            ]
            steps = 72
            for base_ratio, amp, freq, off, col, max_a in veil_specs:
                base_y = _lerp(height * base_ratio, cy + (base_ratio - 0.54) * 52.0, converge * 0.65)
                pts = []
                for i in range(steps + 1):
                    u = i / float(steps)
                    x = u * width
                    env = math.sin(u * math.pi)
                    wave = env * amp * (
                        0.68 * math.sin(u * math.pi * 2.0 * freq + t * 0.52 + off)
                        + 0.32 * math.cos(u * math.pi * 1.45 * freq - t * 0.36 + off * 1.3)
                    )
                    pts.append((x, base_y + wave))

                # Soft vertical aurora curtain (glowing upward & downward fade — zero sharp edges)
                curtain = Gsk.PathBuilder.new()
                curtain.move_to(pts[0][0], pts[0][1])
                for x, y in pts[1:]:
                    curtain.line_to(x, y)
                curtain.line_to(width, min(height, base_y + 135.0))
                curtain.line_to(0.0, min(height, base_y + 135.0))
                curtain.close()
                snapshot.push_fill(curtain.to_path(), Gsk.FillRule.WINDING)
                va = max_a * aurora_vis * (1.0 if self._dark else 0.78)
                v_stops = [
                    _color_stop(0.0, col[0], col[1], col[2], va),
                    _color_stop(0.45, col[0], col[1], col[2], va * 0.38),
                    _color_stop(1.0, col[0], col[1], col[2], 0.0),
                ]
                snapshot.append_linear_gradient(
                    bounds,
                    Graphene.Point().init(0.0, max(0.0, base_y - amp)),
                    Graphene.Point().init(0.0, min(height, base_y + 135.0)),
                    v_stops,
                )
                snapshot.pop()

                # Gossamer diffused silk crest along the aurora wave
                silk_ribbon = self._build_tapered_silk_ribbon(pts, 5.5)
                snapshot.push_blur(5.0)
                snapshot.push_fill(silk_ribbon, Gsk.FillRule.WINDING)
                snapshot.append_color(
                    _rgba(col[0], col[1], col[2], va * 1.15),
                    bounds,
                )
                snapshot.pop()
                snapshot.pop()

        # ------------------------------------------------------------------
        # 5. Act II–III (4.5–12.4s): Silk-Like Currents Converging Into Twin Hidden Paths
        # ------------------------------------------------------------------
        paths_vis = _smootherstep((t - 4.4) / 2.0) * (1.0 - _smootherstep((t - 11.75) / 1.15))
        if paths_vis > 0.004:
            steps = 84
            for side in (0, 1):
                # 3 smoothly blurred gossamer silk layers per path (outer mist halo ->
                # feathered silk body -> luminous inner filament) with zero hard edges.
                center_pts = [
                    self._hidden_path_curve(
                        side, i / float(steps), width, height, cx, cy, converge, condense, t
                    )
                    for i in range(steps + 1)
                ]
                if side == 0:
                    # Deep Purple (#403858) path with soft plum-violet atmospheric sheen
                    aura_col = (0.480, 0.395, 0.720) if self._dark else (0.360, 0.305, 0.520)
                    body_col = (0.585, 0.495, 0.840) if self._dark else (0.251, 0.220, 0.345)
                    core_col = (0.855, 0.790, 0.995) if self._dark else (0.440, 0.380, 0.620)
                else:
                    # Lavender (#A99CD0) path with balanced presence on both dark & light themes
                    aura_col = (0.663, 0.612, 0.816) if self._dark else (0.580, 0.515, 0.790)
                    body_col = (0.788, 0.695, 0.985) if self._dark else (0.555, 0.485, 0.765)
                    core_col = (0.945, 0.905, 1.000) if self._dark else (0.725, 0.660, 0.910)

                p0, p_end = center_pts[0], center_pts[-1]
                g_start = Graphene.Point().init(p0[0], p0[1])
                g_end = Graphene.Point().init(p_end[0], p_end[1])

                # Secondary companion silk wisp that merges softly into the main path during Act III
                wisp_sep = (1.0 - converge) * 24.0
                if wisp_sep > 0.6:
                    wisp_pts = [
                        (
                            px + math.sin((i / float(steps)) * math.pi) * wisp_sep * (0.6 if side == 0 else -0.6),
                            py + math.sin((i / float(steps)) * math.pi * 1.5 + t * 0.65) * wisp_sep,
                        )
                        for i, (px, py) in enumerate(center_pts)
                    ]
                    wisp_path = self._build_tapered_silk_ribbon(wisp_pts, 8.0 * (1.0 - 0.5 * converge))
                    wa = 0.24 * paths_vis * (1.0 - 0.7 * converge)
                    snapshot.push_blur(8.0)
                    snapshot.push_fill(wisp_path, Gsk.FillRule.WINDING)
                    snapshot.append_linear_gradient(
                        bounds,
                        g_start,
                        g_end,
                        [
                            _color_stop(0.0, aura_col[0], aura_col[1], aura_col[2], 0.0),
                            _color_stop(0.45, aura_col[0], aura_col[1], aura_col[2], wa),
                            _color_stop(1.0, aura_col[0], aura_col[1], aura_col[2], 0.0),
                        ],
                    )
                    snapshot.pop()
                    snapshot.pop()

                # Wide diffused silk aura ribbon (GPU Gaussian blurred — atmospheric glow)
                aura_w = _lerp(22.0, 14.0, condense)
                aura_path = self._build_tapered_silk_ribbon(center_pts, aura_w)
                aa = (0.34 if self._dark else 0.28) * paths_vis
                snapshot.push_blur(15.0)
                snapshot.push_fill(aura_path, Gsk.FillRule.WINDING)
                snapshot.append_linear_gradient(
                    bounds,
                    g_start,
                    g_end,
                    [
                        _color_stop(0.0, aura_col[0], aura_col[1], aura_col[2], 0.0),
                        _color_stop(0.35, aura_col[0], aura_col[1], aura_col[2], aa),
                        _color_stop(0.75, body_col[0], body_col[1], body_col[2], aa * 0.9),
                        _color_stop(1.0, body_col[0], body_col[1], body_col[2], 0.0),
                    ],
                )
                snapshot.pop()
                snapshot.pop()

                # Sculpted silk ribbon body (feathered softly at both ends)
                body_w = _lerp(10.0, 6.8, condense)
                body_path = self._build_tapered_silk_ribbon(center_pts, body_w)
                body_alpha = (0.62 if self._dark else 0.56) * paths_vis
                snapshot.push_blur(3.6)
                snapshot.push_fill(body_path, Gsk.FillRule.WINDING)
                b_stops = [
                    _color_stop(0.0, aura_col[0], aura_col[1], aura_col[2], 0.0),
                    _color_stop(0.18, aura_col[0], aura_col[1], aura_col[2], body_alpha * 0.65),
                    _color_stop(0.55, body_col[0], body_col[1], body_col[2], body_alpha),
                    _color_stop(0.86, core_col[0], core_col[1], core_col[2], body_alpha * 0.85),
                    _color_stop(1.0, core_col[0], core_col[1], core_col[2], 0.0),
                ]
                snapshot.append_linear_gradient(bounds, g_start, g_end, b_stops)
                snapshot.pop()
                snapshot.pop()

                # Soft luminous inner silk filament (dreamy pearlescent highlight)
                core_w = _lerp(2.8, 2.0, condense)
                core_path = self._build_tapered_silk_ribbon(center_pts, core_w)
                ca = (0.76 if self._dark else 0.60) * paths_vis
                snapshot.push_blur(1.2)
                snapshot.push_fill(core_path, Gsk.FillRule.WINDING)
                snapshot.append_linear_gradient(
                    bounds,
                    g_start,
                    g_end,
                    [
                        _color_stop(0.0, core_col[0], core_col[1], core_col[2], 0.0),
                        _color_stop(0.22, core_col[0], core_col[1], core_col[2], ca * 0.85),
                        _color_stop(0.78, core_col[0], core_col[1], core_col[2], ca),
                        _color_stop(1.0, core_col[0], core_col[1], core_col[2], 0.0),
                    ],
                )
                snapshot.pop()
                snapshot.pop()

        # ------------------------------------------------------------------
        # 6. Restrained Atmospheric Floating Motes (Calm Drift -> Gentle Follow -> Dissolve)
        # ------------------------------------------------------------------
        mote_vis = fade_in * (1.0 - _smootherstep((t - 11.4) / 1.8))
        if mote_vis > 0.004:
            mote_palette = (
                [
                    (0.894, 0.827, 1.000),  # #E4D3FF soft pearl
                    (0.788, 0.663, 1.000),  # #C9A9FF soft lavender
                    (0.663, 0.612, 0.816),  # #A99CD0 muted lavender
                ]
                if self._dark
                else [
                    (0.450, 0.380, 0.660),
                    (0.580, 0.500, 0.810),
                    (0.663, 0.612, 0.816),
                ]
            )
            follow_blend = _smootherstep((t - 5.2) / 3.8)
            for bx, by, dvx, dvy, freq, ph, rad, side, pu, tidx in self._motes:
                # Dreamy floating motion in the mist
                mx = (width * bx + dvx * t + math.sin(t * freq + ph) * 18.0) % width
                my = (height * by + dvy * t + math.cos(t * freq * 0.82 + ph) * 14.0) % height
                # Smoothly drift along the twin Hidden Paths in Act III
                u_mote = (pu + t * 0.045) % 1.0
                px_path, py_path = self._hidden_path_curve(
                    side, u_mote, width, height, cx, cy, converge, condense, t
                )
                px = _lerp(mx, px_path + math.cos(ph) * 14.0 * (1.0 - condense), follow_blend * 0.85)
                py = _lerp(my, py_path + math.sin(ph) * 14.0 * (1.0 - condense), follow_blend * 0.85)

                shimmer = 0.45 + 0.55 * (0.5 + 0.5 * math.sin(t * (freq * 1.4) + ph))
                ma = mote_vis * shimmer * (0.62 if self._dark else 0.52)
                col = mote_palette[tidx]
                glow_r = rad * 3.4
                m_rect = Graphene.Rect().init(px - glow_r, py - glow_r, glow_r * 2.0, glow_r * 2.0)
                m_stops = [
                    _color_stop(0.0, col[0], col[1], col[2], ma),
                    _color_stop(0.38, col[0], col[1], col[2], ma * 0.36),
                    _color_stop(1.0, col[0], col[1], col[2], 0.0),
                ]
                snapshot.append_radial_gradient(
                    m_rect, Graphene.Point().init(px, py), glow_r, glow_r, 0.0, 1.0, m_stops
                )

        # ------------------------------------------------------------------
        # 7. Act IV (11.7–15.0s) — Pure Focus: Exact Official Colored Hidden Path Logo
        # ------------------------------------------------------------------
        if t >= 11.4 and self._full_tex is not None:
            logo_box_size = 96.0
            inner_logo = 76.0 if self._dark else 92.0

            # Calm atmospheric focal aura behind the revealed emblem
            bloom_in = _smootherstep((t - 11.45) / 1.45)
            halo_alpha = bloom_in * (0.34 if self._dark else 0.28) * (1.0 - 0.35 * outro_exhale)
            if halo_alpha > 0.004:
                breathe = 1.0 + 0.035 * math.sin(max(0.0, t - 12.2) * 1.4)
                halo_stops = [
                    _color_stop(0.0, 0.894, 0.827, 1.000, halo_alpha),
                    _color_stop(0.40, 0.788, 0.663, 1.000, halo_alpha * 0.48),
                    _color_stop(0.75, 0.663, 0.612, 0.816, halo_alpha * 0.14),
                    _color_stop(1.0, 0.663, 0.612, 0.816, 0.0),
                ]
                snapshot.append_radial_gradient(
                    bounds,
                    Graphene.Point().init(cx, cy),
                    175.0 * breathe,
                    155.0 * breathe,
                    0.0,
                    1.0,
                    halo_stops,
                )

            # Frosted emblem plate in dark mode so untouched Deep Purple (#403858)
            # preserves crisp legibility matching the Welcome screen
            plate_alpha = _smootherstep((t - 11.75) / 1.05)
            if self._dark and plate_alpha > 0.004:
                plate_scale = _lerp(0.93, 1.0, _smootherstep((t - 11.75) / 1.35))
                ps = logo_box_size * plate_scale
                plate_rect = Graphene.Rect().init(cx - ps * 0.5, cy - ps * 0.5, ps, ps)
                plate_rr = Gsk.RoundedRect()
                plate_rr.init_from_rect(plate_rect, 22.0)
                snapshot.push_rounded_clip(plate_rr)
                snapshot.append_color(
                    _rgba(0.965, 0.953, 1.000, 0.96 * plate_alpha),
                    plate_rect,
                )
                snapshot.pop()

            if t < 13.35 and self._left_tex is not None and self._right_tex is not None:
                # Progressive reveal of both untouched official SVG paths from the twin silk curves
                p_left = _smootherstep((t - 11.75) / 1.15)
                if p_left > 0.004:
                    scale_l = _lerp(0.90, 1.0, p_left)
                    sz_l = inner_logo * scale_l
                    lx = cx - sz_l * 0.5 + (1.0 - p_left) * -10.0
                    ly = cy - sz_l * 0.5 + (1.0 - p_left) * 8.0
                    clip_h = sz_l * (0.14 + 0.86 * p_left)
                    clip_l = Graphene.Rect().init(lx, ly + (sz_l - clip_h), sz_l, clip_h + 2.0)
                    rect_l = Graphene.Rect().init(lx, ly, sz_l, sz_l)
                    snapshot.push_opacity(p_left)
                    snapshot.push_clip(clip_l)
                    snapshot.append_texture(self._left_tex, rect_l)
                    snapshot.pop()
                    snapshot.pop()

                p_right = _smootherstep((t - 12.10) / 1.15)
                if p_right > 0.004:
                    scale_r = _lerp(0.90, 1.0, p_right)
                    sz_r = inner_logo * scale_r
                    rx = cx - sz_r * 0.5 + (1.0 - p_right) * 10.0
                    ry = cy - sz_r * 0.5 + (1.0 - p_right) * -6.0
                    clip_h_r = sz_r * (0.14 + 0.86 * p_right)
                    clip_r = Graphene.Rect().init(rx, ry, sz_r, clip_h_r + 2.0)
                    rect_r = Graphene.Rect().init(rx, ry, sz_r, sz_r)
                    snapshot.push_opacity(p_right)
                    snapshot.push_clip(clip_r)
                    snapshot.append_texture(self._right_tex, rect_r)
                    snapshot.pop()
                    snapshot.pop()
            else:
                # Complete untouched official colored Hidden Path logo at 100% fidelity
                settle = 1.0 + 0.008 * math.sin(_clamp01((t - 13.35) / 1.2) * math.pi)
                sz = inner_logo * settle
                rect_full = Graphene.Rect().init(cx - sz * 0.5, cy - sz * 0.5, sz, sz)
                snapshot.append_texture(self._full_tex, rect_full)


class ZoarSetupWindow(Gtk.ApplicationWindow):
    def __init__(
        self,
        app: Gtk.Application,
        payload_path: pathlib.Path,
        expected_sha256: str,
        logo_svg: pathlib.Path,
        version: str,
        license_text: str,
        install_dir_override: Optional[pathlib.Path] = None,
        xdg_data_home_override: Optional[pathlib.Path] = None,
        user_bin_override: Optional[pathlib.Path] = None,
        desktop_dir_override: Optional[pathlib.Path] = None,
    ):
        super().__init__(application=app, title="Zoar Setup")
        self._payload_path = payload_path
        self._expected_sha256 = expected_sha256
        self._logo_svg = logo_svg
        self._version = version
        self._license_text = license_text
        self._dark = detect_dark_theme()
        self._reduced_motion = detect_reduced_motion()
        self._xdg_data_home = xdg_data_home_override or default_xdg_data_home()
        self._user_bin_dir = user_bin_override or default_user_bin_dir()
        self._desktop_dir = desktop_dir_override or default_desktop_dir()
        self._initial_install_dir = install_dir_override or default_install_dir()

        self._cancel_event: Optional[threading.Event] = None
        self._install_thread: Optional[threading.Thread] = None
        self._install_result: Optional[InstallResult] = None

        self.set_default_size(680, 520)
        self.set_resizable(False)
        self.add_css_class("zoar-setup-window")
        if self._dark:
            self.add_css_class("dark")

        # Minimal pure-focus headerbar with quiet step indicator dots
        header = Gtk.HeaderBar()
        header.add_css_class("zoar-header")
        header.set_show_title_buttons(True)
        self._dots_box = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=6)
        self._dots_box.add_css_class("zoar-step-dots")
        self._dots_box.set_halign(Gtk.Align.CENTER)
        self._dots_box.set_valign(Gtk.Align.CENTER)
        self._dots: list[Gtk.Box] = []
        for _ in range(4):
            dot = Gtk.Box()
            dot.set_valign(Gtk.Align.CENTER)
            dot.set_size_request(8, 8)
            dot.add_css_class("zoar-dot")
            self._dots_box.append(dot)
            self._dots.append(dot)
        header.set_title_widget(self._dots_box)
        self.set_titlebar(header)

        # Stack holding the cinematic intro + 4 installer stages
        self._stack = Gtk.Stack()
        self._stack.set_transition_type(
            Gtk.StackTransitionType.NONE
            if self._reduced_motion
            else Gtk.StackTransitionType.CROSSFADE
        )
        self._stack.set_transition_duration(0 if self._reduced_motion else 220)
        self.set_child(self._stack)

        self._intro_tagline = Gtk.Label(label="Pure Focus.")
        self._intro_tagline.add_css_class("zoar-intro-tagline")
        self._intro_tagline.set_halign(Gtk.Align.CENTER)
        self._intro_tagline.set_valign(Gtk.Align.CENTER)
        self._intro_tagline.set_margin_top(104)
        self._intro_tagline.set_opacity(0.0)
        self._intro_tagline.set_can_target(False)

        self._intro = BrandIntroWidget(
            self._logo_svg,
            dark=self._dark,
            on_finished=lambda: self.show_stage("welcome"),
            on_progress=self._on_intro_progress,
        )
        intro_overlay = Gtk.Overlay()
        intro_overlay.set_child(self._intro)
        intro_overlay.add_overlay(self._intro_tagline)
        self._stack.add_named(intro_overlay, "intro")

        # Keyboard skip during cinematic intro (Space / Return / Escape)
        key_ctrl = Gtk.EventControllerKey.new()
        key_ctrl.connect("key-pressed", self._on_key_pressed)
        self.add_controller(key_ctrl)

        self._build_welcome_page()
        self._build_options_page()
        self._build_installing_page()
        self._build_complete_page()

        if self._reduced_motion:
            self.show_stage("welcome")
        else:
            self.show_stage("intro")

    def _on_intro_progress(self, t: float):
        """Synchronize the 'Pure Focus.' typography reveal during Act IV (12.0–15.0s)."""
        fade_in = _smootherstep((t - 12.85) / 0.95)
        fade_out = 1.0 - _smootherstep((t - 14.35) / 0.65)
        alpha = fade_in * max(0.0, fade_out)
        self._intro_tagline.set_opacity(alpha)
        lift = int(round((1.0 - fade_in) * 10.0))
        self._intro_tagline.set_margin_top(104 + lift)

    def _on_key_pressed(self, _ctrl, keyval, _keycode, _state) -> bool:
        if self._stack.get_visible_child_name() == "intro" and keyval in (
            Gdk.KEY_space,
            Gdk.KEY_Return,
            Gdk.KEY_KP_Enter,
            Gdk.KEY_Escape,
        ):
            self._intro.finish_now()
            return True
        return False

    def show_stage(self, name: str):
        if name == "intro":
            self._dots_box.set_opacity(0.0)
            self._aurora.set_active(False)
            self._stack.set_transition_duration(0)
            self._stack.set_visible_child_name("intro")
            self._intro.start()
            return

        was_intro = self._stack.get_visible_child_name() == "intro"
        self._intro.stop()
        self._dots_box.set_opacity(1.0)
        self._stack.set_transition_duration(
            0 if self._reduced_motion else (380 if was_intro else 180)
        )
        order = ["welcome", "options", "installing", "complete"]
        idx = order.index(name)
        for i, dot in enumerate(self._dots):
            dot.remove_css_class("active")
            dot.remove_css_class("done")
            if i == idx:
                dot.add_css_class("active")
            elif i < idx:
                dot.add_css_class("done")
        self._aurora.set_active(name == "installing")
        if name == "options":
            self._refresh_existing_install_notice()
        self._stack.set_visible_child_name(name)

    # ------------------------------------------------------------------
    # Stage 1: Welcome
    # ------------------------------------------------------------------
    def _build_welcome_page(self):
        page = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=0)
        page.set_margin_top(26)
        page.set_margin_bottom(22)
        page.set_margin_start(48)
        page.set_margin_end(48)

        center = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=10)
        center.set_valign(Gtk.Align.CENTER)
        center.set_vexpand(True)
        center.set_halign(Gtk.Align.CENTER)

        logo = HiddenPathLogoWidget(self._logo_svg, size=92, dark=self._dark)
        logo.set_margin_bottom(12)
        center.append(logo)

        title = Gtk.Label(label="Welcome to Zoar.")
        title.add_css_class("zoar-title")
        center.append(title)

        tagline = Gtk.Label(label="Pure Focus.")
        tagline.add_css_class("zoar-tagline")
        center.append(tagline)

        byline = Gtk.Label(label="By HuntNugie")
        byline.add_css_class("zoar-byline")
        byline.set_margin_bottom(22)
        center.append(byline)

        install_btn = Gtk.Button(label="Install Zoar Browser")
        install_btn.add_css_class("zoar-primary")
        install_btn.set_halign(Gtk.Align.CENTER)
        install_btn.connect("clicked", lambda *_: self.show_stage("options"))
        center.append(install_btn)

        page.append(center)

        footer_row = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=8)
        footer_row.set_halign(Gtk.Align.CENTER)
        meta_lbl = Gtk.Label(
            label=f"Zoar Browser {self._version} · Firefox ESR / Mozilla Gecko · MPL-2.0"
        )
        meta_lbl.add_css_class("zoar-footer")
        footer_row.append(meta_lbl)

        lic_btn = Gtk.Button(label="Licenses")
        lic_btn.add_css_class("zoar-link")
        lic_btn.connect("clicked", self._on_show_licenses)
        footer_row.append(lic_btn)

        page.append(footer_row)
        self._stack.add_named(page, "welcome")

    # ------------------------------------------------------------------
    # Stage 2: Installation Options
    # ------------------------------------------------------------------
    def _build_options_page(self):
        page = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=14)
        page.set_margin_top(12)
        page.set_margin_bottom(22)
        page.set_margin_start(40)
        page.set_margin_end(40)

        head_row = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=12)
        head_row.set_valign(Gtk.Align.CENTER)
        head_row.append(HiddenPathLogoWidget(self._logo_svg, size=36, dark=self._dark))
        head_text = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=2)
        h_title = Gtk.Label(label="Installation Options")
        h_title.add_css_class("zoar-section-title")
        h_title.set_xalign(0)
        h_sub = Gtk.Label(
            label="User-local installation without sudo. Your Firefox and Zoar profiles remain isolated."
        )
        h_sub.add_css_class("zoar-muted")
        h_sub.set_xalign(0)
        head_text.append(h_title)
        head_text.append(h_sub)
        head_row.append(head_text)
        page.append(head_row)

        self._existing_notice = Gtk.Label()
        self._existing_notice.set_wrap(True)
        self._existing_notice.set_xalign(0)
        self._existing_notice.add_css_class("zoar-notice")
        self._existing_notice.set_visible(False)
        page.append(self._existing_notice)

        card = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=12)
        card.add_css_class("zoar-card")

        loc_lbl = Gtk.Label(label="Installation location")
        loc_lbl.set_xalign(0)
        loc_lbl.add_css_class("zoar-tagline")
        card.append(loc_lbl)

        loc_row = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=8)
        self._path_entry = Gtk.Entry()
        self._path_entry.add_css_class("zoar-entry")
        self._path_entry.set_hexpand(True)
        self._path_entry.set_text(str(self._initial_install_dir))
        self._path_entry.connect("changed", lambda *_: self._refresh_existing_install_notice())
        loc_row.append(self._path_entry)

        browse_btn = Gtk.Button(label="Browse…")
        browse_btn.add_css_class("zoar-secondary")
        browse_btn.connect("clicked", self._on_browse_dir)
        loc_row.append(browse_btn)
        card.append(loc_row)

        self._path_error = Gtk.Label()
        self._path_error.set_wrap(True)
        self._path_error.set_xalign(0)
        self._path_error.add_css_class("zoar-error-banner")
        self._path_error.set_visible(False)
        card.append(self._path_error)

        self._sys_int_check = Gtk.CheckButton(
            label="Add Zoar Browser to Application Menu, icons, and ~/.local/bin launcher"
        )
        self._sys_int_check.set_active(True)
        card.append(self._sys_int_check)

        self._shortcut_check = Gtk.CheckButton(
            label="Create a Desktop shortcut"
        )
        self._shortcut_check.set_active(self._desktop_dir.is_dir())
        card.append(self._shortcut_check)

        iso_lbl = Gtk.Label(
            label=f"Isolated profile location: {self._xdg_data_home / 'zoar-browser/profiles/default'}"
        )
        iso_lbl.add_css_class("zoar-footer")
        iso_lbl.set_xalign(0)
        iso_lbl.set_ellipsize(2)  # PANGO_ELLIPSIZE_MIDDLE
        card.append(iso_lbl)

        page.append(card)

        spacer = Gtk.Box()
        spacer.set_vexpand(True)
        page.append(spacer)

        btn_row = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=10)
        back_btn = Gtk.Button(label="Back")
        back_btn.add_css_class("zoar-secondary")
        back_btn.connect("clicked", lambda *_: self.show_stage("welcome"))
        btn_row.append(back_btn)

        btn_spacer = Gtk.Box()
        btn_spacer.set_hexpand(True)
        btn_row.append(btn_spacer)

        self._start_install_btn = Gtk.Button(label="Install")
        self._start_install_btn.add_css_class("zoar-primary")
        self._start_install_btn.connect("clicked", self._on_start_install)
        btn_row.append(self._start_install_btn)
        page.append(btn_row)

        self._stack.add_named(page, "options")

    def _refresh_existing_install_notice(self):
        raw = self._path_entry.get_text().strip()
        target = pathlib.Path(raw) if raw else self._initial_install_dir
        ok, err = validate_install_dir(target, self._xdg_data_home)
        if not ok:
            self._path_error.set_text(err)
            self._path_error.set_visible(True)
            self._start_install_btn.set_sensitive(False)
        else:
            self._path_error.set_visible(False)
            self._start_install_btn.set_sensitive(True)

        info = detect_existing_installations(target, self._xdg_data_home)
        notes = []
        if info.user_local_dir:
            ver = info.user_local_version or "existing"
            notes.append(
                f"Existing Zoar Browser ({ver}) detected here. Setup will upgrade it in-place while preserving all workspaces, tabs, and profile data."
            )
            self._start_install_btn.set_label("Upgrade Zoar Browser")
        else:
            self._start_install_btn.set_label("Install")

        if info.system_deb_present:
            sver = info.system_deb_version or "installed"
            notes.append(
                f"System .deb package (/opt/zoar-browser, {sver}) detected. User-local installation will stay separate without requiring sudo or touching /opt."
            )
        running = find_running_zoar_pids(target)
        if running:
            notes.append(
                "An active Zoar Browser session is currently running. Close it (or use Restart Zoar Browser when finished) so the updated build takes effect."
            )
        if notes:
            self._existing_notice.set_text(" ".join(notes))
            self._existing_notice.set_visible(True)
        else:
            self._existing_notice.set_visible(False)

    def _on_browse_dir(self, *_args):
        dialog = Gtk.FileDialog(title="Choose Zoar Browser Installation Folder")
        dialog.select_folder(self, None, self._on_folder_selected)

    def _on_folder_selected(self, dialog: Gtk.FileDialog, result):
        try:
            folder = dialog.select_folder_finish(result)
            if folder and folder.get_path():
                chosen = pathlib.Path(folder.get_path())
                if chosen.name != "zoar-browser":
                    chosen = chosen / "zoar-browser"
                self._path_entry.set_text(str(chosen))
        except Exception:
            pass

    # ------------------------------------------------------------------
    # Stage 3: Installing (Soft Aurora Wave + Real Progress + Safe Rollback)
    # ------------------------------------------------------------------
    def _build_installing_page(self):
        page = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=16)
        page.set_margin_top(18)
        page.set_margin_bottom(22)
        page.set_margin_start(40)
        page.set_margin_end(40)

        head_row = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=12)
        head_row.set_valign(Gtk.Align.CENTER)
        head_row.append(HiddenPathLogoWidget(self._logo_svg, size=40, dark=self._dark))
        self._inst_heading = Gtk.Label(label="Installing Zoar Browser")
        self._inst_heading.add_css_class("zoar-section-title")
        self._inst_heading.set_xalign(0)
        head_row.append(self._inst_heading)
        page.append(head_row)

        self._aurora = SoftAuroraWaveWidget(
            reduced_motion=self._reduced_motion, dark=self._dark
        )
        page.append(self._aurora)

        card = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=10)
        card.add_css_class("zoar-card")

        top_row = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=8)
        self._status_title = Gtk.Label(label="Preparing installation…")
        self._status_title.set_xalign(0)
        self._status_title.set_hexpand(True)
        self._status_title.add_css_class("zoar-tagline")
        top_row.append(self._status_title)

        self._pct_label = Gtk.Label(label="0%")
        self._pct_label.add_css_class("zoar-muted")
        top_row.append(self._pct_label)
        card.append(top_row)

        self._progress_bar = Gtk.ProgressBar()
        self._progress_bar.add_css_class("zoar-progress")
        self._progress_bar.set_fraction(0.0)
        card.append(self._progress_bar)

        self._status_detail = Gtk.Label(label="Verifying package integrity")
        self._status_detail.set_xalign(0)
        self._status_detail.set_wrap(True)
        self._status_detail.add_css_class("zoar-muted")
        card.append(self._status_detail)

        self._inst_error_box = Gtk.Label()
        self._inst_error_box.set_wrap(True)
        self._inst_error_box.set_xalign(0)
        self._inst_error_box.add_css_class("zoar-error-banner")
        self._inst_error_box.set_visible(False)
        card.append(self._inst_error_box)

        page.append(card)

        spacer = Gtk.Box()
        spacer.set_vexpand(True)
        page.append(spacer)

        btn_row = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=10)
        self._back_after_fail_btn = Gtk.Button(label="Back to Options")
        self._back_after_fail_btn.add_css_class("zoar-secondary")
        self._back_after_fail_btn.set_visible(False)
        self._back_after_fail_btn.connect("clicked", lambda *_: self.show_stage("options"))
        btn_row.append(self._back_after_fail_btn)

        b_spacer = Gtk.Box()
        b_spacer.set_hexpand(True)
        btn_row.append(b_spacer)

        self._cancel_btn = Gtk.Button(label="Cancel")
        self._cancel_btn.add_css_class("zoar-secondary")
        self._cancel_btn.connect("clicked", self._on_cancel_install)
        btn_row.append(self._cancel_btn)
        page.append(btn_row)

        self._stack.add_named(page, "installing")

    def _on_start_install(self, *_args):
        target = pathlib.Path(self._path_entry.get_text().strip())
        ok, err = validate_install_dir(target, self._xdg_data_home)
        if not ok:
            self._path_error.set_text(err)
            self._path_error.set_visible(True)
            return

        self._inst_error_box.set_visible(False)
        self._back_after_fail_btn.set_visible(False)
        self._cancel_btn.set_label("Cancel")
        self._cancel_btn.set_sensitive(True)
        self._progress_bar.set_fraction(0.0)
        self._pct_label.set_text("0%")
        self._inst_heading.set_text("Installing Zoar Browser")
        self.show_stage("installing")

        self._cancel_event = threading.Event()
        opts = InstallOptions(
            payload_tar_xz=self._payload_path,
            expected_sha256=self._expected_sha256,
            install_dir=target,
            create_desktop_shortcut=self._shortcut_check.get_active(),
            system_integration=self._sys_int_check.get_active(),
            xdg_data_home=self._xdg_data_home,
            user_bin_dir=self._user_bin_dir,
            desktop_dir=self._desktop_dir,
        )

        def worker():
            try:
                res = install_zoar(
                    opts,
                    progress=lambda frac, title, detail: GLib.idle_add(
                        self._update_progress_ui, frac, title, detail
                    ),
                    cancel_event=self._cancel_event,
                )
                GLib.idle_add(self._on_install_success, res)
            except InstallCancelled as exc:
                GLib.idle_add(self._on_install_failed, "Installation Cancelled", str(exc))
            except Exception as exc:
                GLib.idle_add(self._on_install_failed, "Installation Failed", str(exc))

        self._install_thread = threading.Thread(target=worker, daemon=True)
        self._install_thread.start()

    def _update_progress_ui(self, frac: float, title: str, detail: str):
        self._progress_bar.set_fraction(frac)
        self._pct_label.set_text(f"{int(round(frac * 100))}%")
        self._status_title.set_text(title)
        self._status_detail.set_text(detail)
        return False

    def _on_cancel_install(self, *_args):
        if self._cancel_event and self._install_thread and self._install_thread.is_alive():
            self._cancel_btn.set_sensitive(False)
            self._status_title.set_text("Cancelling and rolling back…")
            self._cancel_event.set()
        else:
            self.close()

    def _on_install_failed(self, heading: str, message: str):
        self._aurora.set_active(False)
        self._inst_heading.set_text(heading)
        self._status_title.set_text("All changes were safely rolled back.")
        self._status_detail.set_text("Existing profiles and browser data were not modified.")
        self._inst_error_box.set_text(message)
        self._inst_error_box.set_visible(True)
        self._back_after_fail_btn.set_visible(True)
        self._cancel_btn.set_label("Close")
        self._cancel_btn.set_sensitive(True)
        return False

    def _on_install_success(self, res: InstallResult):
        self._install_result = res
        action_word = "upgraded" if res.was_upgrade else "installed"
        self._complete_summary.set_text(
            f"Zoar Browser {self._version} was {action_word} to {res.install_dir}.\n"
            f"SHA-256 verified · Profile isolated at {res.profile_dir}"
        )
        self._default_browser_check.set_sensitive(res.desktop_entry_path is not None)
        self._default_browser_check.set_active(False)
        self._default_browser_note.set_visible(False)
        running = find_running_zoar_pids(res.install_dir)
        if running:
            self._running_notice.set_text(
                "An older Zoar Browser window is still running in memory. "
                "Click Restart Zoar Browser to gracefully close the previous session and launch the updated build (your profile and workspaces are preserved)."
            )
            self._running_notice.set_visible(True)
            self._launch_btn.set_label("Restart Zoar Browser")
        else:
            self._running_notice.set_visible(False)
            self._launch_btn.set_label("Launch Zoar Browser")
        self.show_stage("complete")
        return False

    # ------------------------------------------------------------------
    # Stage 4: Installation Complete
    # ------------------------------------------------------------------
    def _build_complete_page(self):
        page = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=14)
        page.set_margin_top(26)
        page.set_margin_bottom(22)
        page.set_margin_start(48)
        page.set_margin_end(48)

        center = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=10)
        center.set_valign(Gtk.Align.CENTER)
        center.set_vexpand(True)
        center.set_halign(Gtk.Align.FILL)

        logo = HiddenPathLogoWidget(self._logo_svg, size=76, dark=self._dark)
        logo.set_margin_bottom(6)
        center.append(logo)

        title = Gtk.Label(label="Zoar is ready.")
        title.add_css_class("zoar-title")
        center.append(title)

        self._complete_summary = Gtk.Label(
            label="Zoar Browser has been installed cleanly with an isolated profile."
        )
        self._complete_summary.add_css_class("zoar-muted")
        self._complete_summary.set_justify(Gtk.Justification.CENTER)
        self._complete_summary.set_wrap(True)
        center.append(self._complete_summary)

        self._running_notice = Gtk.Label()
        self._running_notice.set_wrap(True)
        self._running_notice.set_xalign(0)
        self._running_notice.add_css_class("zoar-notice")
        self._running_notice.set_visible(False)
        center.append(self._running_notice)

        card = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=8)
        card.add_css_class("zoar-card")
        card.set_margin_top(10)

        self._default_browser_check = Gtk.CheckButton(
            label="Set Zoar Browser as my default web browser (via OS xdg-settings)"
        )
        self._default_browser_check.set_active(False)
        card.append(self._default_browser_check)

        self._default_browser_note = Gtk.Label()
        self._default_browser_note.set_xalign(0)
        self._default_browser_note.set_wrap(True)
        self._default_browser_note.add_css_class("zoar-muted")
        self._default_browser_note.set_visible(False)
        card.append(self._default_browser_note)
        center.append(card)

        page.append(center)

        btn_row = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=10)
        btn_row.set_halign(Gtk.Align.CENTER)

        done_btn = Gtk.Button(label="Done")
        done_btn.add_css_class("zoar-secondary")
        done_btn.connect("clicked", self._on_finish_only)
        btn_row.append(done_btn)

        self._launch_btn = Gtk.Button(label="Launch Zoar Browser")
        self._launch_btn.add_css_class("zoar-primary")
        self._launch_btn.connect("clicked", self._on_launch_and_close)
        btn_row.append(self._launch_btn)
        page.append(btn_row)

        self._stack.add_named(page, "complete")

    def _apply_optional_default_browser(self):
        if self._default_browser_check.get_active() and self._default_browser_check.get_sensitive():
            ok, msg = set_default_browser_os()
            self._default_browser_note.set_text(msg)
            self._default_browser_note.set_visible(True)
            return ok
        return True

    def _on_finish_only(self, *_args):
        self._apply_optional_default_browser()
        self.close()

    def _on_launch_and_close(self, *_args):
        self._apply_optional_default_browser()
        if self._install_result and self._install_result.launcher_path.is_file():
            running = find_running_zoar_pids(self._install_result.install_dir)
            if running:
                # User explicitly clicked "Restart Zoar Browser": ask running
                # user-owned Zoar parent processes to save session and exit cleanly.
                for pid in running:
                    try:
                        os.kill(pid, signal.SIGTERM)
                    except OSError:
                        pass
                deadline = time.monotonic() + 4.0
                while time.monotonic() < deadline:
                    if not find_running_zoar_pids(self._install_result.install_dir):
                        break
                    time.sleep(0.15)
            env = os.environ.copy()
            env["XDG_DATA_HOME"] = str(self._xdg_data_home)
            subprocess.Popen(
                [str(self._install_result.launcher_path), "-purgecaches"],
                env=env,
                stdin=subprocess.DEVNULL,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                start_new_session=True,
            )
        self.close()

    # ------------------------------------------------------------------
    # Licenses & Attribution Modal
    # ------------------------------------------------------------------
    def _on_show_licenses(self, *_args):
        dlg = Gtk.Window(
            transient_for=self,
            modal=True,
            title="Zoar Browser — Licenses & Attribution",
        )
        dlg.set_default_size(560, 400)
        dlg.add_css_class("zoar-setup-window")
        if self._dark:
            dlg.add_css_class("dark")
        box = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=10)
        box.set_margin_top(16)
        box.set_margin_bottom(16)
        box.set_margin_start(18)
        box.set_margin_end(18)

        scroll = Gtk.ScrolledWindow()
        scroll.set_vexpand(True)
        tv = Gtk.TextView()
        tv.set_editable(False)
        tv.set_wrap_mode(Gtk.WrapMode.WORD_CHAR)
        tv.get_buffer().set_text(self._license_text)
        scroll.set_child(tv)
        box.append(scroll)

        close_btn = Gtk.Button(label="Close")
        close_btn.add_css_class("zoar-secondary")
        close_btn.set_halign(Gtk.Align.END)
        close_btn.connect("clicked", lambda *_: dlg.close())
        box.append(close_btn)
        dlg.set_child(box)
        dlg.present()

    # ------------------------------------------------------------------
    # Deterministic Live GTK4 Stage Snapshot Helper (for QA / PO review)
    # ------------------------------------------------------------------
    def snapshot_to_png(self, out_path: pathlib.Path):
        paintable = Gtk.WidgetPaintable.new(self)
        w = max(1, self.get_width())
        h = max(1, self.get_height())
        snapshot = Gtk.Snapshot.new()
        paintable.snapshot(snapshot, float(w), float(h))
        node = snapshot.to_node()
        if node is None:
            return False
        renderer = self.get_renderer()
        if renderer is None:
            return False
        rect = Graphene.Rect().init(0.0, 0.0, float(w), float(h))
        texture = renderer.render_texture(node, rect)
        texture.save_to_png(str(out_path))
        return out_path.is_file()


class ZoarSetupApp(Gtk.Application):
    def __init__(self, args: argparse.Namespace):
        super().__init__(application_id="dev.zoarbrowser.setup")
        self._args = args
        self._win: Optional[ZoarSetupWindow] = None

    def do_activate(self):
        provider = Gtk.CssProvider()
        provider.load_from_data(ZOAR_CSS.encode("utf-8"))
        display = Gdk.Display.get_default()
        if display:
            Gtk.StyleContext.add_provider_for_display(
                display, provider, Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION
            )

        payload = pathlib.Path(self._args.payload)
        expected_sha = self._args.sha256 or ""
        if not expected_sha:
            sha_file = pathlib.Path(f"{payload}.sha256")
            if sha_file.is_file():
                expected_sha = sha_file.read_text(encoding="utf-8").strip().split()[0]

        logo_svg = pathlib.Path(self._args.logo)
        license_text = (
            "Zoar Browser — Pure Focus\n"
            "By HuntNugie\n\n"
            "Built on Mozilla Firefox ESR 153.9.0 / Gecko technology.\n"
            "Licensed under the Mozilla Public License 2.0 (MPL-2.0).\n\n"
            "Included attributions:\n"
            "- Mozilla Firefox & Gecko (MPL-2.0)\n"
            "- Lucide Icons 0.456.0 (ISC License)\n"
            "- Feather Icons (MIT License)\n"
            "- Original Zoar Focus Clock audio assets (bundled offline, see AUDIO-PROVENANCE.md)\n"
        )
        if self._args.notice and pathlib.Path(self._args.notice).is_file():
            license_text += "\n" + pathlib.Path(self._args.notice).read_text(encoding="utf-8")

        self._win = ZoarSetupWindow(
            self,
            payload_path=payload,
            expected_sha256=expected_sha,
            logo_svg=logo_svg,
            version=self._args.version,
            license_text=license_text,
            install_dir_override=pathlib.Path(self._args.install_dir) if self._args.install_dir else None,
            xdg_data_home_override=pathlib.Path(self._args.xdg_data_home) if self._args.xdg_data_home else None,
            user_bin_override=pathlib.Path(self._args.user_bin) if self._args.user_bin else None,
            desktop_dir_override=pathlib.Path(self._args.desktop_dir) if self._args.desktop_dir else None,
        )
        self._win.present()

        if self._args.capture_stages_dir:
            out_dir = pathlib.Path(self._args.capture_stages_dir)
            out_dir.mkdir(parents=True, exist_ok=True)
            self._schedule_stage_captures(out_dir)
        elif self._args.record_intro_dir:
            out_dir = pathlib.Path(self._args.record_intro_dir)
            out_dir.mkdir(parents=True, exist_ok=True)
            self._schedule_intro_recording(out_dir)

    def _schedule_intro_recording(self, out_dir: pathlib.Path):
        """Capture deterministic 30fps live GTK4/GSK4 frames of the 15.0s 'The Hidden Path' intro -> Welcome."""
        win = self._win
        fps = 30
        intro_frames = int(round(BrandIntroWidget.DURATION_S * fps))  # 450 frames
        welcome_frames = 30  # 1.0s hold on Welcome after transition
        total = intro_frames + welcome_frames
        win.show_stage("intro")
        win._intro.stop()

        def capture_frame(idx: int, retries: int = 0):
            if idx >= total:
                GLib.timeout_add(120, lambda: (win.close(), False)[1])
                return False
            if idx < intro_frames:
                win._intro.set_time_for_capture(idx / float(fps))
            elif idx == intro_frames and retries == 0:
                win.show_stage("welcome")

            def snap(i=idx, r=retries):
                ok = win.snapshot_to_png(out_dir / f"frame-{i:04d}.png")
                if not ok and r < 25:
                    GLib.timeout_add(40, lambda: capture_frame(i, r + 1))
                else:
                    capture_frame(i + 1, 0)
                return False

            GLib.timeout_add(24 if idx < intro_frames else 32, snap)
            return False

        GLib.timeout_add(420, lambda: capture_frame(0, 0))

    def _schedule_stage_captures(self, out_dir: pathlib.Path):
        """Render and capture live GTK4 Wayland snapshots of the 4 'The Hidden Path' acts + 4 Zoar Setup stages."""
        win = self._win
        steps = [
            (
                lambda: (win.show_stage("intro"), win._intro.set_time_for_capture(2.00)),
                "00a-intro-act1-unknown.png",
            ),
            (
                lambda: (win.show_stage("intro"), win._intro.set_time_for_capture(6.20)),
                "00b-intro-act2-clarity.png",
            ),
            (
                lambda: (win.show_stage("intro"), win._intro.set_time_for_capture(10.00)),
                "00c-intro-act3-hidden-path.png",
            ),
            (
                lambda: (win.show_stage("intro"), win._intro.set_time_for_capture(13.85)),
                "00d-intro-act4-pure-focus.png",
            ),
            (lambda: win.show_stage("welcome"), "01-setup-welcome.png"),
            (lambda: win.show_stage("options"), "02-setup-options.png"),
            (
                lambda: (
                    win.show_stage("installing"),
                    win._update_progress_ui(
                        0.64,
                        "Installing Zoar Browser…",
                        "Extracting runtime files (142/220) · SHA-256 verified",
                    ),
                ),
                "03-setup-installing-aurora.png",
            ),
            (
                lambda: (
                    win._complete_summary.set_text(
                        f"Zoar Browser {win._version} was installed to {win._initial_install_dir}.\n"
                        f"SHA-256 verified · Profile isolated at {win._xdg_data_home / 'zoar-browser/profiles/default'}"
                    ),
                    win._default_browser_check.set_sensitive(True),
                    win.show_stage("complete"),
                ),
                "04-setup-complete.png",
            ),
        ]

        def run_step(idx: int, retries: int = 0):
            if idx >= len(steps):
                GLib.timeout_add(250, lambda: (win.close(), False)[1])
                return False
            prep, fname = steps[idx]
            if retries == 0:
                prep()

            def snap(f=fname, i=idx, r=retries):
                ok = win.snapshot_to_png(out_dir / f)
                if not ok and r < 20:
                    GLib.timeout_add(60, lambda: run_step(i, r + 1))
                else:
                    run_step(i + 1, 0)
                return False

            GLib.timeout_add(360 if retries == 0 else 80, snap)
            return False

        GLib.timeout_add(450, lambda: run_step(0, 0))


def main() -> int:
    parser = argparse.ArgumentParser(description="Zoar Setup graphical installer")
    parser.add_argument("--payload", required=True, help="Path to zoar-browser-*.tar.xz payload")
    parser.add_argument("--sha256", default="", help="Expected SHA-256 hex digest of payload")
    parser.add_argument("--logo", required=True, help="Path to official zoar-hidden-path-color.svg")
    parser.add_argument("--version", default="153.9.0", help="Zoar Browser version string")
    parser.add_argument("--notice", default="", help="Optional path to NOTICE/attribution file")
    parser.add_argument("--install-dir", default="", help="Default installation directory override")
    parser.add_argument("--xdg-data-home", default="", help="XDG_DATA_HOME override")
    parser.add_argument("--user-bin", default="", help="User bin directory override")
    parser.add_argument("--desktop-dir", default="", help="Desktop directory override")
    parser.add_argument("--capture-stages-dir", default="", help="Capture live GTK4 stage PNGs and exit")
    parser.add_argument("--record-intro-dir", default="", help="Capture 30fps live GTK4 intro animation frames and exit")
    args = parser.parse_args()

    app = ZoarSetupApp(args)
    return app.run(None)


if __name__ == "__main__":
    sys.exit(main())
