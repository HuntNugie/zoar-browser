/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

export const ZOAR_WELCOME_URL = "about:zoar-welcome";
export const ZOAR_WELCOME_CHROME_URI =
  "chrome://browser/content/zoar/welcome.xhtml";
export const ZOAR_WELCOME_PREFS = Object.freeze({
  ENABLED: "zoar.onboarding.enabled",
  COMPLETED: "zoar.onboarding.completed",
});

const ABOUT_CONTRACT_ID =
  "@mozilla.org/network/protocol/about;1?what=zoar-welcome";
const ABOUT_CLASS_ID = Components.ID("{7c41a5e8-2b63-4e19-9d54-18f0c3a2b911}");

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
});

let registered = false;
let autoOpenedInSession = false;

const ZoarAboutWelcomeModule = {
  QueryInterface: ChromeUtils.generateQI(["nsIAboutModule", "nsIFactory"]),

  getURIFlags() {
    // Matches about:zoar-settings / about:preferences security posture:
    // ALLOW_SCRIPT + IS_SECURE_CHROME_UI, omitting URI_SAFE_FOR_UNTRUSTED_CONTENT
    // so regular web content cannot link to, embed, or navigate to about:zoar-welcome.
    return (
      Ci.nsIAboutModule.ALLOW_SCRIPT | Ci.nsIAboutModule.IS_SECURE_CHROME_UI
    );
  },

  newChannel(aURI, aLoadInfo) {
    const targetURI = Services.io.newURI(ZOAR_WELCOME_CHROME_URI);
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
      unregisterZoarAboutWelcome();
    }
  },
};

export function ensureZoarAboutWelcomeRegistered() {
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
        "Zoar First Launch Onboarding about: module",
        ABOUT_CONTRACT_ID,
        ZoarAboutWelcomeModule
      );
    }
    Services.obs.addObserver(ShutdownObserver, "xpcom-shutdown");
    registered = true;
    return true;
  } catch (error) {
    console.error("Failed to register about:zoar-welcome", error);
    return false;
  }
}

export function unregisterZoarAboutWelcome() {
  if (!registered) {
    return;
  }
  registered = false;
  autoOpenedInSession = false;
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
      registrar.unregisterFactory(ABOUT_CLASS_ID, ZoarAboutWelcomeModule);
    }
  } catch {
    // Ignore shutdown teardown races.
  }
}

export function isOnboardingCompleted() {
  return Services.prefs.getBoolPref(ZOAR_WELCOME_PREFS.COMPLETED, false);
}

export function markOnboardingCompleted() {
  Services.prefs.setBoolPref(ZOAR_WELCOME_PREFS.COMPLETED, true);
}

export function resetOnboardingSessionGuardForTests() {
  autoOpenedInSession = false;
}

const INITIAL_EMPTY_SPECS = new Set([
  "about:home",
  "about:newtab",
  "about:blank",
  "",
]);

export function shouldAutoOpenOnboarding(win) {
  if (!win || win.closed || !win.gBrowser) {
    return false;
  }
  if (autoOpenedInSession) {
    return false;
  }
  if (Services.appinfo.inSafeMode) {
    return false;
  }
  if (win.docShell && lazy.PrivateBrowsingUtils.isWindowPrivate(win)) {
    return false;
  }
  if (!Services.prefs.getBoolPref("zoar.enabled", false)) {
    return false;
  }
  if (!Services.prefs.getBoolPref(ZOAR_WELCOME_PREFS.ENABLED, false)) {
    return false;
  }
  if (isOnboardingCompleted()) {
    return false;
  }
  const tabs = win.gBrowser.tabs;
  if (!tabs || tabs.length !== 1) {
    return false;
  }
  const initialTab = tabs[0];
  if (initialTab.pinned || initialTab.hasAttribute("pending")) {
    return false;
  }
  const spec = initialTab.linkedBrowser?.currentURI?.spec ?? "";
  return INITIAL_EMPTY_SPECS.has(spec);
}

/**
 * Loads about:zoar-welcome in the initial empty tab on a fresh profile when
 * onboarding is enabled and not yet completed. Never disturbs restored
 * sessions, multi-tab windows, private windows, or explicit CLI URLs.
 */
export function maybeOpenZoarOnboarding(win) {
  if (!shouldAutoOpenOnboarding(win)) {
    return false;
  }
  if (!ensureZoarAboutWelcomeRegistered()) {
    return false;
  }
  const initialTab = win.gBrowser.tabs[0];
  const browser = initialTab?.linkedBrowser;
  if (!browser) {
    return false;
  }
  autoOpenedInSession = true;
  try {
    browser.fixupAndLoadURIString(ZOAR_WELCOME_URL, {
      triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
    });
    return true;
  } catch (error) {
    autoOpenedInSession = false;
    console.warn("Failed to open Zoar onboarding page", error);
    return false;
  }
}

export function openZoarWelcome(win) {
  if (!win || win.closed) {
    return false;
  }
  if (!ensureZoarAboutWelcomeRegistered()) {
    return false;
  }
  const existing = win.gBrowser?.openTabs?.find(tab => {
    const spec = tab.linkedPanel ? tab.linkedBrowser?.currentURI?.spec : "";
    return (
      spec === ZOAR_WELCOME_URL || spec?.startsWith(`${ZOAR_WELCOME_URL}#`)
    );
  });
  if (existing) {
    win.gBrowser.selectedTab = existing;
    existing.linkedBrowser?.focus?.();
    return true;
  }
  if (win.openTrustedLinkIn) {
    win.openTrustedLinkIn(ZOAR_WELCOME_URL, "tab");
    return true;
  }
  return false;
}
