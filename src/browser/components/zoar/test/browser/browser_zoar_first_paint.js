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

function waitForWindowDOMContentLoaded(win) {
  if (win.gBrowserInit?.domContentLoaded) {
    return Promise.resolve();
  }
  return new Promise(resolve => {
    win.addEventListener("DOMContentLoaded", () => resolve(), { once: true });
  });
}

add_task(async function test_zoar_chrome_mounted_before_first_paint_and_adopted() {
  const win = OpenBrowserWindow();
  registerCleanupFunction(async () => {
    if (!win.closed) {
      await BrowserTestUtils.closeWindow(win);
    }
  });

  await waitForWindowDOMContentLoaded(win);
  Assert.ok(
    !win.gBrowserInit?.delayedStartupFinished,
    "Verification runs strictly before delayedStartupFinished"
  );

  const doc = win.document;
  const toolbox = doc.getElementById("navigator-toolbox");
  const navBar = doc.getElementById("nav-bar");
  const tabsToolbar = doc.getElementById("TabsToolbar");
  const earlySurface = doc.getElementById("zoar-flex-island-surface");
  const earlyAtlasBtn = doc.getElementById("zoar-atlas-button");

  Assert.ok(
    toolbox.hasAttribute("data-zoar-chrome"),
    "Zoar chrome marker is set before first paint"
  );
  Assert.ok(
    toolbox.hasAttribute("data-zoar-tab-strip-hidden"),
    "Zero-tab strip policy is active before first paint"
  );
  Assert.ok(
    tabsToolbar.collapsed,
    "Native TabsToolbar is collapsed before first paint"
  );
  Assert.ok(earlySurface, "Flex Island surface exists before first paint");
  Assert.ok(earlyAtlasBtn, "Tab Atlas slot exists before first paint");
  Assert.ok(
    earlyAtlasBtn.hasAttribute("data-zoar-early-slot"),
    "Early Tab Atlas slot is marked pending controller adoption"
  );

  const navStyle = win.getComputedStyle(navBar);
  Assert.equal(
    navStyle.getPropertyValue("--zoar-chrome-stylesheet").trim(),
    "mounted",
    "chrome.css is loaded before first paint"
  );
  Assert.equal(
    win
      .getComputedStyle(doc.getElementById("urlbar"))
      .getPropertyValue("--zoar-flex-island-stylesheet")
      .trim(),
    "mounted",
    "flex-island.css is loaded before first paint"
  );
  Assert.equal(
    win
      .getComputedStyle(earlyAtlasBtn)
      .getPropertyValue("--zoar-atlas-stylesheet")
      .trim(),
    "mounted",
    "tab-atlas.css is loaded before first paint"
  );

  await TestUtils.waitForCondition(
    () =>
      ZoarWindow.getPhase(win) === "ready" &&
      !earlyAtlasBtn.hasAttribute("data-zoar-early-slot"),
    "ZoarChromeController seamlessly adopts early chrome once ready"
  );

  Assert.strictEqual(
    doc.getElementById("zoar-flex-island-surface"),
    earlySurface,
    "Flex Island surface node is adopted without remove/reinsert flicker"
  );
  Assert.strictEqual(
    doc.getElementById("zoar-atlas-button"),
    earlyAtlasBtn,
    "Tab Atlas button node is adopted without remove/reinsert flicker"
  );
  Assert.ok(tabsToolbar.collapsed, "TabsToolbar stays collapsed after adoption");

  await SimpleTest.promiseFocus(win);
  EventUtils.synthesizeMouseAtCenter(earlyAtlasBtn, {}, win);
  const atlas = await TestUtils.waitForCondition(
    () => doc.getElementById("zoar-tab-atlas"),
    "Adopted Tab Atlas button opens Tab Atlas interactively"
  );
  Assert.ok(atlas, "Tab Atlas opened via adopted button");
  EventUtils.synthesizeKey("KEY_Escape", {}, win);
  await TestUtils.waitForCondition(() => !doc.getElementById("zoar-tab-atlas"));

  await BrowserTestUtils.closeWindow(win);
});

