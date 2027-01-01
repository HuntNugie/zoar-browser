/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { ZoarFeatureFlags } from "moz-src:///browser/components/zoar/ZoarFeatureFlags.sys.mjs";
import {
  getUnloadBlocker,
  waitForPreparation,
} from "moz-src:///browser/components/zoar/adapters/firefox/FirefoxTabUnload.sys.mjs";
import { safeIcon } from "moz-src:///browser/components/zoar/ui/navigation/NavigationProjection.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  SessionStore: "resource:///modules/sessionstore/SessionStore.sys.mjs",
});

const TAB_EVENTS = [
  "TabOpen",
  "TabClose",
  "TabSelect",
  "TabMove",
  "TabAttrModified",
  "TabShow",
  "TabHide",
  "TabPinned",
  "TabUnpinned",
  "TabBrowserInserted",
  "TabBrowserDiscarded",
  "SSTabRestoring",
  "SSTabRestored",
];

const WINDOW_EVENTS = ["SSWindowStateReady", "SSWindowRestored"];
const WINDOW_METADATA_KEY = "zoar.window.v1";

let nextTabId = 0;

function parseOpenURI(url) {
  if (typeof url !== "string") {
    return null;
  }
  try {
    const uri = Services.io.newURI(url);
    if (
      uri.spec === "about:blank" ||
      ((uri.schemeIs("https") || uri.schemeIs("http")) && !uri.userPass)
    ) {
      return uri;
    }
  } catch {
    // Invalid input cannot reach addWebTab.
  }
  return null;
}

function safeCachedIcon(tab) {
  return safeIcon(tab.getAttribute("image") || "");
}

export class FirefoxTabAdapter {
  #browser;
  #ids = new WeakMap();
  #tabs = new Map();
  #onChange = null;
  #identity;
  #unsubscribeIdentity;
  #sessionListener = null;
  #preparing = new WeakMap();
  #accessSeq = new WeakMap();
  #mruSeq = 0;

  constructor(browser, identity) {
    this.#browser = browser;
    this.#identity = identity;
  }

  start(onChange) {
    this.#onChange = onChange;
    if (this.#browser.selectedTab) {
      this.#accessSeq.set(this.#browser.selectedTab, ++this.#mruSeq);
    }
    for (const type of TAB_EVENTS) {
      this.#browser.tabContainer.addEventListener(type, this);
    }
    const window = this.#browser.tabContainer.ownerDocument.defaultView;
    for (const type of WINDOW_EVENTS) {
      window.addEventListener(type, this);
    }
    this.#browser.addTabsProgressListener(this);
    this.#unsubscribeIdentity = this.#identity.subscribe(onChange);
  }

  handleEvent(event) {
    if (event.type === "TabClose") {
      this.#identity.close(event.target, event.detail?.adoptedBy);
    }
    if (event.type === "TabSelect") {
      this.#accessSeq.set(event.target, ++this.#mruSeq);
      if (event.target.linkedPanel) {
        const preparation = this.#preparing.get(event.target.linkedBrowser);
        if (preparation) {
          preparation.selected = true;
        }
      }
    }
    this.#onChange?.();
    if (event.type.startsWith("SS")) {
      this.#sessionListener?.();
    }
  }

  observeSession(listener) {
    this.#sessionListener = listener;
    return () => {
      this.#sessionListener = null;
    };
  }

  onLocationChange(browser, webProgress) {
    if (webProgress.isTopLevel) {
      const preparation = this.#preparing.get(browser);
      if (preparation) {
        preparation.navigated = true;
      }
      this.#onChange?.();
    }
  }

  onStateChange(browser, webProgress, _request, flags) {
    const preparation = this.#preparing.get(browser);
    if (!preparation || !webProgress.isTopLevel) {
      return;
    }
    const { STATE_START, STATE_IS_DOCUMENT } = Ci.nsIWebProgressListener;
    if (flags & STATE_START && flags & STATE_IS_DOCUMENT) {
      preparation.navigated = true;
    }
  }

