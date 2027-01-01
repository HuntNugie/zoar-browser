#!/usr/bin/env bash
set -euo pipefail

product="$ZOAR_APPROVED_PRODUCT"
cd "$product"
test "$(git rev-parse HEAD)" = "$APPROVED_PRODUCT"
test -z "$(git status --porcelain)"
work="$ZOAR_CI_ROOT/work"
logs="$ZOAR_CI_ROOT/logs"
out="$ZOAR_CI_ROOT/artifacts"
export MOZBUILD_STATE_PATH="$ZOAR_CI_ROOT/mozbuild" MOZCONFIG="$work/mozconfig"
mkdir -p "$logs" "$out" "$MOZBUILD_STATE_PATH"
trap 'python3 "$product/scripts/ci_disk.py" "$ZOAR_CI_ROOT" finish >> "$logs/resources.log"' EXIT
python3 scripts/ci_disk.py "$ZOAR_CI_ROOT" start | tee "$logs/resources.log"
export MOZ_ARTIFACT_REVISION
MOZ_ARTIFACT_REVISION=$(python3 -c 'import json; print(json.load(open("engine/manifest.json"))["engine"]["artifactRevision"])')
python3 -u scripts/bootstrap.py --work-dir "$work" --jobs 2 2>&1 | tee "$logs/reconstruction.log"
cat >> "$MOZCONFIG" <<'CONFIG'
ac_add_options --with-distribution-id=dev.zoarbrowser
ac_add_options --enable-updater
ac_add_options --disable-maintenance-service
ac_add_options --disable-default-browser-agent
ac_add_options --disable-update-agent
export MOZ_PKG_FORMAT=ZIP
CONFIG
cd "$work/engine"
python3 ./mach --no-interactive bootstrap --no-system-changes --application-choice browser_artifact_mode 2>&1 | tee "$logs/bootstrap.log"
python3 "$product/scripts/ci_disk.py" "$ZOAR_CI_ROOT" before-build | tee -a "$logs/resources.log"
python3 ./mach --no-interactive build 2>&1 | tee "$logs/build.log"
python3 ./mach --no-interactive package 2>&1 | tee "$logs/mach-package.log"
cd "$product"
# Invoke the exact approved packager with its default release-candidate mode.
python3 -u scripts/package_native.py --work-dir "$work" --out-dir "$out" 2>&1 | tee "$logs/package.log"
test -z "$(git status --porcelain)"
cd "$work/engine"
python3 ./mach xpcshell-test \
    browser/components/zoar/test/xpcshell/test_zoar_focus_clock.js \
    browser/components/zoar/test/xpcshell/test_zoar_navigation_projection.js \
    browser/components/zoar/test/xpcshell/test_zoar_command_search.js \
    2>&1 | tee "$logs/xpcshell.log"
python3 ./mach mochitest --enable-a11y-checks browser/components/zoar/test/browser/browser_zoar_focus_clock.js \
    2>&1 | tee "$logs/focus-clock-native.log"
python3 ./mach mochitest --enable-a11y-checks browser/components/zoar/test/browser/browser_zoar_flex_island.js \
    2>&1 | tee "$logs/flex-island-native.log"
python3 ./mach mochitest --enable-a11y-checks \
    browser/components/zoar/test/browser/browser_zoar_atlas_interactions.js \
    browser/components/zoar/test/browser/browser_zoar_identity.js \
    browser/components/zoar/test/browser/browser_zoar_dock_radial.js \
    browser/components/zoar/test/browser/browser_zoar_spatial_layout.js \
    browser/components/zoar/test/browser/browser_zoar_aurora_wave.js \
    browser/components/zoar/test/browser/browser_zoar_tab_atlas.js \
    2>&1 | tee "$logs/browser-polish-native.log"
python3 ./mach mochitest --enable-a11y-checks \
    browser/components/zoar/test/browser/browser_zoar_first_paint.js \
    browser/components/zoar/test/browser/browser_zoar_onboarding.js \
    browser/components/zoar/test/browser/browser_zoar_zero_tabs.js \
    2>&1 | tee "$logs/zero-tab-onboarding-native.log"
