#!/usr/bin/env bash
set -euo pipefail

# Zoar Browser — Rootless Per-User Desktop & Icon Installer (Portable Archive)
# Installs launcher symlink, .desktop entry, and official colored Hidden Path icons
# into XDG user directories without touching system files or existing browser profiles.

SELF_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
XDG_DATA_DIR="${XDG_DATA_HOME:-$HOME/.local/share}"
BIN_DIR="${ZOAR_USER_BIN_DIR:-$HOME/.local/bin}"
APPS_DIR="$XDG_DATA_DIR/applications"
ICONS_DIR="$XDG_DATA_DIR/icons/hicolor"

mkdir -p "$BIN_DIR" "$APPS_DIR" "$ICONS_DIR"
ln -sfn "$SELF_DIR/zoar-browser" "$BIN_DIR/zoar-browser"

sed "s|@ZOAR_EXEC@|$BIN_DIR/zoar-browser|g" \
  "$SELF_DIR/share/applications/zoar-browser.desktop.in" \
  > "$APPS_DIR/zoar-browser.desktop"
chmod 644 "$APPS_DIR/zoar-browser.desktop"

cp -a "$SELF_DIR/share/icons/hicolor/." "$ICONS_DIR/"

if command -v update-desktop-database >/dev/null 2>&1; then
  update-desktop-database -q "$APPS_DIR" || true
fi
if command -v gtk-update-icon-cache >/dev/null 2>&1; then
  gtk-update-icon-cache -q -f -t "$ICONS_DIR" || true
fi

echo "Installed Zoar Browser desktop entry: $APPS_DIR/zoar-browser.desktop"
echo "Launcher symlink: $BIN_DIR/zoar-browser"
echo "User profiles remain isolated under: $XDG_DATA_DIR/zoar-browser/profiles/"
