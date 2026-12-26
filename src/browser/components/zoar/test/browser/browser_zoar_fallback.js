/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

const { sinon } = ChromeUtils.importESModule(
  "resource://testing-common/Sinon.sys.mjs"
);
const { ZoarProfile } = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/ZoarStartup.sys.mjs"
);
const { ZoarWindow } = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/ZoarWindow.sys.mjs"
);

add_task(async function test_native_window_survives_zoar_init_failure() {
  Assert.ok(Services.prefs.getBoolPref("zoar.enabled"), "Enabled at startup");
  await TestUtils.waitForCondition(() => ZoarWindow.getPhase(window) === "ready");

  const init = sinon.stub(ZoarProfile, "ensureInitialized").throws(
    new Error("Expected simulated Zoar initialization failure")
  );
  let failedWindow;
  try {
    failedWindow = await BrowserTestUtils.openNewBrowserWindow();
    Assert.ok(init.calledOnce, "The native hook attempted Zoar initialization");
    Assert.equal(ZoarWindow.getPhase(failedWindow), null);
    Assert.equal(ZoarWindow.getPhase(window), "ready", "Other window unaffected");
    await BrowserTestUtils.withNewTab(
      { gBrowser: failedWindow.gBrowser, url: "data:text/plain,Zoar%20fallback" },
      browser => {
        Assert.equal(browser.currentURI.spec, "data:text/plain,Zoar%20fallback");
        Assert.equal(failedWindow.gBrowser.selectedBrowser, browser);
        Assert.ok(!failedWindow.gURLBar.inputField.hidden);
      }
    );
  } finally {
    init.restore();
    if (failedWindow) {
      await BrowserTestUtils.closeWindow(failedWindow);
    }
  }
  Assert.equal(ZoarWindow.getPhase(failedWindow), null);
  Assert.equal(ZoarWindow.getPhase(window), "ready");
});
