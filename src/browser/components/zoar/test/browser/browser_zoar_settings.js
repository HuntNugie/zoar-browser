/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

const { ZoarWindow } = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/ZoarWindow.sys.mjs"
);
const {
  NATIVE_SESSION_PREFS,
  ZOAR_PREFS,
  enableZoarNavigationDefaults,
  resetShortcutDefaults,
} = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/ZoarPreferences.sys.mjs"
);
const {
  ZOAR_THEME_IDS,
  applyThemeMode,
} = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/ZoarTheme.sys.mjs"
);
const { HttpServer } = ChromeUtils.importESModule(
  "resource://testing-common/httpd.sys.mjs"
);

let baseUrl;
let docRequests = 0;

add_setup(function () {
  const server = new HttpServer();
  server.registerPrefixHandler("/m404/", (request, response) => {
    docRequests++;
    const slug = request.path.slice("/m404/".length) || "home";
    response.setHeader("Content-Type", "text/html; charset=utf-8");
    response.write(`<!doctype html><meta charset="utf-8"><title>${slug}</title>
      <main>
        <p id="text" tabindex="0">Readable page ${slug}</p>
        <input id="field" type="text" value="" />
        <textarea id="area"></textarea>
        <div id="ce" contenteditable="true">editable</div>
      </main>`);
  });
  server.start(-1);
  // eslint-disable-next-line sdl/no-insecure-url
  baseUrl = `http://localhost:${server.identity.primaryPort}/m404/`;

  registerCleanupFunction(async () => {
    enableZoarNavigationDefaults();
    resetShortcutDefaults();
    await applyThemeMode("system");
    for (const pref of [
      NATIVE_SESSION_PREFS.STARTUP_PAGE,
      NATIVE_SESSION_PREFS.RESTORE_ON_DEMAND,
      NATIVE_SESSION_PREFS.RESTORE_PINNED_ON_DEMAND,
    ]) {
      if (Services.prefs.prefHasUserValue(pref)) {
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
    "Zoar chrome and native keyset mounted"
  );
  await SimpleTest.promiseFocus(win);
  return { win, commands: ZoarWindow.getCommands(win) };
}

async function openZoarPreferencesTab(win) {
  win.openPreferences("paneZoar");
  const browser = await TestUtils.waitForCondition(() => {
    const b = win.gBrowser.selectedBrowser;
    return b?.currentURI?.spec?.startsWith("about:preferences") ? b : null;
  }, "about:preferences tab opened");
  await TestUtils.waitForCondition(() => {
    const doc = browser.contentDocument;
    return (
      doc?.readyState === "complete" &&
      doc.getElementById("zoarCategory") &&
      !doc.getElementById("zoarCategory").hidden &&
      doc.getElementById("zoar-pref-enabled")
    );
  }, "paneZoar rendered");
  return browser.contentDocument;
}

add_task(async function test_zoar_settings_pane_and_native_categories() {
  const { win } = await openZoarWindow();

  // Verify trusted chrome AppMenu entry exists and opens paneZoar
  const appMenuItem = win.PanelUI.mainView.querySelector("#zoar-open-settings");
  Assert.ok(appMenuItem, "Trusted native AppMenu has Zoar Settings entry");

  const doc = await openZoarPreferencesTab(win);

  // Verify Zoar category + all 6 implemented sections rendered cleanly
  const catBtn = doc.getElementById("category-zoar");
  Assert.ok(catBtn && !catBtn.hidden, "Zoar category visible in about:preferences");
  for (const section of [
    "general",
    "appearance",
    "navigation",
    "shortcuts",
    "session",
    "recovery",
  ]) {
    Assert.ok(
      doc.getElementById(`zoar-settings-section-${section}`),
      `Section rendered: ${section}`
    );
  }

  // Verify native Firefox Settings categories remain intact and navigable!
  for (const nativeId of ["category-home", "category-search", "category-privacy"]) {
    const btn = doc.getElementById(nativeId);
    Assert.ok(btn && !btn.hidden, `Native category preserved: ${nativeId}`);
  }
  doc.getElementById("category-privacy").buttonEl.click();
  await TestUtils.waitForCondition(
    () => doc.getElementById("zoarCategory").hidden,
    "Switching to native Privacy & Security hides Zoar pane cleanly"
  );
  catBtn.buttonEl.click();
  await TestUtils.waitForCondition(
    () => !doc.getElementById("zoarCategory").hidden,
    "Switching back to Zoar category shows Zoar pane"
  );

  // Verify runtime active indicator matches latched ZoarFeatureFlags.enabled
  Assert.equal(doc.getElementById("zoar-pref-enabled").checked, true);
  Assert.ok(doc.getElementById("zoar-settings-restart-notice").hidden);
  doc.getElementById("zoar-pref-enabled").click();
  await TestUtils.waitForCondition(
    () => !doc.getElementById("zoar-settings-restart-notice").hidden,
    "Toggling process-latched zoar.enabled displays accurate restart-required notice"
  );
  // Revert zoar.enabled back to true so subsequent tests keep clean state
  doc.getElementById("zoar-pref-enabled").click();
  await TestUtils.waitForCondition(
    () => doc.getElementById("zoar-settings-restart-notice").hidden,
    "Restart notice hides when restored to current runtime state"
  );

  await BrowserTestUtils.closeWindow(win);
});

add_task(async function test_live_feature_flags_and_native_strip_dependency() {
  const { win } = await openZoarWindow();
  const doc = await openZoarPreferencesTab(win);

  // 1. Disable Dynamic Dock live -> removes key & blocks shortcut; re-enable restores cleanly
  const dockToggle = doc.getElementById("zoar-pref-nav-dock");
  dockToggle.click();
  await TestUtils.waitForCondition(
    () => !win.document.getElementById("zoar-key-dock"),
    "Disabling Dock removes its keyset binding live"
  );
  win.document.getElementById("zoar-atlas-button").focus();
  EventUtils.synthesizeKey("D", { altKey: true, shiftKey: true }, win);
  await new Promise(r => win.setTimeout(r, 60));
  Assert.ok(!win.document.getElementById("zoar-dynamic-dock"), "Disabled Dock does not open");

  dockToggle.click();
  await TestUtils.waitForCondition(
    () => win.document.getElementById("zoar-key-dock"),
    "Re-enabling Dock restores keyset binding live"
  );

  // 2. Disable Zero Tab Interface -> native tab strip returns immediately!
  const zeroToggle = doc.getElementById("zoar-pref-nav-zeroTab");
  zeroToggle.click();
  await TestUtils.waitForCondition(
    () => !win.gNavToolbox.hasAttribute("data-zoar-tab-strip-hidden"),
    "Disabling Zero Tab immediately restores native Firefox tab strip"
  );
  zeroToggle.click();
  await TestUtils.waitForCondition(
    () => win.gNavToolbox.hasAttribute("data-zoar-tab-strip-hidden"),
    "Re-enabling Zero Tab hides tab strip again"
  );

  // 3. Dependency rule: disabling Tab Atlas MUST restore native tab strip even though zeroTab=true!
  const atlasToggle = doc.getElementById("zoar-pref-nav-atlas");
  atlasToggle.click();
  await TestUtils.waitForCondition(
    () =>
      !win.document.getElementById("zoar-atlas-button") &&
      !win.gNavToolbox.hasAttribute("data-zoar-tab-strip-hidden"),
    "Disabling Tab Atlas automatically restores native tab strip so user never loses tab navigation"
  );
  atlasToggle.click();
  await TestUtils.waitForCondition(
    () =>
      win.document.getElementById("zoar-atlas-button") &&
      win.gNavToolbox.hasAttribute("data-zoar-tab-strip-hidden"),
    "Re-enabling Tab Atlas restores Atlas button and Zero Tab"
  );

  // 4. Disabling Flex Island removes #zoar-flex-island-surface and restores native tab strip
  const islandToggle = doc.getElementById("zoar-pref-nav-flexIsland");
  islandToggle.click();
  await TestUtils.waitForCondition(
    () =>
      !win.document.getElementById("zoar-flex-island-surface") &&
      !win.gNavToolbox.hasAttribute("data-zoar-chrome") &&
      !win.gNavToolbox.hasAttribute("data-zoar-tab-strip-hidden") &&
      !win.document.getElementById("zoar-key-commandCenter"),
    "Disabling Flex Island cleanly tears down Island surface, Command Center, and restores native tab strip"
  );
  islandToggle.click();
  await TestUtils.waitForCondition(
    () =>
      win.document.getElementById("zoar-flex-island-surface") &&
      win.gNavToolbox.hasAttribute("data-zoar-chrome") &&
      win.gNavToolbox.hasAttribute("data-zoar-tab-strip-hidden"),
    "Re-enabling Flex Island restores full chrome cleanly"
  );

  await BrowserTestUtils.closeWindow(win);
});

add_task(async function test_shortcuts_capture_conflicts_and_content_focus() {
  const { win } = await openZoarWindow();

  // Add a pending background tab to verify zero passive loading during shortcut ops
  const lazyUrl = baseUrl + "lazy-pending-shortcuts";
  const lazyTab = win.gBrowser.addWebTab(lazyUrl, {
    createLazyBrowser: true,
    lazyTabTitle: "Lazy Pending Shortcuts",
  });
  const doc = await openZoarPreferencesTab(win);

  const changeDock = doc.getElementById("zoar-shortcut-change-dock");
  const status = doc.getElementById("zoar-settings-shortcut-status");
  const dockValue = doc.getElementById("zoar-shortcut-value-dock");

  // 1. Reject reserved native Ctrl+L during capture
  changeDock.click();
  Assert.equal(changeDock.dataset.capturing, "true");
  EventUtils.synthesizeKey("l", { accelKey: true }, doc.defaultView);
  await TestUtils.waitForCondition(
    () => !status.hidden && status.dataset.tone === "error",
    "Native Ctrl+L rejected with accessible error"
  );
  Assert.equal(dockValue.textContent, "Alt+Shift+D", "Binding unchanged after rejected conflict");

  // 2. Reject duplicate Zoar shortcut (Alt+Shift+R belongs to Radial)
  EventUtils.synthesizeKey("R", { altKey: true, shiftKey: true }, doc.defaultView);
  await TestUtils.waitForCondition(
    () => status.getAttribute("data-l10n-id") === "zoar-settings-shortcut-err-duplicate",
    "Duplicate Zoar shortcut rejected"
  );

  // 3. Assign valid custom shortcut Alt+Shift+K
  EventUtils.synthesizeKey("K", { altKey: true, shiftKey: true }, doc.defaultView);
  await TestUtils.waitForCondition(
    () => dockValue.textContent === "Alt+Shift+K",
    "Custom shortcut Alt+Shift+K saved"
  );
  Assert.equal(
    Services.prefs.getStringPref(ZOAR_PREFS.SHORTCUT_DOCK),
    "Alt+Shift+K"
  );

  // Verify old Alt+Shift+D no longer opens Dock, while new Alt+Shift+K DOES!
  win.document.getElementById("zoar-atlas-button").focus();
  EventUtils.synthesizeKey("D", { altKey: true, shiftKey: true }, win);
  await new Promise(r => win.setTimeout(r, 60));
  Assert.ok(!win.document.getElementById("zoar-dynamic-dock"), "Old shortcut inactive");

  EventUtils.synthesizeKey("K", { altKey: true, shiftKey: true }, win);
  await TestUtils.waitForCondition(
    () => win.document.getElementById("zoar-dynamic-dock"),
    "Custom shortcut Alt+Shift+K opens Dynamic Dock"
  );
  EventUtils.synthesizeKey("KEY_Escape", {}, win);
  await TestUtils.waitForCondition(
    () => !win.document.getElementById("zoar-dynamic-dock"),
    "Escape closes Dock"
  );

  // 4. Test website content focus (non-editable works; <input> protected!)
  const pageUrl = baseUrl + "content-focus";
  const pageTab = await BrowserTestUtils.openNewForegroundTab(
    win.gBrowser,
    pageUrl
  );
  const requestsAfterPageLoad = docRequests;

  // Focus non-editable paragraph in web page -> custom shortcut opens Dock!
  await SpecialPowers.spawn(pageTab.linkedBrowser, [], async () => {
    content.document.getElementById("text").focus();
  });
  win.gBrowser.selectedBrowser.focus();
  await TestUtils.waitForCondition(
    () => win.windowUtils.IMEStatus === Ci.nsIDOMWindowUtils.IME_STATUS_DISABLED,
    "IMEStatus is DISABLED on non-editable webpage text"
  );
  EventUtils.synthesizeKey("K", { altKey: true, shiftKey: true }, win);
  await TestUtils.waitForCondition(
    () => win.document.getElementById("zoar-dynamic-dock"),
    "Zoar shortcut works from non-editable website content"
  );
  EventUtils.synthesizeKey("KEY_Escape", {}, win);
  await TestUtils.waitForCondition(
    () => !win.document.getElementById("zoar-dynamic-dock"),
    "Dock closed after content-focus test"
  );

  // Alt+Shift+A toggles Tab Atlas directly from non-editable remote website content!
  win.gBrowser.selectedBrowser.focus();
  EventUtils.synthesizeKey("A", { altKey: true, shiftKey: true }, win);
  await TestUtils.waitForCondition(
    () => win.document.getElementById("zoar-tab-atlas"),
    "Alt+Shift+A opens Tab Atlas from non-editable remote website content"
  );
  EventUtils.synthesizeKey("A", { altKey: true, shiftKey: true }, win);
  await TestUtils.waitForCondition(
    () => !win.document.getElementById("zoar-tab-atlas"),
    "Alt+Shift+A closes Tab Atlas cleanly"
  );

  // Focus <input> in website -> Zoar shortcuts MUST NOT hijack typing!
  win.gBrowser.selectedBrowser.focus();
  await SpecialPowers.spawn(pageTab.linkedBrowser, [], async () => {
    content.document.getElementById("field").focus();
  });
  await TestUtils.waitForCondition(
    () => win.windowUtils.IMEStatus !== Ci.nsIDOMWindowUtils.IME_STATUS_DISABLED,
    "IMEStatus switches to ENABLED when remote web <input> is focused"
  );
  EventUtils.synthesizeKey("K", { altKey: true, shiftKey: true }, win);
  EventUtils.synthesizeKey("A", { altKey: true, shiftKey: true }, win);
  await new Promise(r => win.setTimeout(r, 80));
  Assert.ok(
    !win.document.getElementById("zoar-dynamic-dock") &&
      !win.document.getElementById("zoar-tab-atlas"),
    "Zoar shortcuts do NOT steal input while web <input> has focus"
  );

  // Native Ctrl+L works; idle-focused #urlbar (like startup / Ctrl+T) allows Alt+Shift+A,
  // while active URL typing yields cleanly to the native address bar!
  EventUtils.synthesizeKey("l", { accelKey: true }, win);
  await TestUtils.waitForCondition(() => win.gURLBar.focused, "Native Ctrl+L works");
  EventUtils.synthesizeKey("A", { altKey: true, shiftKey: true }, win);
  await TestUtils.waitForCondition(
    () => win.document.getElementById("zoar-tab-atlas"),
    "Alt+Shift+A opens Tab Atlas when #urlbar is idle-focused (startup / Ctrl+T)"
  );
  EventUtils.synthesizeKey("A", { altKey: true, shiftKey: true }, win);
  await TestUtils.waitForCondition(
    () => !win.document.getElementById("zoar-tab-atlas"),
    "Alt+Shift+A closes Tab Atlas after idle-urlbar open"
  );
  win.gURLBar.focus();
  win.gURLBar.setAttribute("usertyping", "true");
  EventUtils.synthesizeKey("A", { altKey: true, shiftKey: true }, win);
  await new Promise(r => win.setTimeout(r, 80));
  Assert.ok(
    !win.document.getElementById("zoar-tab-atlas"),
    "Alt+Shift+A yields when user is actively typing in #urlbar"
  );
  win.gURLBar.removeAttribute("usertyping");
  EventUtils.synthesizeKey("KEY_Escape", {}, win);

  // Reset shortcuts back to default via Zoar Settings
  resetShortcutDefaults();
  Assert.equal(
    Services.prefs.getStringPref(ZOAR_PREFS.SHORTCUT_DOCK),
    "Alt+Shift+D"
  );

  // Verify pending background tab NEVER loaded passively!
  Assert.equal(lazyTab.linkedPanel, null, "Pending tab remained unloaded");
  Assert.equal(
    docRequests,
    requestsAfterPageLoad,
    "Zero extra document requests during shortcut & content-focus tests"
  );

  await BrowserTestUtils.closeWindow(win);
});

add_task(async function test_theme_session_and_non_destructive_recovery() {
  const { win, commands } = await openZoarWindow();

  // Create a workspace, folder, pinned tab, favorite tab, and unloaded tab
  const wsResult = await commands.execute({
    type: "workspace.create",
    name: "Recovery Preservation WS",
    color: "#8ab4f8",
    order: 1,
    expectedRevision: commands.getSnapshot().graphRevision,
  });
  Assert.equal(wsResult.status, "committed");
  const wsId = wsResult.id;

  const folderResult = await commands.execute({
    type: "folder.create",
    workspaceId: wsId,
    parentId: null,
    name: "Keep Me Safe",
    position: { x: 1, y: 1 },
    order: 0,
    expectedRevision: commands.getSnapshot().graphRevision,
  });
  Assert.equal(folderResult.status, "committed");

  const lazyUrl = baseUrl + "recovery-lazy";
  const lazyTab = win.gBrowser.addWebTab(lazyUrl, {
    createLazyBrowser: true,
    lazyTabTitle: "Recovery Lazy Tab",
  });
  const lazyId = await TestUtils.waitForCondition(
    () =>
      commands
        .getSnapshot()
        .tabs.find(t => t.url === lazyUrl && t.membership)?.persistentId
  );
  await commands.execute({
    type: "tab.setFavorite",
    tabId: lazyId,
    favorite: true,
    expectedRevision: commands.getSnapshot().graphRevision,
  });
  await commands.execute({
    type: "tab.pin",
    tabId: lazyId,
    pinned: true,
    expectedRevision: commands.getSnapshot().graphRevision,
  });

  const requestsBefore = docRequests;
  const doc = await openZoarPreferencesTab(win);

  // 1. Switch themes System -> Dark -> Light -> System without forcing website color scheme
  const overrideBefore = Services.prefs.prefHasUserValue(
    "layout.css.prefers-color-scheme.content-override"
  );
  doc.getElementById("zoar-theme-dark").click();
  await TestUtils.waitForCondition(
    () =>
      Services.prefs.getStringPref("extensions.activeThemeID") ===
      ZOAR_THEME_IDS.dark,
    "Dark native Firefox theme activated"
  );
  // Black Flex Island preserves #0B0B0D surface
  const darkIslandBg = win
    .getComputedStyle(win.gURLBar)
    .getPropertyValue("--zoar-flex-island-surface")
    .trim();
  Assert.equal(darkIslandBg, "#0b0b0d", "Black Flex Island #0B0B0D preserved in Dark mode");

  doc.getElementById("zoar-theme-light").click();
  await TestUtils.waitForCondition(
    () =>
      Services.prefs.getStringPref("extensions.activeThemeID") ===
      ZOAR_THEME_IDS.light,
    "Light native Firefox theme activated"
  );
  const lightIslandBg = win
    .getComputedStyle(win.gURLBar)
    .getPropertyValue("--zoar-flex-island-surface")
    .trim();
  Assert.equal(lightIslandBg, "#0b0b0d", "Black Flex Island #0B0B0D preserved in Light mode");

  doc.getElementById("zoar-theme-system").click();
  await TestUtils.waitForCondition(
    () =>
      Services.prefs.getStringPref("extensions.activeThemeID") ===
      ZOAR_THEME_IDS.system,
    "System native Firefox theme restored"
  );
  Assert.equal(
    Services.prefs.prefHasUserValue(
      "layout.css.prefers-color-scheme.content-override"
    ),
    overrideBefore,
    "Theme switching did not force website color scheme override"
  );

  // 2. Toggle native browser.sessionstore.restore_pinned_tabs_on_demand via Settings
  const pinnedOnDemand = doc.getElementById("zoar-pref-restore-pinned-on-demand");
  Assert.equal(pinnedOnDemand.checked, false, "Native default false reflected accurately");
  pinnedOnDemand.click();
  await TestUtils.waitForCondition(
    () =>
      Services.prefs.getBoolPref(NATIVE_SESSION_PREFS.RESTORE_PINNED_ON_DEMAND) ===
      true,
    "Enabling Restore pinned tabs on demand updates native Firefox pref"
  );
  pinnedOnDemand.click();
  await TestUtils.waitForCondition(
    () =>
      Services.prefs.getBoolPref(NATIVE_SESSION_PREFS.RESTORE_PINNED_ON_DEMAND) ===
      false,
    "Disabling restores native default false"
  );

  // 3. Recovery: Restore native Firefox navigation preserves ALL workspaces, folders, tabs, pins, favorites!
  const tabCountBefore = win.gBrowser.openTabs.length;
  doc.getElementById("zoar-recovery-native-nav").click();
  await TestUtils.waitForCondition(
    () =>
      !win.gNavToolbox.hasAttribute("data-zoar-tab-strip-hidden") &&
      !win.gNavToolbox.hasAttribute("data-zoar-chrome"),
    "Recovery immediately restored native Firefox tab strip and toolbar"
  );
  Assert.equal(win.gBrowser.openTabs.length, tabCountBefore, "All native tabs preserved");
  const snapAfterRecovery = commands.getSnapshot();
  Assert.ok(
    snapAfterRecovery.graph.workspaces.some(w => w.id === wsId),
    "Workspace preserved after native recovery"
  );
  Assert.ok(
    snapAfterRecovery.graph.folders.some(f => f.name === "Keep Me Safe"),
    "Folder preserved after native recovery"
  );
  const lazyRow = snapAfterRecovery.tabs.find(t => t.persistentId === lazyId);
  Assert.ok(lazyRow?.pinned && lazyRow?.membership?.favorite, "Pinned and favorite metadata preserved");

  // Re-enable Zoar defaults from Recovery
  doc.getElementById("zoar-recovery-zoar-defaults").click();
  await TestUtils.waitForCondition(
    () =>
      win.gNavToolbox.hasAttribute("data-zoar-tab-strip-hidden") &&
      win.gNavToolbox.hasAttribute("data-zoar-chrome"),
    "Zoar navigation defaults restored cleanly"
  );

  // Zero passive loads throughout!
  Assert.equal(lazyTab.linkedPanel, null, "Pending pinned tab stayed unloaded");
  Assert.equal(docRequests, requestsBefore, "Zero extra document requests");

  // 4. Private browsing isolation
  const pbm = await BrowserTestUtils.openNewBrowserWindow({ private: true });
  registerCleanupFunction(async () => {
    if (!pbm.closed) {
      await BrowserTestUtils.closeWindow(pbm);
    }
  });
  const pbmDoc = await openZoarPreferencesTab(pbm);
  Assert.ok(
    pbmDoc.getElementById("zoar-settings-private-notice"),
    "Private browsing window displays isolation notice in Zoar Settings"
  );
  Assert.ok(
    !pbm.gNavToolbox.hasAttribute("data-zoar-chrome"),
    "Private window keeps native chrome isolated"
  );

  await BrowserTestUtils.closeWindow(pbm);
  await BrowserTestUtils.closeWindow(win);
});
