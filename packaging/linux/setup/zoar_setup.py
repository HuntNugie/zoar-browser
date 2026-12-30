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
import zipfile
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
  background-color: #ebe6f9;
  color: #1c172b;
  font-family: "Inter", "Ubuntu", "Cantarell", sans-serif;
}

window.zoar-setup-window.dark {
  background-color: #0d0a1a;
  color: #f6f3ff;
}

.zoar-topbar {
  background: transparent;
  min-height: 40px;
  padding: 8px 12px 0 12px;
}

.zoar-step-dots {
  margin-top: 2px;
  padding: 5px 12px;
  border-radius: 999px;
  background-color: rgba(255, 255, 255, 0.52);
  border: 1px solid rgba(64, 56, 88, 0.14);
}

.dark .zoar-step-dots {
  background-color: rgba(16, 13, 30, 0.54);
  border: 1px solid rgba(201, 169, 255, 0.22);
}

.zoar-dot {
  min-width: 8px;
  min-height: 8px;
  border-radius: 999px;
  background-color: rgba(64, 56, 88, 0.26);
  transition: all 180ms ease;
}

.dark .zoar-dot {
  background-color: rgba(201, 169, 255, 0.30);
}

.zoar-dot.active {
  min-width: 24px;
  min-height: 8px;
  background-color: #403858;
}

.dark .zoar-dot.active {
  background-color: #c9a9ff;
}

.zoar-dot.done {
  background-color: #a99cd0;
}

.zoar-logo-plate {
  border-radius: 22px;
  padding: 12px;
  background-color: rgba(250, 247, 255, 0.94);
  border: 1px solid rgba(228, 211, 255, 0.55);
  box-shadow: 0 12px 32px rgba(96, 68, 185, 0.34);
}

.zoar-logo-plate.compact {
  border-radius: 16px;
  padding: 8px;
}

.zoar-welcome-glass {
  background-color: rgba(255, 255, 255, 0.72);
  border: 1px solid rgba(255, 255, 255, 0.78);
  border-radius: 24px;
  padding: 28px 42px;
  box-shadow: 0 18px 44px rgba(56, 40, 108, 0.14);
}

.dark .zoar-welcome-glass {
  background-color: rgba(16, 13, 32, 0.66);
  border: 1px solid rgba(201, 169, 255, 0.24);
  box-shadow: 0 22px 52px rgba(5, 3, 16, 0.52);
}

.zoar-title {
  font-size: 28px;
  font-weight: 700;
  letter-spacing: -0.02em;
  color: #1c172b;
}

.dark .zoar-title {
  color: #f8f5ff;
}

.zoar-tagline {
  font-size: 16px;
  font-weight: 600;
  color: #403858;
  letter-spacing: 0.01em;
}

.dark .zoar-tagline {
  color: #d6beff;
}

.zoar-byline {
  font-size: 13px;
  font-weight: 500;
  color: #5b5274;
}

.dark .zoar-byline {
  color: #c1b3e6;
}

.zoar-section-title {
  font-size: 22px;
  font-weight: 700;
  letter-spacing: -0.015em;
  color: #1c172b;
}

.dark .zoar-section-title {
  color: #f8f5ff;
}

.zoar-muted {
  font-size: 13px;
  color: #4b4363;
}

.dark .zoar-muted {
  color: #cfc6e8;
}

.zoar-card {
  background-color: rgba(255, 255, 255, 0.80);
  border: 1px solid rgba(112, 92, 168, 0.22);
  border-radius: 18px;
  padding: 16px 18px;
  box-shadow: 0 12px 32px rgba(52, 38, 102, 0.10);
}

.dark .zoar-card {
  background-color: rgba(18, 15, 34, 0.74);
  border: 1px solid rgba(201, 169, 255, 0.24);
  box-shadow: 0 14px 36px rgba(4, 2, 14, 0.44);
}

.zoar-notice {
  background-color: rgba(246, 240, 255, 0.84);
  border: 1px solid rgba(140, 114, 206, 0.40);
  border-radius: 12px;
  padding: 10px 14px;
  font-size: 12.5px;
  color: #2f2746;
}

.dark .zoar-notice {
  background-color: rgba(34, 26, 62, 0.78);
  border-color: rgba(201, 169, 255, 0.34);
  color: #efe6ff;
}

.zoar-error-banner {
  background-color: rgba(255, 236, 238, 0.88);
  border: 1px solid rgba(196, 62, 74, 0.42);
  border-radius: 12px;
  padding: 10px 14px;
  font-size: 12.5px;
  color: #8f1d28;
}

.dark .zoar-error-banner {
  background-color: rgba(66, 20, 30, 0.82);
  border-color: rgba(239, 114, 126, 0.44);
  color: #ffd0d5;
}

