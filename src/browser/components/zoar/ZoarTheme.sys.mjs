/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { AddonManager } from "resource://gre/modules/AddonManager.sys.mjs";
import {
  isPrefLocked,
  readStringPref,
} from "moz-src:///browser/components/zoar/ZoarPreferences.sys.mjs";

export const THEME_PREF = "extensions.activeThemeID";

export const ZOAR_THEME_IDS = Object.freeze({
  system: "default-theme@mozilla.org",
  light: "firefox-compact-light@mozilla.org",
  dark: "firefox-compact-dark@mozilla.org",
});

export const SUPPORTED_THEME_IDS = Object.freeze(
  new Set(Object.values(ZOAR_THEME_IDS))
);

export function themeModeFromId(themeId) {
  if (themeId === ZOAR_THEME_IDS.light) {
    return "light";
  }
  if (themeId === ZOAR_THEME_IDS.dark) {
    return "dark";
  }
  if (!themeId || themeId === ZOAR_THEME_IDS.system) {
    return "system";
  }
  return "custom";
}

export function getThemeState(prefs = Services.prefs) {
  const activeThemeId = readStringPref(
    THEME_PREF,
    ZOAR_THEME_IDS.system,
    prefs
  );
  const mode = themeModeFromId(activeThemeId);
  return Object.freeze({
    activeThemeId,
    mode,
    isSupported: SUPPORTED_THEME_IDS.has(activeThemeId),
    locked: isPrefLocked(THEME_PREF, prefs),
  });
}

/**
 * Switches Firefox's native built-in browser theme (System, Light, Dark)
 * without forcing website color schemes.
 */
export async function applyThemeMode(
  mode,
  { addonManager = AddonManager, prefs = Services.prefs } = {}
) {
  const themeId = ZOAR_THEME_IDS[mode];
  if (!themeId) {
    return { ok: false, reason: "invalid-theme" };
  }
  if (isPrefLocked(THEME_PREF, prefs)) {
    return { ok: false, reason: "locked" };
  }
  try {
    const addon = await addonManager.getAddonByID(themeId);
    if (!addon) {
      return { ok: false, reason: "theme-unavailable" };
    }
    if (!addon.isActive) {
      await addon.enable();
    }
    return {
      ok: true,
      mode,
      activeThemeId: readStringPref(THEME_PREF, themeId, prefs),
    };
  } catch {
    return { ok: false, reason: "theme-apply-failed" };
  }
}

export function resetAppearanceDefaults(options = {}) {
  return applyThemeMode("system", options);
}

/**
 * Reads actual live OS/browser accessibility & appearance media queries.
 * Exposed read-only in Zoar Settings — never simulated with fake toggles.
 */
export function getAccessibilityStatus(win) {
  const query = media => {
    try {
      return Boolean(win?.matchMedia?.(media)?.matches);
    } catch {
      return false;
    }
  };
  let rtl = false;
  try {
    rtl = win?.getComputedStyle?.(win.document.documentElement)?.direction === "rtl";
  } catch {
    rtl = false;
  }
  return Object.freeze({
    reducedMotion: query("(prefers-reduced-motion: reduce)"),
    reducedTransparency: query("(prefers-reduced-transparency: reduce)"),
    highContrast: query("(prefers-contrast: more), (prefers-contrast: custom)"),
    forcedColors: query("(forced-colors: active)"),
    rtl,
  });
}

export function observeThemeChanges(callback, prefs = Services.prefs) {
  const observer = {
    observe() {
      callback(getThemeState(prefs));
    },
  };
  prefs.addObserver(THEME_PREF, observer);
  let disposed = false;
  return () => {
    if (disposed) {
      return;
    }
    disposed = true;
    try {
      prefs.removeObserver(THEME_PREF, observer);
    } catch {
      // Ignore already-removed observer on shutdown.
    }
  };
}
