#!/usr/bin/env bash
set -euo pipefail

# Zoar Browser — Rootless Per-User Desktop & Icon Uninstaller
# Removes only the user launcher symlink, .desktop entry, and registered icons.
# Preserves all user profiles (~/.local/share/zoar-browser and ~/.mozilla/firefox).

XDG_DATA_DIR="${XDG_DATA_HOME:-$HOME/.local/share}"
BIN_DIR="${ZOAR_USER_BIN_DIR:-$HOME/.local/bin}"
APPS_DIR="$XDG_DATA_DIR/applications"
ICONS_DIR="$XDG_DATA_DIR/icons/hicolor"

rm -f "$BIN_DIR/zoar-browser" "$APPS_DIR/zoar-browser.desktop"
for sz in 16x16 22x22 24x24 32x32 48x48 64x64 128x128 256x256; do
  rm -f "$ICONS_DIR/$sz/apps/zoar-browser.png"
done
rm -f "$ICONS_DIR/scalable/apps/zoar-browser.svg"

if command -v update-desktop-database >/dev/null 2>&1; then
  update-desktop-database -q "$APPS_DIR" || true
fi
if command -v gtk-update-icon-cache >/dev/null 2>&1; then
  gtk-update-icon-cache -q -f -t "$ICONS_DIR" || true
fi

echo "Removed Zoar Browser desktop entry, launcher symlink, and icons."
echo "User profiles preserved untouched under: $XDG_DATA_DIR/zoar-browser/profiles/"
