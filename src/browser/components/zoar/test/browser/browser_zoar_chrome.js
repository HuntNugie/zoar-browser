/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

const { HttpServer } = ChromeUtils.importESModule(
  "resource://testing-common/httpd.sys.mjs"
);
const { sinon } = ChromeUtils.importESModule(
  "resource://testing-common/Sinon.sys.mjs"
);
const { ZoarProfileLifecycle } = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/ZoarStartup.sys.mjs"
);
const { ZoarWindow } = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/ZoarWindow.sys.mjs"
);
const { ZoarChromeController } = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/ui/chrome/ZoarChromeController.sys.mjs"
);

const MARKER = "data-zoar-chrome";
const THEME_PREF = "extensions.activeThemeID";
let fixture;
let lazyRequests = 0;

add_setup(function startChromeFixture() {
  const server = new HttpServer();
  for (const name of ["first", "second", "lazy"]) {
    server.registerPathHandler("/" + name, (_request, response) => {
      if (name === "lazy") {
        lazyRequests++;
      }
      response.setHeader("Content-Type", "text/html; charset=utf-8", false);
      response.setHeader("Cache-Control", "no-store", false);
      response.write(
        `<!doctype html><title>${name}</title><div id="navigator-toolbox" data-zoar-chrome><div id="nav-bar">Local content</div></div>`
      );
    });
  }
  server.start(-1);
  // eslint-disable-next-line sdl/no-insecure-url
  fixture = "http://localhost:" + server.identity.primaryPort;
  registerCleanupFunction(() => new Promise(resolve => server.stop(resolve)));
});

function toolbox(win) {
  return win.document.getElementById("navigator-toolbox");
}

function mounted(win) {
  return toolbox(win)?.hasAttribute(MARKER);
}

function navStyle(win) {
  return win.getComputedStyle(win.document.getElementById("nav-bar"));
}

async function openChromeWindow(options) {
  const win = await BrowserTestUtils.openNewBrowserWindow(options);
  registerCleanupFunction(async () => {
    if (!win.closed) {
      await BrowserTestUtils.closeWindow(win);
    }
  });
  await TestUtils.waitForCondition(() => ZoarWindow.getPhase(win) === "ready");
  return win;
}

function assertSheetsRemoved(win) {
  Assert.ok(!mounted(win), "No presentation marker remains");
  const target = toolbox(win);
  target.setAttribute(MARKER, "");
  try {
    const style = navStyle(win);
    Assert.equal(style.getPropertyValue("--zoar-space-unit"), "");
    Assert.equal(style.getPropertyValue("--zoar-chrome-stylesheet"), "");
  } finally {
    target.removeAttribute(MARKER);
  }
}

