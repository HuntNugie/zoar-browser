/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { ZoarFeatureFlags } from "moz-src:///browser/components/zoar/ZoarFeatureFlags.sys.mjs";

export const ZOAR_PREFS = Object.freeze({
  ENABLED: "zoar.enabled",
  FLEX_ISLAND: "zoar.ui.flexIsland.enabled",
  ZERO_TAB: "zoar.ui.zeroTab.enabled",
  ATLAS: "zoar.ui.atlas.enabled",
  COMMAND_CENTER: "zoar.ui.commandCenter.enabled",
  DOCK: "zoar.ui.dock.enabled",
  RADIAL: "zoar.ui.radial.enabled",
  SHORTCUT_ATLAS: "zoar.shortcut.atlas",
  SHORTCUT_COMMAND_CENTER: "zoar.shortcut.commandCenter",
  SHORTCUT_DOCK: "zoar.shortcut.dock",
  SHORTCUT_RADIAL: "zoar.shortcut.radial",
  CLOCK_SOUND: "zoar.clock.sound.enabled",
  CLOCK_ALARM_SOUND: "zoar.clock.alarm.sound.enabled",
  CLOCK_TIMER_SOUND: "zoar.clock.timer.sound.enabled",
  CLOCK_POMODORO_SOUND: "zoar.clock.pomodoro.sound.enabled",
});

export const NATIVE_SESSION_PREFS = Object.freeze({
  STARTUP_PAGE: "browser.startup.page",
  RESTORE_ON_DEMAND: "browser.sessionstore.restore_on_demand",
  RESTORE_PINNED_ON_DEMAND: "browser.sessionstore.restore_pinned_tabs_on_demand",
});

export const ZOAR_UI_FLAG_LIST = Object.freeze([
  ZOAR_PREFS.FLEX_ISLAND,
  ZOAR_PREFS.ZERO_TAB,
  ZOAR_PREFS.ATLAS,
  ZOAR_PREFS.COMMAND_CENTER,
  ZOAR_PREFS.DOCK,
  ZOAR_PREFS.RADIAL,
]);

export const ZOAR_SHORTCUT_PREF_LIST = Object.freeze([
  ZOAR_PREFS.SHORTCUT_ATLAS,
  ZOAR_PREFS.SHORTCUT_COMMAND_CENTER,
  ZOAR_PREFS.SHORTCUT_DOCK,
  ZOAR_PREFS.SHORTCUT_RADIAL,
]);

export function readBoolPref(name, fallback, prefs = Services.prefs) {
  try {
    if (prefs.getPrefType(name) === Ci.nsIPrefBranch.PREF_BOOL) {
      return prefs.getBoolPref(name, fallback) === true;
    }
    return fallback;
  } catch {
    return fallback;
  }
}

export function readIntPref(name, fallback, prefs = Services.prefs) {
  try {
    if (prefs.getPrefType(name) === Ci.nsIPrefBranch.PREF_INT) {
      return prefs.getIntPref(name, fallback);
    }
    return fallback;
  } catch {
    return fallback;
  }
}

export function readStringPref(name, fallback, prefs = Services.prefs) {
  try {
    if (prefs.getPrefType(name) === Ci.nsIPrefBranch.PREF_STRING) {
      return prefs.getStringPref(name, fallback);
    }
    return fallback;
  } catch {
    return fallback;
  }
}

export function isPrefLocked(name, prefs = Services.prefs) {
  try {
    return Boolean(prefs.prefIsLocked(name));
  } catch {
    return false;
  }
}

export function setBoolPrefSafe(name, value, prefs = Services.prefs) {
  if (typeof value !== "boolean") {
    return { ok: false, reason: "invalid-value" };
  }
  if (isPrefLocked(name, prefs)) {
    return { ok: false, reason: "locked" };
  }
  try {
    prefs.setBoolPref(name, value);
    return { ok: true, value: readBoolPref(name, value, prefs) };
  } catch {
    return { ok: false, reason: "write-failed" };
  }
}

export function setStringPrefSafe(name, value, prefs = Services.prefs) {
  if (typeof value !== "string") {
    return { ok: false, reason: "invalid-value" };
  }
  if (isPrefLocked(name, prefs)) {
    return { ok: false, reason: "locked" };
  }
  try {
    prefs.setStringPref(name, value);
    return { ok: true, value: readStringPref(name, value, prefs) };
  } catch {
    return { ok: false, reason: "write-failed" };
  }
}

