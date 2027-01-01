#!/usr/bin/env bash
set -euo pipefail

# Zoar Browser — Native Linux Launcher
# Guarantees Wayland app_id / X11 WM_CLASS desktop integration and strict profile
# isolation from Mozilla Firefox (~/.mozilla/firefox is never read or modified).

SELF_PATH="$(readlink -f "${BASH_SOURCE[0]}")"
APP_ROOT="$(dirname "$SELF_PATH")"
RUNTIME_DIR="$APP_ROOT/lib"

if [[ ! -x "$RUNTIME_DIR/firefox" ]]; then
  echo "ERROR: Zoar Browser runtime not found at $RUNTIME_DIR/firefox" >&2
  exit 1
fi

export MOZ_APP_REMOTINGNAME="zoar-browser"
export MOZ_APP_LAUNCHER="$SELF_PATH"
if [[ -n "${WAYLAND_DISPLAY:-}" ]]; then
  export MOZ_ENABLE_WAYLAND="${MOZ_ENABLE_WAYLAND:-1}"
fi

# Respect explicit profile or non-GUI flags without modifying user profiles.
HAS_PROFILE_ARG="0"
IS_INFO_ARG="0"
for arg in "$@"; do
  case "$arg" in
    --profile|-profile|-P|--ProfileManager|-ProfileManager|--profile=*|-profile=*)
      HAS_PROFILE_ARG="1"
      ;;
    --version|-v|--help|-h)
      IS_INFO_ARG="1"
      ;;
  esac
done

EXTRA_ARGS=(--name zoar-browser --class zoar-browser)
if [[ "$HAS_PROFILE_ARG" == "0" && "$IS_INFO_ARG" == "0" ]]; then
  ZOAR_DATA_HOME="${XDG_DATA_HOME:-$HOME/.local/share}/zoar-browser"
  ZOAR_DEFAULT_PROFILE="${ZOAR_PROFILE_DIR:-$ZOAR_DATA_HOME/profiles/default}"
  (umask 077; mkdir -p "$ZOAR_DEFAULT_PROFILE")
  chmod 700 "$ZOAR_DATA_HOME" "$ZOAR_DEFAULT_PROFILE" 2>/dev/null || true
  EXTRA_ARGS+=(--profile "$ZOAR_DEFAULT_PROFILE")

  # Automatically invalidate stale Firefox startupCache once after an in-place
  # package upgrade so updated Zoar JS modules take effect immediately without
  # touching any user profile data. Only consume the stamp if no live process
  # currently holds the profile lock (otherwise remoting hands off to the
  # existing process and ignores -purgecaches).
  META_FILE="$RUNTIME_DIR/zoar-package-metadata.json"
  STAMP_FILE="$ZOAR_DEFAULT_PROFILE/.zoar-runtime-stamp"
  PROFILE_LOCK="$ZOAR_DEFAULT_PROFILE/lock"
  LOCK_ALIVE="0"
  if [[ -L "$PROFILE_LOCK" ]]; then
    LOCK_TARGET="$(readlink "$PROFILE_LOCK" 2>/dev/null || true)"
    LOCK_PID="${LOCK_TARGET##*:+}"
    if [[ "$LOCK_PID" =~ ^[0-9]+$ ]] && kill -0 "$LOCK_PID" 2>/dev/null; then
      LOCK_ALIVE="1"
    fi
  fi
  if [[ -r "$META_FILE" && "$LOCK_ALIVE" == "0" ]]; then
    CURRENT_STAMP="$(grep -E '"(productCommit|buildId)"' "$META_FILE" | tr -d '[:space:]",')"
    PREV_STAMP=""
    if [[ -r "$STAMP_FILE" ]]; then
      PREV_STAMP="$(cat "$STAMP_FILE" 2>/dev/null || true)"
    fi
    if [[ -n "$CURRENT_STAMP" && "$CURRENT_STAMP" != "$PREV_STAMP" ]]; then
      EXTRA_ARGS+=(-purgecaches)
      printf '%s\n' "$CURRENT_STAMP" > "$STAMP_FILE" 2>/dev/null || true
      chmod 600 "$STAMP_FILE" 2>/dev/null || true
    fi
  fi
fi

exec "$RUNTIME_DIR/firefox" "${EXTRA_ARGS[@]}" "$@"