add_task(async function test_mount_and_native_navigation() {
  const win = window;
  await TestUtils.waitForCondition(() => mounted(win));
  const nativeIds = [
    "navigator-toolbox",
    "TabsToolbar",
    "nav-bar",
    "urlbar",
    "back-button",
    "forward-button",
    "stop-reload-button",
    "identity-icon-box",
    "notification-popup-box",
    "unified-extensions-button",
    "downloads-button",
    "PanelUI-menu-button",
    "sidebar-box",
    "tabbrowser-tabbox",
    "tabbrowser-tabpanels",
  ];
  const nodes = nativeIds.map(id => win.document.getElementById(id));
  Assert.ok(
    nodes.every(Boolean),
    "Native browser UI and content containers exist"
  );
  const load = sinon.spy(ZoarChromeController.prototype, "loadStyleSheet");
  try {
    ZoarWindow.init(win);
    await ZoarWindow.onDelayedStartup(win);
    Assert.ok(
      load.notCalled,
      "Repeating lifecycle hooks does not attach more sheets"
    );
  } finally {
    load.restore();
  }
  Assert.deepEqual(
    nativeIds.map(id => win.document.getElementById(id)),
    nodes
  );
  Assert.equal(win.document.querySelectorAll("[" + MARKER + "]").length, 1);
  Assert.equal(
    navStyle(win).getPropertyValue("--zoar-space-unit").trim(),
    "4px"
  );
  Assert.equal(
    navStyle(win).getPropertyValue("--zoar-chrome-stylesheet").trim(),
    "mounted"
  );
  if (!win.matchMedia("(prefers-color-scheme: dark)").matches) {
    Assert.equal(
      win.getComputedStyle(toolbox(win)).backgroundColor,
      "rgb(220, 206, 255)"
    );
    Assert.equal(navStyle(win).backgroundColor, "rgb(246, 241, 255)");
  }
  Assert.equal(
    win.document.getElementById("TabsToolbar").contains(win.gBrowser.tabContainer),
    !win.gBrowser.tabContainer.verticalMode,
    "Firefox keeps the native tab container in its chosen toolbar"
  );

  await SimpleTest.promiseFocus(win);
  const original = win.gBrowser.selectedTab;
  const tab = await BrowserTestUtils.openNewForegroundTab(
    win.gBrowser,
    fixture + "/first"
  );
  registerCleanupFunction(() => {
    if (tab.isConnected) {
      BrowserTestUtils.removeTab(tab);
    }
  });
  const browser = tab.linkedBrowser;
  await SimpleTest.promiseFocus(win);
  const second = BrowserTestUtils.browserLoaded(
    browser,
    false,
    fixture + "/second"
  );
  win.document.getElementById("Browser:OpenLocation").doCommand();
  await TestUtils.waitForCondition(() => win.gURLBar.focused);
  EventUtils.sendString(fixture + "/second", win);
  EventUtils.synthesizeKey("KEY_Enter", {}, win);
  await second;
  Assert.equal(win.gBrowser.selectedTab, tab);

  const first = BrowserTestUtils.waitForLocationChange(
    win.gBrowser,
    fixture + "/first"
  );
  win.document.getElementById("back-button").click();
  await first;
  const forward = BrowserTestUtils.waitForLocationChange(
    win.gBrowser,
    fixture + "/second"
  );
  win.document.getElementById("forward-button").click();
  await forward;

  await SpecialPowers.spawn(browser, [], () => {
    const target = content.document.getElementById("nav-bar");
    const style = content.getComputedStyle(target);
    Assert.equal(style.getPropertyValue("--zoar-space-unit"), "");
    Assert.equal(style.backgroundColor, "rgba(0, 0, 0, 0)");
  });

  const trustPanel = Services.prefs.getBoolPref(
    "browser.urlbar.trustPanel.featureGate",
    false
  );
  const siteInfo = win.document.getElementById(
    trustPanel ? "trust-icon-container" : "identity-icon-box"
  );
  const identityPanelId = trustPanel ? "trustpanel-popup" : "identity-popup";
  browser.focus();
  await TestUtils.waitForCondition(() => BrowserTestUtils.isVisible(siteInfo));
  EventUtils.synthesizeMouseAtCenter(siteInfo, {}, win);
  await TestUtils.waitForCondition(
    () => win.document.getElementById(identityPanelId)?.state === "open"
  );
  const identityPanel = win.document.getElementById(identityPanelId);
  const hidden = BrowserTestUtils.waitForEvent(identityPanel, "popuphidden");
  identityPanel.hidePopup();
  await hidden;

  const popup = win.PopupNotifications.panel;
  const presented = BrowserTestUtils.waitForEvent(popup, "popupshown");
  const notification = win.PopupNotifications.show(
    browser,
    "geolocation",
    "Zoar fixture permission prompt",
    "geo-notification-icon",
    null,
    null
  );
  try {
    await presented;
    Assert.ok(
      win.document
        .getElementById("geo-notification-icon")
        .getBoundingClientRect().width
    );
  } finally {
    notification.remove();
  }
  await BrowserTestUtils.switchTab(win.gBrowser, original);
  await BrowserTestUtils.switchTab(win.gBrowser, tab);
  BrowserTestUtils.removeTab(tab);
  Assert.equal(win.gBrowser.selectedTab, original);
});

