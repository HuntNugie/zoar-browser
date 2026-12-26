#!/usr/bin/env bash
set -euo pipefail

# Zoar Browser — Reproducible Artifact Build Script

WORK_DIR=""
MOZBUILD_STATE="${MOZBUILD_STATE_PATH:-$HOME/.mozbuild}"
BUILD_MCP="0"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --work-dir)
      WORK_DIR="$2"
      shift 2
      ;;
    --mozbuild-state)
      MOZBUILD_STATE="$2"
      shift 2
      ;;
    --with-mcp)
      BUILD_MCP="1"
      shift
      ;;
    *)
      echo "Usage: $0 --work-dir <dir> [--mozbuild-state <dir>] [--with-mcp]" >&2
      exit 2
      ;;
  esac
done

if [[ -z "$WORK_DIR" ]]; then
  echo "ERROR: --work-dir is required" >&2
  exit 2
fi

WORK_DIR="$(realpath "$WORK_DIR")"
ENGINE_DIR="$WORK_DIR/engine"
MOZCONFIG_PATH="$WORK_DIR/mozconfig"
OBJDIR="$WORK_DIR/obj-zoar-artifact"

if [[ ! -d "$ENGINE_DIR" || ! -f "$MOZCONFIG_PATH" ]]; then
  echo "ERROR: reconstructed engine not found in $WORK_DIR. Run scripts/bootstrap.py first." >&2
  exit 1
fi

echo "[build] Engine:    $ENGINE_DIR"
echo "[build] Mozconfig: $MOZCONFIG_PATH"
echo "[build] State dir: $MOZBUILD_STATE"

cd "$ENGINE_DIR"
MOZCONFIG="$MOZCONFIG_PATH" \
MOZBUILD_STATE_PATH="$MOZBUILD_STATE" \
./mach build

# Ensure startup JS/CSS caches are invalidated on existing isolated test profiles.
if [[ -d "$OBJDIR/dist/bin/browser" ]]; then
  touch "$OBJDIR/dist/bin/browser/.purgecaches"
fi

if [[ "$BUILD_MCP" == "1" ]]; then
  SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
  PRODUCT_ROOT="$(dirname "$SCRIPT_DIR")"
  echo "[build] Building MCP sidecar in $PRODUCT_ROOT/mcp-server..."
  cd "$PRODUCT_ROOT/mcp-server"
  npm ci
  npm run build
fi

echo "[build] Zoar Browser artifact build complete: $OBJDIR/dist/bin/firefox"
