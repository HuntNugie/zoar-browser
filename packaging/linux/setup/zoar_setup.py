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


class BrandIntroWidget(Gtk.Widget):
    """
    Minimalist 2.2s cinematic brand reveal rendered purely with native GTK4/GSK4:
      - 0.0–0.6s: Calm theme-matched backdrop with flowing lavender light.
      - 0.6–1.4s: Progressive reveal of both untouched parts of the official Hidden Path SVG
                  (#403858 Deep Purple + #A99CD0 Lavender).
      - 1.4–2.2s: Complete colored logo with subtle radial lavender glow, then smooth
                  crossfade into the Welcome to Zoar screen.
    """

    DURATION_S = 2.2

    def __init__(
        self,
        svg_path: pathlib.Path,
        dark: bool,
        on_finished: Callable[[], None],
    ):
        super().__init__()
        self._dark = dark
        self._on_finished = on_finished
        self._left_tex, self._right_tex, self._full_tex = _load_hidden_path_textures(svg_path, 256)
        self._elapsed = 0.0
        self._start_mono: Optional[float] = None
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
        self._start_mono = time.monotonic()
        self._tick_id = GLib.timeout_add(16, self._on_tick)
        self.queue_draw()

    def set_time_for_capture(self, seconds: float):
        """Deterministic scrubber for live GTK4 QA captures & frame recording."""
        self.stop()
        self._elapsed = max(0.0, min(self.DURATION_S, seconds))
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
        cy = height * 0.44

        # Base backdrop matching Zoar Setup window palette
        if self._dark:
            snapshot.append_color(_rgba(0.078, 0.067, 0.114, 1.0), bounds)  # #14111D
        else:
            snapshot.append_color(_rgba(0.980, 0.976, 0.996, 1.0), bounds)  # #FAF9FE

        # ------------------------------------------------------------------
        # 0.0–0.6s (and softly tapering through 1.4s): Flowing lavender light
        # ------------------------------------------------------------------
        light_in = _smoothstep(t / 0.25)
        light_out = 1.0 - _smoothstep((t - 0.85) / 0.65)
        light_alpha = light_in * max(0.0, light_out)

        if light_alpha > 0.005:
            sweep_u = _smoothstep(min(1.0, t / 0.72))
            glow_x = width * (0.12 + 0.38 * sweep_u)
            glow_center = Graphene.Point().init(glow_x, cy)
            glow_stops = [
                _color_stop(0.0, 0.788, 0.663, 1.000, (0.34 if self._dark else 0.30) * light_alpha),
                _color_stop(0.45, 0.663, 0.612, 0.816, (0.16 if self._dark else 0.14) * light_alpha),
                _color_stop(1.0, 0.663, 0.612, 0.816, 0.0),
            ]
            snapshot.append_radial_gradient(
                bounds, glow_center, width * 0.48, height * 0.30, 0.0, 1.0, glow_stops
            )

            # Two calm organic lavender light ribbons gliding across the center
            phase = t * 2.4
            ribbon_specs = [
                (16.0, 1.25, 0.0, (0.698, 0.541, 0.910, (0.48 if self._dark else 0.42) * light_alpha), 2.2),
                (11.0, 1.75, 1.9, (0.894, 0.827, 1.000, (0.40 if self._dark else 0.34) * light_alpha), 1.5),
            ]
            steps = 56
            for amp, freq, offset, col, stroke_w in ribbon_specs:
                builder = Gsk.PathBuilder.new()
                x_span = width * (0.18 + 0.82 * _smoothstep(t / 0.58))
                x_start = (width - x_span) * 0.5
                for i in range(steps + 1):
                    u = i / steps
                    x = x_start + u * x_span
                    env = math.sin(u * math.pi)
                    y = (
                        cy
                        + env
                        * amp
                        * (
                            0.65 * math.sin(u * math.pi * 2.0 * freq - phase + offset)
                            + 0.35 * math.cos(u * math.pi * 3.1 * freq + phase * 0.6 + offset)
                        )
                    )
                    if i == 0:
                        builder.move_to(x, y)
                    else:
                        builder.line_to(x, y)
                path = builder.to_path()
                snapshot.append_stroke(path, Gsk.Stroke.new(stroke_w), _rgba(*col))

        # ------------------------------------------------------------------
        # 0.6–2.2s: Hidden Path logo geometry reveal & subtle ambient halo
        # ------------------------------------------------------------------
        if t >= 0.55 and self._full_tex is not None:
            logo_box_size = 96.0
            inner_logo = 72.0 if self._dark else 88.0

            # Subtle lavender halo growing gently in Phase 2 -> peaking in Phase 3 (1.4–2.2s)
            halo_in = _smoothstep((t - 1.15) / 0.55)
            halo_breathe = 1.0 + 0.06 * math.sin(max(0.0, t - 1.4) * 3.4)
            if halo_in > 0.005:
                halo_center = Graphene.Point().init(cx, cy)
                halo_stops = [
                    _color_stop(0.0, 0.788, 0.663, 1.000, (0.32 if self._dark else 0.26) * halo_in),
                    _color_stop(0.45, 0.663, 0.612, 0.816, (0.14 if self._dark else 0.12) * halo_in),
                    _color_stop(1.0, 0.663, 0.612, 0.816, 0.0),
                ]
                snapshot.append_radial_gradient(
                    bounds,
                    halo_center,
                    125.0 * halo_breathe,
                    115.0 * halo_breathe,
                    0.0,
                    1.0,
                    halo_stops,
                )

            # In dark mode, gently fade in the frosted rounded plate matching Welcome's emblem
            # so the Deep Purple (#403858) half stays high-contrast throughout the reveal.
            plate_alpha = _smoothstep((t - 0.58) / 0.45)
            if self._dark and plate_alpha > 0.005:
                plate_rect = Graphene.Rect().init(
                    cx - logo_box_size * 0.5,
                    cy - logo_box_size * 0.5,
                    logo_box_size,
                    logo_box_size,
                )
                plate_rr = Gsk.RoundedRect()
                plate_rr.init_from_rect(plate_rect, 22.0)
                snapshot.push_rounded_clip(plate_rr)
                snapshot.append_color(
                    _rgba(0.965, 0.953, 1.000, 0.96 * plate_alpha),
                    plate_rect,
                )
                snapshot.pop()

            logo_x = cx - inner_logo * 0.5
            logo_y = cy - inner_logo * 0.5

            if t < 1.42 and self._left_tex is not None and self._right_tex is not None:
                # Phase 2 (0.6–1.4s): Progressive reveal of BOTH official Hidden Path halves
                p_left = _smoothstep((t - 0.60) / 0.52)
                if p_left > 0.005:
                    dy_l = (1.0 - p_left) * 8.0
                    clip_h = inner_logo * (0.15 + 0.85 * p_left)
                    clip_l = Graphene.Rect().init(
                        logo_x,
                        logo_y + (inner_logo - clip_h) + dy_l,
                        inner_logo,
                        clip_h + 2.0,
                    )
                    rect_l = Graphene.Rect().init(logo_x, logo_y + dy_l, inner_logo, inner_logo)
                    snapshot.push_opacity(p_left)
                    snapshot.push_clip(clip_l)
                    snapshot.append_texture(self._left_tex, rect_l)
                    snapshot.pop()
                    snapshot.pop()

                p_right = _smoothstep((t - 0.84) / 0.54)
                if p_right > 0.005:
                    dy_r = (1.0 - p_right) * 8.0
                    clip_h_r = inner_logo * (0.15 + 0.85 * p_right)
                    clip_r = Graphene.Rect().init(
                        logo_x,
                        logo_y + (inner_logo - clip_h_r) + dy_r,
                        inner_logo,
                        clip_h_r + 2.0,
                    )
                    rect_r = Graphene.Rect().init(logo_x, logo_y + dy_r, inner_logo, inner_logo)
                    snapshot.push_opacity(p_right)
                    snapshot.push_clip(clip_r)
                    snapshot.append_texture(self._right_tex, rect_r)
                    snapshot.pop()
                    snapshot.pop()
            else:
                # Phase 3 (1.4–2.2s): Complete official colored logo at 100% fidelity
                complete_scale = 1.0 + 0.015 * math.sin(_clamp01((t - 1.4) / 0.6) * math.pi)
                sz = inner_logo * complete_scale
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

        self._intro = BrandIntroWidget(
            self._logo_svg,
            dark=self._dark,
            on_finished=lambda: self.show_stage("welcome"),
        )
        self._stack.add_named(self._intro, "intro")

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
            0 if self._reduced_motion else (320 if was_intro else 180)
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

        launch_btn = Gtk.Button(label="Launch Zoar Browser")
        launch_btn.add_css_class("zoar-primary")
        launch_btn.connect("clicked", self._on_launch_and_close)
        btn_row.append(launch_btn)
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
            env = os.environ.copy()
            env["XDG_DATA_HOME"] = str(self._xdg_data_home)
            subprocess.Popen(
                [str(self._install_result.launcher_path)],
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
        """Capture deterministic 30fps live GTK4/GSK4 frames of the 2.2s intro -> Welcome."""
        win = self._win
        fps = 30
        intro_frames = int(round(BrandIntroWidget.DURATION_S * fps))  # 66 frames
        welcome_frames = 24  # 0.8s hold on Welcome after transition
        total = intro_frames + welcome_frames
        win.show_stage("intro")
        win._intro.stop()

        def capture_frame(idx: int):
            if idx >= total:
                GLib.timeout_add(120, lambda: (win.close(), False)[1])
                return False
            if idx < intro_frames:
                win._intro.set_time_for_capture(idx / float(fps))
            elif idx == intro_frames:
                win.show_stage("welcome")
            GLib.timeout_add(
                45,
                lambda i=idx: (
                    win.snapshot_to_png(out_dir / f"frame-{i:04d}.png"),
                    capture_frame(i + 1),
                    False,
                )[2],
            )
            return False

        GLib.timeout_add(350, lambda: capture_frame(0))

    def _schedule_stage_captures(self, out_dir: pathlib.Path):
        """Render and capture live GTK4 Wayland snapshots of the cinematic intro + 4 Zoar Setup stages."""
        win = self._win
        steps = [
            (
                lambda: (win.show_stage("intro"), win._intro.set_time_for_capture(0.32)),
                "00a-intro-0300ms-light.png",
            ),
            (
                lambda: (win.show_stage("intro"), win._intro.set_time_for_capture(1.05)),
                "00b-intro-1050ms-reveal.png",
            ),
            (
                lambda: (win.show_stage("intro"), win._intro.set_time_for_capture(1.80)),
                "00c-intro-1800ms-complete.png",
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

        def run_step(idx: int):
            if idx >= len(steps):
                GLib.timeout_add(250, lambda: (win.close(), False)[1])
                return False
            prep, fname = steps[idx]
            prep()
            GLib.timeout_add(
                360,
                lambda f=fname, nxt=idx + 1: (
                    win.snapshot_to_png(out_dir / f),
                    run_step(nxt),
                    False,
                )[2],
            )
            return False

        GLib.timeout_add(450, lambda: run_step(0))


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