add_task(async function test_window_isolation_and_partial_failure() {
  const healthy = await openChromeWindow();
  await TestUtils.waitForCondition(() => mounted(healthy));
  const load = ZoarChromeController.prototype.loadStyleSheet;
  const loadedUris = [];
  let injectedFailure = false;
  const inject = sinon
    .stub(ZoarChromeController.prototype, "loadStyleSheet")
    .callsFake(function (uri) {
      loadedUris.push(uri);
      load.call(this, uri);
      if (uri.endsWith("/chrome.css")) {
        injectedFailure = true;
        throw new Error("Injected partial Zoar chrome mount failure");
      }
    });
  let failed;
  try {
    failed = await openChromeWindow();
    await TestUtils.waitForCondition(() => injectedFailure);
  } finally {
    inject.restore();
  }
  Assert.ok(
    loadedUris.length >= 2,
    "Partial failure occurred after at least one Zoar stylesheet was loaded"
  );
  Assert.ok(
    loadedUris.at(-1).endsWith("/chrome.css"),
    "Mount aborted immediately at the failing chrome.css stylesheet without loading later sheets"
  );
  assertSheetsRemoved(failed);
  Assert.equal(
    failed.document.getElementById("zoar-flex-island-surface"),
    null,
    "Early-chrome Flex Island surface was rolled back on partial mount failure"
  );
  Assert.equal(
    failed.document.getElementById("zoar-atlas-button"),
    null,
    "Early-chrome Tab Atlas button was rolled back on partial mount failure"
  );
  Assert.equal(
    failed.document.getElementById("zoar-aurora-wave"),
    null,
    "Soft Aurora Wave layer was not left behind on partial mount failure"
  );
  Assert.ok(mounted(healthy));
  Assert.ok(ZoarWindow.getTabRegistry(failed));
  const engine = ZoarWindow.getCommands(failed);
  await TestUtils.waitForCondition(() => engine?.getSnapshot()?.graph);
  Assert.ok(!failed.gURLBar.inputField.hidden);
  await BrowserTestUtils.closeWindow(failed);
  Assert.ok(
    mounted(healthy),
    "Closing the failed window does not affect the healthy one"
  );

  const privateWin = await openChromeWindow({ private: true });
  const popup = await openChromeWindow({
    all: false,
    features: "width=420,height=320,toolbar=no",
  });
  Assert.ok(
    !mounted(privateWin),
    "Private window never mounts workspace chrome marker"
  );
  Assert.ok(
    toolbox(privateWin).hasAttribute("data-zoar-private-chrome"),
    "Private window mounts presentation-only Zoar Private Chrome"
  );
  Assert.equal(
    ZoarWindow.getTabRegistry(privateWin),
    null,
    "Private window keeps TabRegistry strictly isolated"
  );
  Assert.equal(
    ZoarWindow.getWorkspaceRepository(privateWin),
    null,
    "Private window keeps WorkspaceRepository strictly isolated"
  );
  Assert.equal(
    ZoarWindow.getCommands(privateWin),
    null,
    "Private window keeps ZoarCommands strictly isolated"
  );
  Assert.ok(
    privateWin.document.getElementById("zoar-atlas-button"),
    "Private window has isolated tab navigation"
  );
  Assert.ok(!popup.toolbar.visible, "The second window is a real native popup");
  assertSheetsRemoved(popup);
  await BrowserTestUtils.closeWindow(popup);
  await BrowserTestUtils.closeWindow(privateWin);
  await BrowserTestUtils.closeWindow(healthy);
});

