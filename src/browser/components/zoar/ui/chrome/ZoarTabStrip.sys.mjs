/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { openZoarFocusSettings } from "moz-src:///browser/components/zoar/ZoarAboutSettings.sys.mjs";

const VERTICAL_TABS_PREF = "sidebar.verticalTabs";
const NATIVE_TAB_EVENTS = [
  "TabOpen",
  "TabClose",
  "TabHide",
  "TabShow",
  "TabGrouped",
  "TabUngrouped",
  "TabGroupCreate",
  "SplitViewCreated",
  "SplitViewRemoved",
];

export class ZoarTabStrip {
  #window;
  #commands;
  #fallback;
  #lifetime;
  #menuToggle;
  #zoarSettings;
  #downloads;
  #undo;
  #profiles;
  #menuButton;
  #showNative = false;
  #allowZeroTab = true;

  constructor(window, commands, fallback) {
    this.#window = window;
    this.#commands = commands;
    this.#fallback = fallback;
  }

  get mounted() {
    return Boolean(this.#lifetime);
  }

  mount() {
    if (this.#lifetime) {
      return;
    }
    const win = this.#window;
    const doc = win.document;
    const appMenu = win.PanelUI?.mainView;
    const newTab = appMenu?.querySelector("#appMenu-new-tab-button2");
    const downloads = appMenu?.querySelector("#appMenu-downloads-button");
    const settingsBtn = appMenu?.querySelector("#appMenu-settings-button");
    this.#menuButton = doc.getElementById("PanelUI-menu-button");
    if (
      !win.TabBarVisibility?.setZoarStripHidden ||
      !this.#menuButton ||
      !newTab ||
      !downloads ||
      !win.DownloadsPanel?.showPanel ||
      !doc.getElementById("cmd_newNavigatorTabNoEvent") ||
      !doc.getElementById("History:UndoCloseTab") ||
      !win.openTrustedLinkIn
    ) {
      throw new Error("Zoar alternate tab controls are unavailable");
    }
    this.#lifetime = new win.AbortController();
    const { signal } = this.#lifetime;
    const update = () => {
      try {
        this.refresh(this.#allowZeroTab);
      } catch (error) {
        this.#fallback(error);
      }
    };
    const label = () =>
      doc.l10n.setAttributes(
        this.#menuToggle,
        this.#showNative
          ? "zoar-enable-atlas-navigation"
          : "zoar-show-native-tabs"
      );
    const add = (id, sibling, action) => {
      const item = doc.createXULElement("toolbarbutton");
      item.id = id;
      item.className = "subviewbutton subviewbutton-iconic";
      item.addEventListener("command", action, { signal });
      sibling.before(item);
      return item;
    };
    this.#menuToggle = add("zoar-toggle-native-tabs", newTab, () => {
      this.#showNative = !this.#showNative;
      label();
      update();
    });
    label();
    if (settingsBtn && win.openTrustedLinkIn) {
      this.#zoarSettings = add("zoar-open-settings", settingsBtn, () => {
        win.PanelUI?.hide?.();
        openZoarFocusSettings(win);
      });
      doc.l10n.setAttributes(this.#zoarSettings, "zoar-open-settings");
    }
    this.#undo = add("zoar-reopen-tab", newTab, () => {
      doc.getElementById("History:UndoCloseTab").doCommand();
    });
    doc.l10n.setAttributes(this.#undo, "zoar-reopen-tab");
    this.#downloads = add("zoar-open-download-panel", downloads, () => {
      const show = () => win.DownloadsPanel.showPanel(true);
      const panel = win.PanelUI.panel;
      if (panel.state === "closed") {
        show();
      } else {
        panel.addEventListener("popuphidden", show, { once: true, signal });
        win.PanelUI.hide();
      }
    });
    this.#downloads.setAttribute("closemenu", "none");
    doc.l10n.setAttributes(this.#downloads, "zoar-open-download-panel");
    if (this.#commands) {
      this.#profiles = add("zoar-manage-profiles", newTab, () => {
        win.openTrustedLinkIn("about:profiles", "tab");
      });
      doc.l10n.setAttributes(this.#profiles, "zoar-manage-profiles");
    }

    let scheduled = false;
    const scheduleUpdate = () => {
      if (scheduled || signal.aborted) {
        return;
      }
      scheduled = true;
      // Defer by one microtask so TabRegistry reconciles tab snapshots before
      // evaluating Zero Tab eligibility (prevents transient tab-bar flashes on
      // TabOpen/TabClose).
      Promise.resolve().then(() => {
        scheduled = false;
        if (!signal.aborted) {
          update();
        }
      });
    };

    win.addEventListener("resize", update, { signal });
    for (const event of NATIVE_TAB_EVENTS) {
      // In normal windows, ZoarCommands notifies ZoarChromeController right
      // after TabRegistry reconciles TabOpen/TabClose; listening synchronously
      // here would race ahead of snapshot reconciliation and flash native tabs.
      if (this.#commands && (event === "TabOpen" || event === "TabClose")) {
        continue;
      }
      win.addEventListener(event, scheduleUpdate, { signal });
    }
    Services.prefs.addObserver(VERTICAL_TABS_PREF, update);
    signal.addEventListener(
      "abort",
      () => Services.prefs.removeObserver(VERTICAL_TABS_PREF, update),
      { once: true }
    );
    const observer = new win.ResizeObserver(update);
    observer.observe(this.#menuButton);
    const atlasButton = doc.getElementById("zoar-atlas-button");
    if (atlasButton) {
      observer.observe(atlasButton);
    }
    const browserArea = doc.getElementById("browser");
    if (browserArea) {
      observer.observe(browserArea);
    }
    signal.addEventListener("abort", () => observer.disconnect(), { once: true });
  }

  refresh(allowZeroTab = this.#allowZeroTab) {
    this.#allowZeroTab = Boolean(allowZeroTab);
    if (!this.#lifetime || this.#window.closed) {
      return;
    }
    const win = this.#window;
    const doc = win.document;
    const atlasButton = doc.getElementById("zoar-atlas-button");
    if (this.#menuToggle) {
      this.#menuToggle.hidden = !this.#allowZeroTab || !atlasButton;
    }
    if (!this.#allowZeroTab || !atlasButton) {
      win.TabBarVisibility.setZoarStripHidden(false);
      return;
    }
    const nativeTabs = win.gBrowser.openTabs;
    const browserArea = doc.getElementById("browser");
    const snapshot = this.#commands?.getSnapshot();
    const unavailableInAtlas = this.#commands
      ? !snapshot?.tabs.length ||
        snapshot.tabs.length !== nativeTabs.length ||
        snapshot.tabs.some(tab => !tab.persistentId || !tab.membership)
      : !nativeTabs.length;
    const visible = button => {
      const rect = button.getBoundingClientRect();
      return (
        button.isConnected &&
        rect.width > 0 &&
        rect.height > 0 &&
        rect.left >= -1 &&
        rect.right <= win.innerWidth + 1
      );
    };
    const navBar = doc.getElementById("nav-bar");
    const atlasAvailable =
      atlasButton.isConnected &&
      (visible(atlasButton) ||
        navBar?.matches("[data-zoar-search], [data-zoar-command]") ||
        atlasButton.getAnimations().some(
          animation => animation.transitionProperty === "max-inline-size"
        ));
    const nativeOnly =
      this.#showNative ||
      Services.prefs.getBoolPref(VERTICAL_TABS_PREF, false) ||
      !browserArea ||
      browserArea.clientHeight < 160 ||
      unavailableInAtlas ||
      nativeTabs.some(
        tab => tab.hidden || tab.group || tab.splitview || tab.userContextId
      ) ||
      !atlasAvailable ||
      !visible(this.#menuButton);
    win.TabBarVisibility.setZoarStripHidden(!nativeOnly);
  }

  unmount() {
    if (!this.#lifetime) {
      return;
    }
    this.#lifetime.abort();
    this.#lifetime = null;
    this.#window.TabBarVisibility.setZoarStripHidden(false);
    this.#menuToggle?.remove();
    this.#zoarSettings?.remove();
    this.#downloads?.remove();
    this.#undo?.remove();
    this.#profiles?.remove();
    this.#menuToggle = null;
    this.#zoarSettings = null;
    this.#downloads = null;
    this.#undo = null;
    this.#profiles = null;
    this.#menuButton = null;
  }
}
