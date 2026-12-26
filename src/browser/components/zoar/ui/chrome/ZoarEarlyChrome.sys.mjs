/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { ZoarFeatureFlags } from "moz-src:///browser/components/zoar/ZoarFeatureFlags.sys.mjs";
import { resolveNavigationState } from "moz-src:///browser/components/zoar/ZoarPreferences.sys.mjs";
import {
  SUPPORTED_THEME_IDS,
  THEME_PREF,
  ZOAR_THEME_IDS,
} from "moz-src:///browser/components/zoar/ZoarTheme.sys.mjs";

const lazy = {};

ChromeUtils.defineESModuleGetters(lazy, {
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
});

const MARKER = "data-zoar-chrome";
const PRIVATE_MARKER = "data-zoar-private-chrome";
const EARLY_SLOT_ATTR = "data-zoar-early-slot";
const FLUENT_RESOURCE = "browser/zoar.ftl";
const VERTICAL_TABS_PREF = "sidebar.verticalTabs";
export const BOOKMARKS_VISIBILITY_PREF = "browser.toolbars.bookmarks.visibility";

export function syncZoarBookmarksVisibility(toolbox) {
  toolbox.toggleAttribute(
    "data-zoar-show-bookmarks",
    Services.prefs.getStringPref(BOOKMARKS_VISIBILITY_PREF, "newtab") === "always"
  );
}

/**
 * Computes exact viewport-centered CSS geometry for Black Flex Island so its
 * horizontal midpoint aligns with the true viewport center (50vw) across
 * maximized, standard, resized, and Private Browsing windows while degrading
 * cleanly on narrow viewports without overlapping right-side controls.
 */
export function syncFlexIslandCentering(window, navBar) {
  if (!window || window.closed || !navBar?.isConnected) {
    return;
  }
  const doc = window.document;
  const target = doc.getElementById("nav-bar-customization-target");
  const urlbar = doc.getElementById("urlbar-container");
  if (!target || !urlbar || target.parentNode !== navBar) {
    return;
  }
  const navRect = navBar.getBoundingClientRect();
  const vw = navRect.width || window.innerWidth;
  if (vw <= 0) {
    return;
  }
  if (navBar.hasAttribute("overflowing") || vw < 720) {
    navBar.style.setProperty("--zoar-island-start-gap", "0px");
    navBar.style.setProperty("--zoar-island-target-max", "none");
    return;
  }
  const navStyle = window.getComputedStyle(navBar);
  const isRtl = navStyle.direction === "rtl";
  let leftEdgeMin = 0;
  for (const child of target.children) {
    if (child === urlbar) {
      break;
    }
    if (child.localName === "toolbarspring" && child.id !== "vertical-spacer") {
      continue;
    }
    const rect = child.getBoundingClientRect();
    if (rect.width <= 0) {
      continue;
    }
    const endPos = isRtl
      ? navRect.right - rect.left
      : rect.right - navRect.left;
    if (endPos > leftEdgeMin) {
      leftEdgeMin = endPos;
    }
  }
  let rightEdgeMax = vw;
  let afterTarget = false;
  for (const child of navBar.children) {
    if (child === target) {
      afterTarget = true;
      continue;
    }
    if (!afterTarget || child.id === "zoar-flex-island-surface") {
      continue;
    }
    const rect = child.getBoundingClientRect();
    if (rect.width <= 0) {
      continue;
    }
    const startPos = isRtl
      ? navRect.right - rect.right
      : rect.left - navRect.left;
    if (startPos < rightEdgeMax) {
      rightEdgeMax = startPos;
    }
  }
  const targetRect = target.getBoundingClientRect();
  const targetStart = Math.max(
    0,
    isRtl ? navRect.right - targetRect.right : targetRect.left - navRect.left
  );
  leftEdgeMin = Math.max(leftEdgeMin, targetStart);
  const preferredTrack = Math.min(720, Math.max(340, vw * 0.5));
  const center = vw / 2;
  const clearance = 8;
  const maxSymmetricHalf = Math.min(
    preferredTrack / 2,
    center - leftEdgeMin - clearance,
    rightEdgeMax - center - clearance
  );
  if (maxSymmetricHalf >= 130) {
    const startGap = Math.max(0, center - maxSymmetricHalf - leftEdgeMin);
    const targetMax = Math.max(
      leftEdgeMin - targetStart + 160,
      center + maxSymmetricHalf - targetStart
    );
    navBar.style.setProperty("--zoar-island-start-gap", `${startGap.toFixed(1)}px`);
    navBar.style.setProperty("--zoar-island-target-max", `${targetMax.toFixed(1)}px`);
  } else {
    navBar.style.setProperty("--zoar-island-start-gap", "0px");
    navBar.style.setProperty("--zoar-island-target-max", "none");
  }
}

