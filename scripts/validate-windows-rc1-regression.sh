#!/usr/bin/env bash
set -euo pipefail

work="$ZOAR_CI_ROOT/work"
logs="$ZOAR_CI_ROOT/logs"
export MOZBUILD_STATE_PATH="$ZOAR_CI_ROOT/mozbuild" MOZCONFIG="$work/mozconfig"
cd "$work/engine"
# Windows can acknowledge top-level focus before the tab document becomes visible.
# Wait for the same pointer-lock test's document preconditions, without changing its assertions.
python3 - <<'PYJS'
from pathlib import Path
p = Path('browser/components/zoar/test/browser/browser_zoar_zero_tabs.js')
s = p.read_text(encoding='utf-8')
marker = '  await BrowserTestUtils.synthesizeMouse("body", 4, 4, {}, lockTab.linkedBrowser);'
assert s.count(marker) == 1
ready = '''  await SimpleTest.promiseFocus(lockTab.linkedBrowser);
  await SpecialPowers.spawn(lockTab.linkedBrowser, [], async () => {
    await ContentTaskUtils.waitForCondition(
      () => content.document.visibilityState === "visible" && content.document.hasFocus(),
      "Pointer lock fixture is visible and focused before native input"
    );
  });
'''
p.write_text(s.replace(marker, ready + marker), encoding='utf-8', newline='\n')
PYJS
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
