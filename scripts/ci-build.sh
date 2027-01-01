#!/usr/bin/env bash
set -euo pipefail

# Invoked on standard GitHub-hosted runners, including the MozillaBuild shell.
product="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$product"
work="${ZOAR_CI_ROOT:?}/work"
out="$ZOAR_CI_ROOT/artifacts"
logs="$ZOAR_CI_ROOT/logs"
export MOZBUILD_STATE_PATH="$ZOAR_CI_ROOT/mozbuild"
export MOZCONFIG="$work/mozconfig"
mkdir -p "$out" "$logs" "$MOZBUILD_STATE_PATH"

trap 'python3 "$product/scripts/ci_disk.py" "$ZOAR_CI_ROOT" finish >> "$logs/resources.log"' EXIT
python3 "$product/scripts/ci_disk.py" "$ZOAR_CI_ROOT" start | tee "$logs/resources.log"

export MOZ_ARTIFACT_REVISION
MOZ_ARTIFACT_REVISION="$(python3 -c 'import json; print(json.load(open("engine/manifest.json"))["engine"]["artifactRevision"])')"
python3 -u scripts/bootstrap.py --work-dir "$work" --jobs 2 2>&1 | tee "$logs/reconstruction.log"

if [[ "$RUNNER_OS" != Linux ]]; then
    cat >> "$MOZCONFIG" <<'CONFIG'
ac_add_options --with-distribution-id=dev.zoarbrowser
CONFIG
fi
case "$RUNNER_OS" in
    Windows)
        # The pinned xul.dll expects the updater's startup modules. Keep them
        # in the artifact build and remove the updater executable at packaging.
        cat >> "$MOZCONFIG" <<'CONFIG'
ac_add_options --enable-updater
ac_add_options --disable-maintenance-service
ac_add_options --disable-default-browser-agent
ac_add_options --disable-update-agent
export MOZ_PKG_FORMAT=ZIP
CONFIG
        ;;
    macOS)
        cat >> "$MOZCONFIG" <<'CONFIG'
ac_add_options --disable-updater
ac_add_options --disable-update-agent
export MOZ_PKG_FORMAT=BZ2
CONFIG
        ;;
esac

cd "$work/engine"
python3 ./mach --no-interactive bootstrap --no-system-changes --application-choice browser_artifact_mode 2>&1 | tee "$logs/bootstrap.log"
python3 "$product/scripts/ci_disk.py" "$ZOAR_CI_ROOT" before-build | tee -a "$logs/resources.log"
python3 ./mach --no-interactive build 2>&1 | tee "$logs/build.log"

# Serialize tests because mochitest owns its default ports and fixture paths.
if [[ "$RUNNER_OS" == Linux ]]; then
    temp="$(mktemp -d "$work/qa.XXXXXX")"
    export XDG_CONFIG_HOME="$temp/config" XDG_DATA_HOME="$temp/data"
    export XDG_CACHE_HOME="$temp/cache" XDG_STATE_HOME="$temp/state"
    export GDK_BACKEND=x11 MOZ_ENABLE_WAYLAND=0 GSETTINGS_BACKEND=memory
    mkdir -p "$XDG_CONFIG_HOME" "$XDG_DATA_HOME" "$XDG_CACHE_HOME" "$XDG_STATE_HOME" "$temp/Documents" "$temp/Desktop"
    printf 'XDG_DOCUMENTS_DIR="%s"\nXDG_DESKTOP_DIR="%s"\n' "$temp/Documents" "$temp/Desktop" > "$XDG_CONFIG_HOME/user-dirs.dirs"
    xvfb-run -a -s '-screen 0 2048x1120x24' python3 ./mach xpcshell-test \
        browser/components/zoar/test/xpcshell/ 2>&1 | tee "$logs/xpcshell.log"
    bash "$product/scripts/run-linux-browser-tests.sh" python3 ./mach mochitest --enable-a11y-checks \
        browser/components/zoar/test/browser/ 2>&1 | tee "$logs/browser-chrome-a11y.log"
    (
        cd "$product"
        python3 -m unittest discover -s tests -p 'test_zoar_setup*.py'
        cd mcp-server
        npm ci
        npm test
    ) 2>&1 | tee "$logs/product-tests.log"
else
    # These unit tests exercise the product clock and navigation without the
    # Linux-only POSIX MCP fixture assumptions.
    python3 ./mach xpcshell-test \
        browser/components/zoar/test/xpcshell/test_zoar_focus_clock.js \
        browser/components/zoar/test/xpcshell/test_zoar_navigation_projection.js \
        browser/components/zoar/test/xpcshell/test_zoar_command_search.js \
        2>&1 | tee "$logs/xpcshell.log"
    if [[ "$RUNNER_OS" == Windows ]]; then
        python3 ./mach mochitest --enable-a11y-checks \
            browser/components/zoar/test/browser/browser_zoar_focus_clock.js \
            2>&1 | tee "$logs/focus-clock-native.log"
        python3 ./mach mochitest --enable-a11y-checks \
            browser/components/zoar/test/browser/browser_zoar_flex_island.js \
            2>&1 | tee "$logs/flex-island-native.log"
        python3 ./mach mochitest --enable-a11y-checks \
            browser/components/zoar/test/browser/browser_zoar_atlas_interactions.js \
            browser/components/zoar/test/browser/browser_zoar_identity.js \
            browser/components/zoar/test/browser/browser_zoar_dock_radial.js \
            browser/components/zoar/test/browser/browser_zoar_spatial_layout.js \
            browser/components/zoar/test/browser/browser_zoar_aurora_wave.js \
            browser/components/zoar/test/browser/browser_zoar_tab_atlas.js \
            2>&1 | tee "$logs/browser-polish-native.log"
    fi
fi

python3 ./mach --no-interactive package 2>&1 | tee "$logs/mach-package.log"
cd "$product"
if [[ "$RUNNER_OS" == Linux ]]; then
    python3 -u scripts/package.py --work-dir "$work" --out-dir "$out" --skip-mach-package 2>&1 | tee "$logs/package.log"
    (
        cd "$out"
        sha256sum -c -- *.sha256
        ./*-setup.run --verify-only
    ) 2>&1 | tee "$logs/package-verification.log"
    install_tree="$(mktemp -d "$work/mcp-qa.XXXXXX")"
    tar -xJf "$out"/*-linux-x86_64.tar.xz -C "$install_tree"
    xvfb-run -a -s '-screen 0 1600x1000x24' python3 tests/mcp_production_linux.py \
        "$install_tree/zoar-browser/zoar-browser" "$logs" 2>&1 | tee "$logs/mcp-production-g5.log"
    xvfb-run -a -s '-screen 0 1600x1000x24' python3 -u tests/navigation_session_qa.py \
        "$install_tree/zoar-browser/lib/firefox" "$logs" 2>&1 | tee "$logs/linux-navigation-session.log"
elif [[ "$RUNNER_OS" == Windows ]]; then
    python3 -u scripts/package_native.py --work-dir "$work" --out-dir "$out" --windows-mcp-qa 2>&1 | tee "$logs/package.log"
else
    python3 -u scripts/package_native.py --work-dir "$work" --out-dir "$out" 2>&1 | tee "$logs/package.log"
    (cd "$out" && shasum -a 256 -c -- *.sha256) 2>&1 | tee "$logs/package-verification.log"
fi
