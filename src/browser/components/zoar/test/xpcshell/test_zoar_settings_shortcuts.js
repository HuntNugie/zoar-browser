/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

const {
  NATIVE_SESSION_PREFS,
  ZOAR_PREFS,
  enableZoarNavigationDefaults,
  getMasterZoarState,
  getSessionRestoreState,
  isPrefLocked,
  resetShortcutDefaults,
  resolveNavigationState,
  restoreNativeNavigation,
  setBoolPrefSafe,
  setRestoreOnDemand,
  setRestorePinnedTabsOnDemand,
  setRestorePreviousSession,
} = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/ZoarPreferences.sys.mjs"
);

const {
  RESERVED_NATIVE_SHORTCUTS,
  ZOAR_SHORTCUT_ACTIONS,
  captureShortcutFromEvent,
  formatShortcutForAria,
  formatShortcutForDisplay,
  matchesParsedShortcut,
  parseShortcut,
  readConfiguredShortcuts,
  resetSingleShortcut,
  saveShortcutAssignment,
  validateShortcutAssignment,
} = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/ZoarShortcuts.sys.mjs"
);

const {
  THEME_PREF,
  ZOAR_THEME_IDS,
  getThemeState,
  themeModeFromId,
} = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/ZoarTheme.sys.mjs"
);

registerCleanupFunction(() => {
  for (const pref of [
    ...Object.values(ZOAR_PREFS),
    ...Object.values(NATIVE_SESSION_PREFS),
    THEME_PREF,
  ]) {
    if (Services.prefs.prefIsLocked(pref)) {
      Services.prefs.unlockPref(pref);
    }
    if (Services.prefs.prefHasUserValue(pref)) {
      Services.prefs.clearUserPref(pref);
    }
  }
});

add_task(function test_preferences_defaults_dependencies_and_recovery() {
  const navDefault = resolveNavigationState();
  Assert.ok(navDefault.effective.flexIsland, "Flex Island enabled by default");
  Assert.ok(navDefault.effective.zeroTab, "Zero Tab enabled by default");
  Assert.ok(navDefault.effective.atlas, "Tab Atlas enabled by default");
  Assert.ok(
    navDefault.effective.commandCenter,
    "Command Center enabled by default"
  );
  Assert.ok(navDefault.effective.dock, "Dynamic Dock enabled by default");
  Assert.ok(navDefault.effective.radial, "Radial Switcher enabled by default");
  Assert.ok(!navDefault.dependencies.zeroTabBlocked);
  Assert.ok(!navDefault.dependencies.commandCenterBlocked);

  // Dependency rule 1: disabling Tab Atlas MUST force native tab strip visible!
  setBoolPrefSafe(ZOAR_PREFS.ATLAS, false);
  const navNoAtlas = resolveNavigationState();
  Assert.ok(!navNoAtlas.effective.atlas);
  Assert.ok(
    !navNoAtlas.effective.zeroTab,
    "Zero Tab yields to native tab strip when Tab Atlas is disabled"
  );
  Assert.ok(navNoAtlas.dependencies.zeroTabBlocked);
  setBoolPrefSafe(ZOAR_PREFS.ATLAS, true);

  // Dependency rule 2: disabling Flex Island disables Zero Tab & Command Center
  setBoolPrefSafe(ZOAR_PREFS.FLEX_ISLAND, false);
  const navNoIsland = resolveNavigationState();
  Assert.ok(!navNoIsland.effective.flexIsland);
  Assert.ok(!navNoIsland.effective.zeroTab);
  Assert.ok(!navNoIsland.effective.commandCenter);
  Assert.ok(navNoIsland.dependencies.zeroTabBlocked);
  Assert.ok(navNoIsland.dependencies.commandCenterBlocked);
  Assert.ok(navNoIsland.effective.dock, "Dock remains independently toggleable");
  Assert.ok(
    navNoIsland.effective.radial,
    "Radial remains independently toggleable"
  );
  enableZoarNavigationDefaults();

  // Locked preference enforcement
  Services.prefs.lockPref(ZOAR_PREFS.DOCK);
  Assert.ok(isPrefLocked(ZOAR_PREFS.DOCK));
  const lockedWrite = setBoolPrefSafe(ZOAR_PREFS.DOCK, false);
  Assert.ok(!lockedWrite.ok && lockedWrite.reason === "locked");
  Services.prefs.unlockPref(ZOAR_PREFS.DOCK);

  // Invalid value type rejected
  const invalidWrite = setBoolPrefSafe(ZOAR_PREFS.DOCK, "yes");
  Assert.ok(!invalidWrite.ok && invalidWrite.reason === "invalid-value");

  // Latched master switch accurately reports restart-required when saved != active
  setBoolPrefSafe(ZOAR_PREFS.ENABLED, true);
  const master = getMasterZoarState(Services.prefs, { enabled: false });
  Assert.equal(master.saved, true);
  Assert.equal(master.active, false);
  Assert.equal(master.restartRequired, true);
  Services.prefs.clearUserPref(ZOAR_PREFS.ENABLED);

  // Non-destructive recovery turns off all custom nav flags live
  const recovery = restoreNativeNavigation();
  Assert.ok(recovery.ok);
  const afterRecovery = resolveNavigationState();
  Assert.ok(!afterRecovery.effective.anyCustomUi);
  Assert.ok(!afterRecovery.effective.zeroTab);

  const restored = enableZoarNavigationDefaults();
  Assert.ok(restored.ok);
  Assert.ok(resolveNavigationState().effective.zeroTab);
});

