/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

const { AppUiTestDelegate } = ChromeUtils.importESModule(
  "resource://testing-common/AppUiTestDelegate.sys.mjs"
);
const { ZoarWindow } = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/ZoarWindow.sys.mjs"
);
const { TabStateFlusher } = ChromeUtils.importESModule(
  "resource:///modules/sessionstore/TabStateFlusher.sys.mjs"
);

const HIDDEN = "data-zoar-tab-strip-hidden";
const fixture =
  "data:text/html,<!doctype html><title>Zoar native zero tabs</title><p>Isolated fixture</p>";

function isHidden(win) {
  return win.gNavToolbox.hasAttribute(HIDDEN);
}

async function waitForStrip(win, hidden) {
  await TestUtils.waitForCondition(
    () => isHidden(win) === hidden,
    `The Zoar strip policy becomes ${hidden ? "hidden" : "native"}`
  );
  Assert.equal(win.document.getElementById("TabsToolbar").collapsed, hidden);
}

async function openWindow(options) {
  const win = await BrowserTestUtils.openNewBrowserWindow(options);
  registerCleanupFunction(async () => {
    if (!win.closed) {
      await BrowserTestUtils.closeWindow(win);
    }
  });
  return win;
}

async function openAtlas(win) {
  await SimpleTest.promiseFocus(win);
  EventUtils.synthesizeMouseAtCenter(
    win.document.getElementById("zoar-atlas-button"),
    {},
    win
  );
  return TestUtils.waitForCondition(() =>
    win.document.getElementById("zoar-tab-atlas")
  );
}

async function openControls(win) {
  await SimpleTest.promiseFocus(win);
  const shown = BrowserTestUtils.waitForEvent(win.PanelUI.panel, "popupshown");
  EventUtils.synthesizeMouseAtCenter(win.PanelUI.menuButton, {}, win);
  await shown;
}

async function closeControls(win) {
  if (win.PanelUI.panel.state !== "closed") {
    const hidden = BrowserTestUtils.waitForEvent(win.PanelUI.panel, "popuphidden");
    win.PanelUI.hide();
    await hidden;
  }
}

function ownedTab(win, title) {
  return ZoarWindow.getCommands(win)
    .getSnapshot()
    .tabs.find(row => row.title === title);
}