export function clearFlexIslandCentering(navBar) {
  navBar?.style.removeProperty("--zoar-island-start-gap");
  navBar?.style.removeProperty("--zoar-island-target-max");
}

const TOKEN_STYLESHEET = "chrome://browser/content/zoar/tokens.css";
const ICONS_STYLESHEET = "chrome://browser/content/zoar/icons.css";
const CHROME_STYLESHEET = "chrome://browser/content/zoar/chrome.css";
const FLEX_ISLAND_STYLESHEET = "chrome://browser/content/zoar/flex-island.css";
const ATLAS_STYLESHEET = "chrome://browser/content/zoar/tab-atlas.css";

const SUSPEND_ATTRIBUTES = [
  "customizing",
  "inFullscreen",
  "inDOMFullscreen",
  "taskbartab",
  "theme-image-in-toolbox",
];

/**
 * Synchronously prepares Zoar chrome presentation before initial XUL layout
 * and first visible paint, without splash screens, artificial delays, window
 * hiding, or async I/O.
 *
 * Returns a handoff handle that ZoarChromeController seamlessly adopts once
 * startup readiness completes, or rolls back cleanly to native Firefox chrome
 * on any failure, disablement, or fallback condition.
 */
export function mountEarlyZoarChrome(window) {
  if (
    !window ||
    window.closed ||
    !ZoarFeatureFlags.enabled ||
    Services.appinfo.inSafeMode ||
    !window.toolbar?.visible
  ) {
    return null;
  }

  const doc = window.document;
  if (!doc || doc.documentURI !== "chrome://browser/content/browser.xhtml") {
    return null;
  }

  const isPrivate = Boolean(
    window.docShell && lazy.PrivateBrowsingUtils.isWindowPrivate(window)
  );
  const activeMarker = isPrivate ? PRIVATE_MARKER : MARKER;

  const root = doc.documentElement;
  if (!root || SUSPEND_ATTRIBUTES.some(attr => root.hasAttribute(attr))) {
    return null;
  }

  try {
    if (window.matchMedia("(forced-colors: active), (prefers-contrast)").matches) {
      return null;
    }
  } catch {
    return null;
  }

  const themeId = Services.prefs.getStringPref(
    THEME_PREF,
    ZOAR_THEME_IDS.system
  );
  if (!SUPPORTED_THEME_IDS.has(themeId)) {
    return null;
  }

  const nav = resolveNavigationState();
  if (isPrivate ? !nav.effective.flexIsland : !nav.effective.anyCustomUi) {
    return null;
  }

  const toolbox = doc.getElementById("navigator-toolbox");
  const navBar = doc.getElementById("nav-bar");
  const tabsToolbar = doc.getElementById("TabsToolbar");
  if (
    !toolbox ||
    !navBar ||
    navBar.parentElement !== toolbox ||
    !tabsToolbar ||
    toolbox.hasAttribute(MARKER) ||
    toolbox.hasAttribute(PRIVATE_MARKER)
  ) {
    return null;
  }

  const loadedSheets = new Set();
  let ownsMarker = false;
  let islandSurface = null;
  let atlasButton = null;
  let atlasLocalized = false;
  let pendingAtlasOpen = false;
  let stripHidden = false;
  let rolledBack = false;

  const onEarlyAtlasCommand = () => {
    pendingAtlasOpen = true;
  };

  const loadSheet = uri => {
    window.windowUtils.loadSheetUsingURIString(
      uri,
      Ci.nsIDOMWindowUtils.AUTHOR_SHEET
    );
    loadedSheets.add(uri);
  };

  const rollback = () => {
    if (rolledBack) {
      return;
    }
    rolledBack = true;

    if (stripHidden) {
      stripHidden = false;
      try {
        window.TabBarVisibility?.setZoarStripHidden(false);
      } catch {
        // Ignore if window is tearing down.
      }
    }

    if (atlasButton) {
      try {
        atlasButton.removeEventListener("command", onEarlyAtlasCommand);
        atlasButton.remove();
      } catch {
        // Ignore if document is tearing down.
      }
      atlasButton = null;
    }

    if (atlasLocalized) {
      atlasLocalized = false;
      try {
        doc.l10n?.removeResourceIds([FLUENT_RESOURCE]);
      } catch {
        // Ignore if document is tearing down.
      }
    }

    if (islandSurface) {
      try {
        islandSurface.remove();
      } catch {
        // Ignore if document is tearing down.
      }
      islandSurface = null;
    }
    clearFlexIslandCentering(navBar);

    if (ownsMarker) {
      ownsMarker = false;
      try {
        toolbox.removeAttribute(activeMarker);
        toolbox.removeAttribute("data-zoar-show-bookmarks");
      } catch {
        // Ignore if document is tearing down.
      }
    }

    for (const uri of [...loadedSheets].reverse()) {
      loadedSheets.delete(uri);
      try {
        window.windowUtils?.removeSheetUsingURIString(
          uri,
          Ci.nsIDOMWindowUtils.AUTHOR_SHEET
        );
      } catch {
        // A destroyed document may have no associated sheet.
      }
    }
  };

  try {
    loadSheet(TOKEN_STYLESHEET);
    loadSheet(ICONS_STYLESHEET);

    if (nav.effective.flexIsland) {
      loadSheet(CHROME_STYLESHEET);
      loadSheet(FLEX_ISLAND_STYLESHEET);
      toolbox.setAttribute(activeMarker, "");
      syncZoarBookmarksVisibility(toolbox);
      ownsMarker = true;

      islandSurface = doc.createXULElement("box");
      islandSurface.id = "zoar-flex-island-surface";
      islandSurface.setAttribute("aria-hidden", "true");
      islandSurface.setAttribute("skipintoolbarset", "true");
      navBar.append(islandSurface);
    }

    if (nav.effective.atlas) {
      loadSheet(ATLAS_STYLESHEET);
      const widgets = doc.getElementById("nav-bar-customization-target");
      const address = doc.getElementById("urlbar-container");
      if (
        widgets?.parentNode === navBar &&
        address?.parentNode === widgets &&
        !doc.getElementById("zoar-atlas-button")
      ) {
        const button = doc.createXULElement("toolbarbutton");
        button.id = "zoar-atlas-button";
        button.className = "toolbarbutton-1 tabbable";
        button.setAttribute("skipintoolbarset", "true");
        button.setAttribute("overflows", "false");
        button.setAttribute("aria-expanded", "false");
        button.setAttribute("aria-haspopup", "dialog");
        button.setAttribute(EARLY_SLOT_ATTR, "");
        doc.l10n.addResourceIds([FLUENT_RESOURCE]);
        atlasLocalized = true;
        doc.l10n.setAttributes(button, "zoar-atlas-toggle");
        const extensions = doc.getElementById("unified-extensions-button");
        const anchor =
          extensions?.parentNode === widgets &&
          (address.compareDocumentPosition(extensions) &
            window.Node.DOCUMENT_POSITION_FOLLOWING)
            ? extensions
            : address;
        anchor.after(button);
        button.addEventListener("command", onEarlyAtlasCommand);
        atlasButton = button;
      }
    }

    if (
      atlasButton &&
      nav.effective.zeroTab &&
      !Services.prefs.getBoolPref(VERTICAL_TABS_PREF, false) &&
      window.TabBarVisibility?.setZoarStripHidden
    ) {
      window.TabBarVisibility.setZoarStripHidden(true);
      stripHidden = true;
    }
  } catch (error) {
    rollback();
    console.warn("Zoar early chrome preparation fell back to native UI", error);
    return null;
  }

  return {
    get isPrivate() {
      return isPrivate;
    },

    get ownsMarker() {
      return ownsMarker;
    },

    claimSheet(uri) {
      if (!loadedSheets.has(uri)) {
        return false;
      }
      loadedSheets.delete(uri);
      return true;
    },

    claimMarker() {
      if (!ownsMarker) {
        return false;
      }
      ownsMarker = false;
      return true;
    },

    claimIslandSurface() {
      const surface = islandSurface;
      islandSurface = null;
      return surface;
    },

    claimAtlasButton() {
      if (!atlasButton) {
        return null;
      }
      const button = atlasButton;
      const localized = atlasLocalized;
      const pendingOpen = pendingAtlasOpen;
      atlasButton = null;
      atlasLocalized = false;
      pendingAtlasOpen = false;
      button.removeEventListener("command", onEarlyAtlasCommand);
      button.removeAttribute(EARLY_SLOT_ATTR);
      return { button, localized, pendingOpen };
    },

    claimStripHidden() {
      if (!stripHidden) {
        return false;
      }
      stripHidden = false;
      return true;
    },

    rollback,
  };
}