add_task(function test_native_session_restore_preferences() {
  // Firefox default for restore_pinned_tabs_on_demand MUST remain false untouched!
  const initial = getSessionRestoreState();
  Assert.equal(
    initial.restorePinnedTabsOnDemand,
    false,
    "Native Firefox default browser.sessionstore.restore_pinned_tabs_on_demand=false preserved"
  );
  Assert.equal(
    initial.restoreOnDemand,
    true,
    "Native Firefox default browser.sessionstore.restore_on_demand=true preserved"
  );

  Assert.ok(setRestorePreviousSession(true).ok);
  Assert.equal(Services.prefs.getIntPref(NATIVE_SESSION_PREFS.STARTUP_PAGE), 3);
  Assert.ok(setRestorePreviousSession(false).ok);
  Assert.equal(Services.prefs.getIntPref(NATIVE_SESSION_PREFS.STARTUP_PAGE), 1);

  Assert.ok(setRestorePinnedTabsOnDemand(true).ok);
  Assert.equal(getSessionRestoreState().restorePinnedTabsOnDemand, true);
  Assert.ok(setRestorePinnedTabsOnDemand(false).ok);
  Assert.equal(getSessionRestoreState().restorePinnedTabsOnDemand, false);

  Assert.ok(setRestoreOnDemand(false).ok);
  Assert.equal(getSessionRestoreState().restoreOnDemand, false);
  Assert.ok(setRestoreOnDemand(true).ok);
});

