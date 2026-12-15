/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

add_task(async function test_zoar_settings_accessible_when_zoar_disabled() {
  Assert.equal(
    Services.prefs.getBoolPref("zoar.enabled", false),
    false,
    "zoar.enabled is false in disabled suite"
  );

  const win = await BrowserTestUtils.openNewBrowserWindow();
  registerCleanupFunction(async () => {
    if (Services.prefs.prefHasUserValue("zoar.enabled")) {
      Services.prefs.clearUserPref("zoar.enabled");
    }
    if (!win.closed) {
      await BrowserTestUtils.closeWindow(win);
    }
  });

  // Zoar Settings MUST remain accessible via native about:preferences#zoar even when disabled!
  win.openPreferences("paneZoar");
  const browser = await TestUtils.waitForCondition(() => {
    const b = win.gBrowser.selectedBrowser;
    return b?.currentURI?.spec?.startsWith("about:preferences") ? b : null;
  });
  await TestUtils.waitForCondition(() => {
    const doc = browser.contentDocument;
    return (
      doc?.readyState === "complete" &&
      doc.getElementById("zoarCategory") &&
      !doc.getElementById("zoarCategory").hidden &&
      doc.getElementById("zoar-pref-enabled")
    );
  }, "paneZoar accessible while zoar.enabled=false");

  const doc = browser.contentDocument;
  Assert.equal(doc.getElementById("zoar-pref-enabled").checked, false);
  Assert.ok(
    doc.getElementById("zoar-settings-restart-notice").hidden,
    "No restart notice before toggle"
  );

  // Enabling zoar.enabled accurately tells user restart is required
  doc.getElementById("zoar-pref-enabled").click();
  await TestUtils.waitForCondition(
    () => !doc.getElementById("zoar-settings-restart-notice").hidden,
    "Restart notice shown when enabling process-latched zoar.enabled"
  );
  Assert.equal(Services.prefs.getBoolPref("zoar.enabled"), true);

  // Clean up
  doc.getElementById("zoar-pref-enabled").click();
  Assert.equal(Services.prefs.getBoolPref("zoar.enabled"), false);

  // Dedicated about:zoar-settings MUST also be accessible when zoar.enabled=false!
  win.openTrustedLinkIn("about:zoar-settings#general", "tab");
  const focusBrowser = await TestUtils.waitForCondition(() => {
    const b = win.gBrowser.selectedBrowser;
    return b?.currentURI?.spec?.startsWith("about:zoar-settings") ? b : null;
  }, "about:zoar-settings opened while zoar.enabled=false");
  await TestUtils.waitForCondition(
    () => focusBrowser.contentDocument?.getElementById("zoar-focus-pref-enabled"),
    "General detail rendered in about:zoar-settings while disabled"
  );
  Assert.equal(
    focusBrowser.contentDocument.getElementById("zoar-focus-pref-enabled").checked,
    false
  );

  await BrowserTestUtils.closeWindow(win);
});
