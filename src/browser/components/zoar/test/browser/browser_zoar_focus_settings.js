/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

const { ZoarWindow } = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/ZoarWindow.sys.mjs"
);
const {
  ZOAR_SETTINGS_URL,
  openZoarFocusSettings,
} = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/ZoarAboutSettings.sys.mjs"
);
const {
  NATIVE_SESSION_PREFS,
  ZOAR_PREFS,
  enableZoarNavigationDefaults,
  resetShortcutDefaults,
} = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/ZoarPreferences.sys.mjs"
);
const { ZOAR_THEME_IDS, applyThemeMode } = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/ZoarTheme.sys.mjs"
);
const { HttpServer } = ChromeUtils.importESModule(
  "resource://testing-common/httpd.sys.mjs"
);

let baseUrl;
let docRequests = 0;

add_setup(function () {
  const server = new HttpServer();
  server.registerPrefixHandler("/r1/", (request, response) => {
    docRequests++;
    const slug = request.path.slice("/r1/".length) || "page";
    response.setHeader("Content-Type", "text/html; charset=utf-8");
    response.write(
      `<!doctype html><meta charset="utf-8"><title>${slug}</title>` +
        `<iframe id="probe" src="about:zoar-settings"></iframe>`
    );
  });
  server.start(-1);
  // eslint-disable-next-line sdl/no-insecure-url
  baseUrl = `http://localhost:${server.identity.primaryPort}/r1/`;

  const savedSessionPrefs = new Map();
  for (const pref of [
    NATIVE_SESSION_PREFS.STARTUP_PAGE,
    NATIVE_SESSION_PREFS.RESTORE_ON_DEMAND,
    NATIVE_SESSION_PREFS.RESTORE_PINNED_ON_DEMAND,
  ]) {
    if (Services.prefs.prefHasUserValue(pref)) {
      savedSessionPrefs.set(
        pref,
        pref === NATIVE_SESSION_PREFS.STARTUP_PAGE
          ? Services.prefs.getIntPref(pref)
          : Services.prefs.getBoolPref(pref)
      );
    }
  }

  registerCleanupFunction(async () => {
    enableZoarNavigationDefaults();
    resetShortcutDefaults();
    await applyThemeMode("system");
    for (const pref of [
      NATIVE_SESSION_PREFS.STARTUP_PAGE,
      NATIVE_SESSION_PREFS.RESTORE_ON_DEMAND,
      NATIVE_SESSION_PREFS.RESTORE_PINNED_ON_DEMAND,
    ]) {
      if (savedSessionPrefs.has(pref)) {
        const val = savedSessionPrefs.get(pref);
        if (pref === NATIVE_SESSION_PREFS.STARTUP_PAGE) {
          Services.prefs.setIntPref(pref, val);
        } else {
          Services.prefs.setBoolPref(pref, val);
        }
      } else if (Services.prefs.prefHasUserValue(pref)) {
        Services.prefs.clearUserPref(pref);
      }
    }
    await new Promise(resolve => server.stop(resolve));
  });
});

async function openZoarWindow() {
  const win = await BrowserTestUtils.openNewBrowserWindow();
  registerCleanupFunction(async () => {
    if (!win.closed) {
      await BrowserTestUtils.closeWindow(win);
    }
  });
  win.resizeTo(1180, 760);
  await TestUtils.waitForCondition(
    () =>
      win.gNavToolbox.hasAttribute("data-zoar-tab-strip-hidden") &&
      win.document.getElementById("zoar-atlas-button") &&
      win.document.getElementById("zoar-keyset"),
    "Zoar chrome mounted"
  );
  await SimpleTest.promiseFocus(win);
  return { win, commands: ZoarWindow.getCommands(win) };
}

async function openFocusSettings(win, hash = "") {
  openZoarFocusSettings(win, hash);
  const browser = await TestUtils.waitForCondition(() => {
    const b = win.gBrowser.selectedBrowser;
    return b?.currentURI?.spec?.startsWith(ZOAR_SETTINGS_URL) ? b : null;
  }, "about:zoar-settings opened");
  await TestUtils.waitForCondition(() => {
    const doc = browser.contentDocument;
    return (
      doc?.readyState === "complete" &&
      doc.getElementById("zoar-focus-settings-root")?.firstElementChild
    );
  }, "Focus Settings rendered");
  return browser;
}

