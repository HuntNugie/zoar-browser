/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

export const ZOAR_SETTINGS_URL = "about:zoar-settings";
export const ZOAR_SETTINGS_CHROME_URI =
  "chrome://browser/content/zoar/focus-settings.xhtml";
const ABOUT_CONTRACT_ID =
  "@mozilla.org/network/protocol/about;1?what=zoar-settings";
const ABOUT_CLASS_ID = Components.ID("{d8f3c6a2-49b1-4a7e-9c2d-84a6e3b1f704}");

let registered = false;

const ZoarAboutSettingsModule = {
  QueryInterface: ChromeUtils.generateQI(["nsIAboutModule", "nsIFactory"]),

  getURIFlags() {
    // Matches native about:preferences security posture:
    // - ALLOW_SCRIPT + IS_SECURE_CHROME_UI
    // - Intentionally OMITS URI_SAFE_FOR_UNTRUSTED_CONTENT so regular websites
    //   cannot navigate to, link to, or embed about:zoar-settings.
    return (
      Ci.nsIAboutModule.ALLOW_SCRIPT | Ci.nsIAboutModule.IS_SECURE_CHROME_UI
    );
  },

  newChannel(aURI, aLoadInfo) {
    const targetURI = Services.io.newURI(ZOAR_SETTINGS_CHROME_URI);
    const channel = Services.io.newChannelFromURIWithLoadInfo(
      targetURI,
      aLoadInfo
    );
    channel.originalURI = aURI;
    return channel;
  },

  createInstance(iid) {
    return this.QueryInterface(iid);
  },
};

const ShutdownObserver = {
  observe(_subject, topic) {
    if (topic === "xpcom-shutdown") {
      unregisterZoarAboutSettings();
    }
  },
};

export function ensureZoarAboutSettingsRegistered() {
  if (registered) {
    return true;
  }
  try {
    const registrar = Components.manager.QueryInterface(
      Ci.nsIComponentRegistrar
    );
    if (!registrar.isCIDRegistered(ABOUT_CLASS_ID)) {
      registrar.registerFactory(
        ABOUT_CLASS_ID,
        "Zoar Focus Settings about: module",
        ABOUT_CONTRACT_ID,
        ZoarAboutSettingsModule
      );
    }
    Services.obs.addObserver(ShutdownObserver, "xpcom-shutdown");
    registered = true;
    return true;
  } catch (error) {
    console.error("Failed to register about:zoar-settings", error);
    return false;
  }
}

export function unregisterZoarAboutSettings() {
  if (!registered) {
    return;
  }
  registered = false;
  try {
    Services.obs.removeObserver(ShutdownObserver, "xpcom-shutdown");
  } catch {
    // Ignore if already removed.
  }
  try {
    const registrar = Components.manager.QueryInterface(
      Ci.nsIComponentRegistrar
    );
    if (registrar.isCIDRegistered(ABOUT_CLASS_ID)) {
      registrar.unregisterFactory(ABOUT_CLASS_ID, ZoarAboutSettingsModule);
    }
  } catch {
    // Ignore shutdown teardown races.
  }
}

/**
 * Opens Zoar Focus Settings (`about:zoar-settings`) from trusted browser chrome.
 * Reuses an existing `about:zoar-settings` tab in the target window if present,
 * falling back cleanly to `about:preferences#zoar` if registration is unavailable.
 */
export function openZoarFocusSettings(win, hash = "") {
  if (!win || win.closed) {
    return false;
  }
  if (!ensureZoarAboutSettingsRegistered()) {
    win.openPreferences?.("paneZoar");
    return false;
  }
  const normalizedHash =
    typeof hash === "string" && hash
      ? hash.startsWith("#")
        ? hash
        : `#${hash}`
      : "";
  const targetUrl = `${ZOAR_SETTINGS_URL}${normalizedHash}`;

  const existing = win.gBrowser?.openTabs?.find(tab => {
    const spec = tab.linkedPanel ? tab.linkedBrowser?.currentURI?.spec : "";
    return (
      spec === ZOAR_SETTINGS_URL || spec?.startsWith(`${ZOAR_SETTINGS_URL}#`)
    );
  });
  if (existing) {
    win.gBrowser.selectedTab = existing;
    if (
      normalizedHash &&
      existing.linkedBrowser?.contentWindow?.location
    ) {
      existing.linkedBrowser.contentWindow.location.hash = normalizedHash;
    }
    existing.linkedBrowser?.focus?.();
    return true;
  }

  if (win.openTrustedLinkIn) {
    win.openTrustedLinkIn(targetUrl, "tab");
    return true;
  }
  win.openPreferences?.("paneZoar");
  return false;
}
