/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

const { ZoarProfile } = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/ZoarStartup.sys.mjs"
);
const { ZoarWindow } = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/ZoarWindow.sys.mjs"
);
const { SessionStore } = ChromeUtils.importESModule(
  "resource:///modules/sessionstore/SessionStore.sys.mjs"
);
const { FirefoxTabAdapter } = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/adapters/firefox/FirefoxTabAdapter.sys.mjs"
);

add_task(async function test_zoar_is_inactive_on_default_startup() {
  Assert.equal(
    Services.prefs.getDefaultBranch("").getBoolPref("zoar.enabled"),
    false,
    "Firefox loaded the native default preference"
  );
  Assert.ok(!Services.prefs.prefHasUserValue("zoar.enabled"));
  Assert.equal(ZoarWindow.getPhase(window), null);
  Assert.equal(ZoarWindow.getTabRegistry(window), null);
  Assert.equal(ZoarWindow.getWorkspaceRepository(window), null);
  Assert.equal(ZoarWindow.getCommands(window), null);
  const adapter = new FirefoxTabAdapter(window.gBrowser, null);
  Assert.deepEqual(
    await adapter.unloadTab("tab-1", null, new AbortController().signal),
    { status: "closed" },
    "The native adapter also rejects unload when the feature is disabled"
  );

  const win = await BrowserTestUtils.openNewBrowserWindow();
  try {
    Assert.ok(win.gBrowserInit.delayedStartupFinished);
    const toolbox = win.document.getElementById("navigator-toolbox");
    const navBar = win.document.getElementById("nav-bar");
    Assert.ok(!toolbox.hasAttribute("data-zoar-chrome"));
    Assert.ok(!win.document.getElementById("zoar-atlas-button"));
    Assert.ok(!win.document.getElementById("zoar-tab-atlas"));
    toolbox.setAttribute("data-zoar-chrome", "");
    try {
      Assert.equal(
        win.getComputedStyle(win.gURLBar).getPropertyValue("--zoar-flex-island-stylesheet"),
        "",
        "Default-off does not load the Flex Island sheet"
      );
      Assert.equal(win.getComputedStyle(navBar).getPropertyValue("--zoar-space-unit"), "");
      Assert.equal(win.getComputedStyle(navBar).getPropertyValue("--zoar-chrome-stylesheet"), "");
    } finally {
      toolbox.removeAttribute("data-zoar-chrome");
    }
    Assert.equal(ZoarWindow.getPhase(win), null, "No active Zoar window");
    Assert.equal(ZoarWindow.getTabRegistry(win), null, "No active tab registry");
    Assert.equal(
      SessionStore.getCustomTabValue(win.gBrowser.selectedTab, "zoar.tab.v1"),
      "",
      "Default-off does not write a tab identity"
    );
    Assert.ok(!ZoarProfile.initialized, "No active Zoar profile observer");
    Assert.equal(ZoarProfile.signal, null, "No Zoar profile lifetime was created");
    await BrowserTestUtils.withNewTab(
      { gBrowser: win.gBrowser, url: "data:text/plain,Native%20Firefox" },
      browser => {
        Assert.equal(
          SessionStore.getCustomTabValue(
            win.gBrowser.getTabForBrowser(browser),
            "zoar.tab.v1"
          ),
          "",
          "New tabs also have no Zoar metadata"
        );
        Assert.equal(browser.currentURI.spec, "data:text/plain,Native%20Firefox");
        Assert.ok(!win.gURLBar.inputField.hidden, "The native address bar is present");
      }
    );
  } finally {
    await BrowserTestUtils.closeWindow(win);
  }
  Assert.equal(ZoarWindow.getPhase(win), null);
  Assert.equal(ZoarWindow.getTabRegistry(win), null);
  Assert.ok(
    !(await IOUtils.exists(PathUtils.join(PathUtils.profileDir, "zoar-workspaces.json"))),
    "Disabled Zoar never creates a workspace file"
  );
  Assert.ok(!ZoarProfile.initialized);
  Assert.equal(SessionStore.getCustomWindowValue(window, "zoar.window.v1"), "");
});

add_task(async function test_native_custom_values_adopt_when_zoar_is_disabled() {
  const source = await BrowserTestUtils.openNewBrowserWindow();
  const target = await BrowserTestUtils.openNewBrowserWindow();
  const key = "test.native-custom-value";
  try {
    const tab = await BrowserTestUtils.openNewForegroundTab(
      source.gBrowser,
      "data:text/plain,Native%20adoption"
    );
    SessionStore.setCustomTabValue(tab, key, "native value");

    const nativeSwap = target.gBrowser.swapBrowsersAndCloseOther;
    target.gBrowser.swapBrowsersAndCloseOther = () => false;
    try {
      Assert.equal(target.gBrowser.adoptTab(tab, { tabIndex: 1 }), null);
    } finally {
      target.gBrowser.swapBrowsersAndCloseOther = nativeSwap;
    }
    Assert.equal(SessionStore.getCustomTabValue(tab, key), "native value");

    const adopted = target.gBrowser.adoptTab(tab, { tabIndex: 1 });
    Assert.ok(adopted, "Native adoption succeeded with Zoar disabled");
    Assert.equal(SessionStore.getCustomTabValue(adopted, key), "native value");
    Assert.equal(SessionStore.getCustomTabValue(adopted, "zoar.tab.v1"), "");
    Assert.equal(ZoarWindow.getWorkspaceRepository(target), null);
  } finally {
    await BrowserTestUtils.closeWindow(source);
    await BrowserTestUtils.closeWindow(target);
  }
});

add_task(async function test_pending_native_copy_adopted_with_zoar_disabled() {
  const first = await BrowserTestUtils.openNewBrowserWindow();
  const second = await BrowserTestUtils.openNewBrowserWindow();
  try {
    const tab = await BrowserTestUtils.openNewForegroundTab(
      first.gBrowser,
      "data:text/plain,Native%20copy"
    );
    const key = "test.native-copy";
    SessionStore.setCustomTabValue(tab, key, "native copy data");
    const anchor = second.gBrowser.selectedTab;
    const copy = SessionStore.duplicateTab(first, tab, 0, false, true);
    const adopted = second.gBrowser.adoptTab(copy, { tabIndex: 1 });
    Assert.ok(adopted);
    await TestUtils.waitForCondition(
      () => SessionStore.getCustomTabValue(adopted, key) === "native copy data"
    );
    Assert.equal(second.gBrowser.selectedTab, anchor);
    Assert.equal(SessionStore.getCustomTabValue(adopted, "zoar.tab.v1"), "");
    Assert.equal(SessionStore.getCustomTabValue(tab, key), "native copy data");
  } finally {
    await BrowserTestUtils.closeWindow(first);
    await BrowserTestUtils.closeWindow(second);
  }
});