add_task(async function test_temporary_native_fallback_and_lazy_mount() {
  const win = await openChromeWindow();
  await TestUtils.waitForCondition(() => mounted(win));
  win.fullScreen = true;
  try {
    await TestUtils.waitForCondition(() => win.fullScreen && !mounted(win));
    assertSheetsRemoved(win);
  } finally {
    win.fullScreen = false;
  }
  await TestUtils.waitForCondition(() => mounted(win));

  const customizeReady = BrowserTestUtils.waitForEvent(
    toolbox(win),
    "customizationready"
  );
  win.gCustomizeMode.enter();
  try {
    await customizeReady;
    Assert.ok(win.document.documentElement.hasAttribute("customizing"));
    assertSheetsRemoved(win);
  } finally {
    const after = BrowserTestUtils.waitForEvent(
      toolbox(win),
      "aftercustomization"
    );
    win.gCustomizeMode.exit();
    await after;
  }
  await TestUtils.waitForCondition(() => mounted(win));

  const requests = lazyRequests;
  await SpecialPowers.pushPrefEnv({
    set: [[THEME_PREF, "zoar-test-unsupported@example.invalid"]],
  });
  let tab;
  let inserted = 0;
  try {
    await TestUtils.waitForCondition(() => !mounted(win));
    assertSheetsRemoved(win);
    tab = win.gBrowser.addWebTab(fixture + "/lazy", {
      createLazyBrowser: true,
    });
    tab.addEventListener("TabBrowserInserted", () => inserted++);
    Assert.ok(!tab.linkedPanel);
  } finally {
    await SpecialPowers.popPrefEnv();
  }
  await TestUtils.waitForCondition(() => mounted(win));
  Assert.equal(inserted, 0);
  Assert.equal(lazyRequests, requests);
  Assert.ok(!tab.linkedPanel);
  BrowserTestUtils.removeTab(tab);

  await SpecialPowers.pushPrefEnv({ set: [["ui.prefersReducedMotion", 1]] });
  try {
    await TestUtils.waitForCondition(
      () => win.matchMedia("(prefers-reduced-motion: reduce)").matches
    );
    Assert.equal(
      navStyle(win).getPropertyValue("--zoar-motion-standard").trim(),
      "0ms"
    );
  } finally {
    await SpecialPowers.popPrefEnv();
  }

  await SpecialPowers.pushPrefEnv({ set: [["ui.useAccessibilityTheme", 1]] });
  try {
    await TestUtils.waitForCondition(
      () => win.matchMedia("(prefers-contrast)").matches && !mounted(win)
    );
    assertSheetsRemoved(win);
  } finally {
    await SpecialPowers.popPrefEnv();
  }
  await TestUtils.waitForCondition(() => mounted(win));

  ZoarWindow.uninit(win);
  assertSheetsRemoved(win);
  Assert.equal(ZoarWindow.getPhase(win), null);
  await BrowserTestUtils.closeWindow(win);
});

add_task(async function test_early_close_and_profile_abort() {
  const load = sinon.spy(ZoarChromeController.prototype, "loadStyleSheet");
  try {
    const early = OpenBrowserWindow();
    const closed = BrowserTestUtils.domWindowClosed(early);
    Assert.ok(!early.gBrowserInit?.delayedStartupFinished);
    early.close();
    await closed;
    Assert.ok(
      load.notCalled,
      "No stylesheet was loaded for a window closed during startup"
    );
  } finally {
    load.restore();
  }

  const win = await openChromeWindow();
  await TestUtils.waitForCondition(() => mounted(win));
  ZoarWindow.uninit(win);
  assertSheetsRemoved(win);
  const profile = new ZoarProfileLifecycle({
    addObserver() {},
    removeObserver() {},
  });
  profile.ensureInitialized();
  try {
    let listener;
    let health = "read-only";
    const repository = {
      getSnapshot: () => ({ health }),
      subscribe(onChange) {
        listener = onChange;
        return () => {
          listener = null;
        };
      },
    };
    const controller = new ZoarChromeController(
      win,
      repository,
      profile.signal
    );
    controller.start();
    assertSheetsRemoved(win);
    health = "ready";
    listener();
    Assert.ok(mounted(win));
    profile.observe(null, "profile-before-change");
    assertSheetsRemoved(win);
    Assert.equal(
      listener,
      null,
      "Profile abort also releases the repository subscription"
    );
  } finally {
    profile.shutdown();
    await BrowserTestUtils.closeWindow(win);
  }
});