add_task(function test_shortcut_parsing_formatting_validation_and_conflicts() {
  // Parsing & canonical normalization (Linux/Win vs macOS)
  const pLinux = parseShortcut("ctrl+shift+space", false);
  Assert.equal(pLinux.canonical, "Accel+Shift+Space");
  Assert.equal(pLinux.xulModifiers, "accel,shift");
  Assert.equal(pLinux.xulKeyAttr, "keycode");
  Assert.equal(pLinux.xulKeyValue, "VK_SPACE");
  Assert.equal(formatShortcutForDisplay(pLinux.canonical, false), "Ctrl+Shift+Space");
  Assert.equal(formatShortcutForDisplay(pLinux.canonical, true), "⌘⇧Space");
  Assert.equal(formatShortcutForAria(pLinux.canonical, false), "Control+Shift+Space");
  Assert.equal(formatShortcutForAria(pLinux.canonical, true), "Meta+Shift+Space");

  const pDock = parseShortcut("Alt+Shift+D", false);
  Assert.equal(pDock.canonical, "Alt+Shift+D");
  Assert.equal(pDock.xulModifiers, "alt,shift");
  Assert.equal(pDock.xulKeyAttr, "key");
  Assert.equal(pDock.xulKeyValue, "D");

  const pAtlas = parseShortcut("Alt+Shift+A", false);
  Assert.equal(pAtlas.canonical, "Alt+Shift+A");
  Assert.equal(pAtlas.xulModifiers, "alt,shift");
  Assert.equal(pAtlas.xulKeyAttr, "key");
  Assert.equal(pAtlas.xulKeyValue, "A");
  Assert.ok(
    matchesParsedShortcut(
      { key: "a", code: "KeyA", altKey: true, shiftKey: true, ctrlKey: false, metaKey: false },
      pAtlas,
      false
    ),
    "matchesParsedShortcut matches Alt+Shift+A via physical KeyA regardless of case"
  );
  Assert.ok(
    !matchesParsedShortcut(
      { key: "A", code: "KeyA", altKey: true, shiftKey: false, ctrlKey: false, metaKey: false },
      pAtlas,
      false
    ),
    "matchesParsedShortcut rejects missing Shift modifier"
  );

  // Reject bare keys & Shift-only keys (protect website typing & IME)
  Assert.equal(parseShortcut("D", false), null);
  Assert.equal(parseShortcut("Space", false), null);
  Assert.equal(parseShortcut("Shift+D", false), null);
  Assert.equal(parseShortcut("Shift+Space", false), null);
  Assert.equal(parseShortcut("F5", false), null);

  // Validate against ALL critical native Firefox & OS shortcuts
  const defaults = readConfiguredShortcuts();
  Assert.equal(defaults.atlas, "Alt+Shift+A", "Tab Atlas default shortcut is Alt+Shift+A");
  for (const reserved of [
    "Ctrl+L",
    "Ctrl+K",
    "Ctrl+T",
    "Ctrl+W",
    "Ctrl+Tab",
    "Ctrl+Shift+Tab",
    "Alt+1",
    "Ctrl+1",
    "Ctrl+Shift+T",
    "Ctrl+Shift+P",
    "Alt+F4",
    "Alt+Left",
    "Alt+Right",
    "Alt+D",
    "Ctrl+C",
    "Ctrl+V",
  ]) {
    const check = validateShortcutAssignment("dock", reserved, defaults, {
      isMac: false,
    });
    Assert.ok(!check.valid, `Reserved native shortcut rejected: ${reserved}`);
    Assert.ok(
      check.reason === "reserved-native" ||
        RESERVED_NATIVE_SHORTCUTS.has(check.conflictWith),
      `Expected reserved-native reason for ${reserved}, got ${check.reason}`
    );
  }

  // Duplicate Zoar shortcut rejected (including against Tab Atlas Alt+Shift+A)
  const dupAtlas = validateShortcutAssignment("dock", "Alt+Shift+A", defaults, {
    isMac: false,
  });
  Assert.ok(!dupAtlas.valid);
  Assert.equal(dupAtlas.reason, "duplicate-zoar");
  Assert.equal(dupAtlas.conflictWith, "atlas");

  const dup = validateShortcutAssignment("dock", "Alt+Shift+R", defaults, {
    isMac: false,
  });
  Assert.ok(!dup.valid);
  Assert.equal(dup.reason, "duplicate-zoar");
  Assert.equal(dup.conflictWith, "radial");

  // Valid custom shortcut accepted & persisted
  const saved = saveShortcutAssignment("dock", "Alt+Shift+K", { isMac: false });
  Assert.ok(saved.ok);
  Assert.equal(saved.canonical, "Alt+Shift+K");
  Assert.equal(readConfiguredShortcuts(Services.prefs, false).dock, "Alt+Shift+K");

  // Optional binding can be disabled cleanly (mouse fallback preserved)
  const disabled = saveShortcutAssignment("dock", "", { isMac: false });
  Assert.ok(disabled.ok && disabled.disabled);
  Assert.equal(readConfiguredShortcuts(Services.prefs, false).dock, "");

  // Corrupted or reserved stored preference safely falls back to default
  Services.prefs.setStringPref(ZOAR_SHORTCUT_ACTIONS.dock.pref, "Ctrl+L");
  Assert.equal(
    readConfiguredShortcuts(Services.prefs, false).dock,
    ZOAR_SHORTCUT_ACTIONS.dock.defaultSpec,
    "Reserved stored pref falls back safely to default"
  );

  // Single reset & reset all
  saveShortcutAssignment("atlas", "Alt+Shift+M", { isMac: false });
  saveShortcutAssignment("dock", "Alt+Shift+K", { isMac: false });
  saveShortcutAssignment("radial", "Alt+Shift+J", { isMac: false });
  Assert.equal(readConfiguredShortcuts(Services.prefs, false).atlas, "Alt+Shift+M");
  Assert.ok(resetSingleShortcut("dock").ok);
  Assert.equal(readConfiguredShortcuts(Services.prefs, false).dock, "Alt+Shift+D");
  Assert.equal(readConfiguredShortcuts(Services.prefs, false).radial, "Alt+Shift+J");
  Assert.ok(resetShortcutDefaults().ok);
  Assert.equal(readConfiguredShortcuts(Services.prefs, false).atlas, "Alt+Shift+A");
  Assert.equal(readConfiguredShortcuts(Services.prefs, false).radial, "Alt+Shift+R");

  // Interactive capture helper checks
  Assert.equal(
    captureShortcutFromEvent({ key: "Control", code: "ControlLeft", ctrlKey: true }).kind,
    "modifier-only"
  );
  Assert.equal(
    captureShortcutFromEvent({ key: "Escape", code: "Escape" }).kind,
    "cancel"
  );
  Assert.equal(
    captureShortcutFromEvent({ key: "Backspace", code: "Backspace" }).kind,
    "clear"
  );
  Assert.equal(
    captureShortcutFromEvent({ key: "k", code: "KeyK" }, false).kind,
    "invalid"
  );
  const okCap = captureShortcutFromEvent(
    { key: "K", code: "KeyK", altKey: true, shiftKey: true },
    false
  );
  Assert.equal(okCap.kind, "captured");
  Assert.equal(okCap.spec, "Alt+Shift+K");
});

add_task(function test_theme_state_mapping() {
  Assert.equal(themeModeFromId(ZOAR_THEME_IDS.system), "system");
  Assert.equal(themeModeFromId(ZOAR_THEME_IDS.light), "light");
  Assert.equal(themeModeFromId(ZOAR_THEME_IDS.dark), "dark");
  Assert.equal(themeModeFromId("some-custom-theme@example.test"), "custom");

  Services.prefs.setStringPref(THEME_PREF, ZOAR_THEME_IDS.dark);
  const dark = getThemeState();
  Assert.equal(dark.mode, "dark");
  Assert.ok(dark.isSupported);

  Services.prefs.setStringPref(THEME_PREF, "custom@example.test");
  const custom = getThemeState();
  Assert.equal(custom.mode, "custom");
  Assert.ok(!custom.isSupported);
  Services.prefs.clearUserPref(THEME_PREF);
});