export function clearUserPrefSafe(name, prefs = Services.prefs) {
  if (isPrefLocked(name, prefs)) {
    return { ok: false, reason: "locked" };
  }
  try {
    if (prefs.prefHasUserValue(name)) {
      prefs.clearUserPref(name);
    }
    return { ok: true };
  } catch {
    return { ok: false, reason: "write-failed" };
  }
}

/**
 * Resolves Zoar navigation feature flags with mandatory safety dependencies:
 * - Zero Tab Interface MUST yield to the native Firefox tab strip whenever
 *   Tab Atlas or Flex Island is disabled, so users never lose tab navigation.
 * - Command Center mounts into the Flex Island address bar shell, so it
 *   yields cleanly when Flex Island is disabled.
 */
export function resolveNavigationState(prefs = Services.prefs) {
  const flexIsland = readBoolPref(ZOAR_PREFS.FLEX_ISLAND, true, prefs);
  const zeroTab = readBoolPref(ZOAR_PREFS.ZERO_TAB, true, prefs);
  const atlas = readBoolPref(ZOAR_PREFS.ATLAS, true, prefs);
  const commandCenter = readBoolPref(ZOAR_PREFS.COMMAND_CENTER, true, prefs);
  const dock = readBoolPref(ZOAR_PREFS.DOCK, true, prefs);
  const radial = readBoolPref(ZOAR_PREFS.RADIAL, true, prefs);

  const effectiveFlexIsland = flexIsland;
  const effectiveAtlas = atlas;
  const effectiveZeroTab = zeroTab && atlas && flexIsland;
  const effectiveCommandCenter = commandCenter && flexIsland;
  const effectiveDock = dock;
  const effectiveRadial = radial;

  return Object.freeze({
    raw: Object.freeze({
      flexIsland,
      zeroTab,
      atlas,
      commandCenter,
      dock,
      radial,
    }),
    effective: Object.freeze({
      flexIsland: effectiveFlexIsland,
      zeroTab: effectiveZeroTab,
      atlas: effectiveAtlas,
      commandCenter: effectiveCommandCenter,
      dock: effectiveDock,
      radial: effectiveRadial,
      anyCustomUi:
        effectiveFlexIsland ||
        effectiveAtlas ||
        effectiveCommandCenter ||
        effectiveDock ||
        effectiveRadial,
    }),
    dependencies: Object.freeze({
      zeroTabBlocked: zeroTab && !effectiveZeroTab,
      commandCenterBlocked: commandCenter && !effectiveCommandCenter,
    }),
    locked: Object.freeze({
      enabled: isPrefLocked(ZOAR_PREFS.ENABLED, prefs),
      flexIsland: isPrefLocked(ZOAR_PREFS.FLEX_ISLAND, prefs),
      zeroTab: isPrefLocked(ZOAR_PREFS.ZERO_TAB, prefs),
      atlas: isPrefLocked(ZOAR_PREFS.ATLAS, prefs),
      commandCenter: isPrefLocked(ZOAR_PREFS.COMMAND_CENTER, prefs),
      dock: isPrefLocked(ZOAR_PREFS.DOCK, prefs),
      radial: isPrefLocked(ZOAR_PREFS.RADIAL, prefs),
    }),
  });
}

export function getMasterZoarState(
  prefs = Services.prefs,
  featureFlags = ZoarFeatureFlags
) {
  const saved = readBoolPref(ZOAR_PREFS.ENABLED, false, prefs);
  const active = Boolean(featureFlags.enabled);
  return Object.freeze({
    saved,
    active,
    restartRequired: saved !== active,
    locked: isPrefLocked(ZOAR_PREFS.ENABLED, prefs),
  });
}

