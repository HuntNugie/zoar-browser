/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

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
  #downloads;
  #undo;
  #profiles;
  #atlasButton;
  #menuButton;
  #showNative = false;

  constructor(window, commands, fallback) {
    this.#window = window;
    this.#commands = commands;
    this.#fallback = fallback;
  }

  mount() {
    const win = this.#window;
    const doc = win.document;
    const appMenu = win.PanelUI?.mainView;
    const newTab = appMenu?.querySelector("#appMenu-new-tab-button2");
    const downloads = appMenu?.querySelector("#appMenu-downloads-button");
    this.#atlasButton = doc.getElementById("zoar-atlas-button");
    this.#menuButton = doc.getElementById("PanelUI-menu-button");
    if (
      !win.TabBarVisibility?.setZoarStripHidden ||
      !this.#atlasButton ||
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
        this.refresh();
      } catch (error) {
        this.#fallback(error);
      }
    };
    const label = () =>
      doc.l10n.setAttributes(
        this.#menuToggle,
        this.#showNative ? "zoar-enable-atlas-navigation" : "zoar-show-native-tabs"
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
    this.#profiles = add("zoar-manage-profiles", newTab, () => {
      win.openTrustedLinkIn("about:profiles", "tab");
    });
    doc.l10n.setAttributes(this.#profiles, "zoar-manage-profiles");

    win.addEventListener("resize", update, { signal });
    for (const event of NATIVE_TAB_EVENTS) {
      win.addEventListener(event, update, { signal });
    }
    Services.prefs.addObserver(VERTICAL_TABS_PREF, update);
    signal.addEventListener(
      "abort",
      () => Services.prefs.removeObserver(VERTICAL_TABS_PREF, update),
      { once: true }
    );
    const observer = new win.ResizeObserver(update);
    observer.observe(this.#atlasButton);
    observer.observe(this.#menuButton);
    const browserArea = doc.getElementById("browser");
    if (browserArea) {
      observer.observe(browserArea);
    }
    signal.addEventListener("abort", () => observer.disconnect(), { once: true });
  }

  refresh() {
    if (!this.#lifetime || this.#window.closed) {
      return;
    }
    const win = this.#window;
    const doc = win.document;
    const nativeTabs = win.gBrowser.openTabs;
    const browserArea = doc.getElementById("browser");
    const snapshot = this.#commands.getSnapshot();
    const visible = button => {
      const rect = button.getBoundingClientRect();
      return (
        button.isConnected &&
        rect.width > 0 &&
        rect.height > 0 &&
        rect.left >= 0 &&
        rect.right <= win.innerWidth
      );
    };
    const atlasAvailable =
      this.#atlasButton.isConnected &&
      (visible(this.#atlasButton) ||
        doc.getElementById("nav-bar").matches(
          "[data-zoar-search], [data-zoar-command]"
        ) ||
        this.#atlasButton.getAnimations().some(animation =>
          animation.transitionProperty === "max-inline-size"
        ));
    const nativeOnly =
      this.#showNative ||
      Services.prefs.getBoolPref(VERTICAL_TABS_PREF, false) ||
      !browserArea ||
      browserArea.clientHeight < 160 ||
      !snapshot?.tabs.length ||
      snapshot.tabs.length !== nativeTabs.length ||
      snapshot.tabs.some(tab => !tab.persistentId || !tab.membership) ||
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
    this.#downloads?.remove();
    this.#undo?.remove();
    this.#profiles?.remove();
    this.#menuToggle = null;
    this.#downloads = null;
    this.#undo = null;
    this.#profiles = null;
    this.#atlasButton = null;
    this.#menuButton = null;
  }
}
