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

add_task(async function test_zoar_is_inactive_on_default_startup() {
  Assert.equal(
    Services.prefs.getDefaultBranch("").getBoolPref("zoar.enabled"),
    false,
    "Firefox loaded the native default preference"
  );
  Assert.ok(!Services.prefs.prefHasUserValue("zoar.enabled"));
  Assert.equal(ZoarWindow.getPhase(window), null);
  Assert.equal(ZoarWindow.getTabRegistry(window), null);

  const win = await BrowserTestUtils.openNewBrowserWindow();
  try {
    Assert.ok(win.gBrowserInit.delayedStartupFinished);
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
  Assert.ok(!ZoarProfile.initialized);
});
