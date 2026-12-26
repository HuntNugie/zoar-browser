#!/usr/bin/env bash
set -euo pipefail

# Zoar Browser — Launch Reconstructed Build on an Isolated Test Profile

WORK_DIR=""
PROFILE_DIR=""
EXTRA_ARGS=()

while [[ $# -gt 0 ]]; do
  case "$1" in
    --work-dir)
      WORK_DIR="$2"
      shift 2
      ;;
    --profile)
      PROFILE_DIR="$2"
      shift 2
      ;;
    --)
      shift
      EXTRA_ARGS=("$@")
      break
      ;;
    *)
      EXTRA_ARGS+=("$1")
      shift
      ;;
  esac
done

if [[ -z "$WORK_DIR" ]]; then
  echo "ERROR: --work-dir is required" >&2
  exit 2
fi

WORK_DIR="$(realpath "$WORK_DIR")"
BIN="$WORK_DIR/obj-zoar-artifact/dist/bin/firefox"
if [[ ! -x "$BIN" ]]; then
  echo "ERROR: Zoar binary not found at $BIN. Run scripts/build.sh first." >&2
  exit 1
fi

if [[ -z "$PROFILE_DIR" ]]; then
  PROFILE_DIR="/tmp/zoar-reconstructed-profile"
fi
mkdir -p "$PROFILE_DIR"
chmod 700 "$PROFILE_DIR"

export MOZ_ENABLE_WAYLAND="${MOZ_ENABLE_WAYLAND:-1}"
exec "$BIN" --new-instance --purgecaches --profile "$PROFILE_DIR" "${EXTRA_ARGS[@]}"