add_task(async function test_alternate_navigation_uses_native_tabs() {
  const win = await openWindow();
  await waitForStrip(win, true);
  const gb = win.gBrowser;
  const initialTab = gb.selectedTab;
  const initialContainer = gb.tabContainer;
  const doc = win.document;
  const close = doc.getElementById("menu_close");
  Assert.ok(!doc.getElementById("menu_closeWindow").hidden, "Close Window remains");
  Assert.equal(doc.l10n.getAttributes(close).id, "tabbrowser-menuitem-close-tab");
  Assert.equal(
    doc.getElementById("nav-bar").classList.contains("browser-titlebar"),
    win.CustomTitlebar.enabled,
    "Firefox moves its platform titlebar to the visible row when applicable"
  );

  let atlas = await openAtlas(win);
  const opened = BrowserTestUtils.waitForEvent(gb.tabContainer, "TabOpen");
  atlas.querySelector(".zoar-atlas-new-tab").click();
  const tab = (await opened).target;
  await TestUtils.waitForCondition(() => gb.selectedTab === tab);
  Assert.equal(gb.tabContainer, initialContainer, "Native tab DOM is retained");
  Assert.ok(initialTab.isConnected && tab.isConnected, "Both native tabs exist");
  const loaded = BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, fixture);
  BrowserTestUtils.startLoadingURIString(tab.linkedBrowser, fixture);
  await loaded;
  const title = "Zoar native zero tabs";
  const identity = await TestUtils.waitForCondition(() => ownedTab(win, title));
  Assert.ok(identity.persistentId, "The live native tab owns its stable UUID");
  Assert.ok(identity.membership, "The native tab has a workspace membership");

  gb.selectedTab = initialTab;
  const cardSelector = `[data-atlas-tab="${identity.persistentId}"]`;
  atlas = await openAtlas(win);
  const card = await TestUtils.waitForCondition(() =>
    atlas.querySelector(cardSelector)
  );
  card.nextElementSibling.focus();
  card.nextElementSibling.click();
  atlas.querySelector('[data-atlas-operation="tab.pin"]').click();
  await TestUtils.waitForCondition(() => tab.pinned);
  const pinnedCard = await TestUtils.waitForCondition(() =>
    atlas.querySelector(`[data-atlas-group=zoar-atlas-pinned] ${cardSelector}`)
  );
  Assert.equal(atlas.querySelectorAll(cardSelector).length, 1, "Pinned card is unique");
  Assert.equal(gb.selectedTab, initialTab, "Pin does not activate a background tab");
  Assert.deepEqual(ownedTab(win, title).membership, identity.membership);
  Assert.equal(
    doc.activeElement,
    pinnedCard.nextElementSibling,
    "Keyboard focus follows the card's actions into Pinned"
  );
  pinnedCard.click();
  await TestUtils.waitForCondition(() => gb.selectedTab === tab);
  await TestUtils.waitForCondition(() => !atlas.isConnected);

  atlas = await openAtlas(win);
  atlas.querySelector(cardSelector).nextElementSibling.click();
  atlas.querySelector('[data-atlas-operation="tab.unpin"]').click();
  await TestUtils.waitForCondition(() => !tab.pinned);
  await TestUtils.waitForCondition(
    () => !atlas.querySelector(`[data-atlas-group=zoar-atlas-pinned] ${cardSelector}`)
  );
  atlas.querySelector(cardSelector).nextElementSibling.click();
  const originalURL = tab.linkedBrowser.currentURI.spec;
  const closed = BrowserTestUtils.waitForEvent(tab, "TabClose");
  await TabStateFlusher.flush(tab.linkedBrowser);
  atlas.querySelector('[data-atlas-operation="tab.close"]').click();
  await closed;
  await TestUtils.waitForCondition(() => !tab.isConnected);
  Assert.equal(gb.selectedTab, initialTab, "Close leaves the other tab available");

  await openControls(win);
  for (const id of [
    "appMenu-settings-button", "appMenu-fxa-label2", "appMenu-extensions-themes-button",
    "appMenu-history-button", "appMenu-bookmarks-button", "appMenu-new-private-window-button2",
    "appMenu-more-button2",
  ]) {
    const control = win.PanelUI.mainView.querySelector(`#${id}`);
    Assert.ok(control, `Native application command remains available: ${id}`);
  }
  const reopened = BrowserTestUtils.waitForEvent(gb.tabContainer, "TabOpen");
  EventUtils.synthesizeMouseAtCenter(doc.getElementById("zoar-reopen-tab"), {}, win);
  const restored = (await reopened).target;
  await TestUtils.waitForCondition(
    () => ownedTab(win, title)?.persistentId === identity.persistentId
  );
  Assert.equal(
    restored.linkedBrowser.currentURI.spec,
    originalURL,
    "Native Undo Close restores the URL"
  );
  await closeControls(win);

  await openControls(win);
  EventUtils.synthesizeMouseAtCenter(doc.getElementById("zoar-toggle-native-tabs"), {}, win);
  await waitForStrip(win, false);
  await closeControls(win);
  await openControls(win);
  EventUtils.synthesizeMouseAtCenter(doc.getElementById("zoar-toggle-native-tabs"), {}, win);
  await waitForStrip(win, true);
  await closeControls(win);
  await BrowserTestUtils.closeWindow(win);
});

