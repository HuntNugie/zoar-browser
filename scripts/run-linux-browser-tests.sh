#!/usr/bin/env bash
set -euo pipefail

# GTK rolls up native menus when an unmanaged X11 window loses focus.
xvfb-run -a -s '-screen 0 2048x1120x24' bash -c '
    set -euo pipefail
    export XDG_CURRENT_DESKTOP=OPENBOX
    openbox --sm-disable &
    manager_pid=$!
    trap "kill $manager_pid 2>/dev/null || true; wait $manager_pid 2>/dev/null || true" EXIT

    for ((attempt = 0; attempt < 40; attempt++)); do
        if xprop -root _NET_SUPPORTING_WM_CHECK | grep -q "window id #"; then
            "$@"
            exit
        fi
        kill -0 "$manager_pid" 2>/dev/null || break
        sleep 0.25
    done
    echo "Openbox did not start on the Xvfb display" >&2
    exit 1
' bash "$@"
