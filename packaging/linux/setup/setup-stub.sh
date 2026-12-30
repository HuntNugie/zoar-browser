#!/usr/bin/env bash
set -euo pipefail

# Zoar Setup — Self-Contained Linux x86-64 Graphical Installer Stub
# Never runs the graphical wizard as root; verifies payload integrity before installing.

if [[ "$(id -u)" -eq 0 ]]; then
  echo "ERROR: Zoar Setup must not be executed as root." >&2
  echo "Please run ./$(basename "$0") as your regular user account (user-local installation requires no sudo)." >&2
  exit 2
fi

VERSION="@ZOAR_VERSION@"
PAYLOAD_SHA256="@PAYLOAD_SHA256@"
PAYLOAD_FILENAME="@PAYLOAD_FILENAME@"

if [[ "${1:-}" == "--version" || "${1:-}" == "-v" ]]; then
  echo "Zoar Setup ${VERSION} (Linux x86-64)"
  exit 0
fi

if [[ "${1:-}" == "--help" || "${1:-}" == "-h" ]]; then
  cat <<EOF
Zoar Setup ${VERSION} — Graphical Installer for Zoar Browser (Pure Focus)

Usage:
  ./$(basename "$0")                 Launch the graphical Zoar Setup wizard
  ./$(basename "$0") --version       Print installer version
  ./$(basename "$0") --verify-only   Verify embedded package integrity without installing

Security:
  - Must be run as a regular user (never as root).
  - Prefers user-local installation under ~/.local/opt/zoar-browser without sudo.
  - Isolates profiles under ~/.local/share/zoar-browser/profiles/default.
EOF
  exit 0
fi

SELF_PATH="$(readlink -f "${BASH_SOURCE[0]}")"
WORK_DIR="$(mktemp -d -t zoar-setup-XXXXXX)"
wizard_pid=""
interrupted=0
cleanup() {
  rm -rf -- "$WORK_DIR"
}
request_stop() {
  interrupted="$1"
  if [[ -n "$wizard_pid" ]]; then
    kill -TERM "$wizard_pid" 2>/dev/null || true
  fi
}
trap cleanup EXIT
trap 'request_stop 130' INT
trap 'request_stop 143' TERM
trap 'request_stop 129' HUP
chmod 700 "$WORK_DIR"

MARKER_LINE="$(awk '/^__ZOAR_SETUP_ARCHIVE_BELOW__$/ {print NR + 1; exit 0}' "$SELF_PATH")"
if [[ -z "$MARKER_LINE" ]]; then
  echo "ERROR: Corrupted Zoar Setup bundle (missing archive marker)." >&2
  exit 1
fi

# Extract lightweight setup bundle (wizard + SVG + payload tar.xz) into private 0700 temp dir
tail -n +"$MARKER_LINE" "$SELF_PATH" | tar -xf - -C "$WORK_DIR"

if (( interrupted )); then
  exit "$interrupted"
fi

if [[ "${1:-}" == "--verify-only" ]]; then
  ACTUAL_SHA="$(sha256sum "$WORK_DIR/$PAYLOAD_FILENAME" | awk '{print $1}')"
  if [[ "$ACTUAL_SHA" != "$PAYLOAD_SHA256" ]]; then
    echo "ERROR: Embedded payload SHA-256 mismatch!" >&2
    exit 1
  fi
  echo "OK: Zoar Setup ${VERSION} payload verified (${ACTUAL_SHA})"
  exit 0
fi

if ! command -v python3 >/dev/null 2>&1; then
  echo "ERROR: python3 is required to run Zoar Setup." >&2
  exit 1
fi

# Keep the extraction owner alive until the wizard has stopped using the payload.
python3 "$WORK_DIR/zoar_setup.py" \
  --payload "$WORK_DIR/$PAYLOAD_FILENAME" \
  --sha256 "$PAYLOAD_SHA256" \
  --logo "$WORK_DIR/zoar-hidden-path-color.svg" \
  --version "$VERSION" \
  --notice "$WORK_DIR/NOTICE" \
  "$@" &
wizard_pid=$!

if (( interrupted )); then
  request_stop "$interrupted"
fi
status=0
wait "$wizard_pid" || status=$?
if (( interrupted )); then
  # A signal can interrupt the first wait before GTK finishes rollback.
  trap '' INT TERM HUP
  wait "$wizard_pid" 2>/dev/null || true
  exit "$interrupted"
fi
exit "$status"
__ZOAR_SETUP_ARCHIVE_BELOW__