button.zoar-primary {
  background-image: linear-gradient(135deg, #403858, #634aa8, #8c6cd6);
  color: #ffffff;
  font-weight: 600;
  font-size: 14px;
  border-radius: 999px;
  padding: 11px 28px;
  border: 1px solid rgba(255, 255, 255, 0.20);
  box-shadow: 0 8px 24px rgba(64, 56, 88, 0.28);
}

button.zoar-primary:hover {
  background-image: linear-gradient(135deg, #4c4268, #7256be, #9b7ce4);
}

button.zoar-primary:disabled {
  opacity: 0.45;
  box-shadow: none;
}

.dark button.zoar-primary {
  background-image: linear-gradient(135deg, #a99cd0, #c9a9ff, #e8b3df);
  color: #141022;
  border: 1px solid rgba(255, 255, 255, 0.34);
  box-shadow: 0 8px 26px rgba(169, 156, 208, 0.30);
}

.dark button.zoar-primary:hover {
  background-image: linear-gradient(135deg, #b8ace0, #d8beff, #f2c4ea);
}

button.zoar-secondary {
  background-image: none;
  background-color: rgba(255, 255, 255, 0.78);
  color: #2f2648;
  font-weight: 600;
  font-size: 13.5px;
  border-radius: 999px;
  padding: 9px 18px;
  border: 1px solid rgba(64, 56, 88, 0.28);
  box-shadow: 0 4px 12px rgba(52, 38, 102, 0.08);
}

button.zoar-secondary:hover {
  background-image: none;
  background-color: rgba(255, 255, 255, 0.94);
}

.dark button.zoar-secondary {
  background-image: none;
  background-color: rgba(24, 19, 44, 0.74);
  color: #f0e8ff;
  border-color: rgba(201, 169, 255, 0.34);
  box-shadow: 0 4px 14px rgba(5, 3, 16, 0.32);
}

.dark button.zoar-secondary:hover {
  background-image: none;
  background-color: rgba(46, 36, 82, 0.86);
}

button.zoar-link {
  background: transparent;
  border: none;
  box-shadow: none;
  color: #463a68;
  font-size: 12px;
  padding: 4px 8px;
}

button.zoar-link:hover {
  color: #2c2246;
  text-decoration: underline;
}

.dark button.zoar-link {
  color: #cbb8f6;
}

entry.zoar-entry {
  border-radius: 10px;
  padding: 7px 11px;
  border: 1px solid rgba(64, 56, 88, 0.26);
  background-color: rgba(250, 248, 255, 0.92);
  color: #1c172b;
  outline-color: #a99cd0;
}

entry.zoar-entry:focus-within {
  border-color: #403858;
  box-shadow: 0 0 0 2px rgba(169, 156, 208, 0.42);
  outline: none;
}

entry.zoar-entry > text > selection {
  background-color: rgba(169, 156, 208, 0.45);
  color: #1c172b;
}

.dark entry.zoar-entry {
  border-color: rgba(201, 169, 255, 0.32);
  background-color: rgba(14, 11, 26, 0.86);
  color: #f6f3ff;
}

.dark entry.zoar-entry:focus-within {
  border-color: #c9a9ff;
  box-shadow: 0 0 0 2px rgba(201, 169, 255, 0.32);
}

.dark entry.zoar-entry > text > selection {
  background-color: rgba(201, 169, 255, 0.38);
  color: #ffffff;
}

checkbutton check {
  background-image: none;
  border-radius: 6px;
  border: 1px solid rgba(64, 56, 88, 0.42);
  background-color: rgba(255, 255, 255, 0.82);
}

.dark checkbutton check {
  background-image: none;
  border-color: rgba(201, 169, 255, 0.48);
  background-color: rgba(16, 13, 30, 0.70);
}

checkbutton check:checked {
  background-image: none;
  background-color: #403858;
  border-color: #403858;
  color: #ffffff;
}

.dark checkbutton check:checked {
  background-image: none;
  background-color: #c9a9ff;
  border-color: #c9a9ff;
  color: #141022;
}

progressbar.zoar-progress trough {
  min-height: 8px;
  border-radius: 999px;
  border: none;
  background-color: rgba(64, 56, 88, 0.16);
}

.dark progressbar.zoar-progress trough {
  background-color: rgba(201, 169, 255, 0.20);
}

progressbar.zoar-progress progress {
  min-height: 8px;
  border-radius: 999px;
  border: none;
  background-image: linear-gradient(90deg, #403858, #8c6cd6, #c9a9ff, #eb9ad0);
}

.zoar-footer {
  font-size: 11.5px;
  color: #534a6c;
}

.dark .zoar-footer {
  color: #bdb1dc;
}

.zoar-intro-tagline {
  font-size: 19px;
  font-weight: 600;
  letter-spacing: 0.10em;
  color: #2f2648;
}

.dark .zoar-intro-tagline {
  color: #f4ecff;
  text-shadow: 0 2px 16px rgba(14, 8, 36, 0.72);
}

windowcontrols button {
  background-image: none;
  background-color: rgba(255, 255, 255, 0.68);
  color: #2d2544;
  border-radius: 999px;
  min-width: 26px;
  min-height: 26px;
  margin-left: 4px;
}

windowcontrols button:hover {
  background-image: none;
  background-color: rgba(255, 255, 255, 0.90);
}

.dark windowcontrols button {
  background-image: none;
  background-color: rgba(16, 13, 30, 0.62);
  color: #efe9ff;
}

.dark windowcontrols button:hover {
  background-image: none;
  background-color: rgba(46, 36, 82, 0.84);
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
        self._phase = 0.0
        self._last_frame_us: Optional[int] = None
        self._tick_id: Optional[int] = None
        self.set_size_request(-1, 86)
        self.set_hexpand(True)

    def set_active(self, active: bool):
        if active and not self._reduced_motion:
            if self._tick_id is None:
                self._last_frame_us = None
                self._tick_id = self.add_tick_callback(self._on_tick)
        else:
            if self._tick_id is not None:
                self.remove_tick_callback(self._tick_id)
                self._tick_id = None
            self.queue_draw()

    def _on_tick(self, _widget: Gtk.Widget, clock: Gdk.FrameClock) -> bool:
        now = clock.get_frame_time()
        if self._last_frame_us is not None:
            self._phase += (now - self._last_frame_us) * (0.045 / 33_000)
        self._last_frame_us = now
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

        # Soft translucent Liquid Glass backdrop harmonizing with Liquid Aurora
        start_pt = Graphene.Point().init(0.0, 0.0)
        end_pt = Graphene.Point().init(width, height)
        if self._dark:
            bg_stops = [
                _color_stop(0.0, 0.09, 0.07, 0.19, 0.62),
                _color_stop(0.5, 0.25, 0.20, 0.44, 0.48),
                _color_stop(1.0, 0.11, 0.08, 0.22, 0.62),
            ]
        else:
            bg_stops = [
                _color_stop(0.0, 0.96, 0.93, 1.00, 0.68),
                _color_stop(0.5, 0.91, 0.85, 0.99, 0.56),
                _color_stop(1.0, 0.96, 0.92, 0.99, 0.68),
            ]
        snapshot.append_linear_gradient(bounds, start_pt, end_pt, bg_stops)

        # Three organic multi-harmonic Liquid Aurora wave ribbons (lavender + restrained rose highlight)
        ribbons = [
            (0.45, 13.5, 1.30, 0.0, (0.580, 0.440, 0.880, 0.46 if not self._dark else 0.54)),  # Deep lavender-indigo
            (0.58, 10.5, 1.85, 1.7, (0.788, 0.663, 1.000, 0.50 if not self._dark else 0.48)),  # #C9A9FF
            (0.70, 7.8, 0.95, 3.1, (0.920, 0.585, 0.810, 0.44 if not self._dark else 0.42)),   # Restrained orchid-pink crest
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


class AuroraFrameCache:
    """Decode one theme ahead of playback, retaining at most 11 samples plus the poster."""

    def __init__(self, path: pathlib.Path):
        self._archive = zipfile.ZipFile(path)
        self.count = len(self._archive.infolist())
        self.poster = self._decode(0)
        self._condition = threading.Condition()
        self._wanted: tuple[int, ...] = ()
        self._frames: dict[int, Optional[Gdk.Texture]] = {}
        self._closed = False
        self._worker: Optional[threading.Thread] = None

    def _decode(self, index: int) -> Optional[Gdk.Texture]:
        try:
            data = self._archive.read(f"{index:04d}.jpg")
            return Gdk.Texture.new_from_bytes(GLib.Bytes.new(data))
        except (GLib.Error, OSError, KeyError, zipfile.BadZipFile):
            return None

    def prefetch(self, index: int):
        if self._wanted and self._wanted[0] == index:
            return
        # Prioritize the current pair. Keep two trailing samples so the
        # previous snapshot can still share its textures with the renderer.
        wanted = tuple((index + offset) % self.count for offset in range(9))
        keep = wanted + ((index - 1) % self.count, (index - 2) % self.count)
        with self._condition:
            self._wanted = wanted
            self._frames = {i: self._frames[i] for i in keep if i in self._frames}
            if 0 in wanted:
                self._frames[0] = self.poster
            if self._worker is None:
                self._worker = threading.Thread(target=self._prefetch_loop, daemon=True)
                self._worker.start()
            self._condition.notify()

    def _prefetch_loop(self):
        while True:
            with self._condition:
                index = next((i for i in self._wanted if i not in self._frames), None)
                if self._closed:
                    return
                if index is None:
                    self._condition.wait()
                    continue
            texture = self._decode(index)
            with self._condition:
                if index in self._wanted:
                    self._frames[index] = texture

    def get_pair(self, index: int, scrub: bool = False):
        following = (index + 1) % self.count
        if scrub:
            return self._decode(index), self._decode(following)
        with self._condition:
            return self._frames.get(index), self._frames.get(following)

    def close(self):
        with self._condition:
            self._closed = True
            self._condition.notify()
        if self._worker is not None:
            self._worker.join()
        self._archive.close()


class LiquidAuroraBackdropWidget(Gtk.Widget):
    """One frame-clock-driven fluid surface behind the intro and all installer stages."""

    LOOP_SECONDS_INTRO = 11.5
    LOOP_SECONDS_AMBIENT = 24.0

    def __init__(self, assets_dir: pathlib.Path, dark: bool, reduced_motion: bool):
        super().__init__()
        self._dark = dark
        self._reduced_motion = reduced_motion
        theme = "dark" if dark else "light"
        self._asset_path = assets_dir / f"aurora-{theme}.zip"
        self._frames: Optional[AuroraFrameCache] = None
        self._last_sample: tuple[Optional[Gdk.Texture], Optional[Gdk.Texture], float] = (
            None, None, 0.0
        )
        self._cycles = 0.0
        self._calm = 1.0 if reduced_motion else 0.0
        self._target_calm = self._calm
        self._capture_override: Optional[float] = None
        self._last_frame_us: Optional[int] = None
        self._tick_id: Optional[int] = None
        self.set_hexpand(True)
        self.set_vexpand(True)
        self.set_can_target(False)

    def do_root(self):
        Gtk.Widget.do_root(self)
        try:
            self._frames = AuroraFrameCache(self._asset_path)
        except (OSError, zipfile.BadZipFile):
            pass
        if self._frames and self._frames.poster is not None:
            self._last_sample = (self._frames.poster, None, 0.0)
        if not self._reduced_motion:
            if self._frames and self._frames.count > 1:
                self._frames.prefetch(self._sample_index(self._cycles)[0])
            self._tick_id = self.add_tick_callback(self._on_tick)

    def do_unroot(self):
        self.stop()
        if self._frames:
            self._frames.close()
            self._frames = None
        self._last_sample = (None, None, 0.0)
        Gtk.Widget.do_unroot(self)

    def set_calm(self, calm: float, instant: bool = False):
        self._target_calm = calm
        if instant or self._reduced_motion:
            self._calm = self._target_calm
        self.queue_draw()

    def set_capture_time(self, seconds: Optional[float], calm: Optional[float] = None):
        """Deterministic time control for live GTK4 QA captures & 30fps video recording."""
        self._capture_override = seconds
        if calm is not None:
            self._calm = _clamp01(calm)
            self._target_calm = self._calm
        self.queue_draw()

    def stop(self):
        if self._tick_id is not None:
            self.remove_tick_callback(self._tick_id)
            self._tick_id = None
        self._last_frame_us = None

    def _sample_index(self, cycles: float) -> tuple[int, float]:
        position = (cycles % 1.0) * self._frames.count
        index = int(position)
        return index % self._frames.count, position - index

    def _on_tick(self, _widget: Gtk.Widget, clock: Gdk.FrameClock) -> bool:
        now = clock.get_frame_time()
        dt = 0.0 if self._last_frame_us is None else (now - self._last_frame_us) / 1_000_000
        self._last_frame_us = now
        if self._capture_override is None:
            # Integrate changing speed over real elapsed time, including a
            # missed refresh. Stage changes only adjust the rate and scrim.
            old_period = _lerp(self.LOOP_SECONDS_INTRO, self.LOOP_SECONDS_AMBIENT, self._calm)
            delta_calm = self._target_calm - self._calm
            ramp_time = min(dt, abs(delta_calm) * 0.65)
            self._calm += math.copysign(ramp_time / 0.65, delta_calm)
            period = _lerp(self.LOOP_SECONDS_INTRO, self.LOOP_SECONDS_AMBIENT, self._calm)
            delta_period = period - old_period
            if abs(delta_period) > 1e-8:
                self._cycles += ramp_time * math.log1p(delta_period / old_period) / delta_period
            else:
                self._cycles += ramp_time / old_period
            self._cycles += (dt - ramp_time) / period
            if self._frames and self._frames.count > 1:
                self._frames.prefetch(self._sample_index(self._cycles)[0])
            self.queue_draw()
        return True

    def do_snapshot(self, snapshot: Gtk.Snapshot):
        width = float(self.get_width())
        height = float(self.get_height())
        if width <= 2.0 or height <= 2.0:
            return

        bounds = Graphene.Rect().init(0.0, 0.0, width, height)
        cycles = self._cycles
        if self._capture_override is not None and not self._reduced_motion:
            cycles = self._capture_override / self.LOOP_SECONDS_INTRO
        # Only wrap the sample index. Keep the independent drift and sheen
        # continuous across the last-to-first texture boundary.
        t_sec = cycles * self.LOOP_SECONDS_INTRO
        texture, following, blend = self._last_sample
        if self._frames and self._frames.count > 1 and not self._reduced_motion:
            index, fraction = self._sample_index(cycles)
            current, next_texture = self._frames.get_pair(index, self._capture_override is not None)
            if current is not None and next_texture is not None:
                texture, following, blend = current, next_texture, fraction
                self._last_sample = (texture, following, blend)

        if texture is not None:
            # Subtle organic breathing zoom & micro-drift (zero edge clipping)
            zoom = 1.05 + 0.025 * math.sin(t_sec * 0.42) * (1.0 - 0.55 * self._calm)
            dx = math.sin(t_sec * 0.31) * 10.0 * (1.0 - 0.6 * self._calm)
            dy = math.cos(t_sec * 0.27) * 7.0 * (1.0 - 0.6 * self._calm)
            rw = width * zoom
            rh = height * zoom
            tex_rect = Graphene.Rect().init(
                (width - rw) * 0.5 + dx,
                (height - rh) * 0.5 + dy,
                rw,
                rh,
            )
            snapshot.push_clip(bounds)
            # Only interpolate the fractional refresh offset between dense,
            # motion-coherent samples. Linear weights keep velocity at joins.
            if following is not None and blend >= 255 / 256:
                texture, blend = following, 0.0
            snapshot.append_scaled_texture(texture, Gsk.ScalingFilter.LINEAR, tex_rect)
            if following is not None and blend > 1 / 256:
                snapshot.push_opacity(blend)
                snapshot.append_scaled_texture(following, Gsk.ScalingFilter.LINEAR, tex_rect)
                snapshot.pop()
            snapshot.pop()
        else:
            # Graceful fallback if assets directory is unavailable
            top_pt = Graphene.Point().init(0.0, 0.0)
            bot_pt = Graphene.Point().init(width, height)
            if self._dark:
                fb = [
                    _color_stop(0.0, 0.05, 0.04, 0.14, 1.0),
                    _color_stop(0.5, 0.25, 0.22, 0.35, 1.0),
                    _color_stop(1.0, 0.10, 0.07, 0.24, 1.0),
                ]
            else:
                fb = [
                    _color_stop(0.0, 0.92, 0.89, 0.98, 1.0),
                    _color_stop(0.5, 0.86, 0.82, 0.96, 1.0),
                    _color_stop(1.0, 0.96, 0.91, 0.98, 1.0),
                ]
            snapshot.append_linear_gradient(bounds, top_pt, bot_pt, fb)

        # Subtle drifting glossy light reflection across the liquid surface
        sheen_x = width * (0.50 + 0.24 * math.sin(t_sec * 0.36))
        sheen_y = height * (0.38 + 0.16 * math.cos(t_sec * 0.29))
        sheen_a = (0.14 if self._dark else 0.18) * (1.0 - 0.55 * self._calm)
        if sheen_a > 0.004:
            snapshot.append_radial_gradient(
                bounds,
                Graphene.Point().init(sheen_x, sheen_y),
                width * 0.48,
                height * 0.44,
                0.0,
                1.0,
                [
                    _color_stop(0.0, 0.92, 0.72, 0.96, sheen_a),
                    _color_stop(0.50, 0.663, 0.612, 0.816, sheen_a * 0.35),
                    _color_stop(1.0, 0.251, 0.220, 0.345, 0.0),
                ],
            )

        # Calm readability veil over Liquid Aurora during Welcome / Options / Installing / Complete
        if self._calm > 0.004:
            if self._dark:
                snapshot.append_color(_rgba(0.048, 0.036, 0.098, 0.54 * self._calm), bounds)
            else:
                snapshot.append_color(_rgba(0.985, 0.976, 1.000, 0.46 * self._calm), bounds)


class BrandIntroWidget(Gtk.Widget):
    """
    ~15-second Liquid Aurora + 3D Hidden Path cinematic brand introduction rendered
    transparently over the shared LiquidAuroraBackdropWidget so the intro flows
    seamlessly into the Welcome screen with zero visual jump:

      - Act I   (0.0–4.0s)  — Liquid Awakening:
            Velvet midnight veil lifts into full living Liquid Aurora folds
            (deep indigo, royal purple, lavender, restrained glossy orchid-pink).
      - Act II  (4.0–7.5s)  — The Hidden Path Opens:
            A serene luminous focal clearing breathes open at center with subtle
            reflective depth guiding focus toward the emerging emblem.
      - Act III (7.5–12.4s) — 3D Hidden Path Emergence:
            The official Hidden Path emblem rises as a dimensional, bevel-extruded
            3D sculptural object with realistic key/rim lighting, soft floating
            shadow, and gentle 3D perspective rotation settling face-forward.
      - Act IV  (12.4–15.0s) — Pure Focus & Seamless Welcome Handoff:
            3D lighting calms at 1:1 exact alignment into the untouched official
            colored Hidden Path logo (#403858 & #A99CD0) + "Pure Focus.", then
            hands off continuously into the Liquid Aurora Welcome stage.
    """

    DURATION_S = 15.0

    def __init__(
        self,
        svg_path: pathlib.Path,
        assets_dir: pathlib.Path,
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
        self._logo3d_textures: list[Gdk.Texture] = []
        if assets_dir.is_dir():
            for p in sorted(assets_dir.glob("logo3d-*.png")):
                try:
                    self._logo3d_textures.append(
                        Gdk.Texture.new_from_file(Gio.File.new_for_path(str(p)))
                    )
                except Exception:
                    pass

        self._elapsed = 0.0
        self._start_frame_us: Optional[int] = None
        self._tick_id: Optional[int] = None
        self._finished = False
        self.set_hexpand(True)
        self.set_vexpand(True)

        # Allow instant skip via click without forcing users to wait
        click = Gtk.GestureClick.new()
        click.connect("released", lambda *_: self.finish_now())
        self.add_controller(click)

    def start(self):
        self.stop()
        self._finished = False
        self._elapsed = 0.0
        self._start_frame_us = None
        if self._on_progress:
            self._on_progress(0.0)
        self._tick_id = self.add_tick_callback(self._on_tick)
        self.queue_draw()

    def set_time_for_capture(self, seconds: float):
        """Deterministic scrubber for live GTK4 QA captures & 30fps video recording."""
        self.stop()
        self._elapsed = max(0.0, min(self.DURATION_S, seconds))
        if self._on_progress:
            self._on_progress(self._elapsed)
        self.queue_draw()

    def stop(self):
        if self._tick_id is not None:
            self.remove_tick_callback(self._tick_id)
            self._tick_id = None

    def finish_now(self):
        if self._finished:
            return
        self._finished = True
        self.stop()
        self._on_finished()

    def _on_tick(self, _widget: Gtk.Widget, clock: Gdk.FrameClock) -> bool:
        now = clock.get_frame_time()
        if self._start_frame_us is None:
            self._start_frame_us = now
        self._elapsed = min(self.DURATION_S, (now - self._start_frame_us) / 1_000_000)
        if self._on_progress:
            self._on_progress(self._elapsed)
        self.queue_draw()
        if self._elapsed >= self.DURATION_S:
            self._tick_id = None
            self.finish_now()
            return False
        return True

    def do_snapshot(self, snapshot: Gtk.Snapshot):
        width = float(self.get_width())
        height = float(self.get_height())
        if width <= 2.0 or height <= 2.0:
            return

        t = self._elapsed
        bounds = Graphene.Rect().init(0.0, 0.0, width, height)
        cx = width * 0.5
        cy = height * 0.43

        # ------------------------------------------------------------------
        # 1. Act I Opening Veil Lift (0.0–1.5s): Graceful cinema fade-in
        # ------------------------------------------------------------------
        opening_veil = 1.0 - _smootherstep(t / 1.45)
        if opening_veil > 0.004:
            if self._dark:
                snapshot.append_color(_rgba(0.032, 0.022, 0.075, opening_veil * 0.88), bounds)
            else:
                snapshot.append_color(_rgba(0.96, 0.94, 0.99, opening_veil * 0.85), bounds)

        # ------------------------------------------------------------------
        # 2. Act II (3.8–12.5s) — The Hidden Path Opens:
        #    Soft reflective focal aura & tranquil liquid depth clearing at center
        # ------------------------------------------------------------------
        focal_in = _smootherstep((t - 3.6) / 3.0)
        outro_calm = _smootherstep((t - 13.6) / 1.4)
        if focal_in > 0.004:
            # Gentle dark/light radial focal cushion so the 3D Hidden Path pops cleanly
            cushion_a = focal_in * (0.44 if self._dark else 0.34) * (1.0 - 0.30 * outro_calm)
            if self._dark:
                c_stops = [
                    _color_stop(0.0, 0.050, 0.036, 0.115, cushion_a),
                    _color_stop(0.48, 0.095, 0.068, 0.215, cushion_a * 0.62),
                    _color_stop(0.82, 0.050, 0.036, 0.115, cushion_a * 0.18),
                    _color_stop(1.0, 0.050, 0.036, 0.115, 0.0),
                ]
            else:
                c_stops = [
                    _color_stop(0.0, 1.000, 0.992, 1.000, cushion_a * 1.15),
                    _color_stop(0.55, 0.965, 0.945, 1.000, cushion_a * 0.65),
                    _color_stop(1.0, 0.965, 0.945, 1.000, 0.0),
                ]
            snapshot.append_radial_gradient(
                bounds,
                Graphene.Point().init(cx, cy),
                235.0,
                195.0,
                0.0,
                1.0,
                c_stops,
            )

            # Luminous Liquid Aurora halo breathing behind the emerging 3D logo
            halo_rise = _smootherstep((t - 4.4) / 3.4) * (1.0 - 0.32 * outro_calm)
            if halo_rise > 0.004:
                breathe = 1.0 + 0.045 * math.sin(t * 1.15)
                ha = halo_rise * (0.38 if self._dark else 0.30)
                snapshot.append_radial_gradient(
                    bounds,
                    Graphene.Point().init(cx, cy),
                    180.0 * breathe,
                    155.0 * breathe,
                    0.0,
                    1.0,
                    [
                        _color_stop(0.0, 0.93, 0.78, 1.00, ha),
                        _color_stop(0.36, 0.76, 0.60, 0.98, ha * 0.56),
                        _color_stop(0.68, 0.91, 0.56, 0.80, ha * 0.22),
                        _color_stop(1.0, 0.663, 0.612, 0.816, 0.0),
                    ],
                )

            # Subtle curved liquid-glass reflection ring emerging right before the 3D logo rises (4.5–9.2s)
            ring_vis = _smootherstep((t - 4.5) / 1.8) * (1.0 - _smootherstep((t - 8.4) / 2.0))
            if ring_vis > 0.004:
                ring_r = _lerp(132.0, 74.0, _smootherstep((t - 4.5) / 4.2))
                ring_b = Gsk.PathBuilder.new()
                segs = 64
                for i in range(segs + 1):
                    ang = (i / float(segs)) * math.tau
                    wobble = 1.0 + 0.04 * math.sin(ang * 3.0 + t * 0.85)
                    rx = cx + math.cos(ang) * ring_r * wobble
                    ry = cy + math.sin(ang) * (ring_r * 0.82) * wobble
                    if i == 0:
                        ring_b.move_to(rx, ry)
                    else:
                        ring_b.line_to(rx, ry)
                ring_b.close()
                ring_path = ring_b.to_path()
                snapshot.push_blur(14.0)
                snapshot.append_stroke(
                    ring_path,
                    _round_stroke(6.5),
                    _rgba(0.90, 0.74, 1.00, (0.26 if self._dark else 0.22) * ring_vis),
                )
                snapshot.pop()

        # ------------------------------------------------------------------
        # 3. Act III–IV (7.2–15.0s) — Dimensional 3D Hidden Path Logo Reveal
        #    Emerges from the Liquid Aurora, rotates gently face-forward, and
        #    settles seamlessly into the exact official colored Zoar logo.
        # ------------------------------------------------------------------
        if t >= 7.1 and self._full_tex is not None:
            emerge = _smootherstep((t - 7.15) / 1.65)
            # 3D rotation & lighting progression over 7.15s -> 13.0s
            seq_u = _clamp01((t - 7.15) / 5.85)
            # Final seamless handoff from 3D last frame -> exact untouched flat SVG + frosted plate
            flat_handoff = _smootherstep((t - 12.15) / 1.05)

            logo_box_size = 104.0
            final_flat_size = 80.0 if self._dark else 96.0
            # Size of 3D sculptural emblem gently settles from dramatic 126px -> exact final size
            size_3d = _lerp(106.0, 128.0, emerge) * _lerp(1.0, final_flat_size / 128.0, flat_handoff)
            # Gentle buoyant lift emerging out of the liquid depth
            lift_y = (1.0 - emerge) * 20.0 + math.sin(max(0.0, t - 7.2) * 1.1) * 3.0 * (1.0 - flat_handoff)

            # In dark mode, gently materialize the frosted Liquid Glass emblem plate
            # matching the Welcome stage so untouched Deep Purple (#403858) has crisp contrast
            plate_alpha = _smootherstep((t - 11.75) / 1.15)
            if self._dark and plate_alpha > 0.004:
                ps = logo_box_size * _lerp(0.92, 1.0, plate_alpha)
                plate_rect = Graphene.Rect().init(cx - ps * 0.5, cy - ps * 0.5, ps, ps)
                plate_rr = Gsk.RoundedRect()
                plate_rr.init_from_rect(plate_rect, 24.0)
                snapshot.push_rounded_clip(plate_rr)
                snapshot.append_color(
                    _rgba(0.975, 0.965, 1.000, 0.94 * plate_alpha),
                    plate_rect,
                )
                snapshot.pop()

            # Render 3D extruded & beveled Hidden Path sequence with sub-frame interpolation
            n3d = len(self._logo3d_textures)
            if n3d >= 2 and flat_handoff < 0.995:
                pos = seq_u * (n3d - 1)
                i0 = min(n3d - 1, int(math.floor(pos)))
                i1 = min(n3d - 1, i0 + 1)
                f = pos - math.floor(pos)
                alpha_3d = emerge * (1.0 - flat_handoff)
                rect_3d = Graphene.Rect().init(
                    cx - size_3d * 0.5,
                    cy - size_3d * 0.5 + lift_y,
                    size_3d,
                    size_3d,
                )
                if alpha_3d > 0.004:
                    snapshot.push_opacity(alpha_3d)
                    snapshot.append_scaled_texture(
                        self._logo3d_textures[i0], Gsk.ScalingFilter.TRILINEAR, rect_3d
                    )
                    if i1 != i0 and f > 0.004:
                        snapshot.push_opacity(f)
                        snapshot.append_scaled_texture(
                            self._logo3d_textures[i1], Gsk.ScalingFilter.TRILINEAR, rect_3d
                        )
                        snapshot.pop()
                    snapshot.pop()

            # Exact untouched official colored Hidden Path SVG at 100% fidelity
            flat_alpha = flat_handoff if n3d >= 2 else emerge
            if flat_alpha > 0.004:
                settle = 1.0 + 0.008 * math.sin(_clamp01((t - 12.8) / 1.4) * math.pi)
                sz = final_flat_size * settle
                rect_full = Graphene.Rect().init(cx - sz * 0.5, cy - sz * 0.5, sz, sz)
                snapshot.push_opacity(flat_alpha)
                snapshot.append_scaled_texture(
                    self._full_tex, Gsk.ScalingFilter.TRILINEAR, rect_full
                )
                snapshot.pop()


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
        self._close_after_install = False
        self._install_result: Optional[InstallResult] = None
        self.connect("close-request", self._on_close_request)

        self.set_default_size(680, 520)
        self.set_resizable(False)
        self.set_decorated(True)
        self.add_css_class("zoar-setup-window")
        if self._dark:
            self.add_css_class("dark")

        # Hide solid system titlebar so Liquid Aurora flows edge-to-edge across the entire window,
        # while providing a native draggable Gtk.WindowHandle + WindowControls floating cleanly on top.
        empty_tb = Gtk.Box()
        empty_tb.set_visible(False)
        self.set_titlebar(empty_tb)

        assets_dir = SCRIPT_DIR / "assets"
        self._backdrop = LiquidAuroraBackdropWidget(
            assets_dir=assets_dir,
            dark=self._dark,
            reduced_motion=self._reduced_motion,
        )

        # Floating draggable top bar with step dots and native minimize/close buttons
        topbar = Gtk.CenterBox()
        topbar.add_css_class("zoar-topbar")
        topbar.set_hexpand(True)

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
        topbar.set_center_widget(self._dots_box)

        win_controls = Gtk.WindowControls(side=Gtk.PackType.END)
        win_controls.set_valign(Gtk.Align.CENTER)
        topbar.set_end_widget(win_controls)

        drag_handle = Gtk.WindowHandle()
        drag_handle.set_child(topbar)
        drag_handle.set_valign(Gtk.Align.START)
        drag_handle.set_hexpand(True)

        # Stack holding the cinematic intro + 4 installer stages above Liquid Aurora
        self._stack = Gtk.Stack()
        self._stack.set_hexpand(True)
        self._stack.set_vexpand(True)
        self._stack.set_transition_type(
            Gtk.StackTransitionType.NONE
            if self._reduced_motion
            else Gtk.StackTransitionType.CROSSFADE
        )
        self._stack.set_transition_duration(0 if self._reduced_motion else 260)

        fg_shell = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=0)
        fg_shell.set_hexpand(True)
        fg_shell.set_vexpand(True)
        fg_shell.append(drag_handle)
        fg_shell.append(self._stack)

        root_overlay = Gtk.Overlay()
        root_overlay.set_child(self._backdrop)
        root_overlay.add_overlay(fg_shell)
        self.set_child(root_overlay)

        self._intro_tagline = Gtk.Label(label="Pure Focus.")
        self._intro_tagline.add_css_class("zoar-intro-tagline")
        self._intro_tagline.set_halign(Gtk.Align.CENTER)
        self._intro_tagline.set_valign(Gtk.Align.CENTER)
        self._intro_tagline.set_margin_top(112)
        self._intro_tagline.set_opacity(0.0)
        self._intro_tagline.set_can_target(False)

        self._intro = BrandIntroWidget(
            self._logo_svg,
            assets_dir=assets_dir,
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
        """Synchronize the 'Pure Focus.' typography reveal & calm handoff during Act IV (12.4–15.0s)."""
        fade_in = _smootherstep((t - 12.60) / 0.90)
        fade_out = 1.0 - _smootherstep((t - 14.35) / 0.65)
        alpha = fade_in * max(0.0, fade_out)
        self._intro_tagline.set_opacity(alpha)
        lift = int(round((1.0 - fade_in) * 10.0))
        self._intro_tagline.set_margin_top(112 + lift)
        # Gently begin easing the shared Liquid Aurora backdrop toward Welcome calm near the end
        handoff_calm = _smootherstep((t - 13.85) / 1.15)
        if self._backdrop._capture_override is not None:
            self._backdrop.set_capture_time(t, calm=handoff_calm)
        elif handoff_calm > 0.0:
            self._backdrop.set_calm(handoff_calm, instant=True)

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
            self._backdrop.set_calm(0.0, instant=True)
            self._stack.set_transition_duration(0)
            self._stack.set_visible_child_name("intro")
            self._intro.start()
            return

        was_intro = self._stack.get_visible_child_name() == "intro"
        self._intro.stop()
        self._dots_box.set_opacity(1.0)
        self._backdrop.set_calm(1.0, instant=not was_intro)
        self._stack.set_transition_duration(
            0 if self._reduced_motion else (420 if was_intro else 180)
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
        page.set_margin_top(14)
        page.set_margin_bottom(18)
        page.set_margin_start(44)
        page.set_margin_end(44)

        center = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=10)
        center.add_css_class("zoar-welcome-glass")
        center.set_valign(Gtk.Align.CENTER)
        center.set_vexpand(True)
        center.set_halign(Gtk.Align.CENTER)

        logo = HiddenPathLogoWidget(self._logo_svg, size=92, dark=self._dark)
        logo.set_margin_bottom(10)
        center.append(logo)

        title = Gtk.Label(label="Welcome to Zoar.")
        title.add_css_class("zoar-title")
        center.append(title)

        tagline = Gtk.Label(label="Pure Focus.")
        tagline.add_css_class("zoar-tagline")
        center.append(tagline)

        byline = Gtk.Label(label="By HuntNugie")
        byline.add_css_class("zoar-byline")
        byline.set_margin_bottom(18)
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
        if self._install_thread is not None:
            self._cancel_btn.set_sensitive(False)
            self._status_title.set_text("Cancelling and rolling back…")
            self._cancel_event.set()
        else:
            self.close()

    def _on_close_request(self, _window) -> bool:
        if self._install_thread is None:
            return False
        self._close_after_install = True
        self._on_cancel_install()
        return True

    def _on_install_failed(self, heading: str, message: str):
        self._install_thread = None
        if self._close_after_install:
            self.close()
            return False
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
        self._install_thread = None
        if self._close_after_install:
            self.close()
            return False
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
        """Capture deterministic 30fps live GTK4/GSK4 frames of the 15.0s Liquid Aurora + 3D Hidden Path intro -> Welcome."""
        win = self._win
        fps = 30
        intro_frames = int(round(BrandIntroWidget.DURATION_S * fps))  # 450 frames
        welcome_frames = 30  # 1.0s hold on Welcome after transition
        total = intro_frames + welcome_frames
        win.show_stage("intro")
        win._intro.stop()
        win._backdrop.stop()

        def capture_frame(idx: int, retries: int = 0):
            if idx >= total:
                GLib.timeout_add(120, lambda: (win.close(), False)[1])
                return False
            t_cur = idx / float(fps)
            if idx < intro_frames:
                win._backdrop.set_capture_time(t_cur, calm=_smootherstep((t_cur - 13.85) / 1.15))
                win._intro.set_time_for_capture(t_cur)
            else:
                if idx == intro_frames and retries == 0:
                    win.show_stage("welcome")
                win._backdrop.set_capture_time(t_cur, calm=1.0)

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
        """Render and capture live GTK4 Wayland snapshots of the 4 Liquid Aurora + 3D acts + 4 Zoar Setup stages."""
        win = self._win
        win._backdrop.stop()
        steps = [
            (
                lambda: (
                    win.show_stage("intro"),
                    win._backdrop.set_capture_time(2.20, calm=0.0),
                    win._intro.set_time_for_capture(2.20),
                ),
                "00a-intro-act1-liquid-aurora.png",
            ),
            (
                lambda: (
                    win.show_stage("intro"),
                    win._backdrop.set_capture_time(6.10, calm=0.0),
                    win._intro.set_time_for_capture(6.10),
                ),
                "00b-intro-act2-path-opens.png",
            ),
            (
                lambda: (
                    win.show_stage("intro"),
                    win._backdrop.set_capture_time(9.40, calm=0.0),
                    win._intro.set_time_for_capture(9.40),
                ),
                "00c-intro-act3-3d-hidden-path.png",
            ),
            (
                lambda: (
                    win.show_stage("intro"),
                    win._backdrop.set_capture_time(13.65, calm=0.0),
                    win._intro.set_time_for_capture(13.65),
                ),
                "00d-intro-act4-pure-focus.png",
            ),
            (
                lambda: (
                    win.show_stage("welcome"),
                    win._backdrop.set_capture_time(15.20, calm=1.0),
                ),
                "01-setup-welcome.png",
            ),
            (
                lambda: (
                    win.show_stage("options"),
                    win._backdrop.set_capture_time(16.80, calm=1.0),
                ),
                "02-setup-options.png",
            ),
            (
                lambda: (
                    win.show_stage("installing"),
                    win._backdrop.set_capture_time(18.40, calm=1.0),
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
                    win._backdrop.set_capture_time(20.00, calm=1.0),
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

            GLib.timeout_add(580 if retries == 0 else 80, snap)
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

    try:
        gi.require_version("GLibUnix", "2.0")
        from gi.repository import GLibUnix

        add_signal_watch = GLibUnix.signal_add
    except (ImportError, ValueError):
        add_signal_watch = GLib.unix_signal_add

    def close_on_signal() -> bool:
        if app._win is None:
            app.quit()
        else:
            app._win.close()
        return GLib.SOURCE_CONTINUE

    sources = [
        add_signal_watch(GLib.PRIORITY_DEFAULT, signum, close_on_signal)
        for signum in (signal.SIGHUP, signal.SIGINT, signal.SIGTERM)
    ]
    try:
        return app.run(None)
    finally:
        for source in sources:
            GLib.source_remove(source)


if __name__ == "__main__":
    sys.exit(main())