add_task(async function test_private_zoar_chrome_first_paint_and_popup_isolation() {
  const priv = OpenBrowserWindow({ private: true });
  registerCleanupFunction(async () => {
    if (!priv.closed) {
      await BrowserTestUtils.closeWindow(priv);
    }
  });
  await waitForWindowDOMContentLoaded(priv);
  const privToolbox = priv.document.getElementById("navigator-toolbox");
  const privSurface = priv.document.getElementById("zoar-flex-island-surface");
  const privAtlas = priv.document.getElementById("zoar-atlas-button");
  Assert.ok(
    !privToolbox.hasAttribute("data-zoar-chrome"),
    "Private window never mounts workspace chrome marker before first paint"
  );
  Assert.ok(
    privToolbox.hasAttribute("data-zoar-private-chrome"),
    "Private window mounts presentation-only Zoar Private Chrome before first paint"
  );
  Assert.ok(
    priv.document.getElementById("TabsToolbar").collapsed,
    "Private Zero Tab hides the native strip before first paint"
  );
  Assert.ok(
    privSurface,
    "Private window mounts Flex Island surface before first paint"
  );
  Assert.equal(
    priv
      .getComputedStyle(priv.document.documentElement)
      .getPropertyValue("--tabpanel-background-color")
      .trim(),
    "#14101d",
    "The private content backdrop uses Zoar before the page renders"
  );
  Assert.ok(
    privAtlas?.hasAttribute("data-zoar-early-slot"),
    "Private tab navigation is available before first paint"
  );
  await TestUtils.topicObserved(
    "browser-delayed-startup-finished",
    subject => subject === priv
  );
  await TestUtils.waitForCondition(() => ZoarWindow.getPhase(priv) === "ready");
  Assert.ok(
    !privToolbox.hasAttribute("data-zoar-chrome"),
    "Private window never mounts workspace chrome after delayed startup"
  );
  Assert.ok(
    privToolbox.hasAttribute("data-zoar-private-chrome"),
    "Private window retains Zoar Private Chrome seamlessly after delayed startup"
  );
  Assert.strictEqual(
    priv.document.getElementById("zoar-flex-island-surface"),
    privSurface,
    "Private Flex Island surface adopted without remove/reinsert flicker"
  );
  Assert.strictEqual(
    priv.document.getElementById("zoar-atlas-button"),
    privAtlas,
    "Private tab navigation adopts the original toolbar button"
  );
  Assert.ok(
    priv.document.getElementById("TabsToolbar").collapsed,
    "Private Zero Tab remains active after adoption"
  );
  Assert.equal(ZoarWindow.getTabRegistry(priv), null, "PB TabRegistry isolated");
  Assert.equal(
    ZoarWindow.getWorkspaceRepository(priv),
    null,
    "PB WorkspaceRepository isolated"
  );
  Assert.equal(ZoarWindow.getCommands(priv), null, "PB ZoarCommands isolated");
  await BrowserTestUtils.closeWindow(priv);

  const popup = await BrowserTestUtils.openNewBrowserWindow({
    all: false,
    features: "width=420,height=320,toolbar=no",
  });
  registerCleanupFunction(async () => {
    if (!popup.closed) {
      await BrowserTestUtils.closeWindow(popup);
    }
  });
  Assert.ok(
    !popup.document
      .getElementById("navigator-toolbox")
      .hasAttribute("data-zoar-chrome"),
    "Popup window has no Zoar chrome"
  );
  Assert.ok(
    !popup.document
      .getElementById("navigator-toolbox")
      .hasAttribute("data-zoar-private-chrome"),
    "Popup window has no Zoar private chrome"
  );
  await BrowserTestUtils.closeWindow(popup);
});

add_task(async function test_early_chrome_rolls_back_on_init_failure() {
  const stub = sinon
    .stub(ZoarProfile, "ensureInitialized")
    .throws(new Error("Simulated init failure for early chrome rollback"));
  let win;
  try {
    win = await BrowserTestUtils.openNewBrowserWindow();
    const doc = win.document;
    const toolbox = doc.getElementById("navigator-toolbox");
    Assert.ok(
      !toolbox.hasAttribute("data-zoar-chrome"),
      "Early chrome marker rolled back after init failure"
    );
    Assert.ok(
      !toolbox.hasAttribute("data-zoar-tab-strip-hidden"),
      "Early zero-tab strip policy rolled back after init failure"
    );
    Assert.ok(
      !doc.getElementById("TabsToolbar").collapsed,
      "Native TabsToolbar restored after init failure"
    );
    Assert.ok(
      !doc.getElementById("zoar-flex-island-surface"),
      "Early Flex Island surface removed after init failure"
    );
    Assert.ok(
      !doc.getElementById("zoar-atlas-button"),
      "Early Tab Atlas slot removed after init failure"
    );
    Assert.equal(
      win
        .getComputedStyle(doc.getElementById("nav-bar"))
        .getPropertyValue("--zoar-chrome-stylesheet"),
      "",
      "Early Zoar stylesheets removed after init failure"
    );
  } finally {
    stub.restore();
    if (win && !win.closed) {
      await BrowserTestUtils.closeWindow(win);
    }
  }
});

add_task(async function test_early_chrome_respects_zero_tab_and_vertical_tabs() {
  await SpecialPowers.pushPrefEnv({
    set: [["zoar.ui.zeroTab.enabled", false]],
  });
  let win;
  try {
    win = OpenBrowserWindow();
    await waitForWindowDOMContentLoaded(win);
    Assert.ok(
      !win.document
        .getElementById("navigator-toolbox")
        .hasAttribute("data-zoar-tab-strip-hidden"),
      "Early chrome respects zoar.ui.zeroTab.enabled=false"
    );
    Assert.ok(
      !win.document.getElementById("TabsToolbar").collapsed,
      "TabsToolbar remains visible when zeroTab is disabled"
    );
    await TestUtils.topicObserved(
      "browser-delayed-startup-finished",
      subject => subject === win
    );
  } finally {
    if (win && !win.closed) {
      await BrowserTestUtils.closeWindow(win);
    }
    await SpecialPowers.popPrefEnv();
  }
});