export function getSessionRestoreState(prefs = Services.prefs) {
  const startupPage = readIntPref(NATIVE_SESSION_PREFS.STARTUP_PAGE, 1, prefs);
  return Object.freeze({
    restorePreviousSession: startupPage === 3,
    restoreOnDemand: readBoolPref(
      NATIVE_SESSION_PREFS.RESTORE_ON_DEMAND,
      true,
      prefs
    ),
    restorePinnedTabsOnDemand: readBoolPref(
      NATIVE_SESSION_PREFS.RESTORE_PINNED_ON_DEMAND,
      false,
      prefs
    ),
    locked: Object.freeze({
      restorePreviousSession: isPrefLocked(
        NATIVE_SESSION_PREFS.STARTUP_PAGE,
        prefs
      ),
      restoreOnDemand: isPrefLocked(
        NATIVE_SESSION_PREFS.RESTORE_ON_DEMAND,
        prefs
      ),
      restorePinnedTabsOnDemand: isPrefLocked(
        NATIVE_SESSION_PREFS.RESTORE_PINNED_ON_DEMAND,
        prefs
      ),
    }),
  });
}

export function setRestorePreviousSession(enabled, prefs = Services.prefs) {
  if (typeof enabled !== "boolean") {
    return { ok: false, reason: "invalid-value" };
  }
  if (isPrefLocked(NATIVE_SESSION_PREFS.STARTUP_PAGE, prefs)) {
    return { ok: false, reason: "locked" };
  }
  try {
    prefs.setIntPref(NATIVE_SESSION_PREFS.STARTUP_PAGE, enabled ? 3 : 1);
    return { ok: true, value: enabled };
  } catch {
    return { ok: false, reason: "write-failed" };
  }
}

export function setRestoreOnDemand(enabled, prefs = Services.prefs) {
  return setBoolPrefSafe(
    NATIVE_SESSION_PREFS.RESTORE_ON_DEMAND,
    enabled,
    prefs
  );
}

export function setRestorePinnedTabsOnDemand(enabled, prefs = Services.prefs) {
  return setBoolPrefSafe(
    NATIVE_SESSION_PREFS.RESTORE_PINNED_ON_DEMAND,
    enabled,
    prefs
  );
}

/**
 * Non-destructive recovery: disables Zoar custom navigation UI live so the
 * native Firefox tab strip and standard toolbar immediately take over.
 * NEVER deletes workspaces, folders, tabs, favorites, history, or cookies.
 */
export function restoreNativeNavigation(prefs = Services.prefs) {
  const locked = [];
  for (const name of ZOAR_UI_FLAG_LIST) {
    const result = setBoolPrefSafe(name, false, prefs);
    if (!result.ok && result.reason === "locked") {
      locked.push(name);
    }
  }
  return Object.freeze({
    ok: locked.length === 0,
    locked,
  });
}

/**
 * Re-enables default Zoar navigation flags (clears user overrides on zoar.ui.*).
 */
export function enableZoarNavigationDefaults(prefs = Services.prefs) {
  const locked = [];
  for (const name of ZOAR_UI_FLAG_LIST) {
    const result = clearUserPrefSafe(name, prefs);
    if (!result.ok && result.reason === "locked") {
      locked.push(name);
    }
  }
  return Object.freeze({
    ok: locked.length === 0,
    locked,
  });
}

/**
 * Resets all Zoar keyboard shortcuts to their shipped defaults.
 */
export function resetShortcutDefaults(prefs = Services.prefs) {
  const locked = [];
  for (const name of ZOAR_SHORTCUT_PREF_LIST) {
    const result = clearUserPrefSafe(name, prefs);
    if (!result.ok && result.reason === "locked") {
      locked.push(name);
    }
  }
  return Object.freeze({
    ok: locked.length === 0,
    locked,
  });
}

export function observeZoarPreferences(callback, prefs = Services.prefs) {
  const branches = [
    "zoar.",
    NATIVE_SESSION_PREFS.STARTUP_PAGE,
    NATIVE_SESSION_PREFS.RESTORE_ON_DEMAND,
    NATIVE_SESSION_PREFS.RESTORE_PINNED_ON_DEMAND,
  ];
  const observer = {
    observe(_subject, _topic, data) {
      callback(data);
    },
  };
  for (const branch of branches) {
    prefs.addObserver(branch, observer);
  }
  let disposed = false;
  return () => {
    if (disposed) {
      return;
    }
    disposed = true;
    for (const branch of branches) {
      try {
        prefs.removeObserver(branch, observer);
      } catch {
        // Ignore already-removed observer on shutdown.
      }
    }
  };
}