  #idFor(tab) {
    let id = this.#ids.get(tab);
    if (!id) {
      id = `tab-${++nextTabId}`;
      this.#ids.set(tab, id);
    }
    return id;
  }

  readTabs() {
    const selectedTab = this.#browser.selectedTab;
    const live = new Map();
    const rows = [];
    for (const tab of this.#browser.openTabs) {
      if (tab.closing || !tab.isConnected || tab.initializingTab) {
        continue;
      }
      const id = this.#idFor(tab);
      const inserted = Boolean(tab.linkedPanel);
      // Unloaded tabs have browser binding getters that can insert the browser.
      const url = inserted
        ? tab.linkedBrowser.currentURI?.spec
        : lazy.SessionStore.getLazyTabValue(tab, "url");
      const label = tab.getAttribute("label") || "";
      const title = inserted
        ? label
        : lazy.SessionStore.getLazyTabValue(tab, "title") || label;
      live.set(id, tab);
      rows.push({
        id,
        persistentId: this.#identity.resolve(tab),
        url: url || "about:blank",
        title,
        selected: tab === selectedTab,
        pinned: tab.pinned,
        hidden: tab.hidden,
        pending: tab.hasAttribute("pending"),
        busy: tab.hasAttribute("busy"),
        residency: inserted ? "inserted" : "unloaded",
      });
    }
    for (const [id, tab] of this.#tabs) {
      if (!live.has(id)) {
        this.#ids.delete(tab);
        this.#identity.release(tab);
      }
    }
    this.#tabs = live;
    return rows;
  }

  readTabActivity() {
    const activity = new Map();
    const browser = this.#browser;
    if (!browser) {
      return activity;
    }
    const selectedTab = browser.selectedTab;
    for (const [id, tab] of this.#tabs) {
      if (!tab.isConnected || tab.closing) {
        continue;
      }
      const rawLast = tab._lastAccessed;
      const lastAccessed =
        tab === selectedTab || rawLast === Infinity
          ? Number.MAX_SAFE_INTEGER
          : Number.isFinite(rawLast)
            ? rawLast
            : 0;
      activity.set(
        id,
        Object.freeze({
          lastAccessed,
          accessSeq: this.#accessSeq.get(tab) ?? 0,
          icon: safeCachedIcon(tab),
        })
      );
    }
    return activity;
  }

  #liveTab(browser, id) {
    const tab = this.#tabs.get(id);
    return tab?.isConnected && !tab.closing && browser.openTabs.includes(tab)
      ? tab
      : null;
  }

  readOwned(runtimeId, persistentId) {
    const tab = this.#browser && this.#liveTab(this.#browser, runtimeId);
    return tab ? this.#identity.readOwned(tab, persistentId) : null;
  }

  writeOwned(runtimeId, persistentId, expectedRaw, raw) {
    const tab = this.#browser && this.#liveTab(this.#browser, runtimeId);
    return Boolean(
      tab && this.#identity.writeOwned(tab, persistentId, expectedRaw, raw)
    );
  }

  #sessionWindow() {
    const browser = this.#browser;
    const window = browser?.tabContainer.ownerDocument.defaultView;
    if (
      !window ||
      window.closed ||
      !browser.openTabs.some(tab =>
        lazy.SessionStore.getCustomTabValueStatus(tab)
      )
    ) {
      return null;
    }
    return window;
  }

  readWindow() {
    const window = this.#sessionWindow();
    return window
      ? lazy.SessionStore.getCustomWindowValue(window, WINDOW_METADATA_KEY)
      : null;
  }

  writeWindow(expectedRaw, raw) {
    const window = this.#sessionWindow();
    if (
      !window ||
      lazy.SessionStore.getCustomWindowValue(window, WINDOW_METADATA_KEY) !==
        expectedRaw
    ) {
      return false;
    }
    lazy.SessionStore.setCustomWindowValue(window, WINDOW_METADATA_KEY, raw);
    return true;
  }

  async unloadTab(runtimeId, persistentId, signal) {
    const tabbrowser = this.#browser;
    let preparation;
    let browser;
    try {
      if (!ZoarFeatureFlags.enabled || signal.aborted || !tabbrowser) {
        return { status: "closed" };
      }
      const tab = this.#liveTab(tabbrowser, runtimeId);
      if (!tab || !this.#identity.readOwned(tab, persistentId)) {
        return { status: "invalid", reason: "tab-unavailable" };
      }
      if (!tab.linkedPanel) {
        return { status: "unchanged", reason: "already-unloaded" };
      }
      const blocker = getUnloadBlocker(tabbrowser, tab);
      if (blocker) {
        return { status: "blocked", reason: blocker };
      }
      browser = tab.linkedBrowser;
      if (this.#preparing.has(browser)) {
        return { status: "blocked", reason: "preparation-in-progress" };
      }
      const document = browser.browsingContext.currentWindowGlobal;
      const url = browser.currentURI.spec;
      preparation = {};
      this.#preparing.set(browser, preparation);

      const result = await waitForPreparation(
        tabbrowser.prepareDiscardBrowser(tab),
        signal,
        preparation
      );
      if (signal.aborted || this.#browser !== tabbrowser) {
        return { status: "closed" };
      }
      if (result !== "prepared") {
        return { status: "failed", reason: result };
      }
      if (
        this.#liveTab(tabbrowser, runtimeId) !== tab ||
        !this.#identity.readOwned(tab, persistentId) ||
        !tab.linkedPanel ||
        tab.linkedBrowser !== browser
      ) {
        return { status: "stale", reason: "tab-changed" };
      }
      if (
        preparation.navigated ||
        browser.browsingContext?.currentWindowGlobal !== document ||
        browser.currentURI?.spec !== url
      ) {
        return { status: "stale", reason: "navigated" };
      }
      const newBlocker = getUnloadBlocker(tabbrowser, tab);
      if (newBlocker || preparation.selected) {
        return { status: "blocked", reason: newBlocker ?? "selected" };
      }
      if (!tabbrowser.discardBrowser(tab, false)) {
        return { status: "refused", reason: "native-discard-refused" };
      }
      return tab.isConnected && !tab.closing && !tab.linkedPanel
        ? { status: "unloaded" }
        : { status: "failed", reason: "discard-unconfirmed" };
    } catch {
      return { status: "failed", reason: "native-unload-error" };
    } finally {
      if (preparation) {
        this.#onChange?.();
        if (preparation.pending) {
          const browserRef = new WeakRef(browser);
          const preparing = this.#preparing;
          void preparation.pending.then(() => {
            const target = browserRef.deref();
            if (target) {
              preparing.delete(target);
            }
          });
        } else {
          this.#preparing.delete(browser);
        }
      }
    }
  }

  #run(action) {
    if (!this.#browser) {
      return { status: "unavailable" };
    }
    try {
      return action(this.#browser);
    } catch {
      console.error("Zoar native tab operation failed");
      return { status: "failed" };
    } finally {
      this.#onChange?.();
    }
  }

  openTab(url) {
    return this.#run(browser => {
      const uri = parseOpenURI(url);
      if (!uri) {
        return { status: "invalid-url" };
      }
      // addWebTab supplies the native null triggering principal.
      const tab = browser.addWebTab(uri.spec);
      if (!tab?.isConnected || tab.closing || !browser.openTabs.includes(tab)) {
        return { status: "not-applied" };
      }
      const tabId = this.#idFor(tab);
      this.#tabs.set(tabId, tab);
      return { status: "applied", tabId };
    });
  }

  selectTab(id, { liveOnly = false } = {}) {
    return this.#run(browser => {
      const tab = this.#liveTab(browser, id);
      if (
        !tab ||
        (liveOnly && (!tab.linkedPanel || tab.hasAttribute("pending") || tab.hidden))
      ) {
        return { status: "invalid-target" };
      }
      browser.selectedTab = tab;
      return {
        status: browser.selectedTab === tab ? "applied" : "not-applied",
      };
    });
  }

  setPinned(id, pinned) {
    return this.#run(browser => {
      const tab = this.#liveTab(browser, id);
      if (!tab) {
        return { status: "invalid-target" };
      }
      if (tab.pinned === pinned) {
        return { status: "unchanged" };
      }
      if (pinned) {
        browser.pinTab(tab);
      } else {
        browser.unpinTab(tab);
      }
      return { status: tab.pinned === pinned ? "applied" : "not-applied" };
    });
  }

  closeTab(id) {
    return this.#run(browser => {
      const tab = this.#liveTab(browser, id);
      if (!tab) {
        return { status: "invalid-target" };
      }
      // Firefox pumps events while waiting for beforeunload. Avoid reentering it.
      if (tab._pendingPermitUnload) {
        return { status: "not-applied" };
      }
      const window = tab.ownerDocument.defaultView;
      browser.removeTab(tab);
      return {
        status:
          tab.closing || !tab.isConnected || window.closed
            ? "applied"
            : "not-applied",
      };
    });
  }

  dispose() {
    if (!this.#browser) {
      return;
    }
    for (const type of TAB_EVENTS) {
      this.#browser.tabContainer.removeEventListener(type, this);
    }
    const window = this.#browser.tabContainer.ownerDocument.defaultView;
    for (const type of WINDOW_EVENTS) {
      window.removeEventListener(type, this);
    }
    this.#browser.removeTabsProgressListener(this);
    this.#unsubscribeIdentity?.();
    for (const tab of this.#tabs.values()) {
      this.#identity.close(tab);
      this.#identity.release(tab);
    }
    this.#unsubscribeIdentity = null;
    this.#identity = null;
    this.#onChange = null;
    this.#sessionListener = null;
    this.#browser = null;
    this.#tabs.clear();
  }
}