add_task(async function test_security_boundary_untrusted_web_cannot_load_about_zoar_settings() {
  // 1. Verify nsIAboutModule security flags omit URI_SAFE_FOR_UNTRUSTED_CONTENT
  const mod = Cc["@mozilla.org/network/protocol/about;1?what=zoar-settings"].getService(
    Ci.nsIAboutModule
  );
  const uri = Services.io.newURI(ZOAR_SETTINGS_URL);
  const flags = mod.getURIFlags(uri);
  Assert.ok(
    Boolean(flags & Ci.nsIAboutModule.IS_SECURE_CHROME_UI),
    "IS_SECURE_CHROME_UI flag set"
  );
  Assert.ok(
    !(flags & Ci.nsIAboutModule.URI_SAFE_FOR_UNTRUSTED_CONTENT),
    "URI_SAFE_FOR_UNTRUSTED_CONTENT is NOT set — untrusted websites blocked"
  );

  // 2. Verify an untrusted HTTP page iframe cannot load about:zoar-settings
  const { win } = await openZoarWindow();
  const webTab = await BrowserTestUtils.openNewForegroundTab(
    win.gBrowser,
    baseUrl + "untrusted"
  );
  const iframeSpec = await SpecialPowers.spawn(
    webTab.linkedBrowser,
    [],
    async () => {
      const frame = content.document.getElementById("probe");
      return frame.contentWindow?.location?.href ?? "blocked";
    }
  );
  Assert.notEqual(
    iframeSpec,
    ZOAR_SETTINGS_URL,
    "Untrusted web content cannot load about:zoar-settings in an iframe"
  );
  await BrowserTestUtils.closeWindow(win);
});

add_task(async function test_focus_settings_overview_search_routing_and_switcher() {
  const { win } = await openZoarWindow();

  const browser = await openFocusSettings(win);
  const doc = browser.contentDocument;

  // 1. Pure Focus Overview: centered, zero sidebar, 7 implemented categories, Advanced Firefox link
  Assert.ok(doc.getElementById("zoar-focus-overview"), "Overview rendered");
  Assert.equal(
    doc.querySelectorAll("#zoar-focus-category-grid [data-focus-category]").length,
    7,
    "Exactly 7 implemented categories on overview (including AI & Agents)"
  );
  Assert.ok(
    !doc.querySelector("#categories"),
    "Zero permanent Firefox Settings sidebar"
  );
  Assert.ok(
    doc.getElementById("zoar-focus-advanced-firefox"),
    "Subtle Advanced Firefox settings link present"
  );

  // 2. Local search "pinned" -> Tabs & Session -> Restore pinned tabs on demand
  const search = doc.getElementById("zoar-focus-search");
  search.value = "pinned";
  search.dispatchEvent(new doc.defaultView.InputEvent("input", { bubbles: true }));
  await TestUtils.waitForCondition(
    () =>
      doc.querySelector(
        '#zoar-focus-search-results [data-search-result-id="session-pinned-on-demand"]'
      ),
    "Local search for 'pinned' returns Restore pinned tabs on demand"
  );
  EventUtils.synthesizeMouseAtCenter(
    doc.querySelector(
      '#zoar-focus-search-results [data-search-result-id="session-pinned-on-demand"]'
    ),
    {},
    doc.defaultView
  );
  await TestUtils.waitForCondition(
    () => doc.getElementById("zoar-focus-detail-tabs-session"),
    "Clicking search result navigates to Tabs & Session detail"
  );
  Assert.equal(
    doc.activeElement?.id,
    "zoar-focus-pref-restore-pinned-on-demand",
    "Target control focused directly from search result"
  );

  // 3. Category Switcher dropdown -> direct switch to Appearance without returning to overview
  const switcher = doc.getElementById("zoar-focus-category-switcher");
  EventUtils.synthesizeMouseAtCenter(switcher, {}, doc.defaultView);
  const menu = doc.getElementById("zoar-focus-switcher-menu");
  Assert.ok(!menu.hidden, "Category switcher opens on demand");
  EventUtils.synthesizeMouseAtCenter(
    menu.querySelector('[data-switcher-target="appearance"]'),
    {},
    doc.defaultView
  );
  await TestUtils.waitForCondition(
    () => doc.getElementById("zoar-focus-detail-appearance"),
    "Direct switch to Appearance detail works"
  );

  // 4. Browser Back / Forward navigation works cleanly
  browser.goBack();
  await TestUtils.waitForCondition(
    () => doc.getElementById("zoar-focus-detail-tabs-session"),
    "Browser Back returns to previous category detail"
  );
  browser.goForward();
  await TestUtils.waitForCondition(
    () => doc.getElementById("zoar-focus-detail-appearance"),
    "Browser Forward returns to Appearance detail"
  );

  // 5. Back button returns to Overview and restores focus to Appearance category button
  doc.getElementById("zoar-focus-back").click();
  await TestUtils.waitForCondition(
    () => doc.getElementById("zoar-focus-overview"),
    "Back button returns to overview"
  );
  Assert.equal(
    doc.activeElement?.id,
    "zoar-focus-cat-appearance",
    "Focus restored to last opened category item"
  );

  // 6. Deep link + Reload preservation + Safe invalid-route fallback
  browser.contentWindow.location.hash = "#shortcuts";
  await TestUtils.waitForCondition(
    () => doc.getElementById("zoar-focus-detail-shortcuts"),
    "Deep link #shortcuts opens Shortcuts detail"
  );
  browser.reload();
  await TestUtils.waitForCondition(() => {
    const d = browser.contentDocument;
    return (
      d?.readyState === "complete" &&
      d.getElementById("zoar-focus-detail-shortcuts")
    );
  }, "Reload preserves #shortcuts route");
  browser.contentWindow.location.hash = "#unknown-invalid-route";
  await TestUtils.waitForCondition(
    () => browser.contentDocument.getElementById("zoar-focus-overview"),
    "Invalid route safely falls back to Overview"
  );

  // 7. Advanced Firefox settings opens native about:preferences
  browser.contentDocument.getElementById("zoar-focus-advanced-firefox").click();
  await TestUtils.waitForCondition(
    () => win.gBrowser.selectedBrowser?.currentURI?.spec?.startsWith("about:preferences"),
    "Advanced Firefox settings opens native about:preferences"
  );

  // 8. Trusted AppMenu entry opens/focuses about:zoar-settings
  const appMenuBtn = win.PanelUI.mainView.querySelector("#zoar-open-settings");
  Assert.ok(appMenuBtn, "Trusted AppMenu has Zoar Settings entry");
  appMenuBtn.dispatchEvent(new win.Event("command", { bubbles: true }));
  await TestUtils.waitForCondition(
    () => win.gBrowser.selectedBrowser?.currentURI?.spec?.startsWith(ZOAR_SETTINGS_URL),
    "Trusted AppMenu entry opens/reuses about:zoar-settings"
  );

  await BrowserTestUtils.closeWindow(win);
});