add_task(async function test_native_modes_are_scoped_to_the_affected_window() {
  await SpecialPowers.pushPrefEnv({
    set: [
      ["browser.tabs.splitview.hasUsed", true],
      ["browser.toolbarbuttons.introduced.sidebar-button", true],
      ["sidebar.revamp", true],
      ["sidebar.verticalTabs.dragToPinPromo.dismissed", true],
    ],
  });
  const win = await openWindow();
  const other = await openWindow();
  const privateWin = await openWindow({ private: true });
  await waitForStrip(win, true);
  await waitForStrip(other, true);
  await waitForStrip(privateWin, false);
  Assert.ok(!privateWin.document.getElementById("zoar-atlas-button"));
  const gb = win.gBrowser;
  const first = gb.selectedTab;
  const second = BrowserTestUtils.addTab(gb, "about:blank");
  await waitForStrip(win, true);

  const group = gb.addTabGroup([first, second]);
  await waitForStrip(win, false);
  Assert.equal(first.group, group, "Native grouping remains functional");
  Assert.ok(isHidden(other), "Other window keeps its Atlas presentation");
  group.ungroupTabs();
  await waitForStrip(win, true);

  const split = gb.addTabSplitView([first, second]);
  await waitForStrip(win, false);
  Assert.equal(first.splitview, split, "Native split view remains functional");
  split.unsplitTabs();
  await waitForStrip(win, true);

  await SpecialPowers.pushPrefEnv({ set: [["privacy.userContext.enabled", true]] });
  const container = gb.addWebTab("about:blank", { userContextId: 1 });
  await waitForStrip(win, false);
  Assert.equal(container.userContextId, 1, "Native container identity is unchanged");
  BrowserTestUtils.removeTab(container);
  await waitForStrip(win, true);
  await SpecialPowers.popPrefEnv();

  const lockTab = await BrowserTestUtils.openNewForegroundTab(
    gb,
    "data:text/html,<body onpointerdown='this.requestPointerLock()'>Pointer lock"
  );
  await SimpleTest.promiseFocus(win);
  await waitForStrip(win, true);
  await BrowserTestUtils.synthesizeMouse("body", 4, 4, {}, lockTab.linkedBrowser);
  await TestUtils.waitForCondition(() => win.PointerLock.isActive);
  await waitForStrip(win, false);
  Assert.ok(isHidden(other), "Pointer lock only affects the owning window");
  EventUtils.synthesizeKey("KEY_Escape", {}, win);
  await TestUtils.waitForCondition(() => !win.PointerLock.isActive);
  await waitForStrip(win, true);
  BrowserTestUtils.removeTab(lockTab);

  // Exercise the native taskbar-tab window marker on this Linux test host.
  const root = win.document.documentElement;
  root.setAttribute("taskbartab", "");
  await waitForStrip(win, false);
  Assert.ok(isHidden(other), "A taskbar tab does not change another window");
  root.removeAttribute("taskbartab");
  await waitForStrip(win, true);

  await SpecialPowers.pushPrefEnv({ set: [["sidebar.verticalTabs", true]] });
  await TestUtils.waitForCondition(() =>
    !isHidden(win) && win.document.getElementById("TabsToolbar").collapsed
  );
  Assert.ok(gb.tabContainer.verticalMode, "Firefox controls native vertical tabs");
  await SpecialPowers.popPrefEnv();
  await waitForStrip(win, true);
  await BrowserTestUtils.closeWindow(privateWin);
  await BrowserTestUtils.closeWindow(other);
  await BrowserTestUtils.closeWindow(win);
  await SpecialPowers.popPrefEnv();
});

add_task(async function test_native_extensions_and_download_panels() {
  const win = await openWindow();
  await waitForStrip(win, true);
  const original = win.gBrowser.selectedBrowser;
  const extension = ExtensionTestUtils.loadExtension({
    manifest: {
      manifest_version: 3,
      name: "Zoar test utility",
      action: { default_popup: "popup.html" },
    },
    files: { "popup.html": "<!doctype html><title>Native action</title><p>Test</p>" },
  });
  await extension.startup();
  try {
    const doc = win.document;
    await SimpleTest.promiseFocus(win);
    await win.gUnifiedExtensions.togglePanel();
    const extensionsPanel = win.gUnifiedExtensions.panel;
    await TestUtils.waitForCondition(() => extensionsPanel.state === "open");
    const action = await TestUtils.waitForCondition(() =>
      extensionsPanel.querySelector(
        '#unified-extensions-area [id$="-browser-action"] .unified-extensions-item-action-button'
      )
    );
    const popup = AppUiTestDelegate.awaitExtensionPanel(win, extension.id, true);
    EventUtils.synthesizeMouseAtCenter(action, {}, win);
    Assert.ok(await popup, "Native action popup opens from the extensions panel");
    await AppUiTestDelegate.closeBrowserAction(win, extension.id);

    await openControls(win);
    const downloads = doc.getElementById("downloadsPanel");
    const shown = BrowserTestUtils.waitForEvent(downloads, "popupshown");
    EventUtils.synthesizeMouseAtCenter(
      doc.getElementById("zoar-open-download-panel"), {}, win
    );
    await shown;
    Assert.equal(downloads.state, "open", "The actual native download panel opened");
    Assert.equal(win.PanelUI.panel.state, "closed");
    Assert.equal(win.gBrowser.selectedBrowser, original, "Download panel preserves the page");
    win.DownloadsPanel.hidePanel();
  } finally {
    await extension.unload();
    await BrowserTestUtils.closeWindow(win);
  }
});