add_task(async function test_focus_settings_functional_controls_and_zero_passive_loads() {
  const { win, commands } = await openZoarWindow();

  // Seed a pending tab + workspace + folder + pinned tab to verify non-destructive recovery & 0 passive loads
  const lazyUrl = baseUrl + "pending-focus-settings";
  const lazyTab = win.gBrowser.addWebTab(lazyUrl, {
    createLazyBrowser: true,
    lazyTabTitle: "Pending Focus Settings Tab",
  });
  const lazyId = await TestUtils.waitForCondition(
    () =>
      commands
        .getSnapshot()
        .tabs.find(t => t.url === lazyUrl && t.membership)?.persistentId
  );
  await commands.execute({
    type: "tab.pin",
    tabId: lazyId,
    pinned: true,
    expectedRevision: commands.getSnapshot().graphRevision,
  });
  const requestsBefore = docRequests;

  const browser = await openFocusSettings(win, "#appearance");
  const doc = browser.contentDocument;

  // 1. Appearance: Dark -> Light -> System without forcing website color scheme
  const overrideBefore = Services.prefs.prefHasUserValue(
    "layout.css.prefers-color-scheme.content-override"
  );
  doc.getElementById("zoar-focus-theme-dark").click();
  await TestUtils.waitForCondition(
    () =>
      Services.prefs.getStringPref("extensions.activeThemeID") ===
      ZOAR_THEME_IDS.dark,
    "Dark theme applied via Focus Settings preview"
  );
  doc.getElementById("zoar-focus-theme-system").click();
  await TestUtils.waitForCondition(
    () =>
      Services.prefs.getStringPref("extensions.activeThemeID") ===
      ZOAR_THEME_IDS.system,
    "System theme restored"
  );
  Assert.equal(
    Services.prefs.prefHasUserValue(
      "layout.css.prefers-color-scheme.content-override"
    ),
    overrideBefore,
    "Website color scheme not forced"
  );

  // 2. Navigation: Disable Zero Tab live -> native tab strip appears -> re-enable
  browser.contentWindow.location.hash = "#navigation";
  await TestUtils.waitForCondition(() =>
    doc.getElementById("zoar-focus-pref-nav-zeroTab")
  );
  doc.getElementById("zoar-focus-pref-nav-zeroTab").click();
  await TestUtils.waitForCondition(
    () => !win.gNavToolbox.hasAttribute("data-zoar-tab-strip-hidden"),
    "Native tab strip returns live"
  );
  doc.getElementById("zoar-focus-pref-nav-zeroTab").click();
  await TestUtils.waitForCondition(
    () => win.gNavToolbox.hasAttribute("data-zoar-tab-strip-hidden"),
    "Zero Tab returns live"
  );

  // 3. Shortcuts: Tab Atlas row present + Contextual editor -> reject native Ctrl+L -> assign Alt+Shift+K -> reset
  browser.contentWindow.location.hash = "#shortcuts";
  await TestUtils.waitForCondition(() =>
    doc.getElementById("zoar-focus-shortcut-edit-atlas")
  );
  Assert.equal(
    doc.getElementById("zoar-focus-shortcut-value-atlas")?.textContent
      .replace(/\s+/g, ""),
    "Alt+Shift+A",
    "Focus Settings displays Tab Atlas default shortcut Alt+Shift+A"
  );
  // Test Alt+Shift+A toggles Tab Atlas while browsing
  const atlasBtn = win.document.getElementById("zoar-atlas-button");
  atlasBtn.focus();
  EventUtils.synthesizeKey("A", { altKey: true, shiftKey: true }, win);
  await TestUtils.waitForCondition(
    () => win.document.getElementById("zoar-tab-atlas"),
    "Alt+Shift+A opens Tab Atlas in normal browsing window"
  );
  EventUtils.synthesizeKey("A", { altKey: true, shiftKey: true }, win);
  await TestUtils.waitForCondition(
    () => !win.document.getElementById("zoar-tab-atlas"),
    "Alt+Shift+A closes Tab Atlas cleanly"
  );
  Assert.ok(
    doc.getElementById("zoar-focus-shortcut-editor-dock").hidden,
    "Shortcut editor hidden until Edit clicked"
  );
  doc.getElementById("zoar-focus-shortcut-edit-dock").click();
  const capBtn = doc.getElementById("zoar-focus-shortcut-capture-dock");
  Assert.equal(capBtn.dataset.capturing, "true");
  EventUtils.synthesizeKey("l", { accelKey: true }, doc.defaultView);
  await TestUtils.waitForCondition(
    () => doc.getElementById("zoar-focus-shortcut-status").dataset.tone === "error",
    "Native Ctrl+L rejected in Focus Settings"
  );
  EventUtils.synthesizeKey("K", { altKey: true, shiftKey: true }, doc.defaultView);
  await TestUtils.waitForCondition(
    () =>
      Services.prefs.getStringPref(ZOAR_PREFS.SHORTCUT_DOCK) === "Alt+Shift+K",
    "Custom Alt+Shift+K saved in Focus Settings"
  );
  doc.getElementById("zoar-focus-shortcuts-reset-all").click();
  await TestUtils.waitForCondition(
    () =>
      Services.prefs.getStringPref(ZOAR_PREFS.SHORTCUT_DOCK) === "Alt+Shift+D",
    "Reset all restores default Alt+Shift+D"
  );

  // 4. Recovery: Non-destructive restore native navigation preserves pinned tab & all tabs
  browser.contentWindow.location.hash = "#recovery";
  await TestUtils.waitForCondition(() =>
    doc.getElementById("zoar-focus-recovery-native-nav")
  );
  const tabCountBefore = win.gBrowser.openTabs.length;
  doc.getElementById("zoar-focus-recovery-native-nav").click();
  await TestUtils.waitForCondition(
    () => !win.gNavToolbox.hasAttribute("data-zoar-chrome"),
    "Recovery restores native Firefox chrome live"
  );
  Assert.equal(win.gBrowser.openTabs.length, tabCountBefore, "All tabs preserved");
  Assert.ok(
    commands.getSnapshot().tabs.find(t => t.persistentId === lazyId)?.pinned,
    "Pinned tab identity preserved after recovery"
  );
  doc.getElementById("zoar-focus-recovery-zoar-defaults").click();
  await TestUtils.waitForCondition(
    () => win.gNavToolbox.hasAttribute("data-zoar-chrome"),
    "Zoar navigation defaults restored cleanly"
  );

  // Zero passive pending tab wakeups!
  Assert.equal(lazyTab.linkedPanel, null, "Pending tab remained unloaded");
  Assert.equal(docRequests, requestsBefore, "Zero extra document requests");

  await BrowserTestUtils.closeWindow(win);
});
