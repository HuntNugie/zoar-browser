/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

const { ZoarWindow } = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/ZoarWindow.sys.mjs"
);
const { AddonManager } = ChromeUtils.importESModule(
  "resource://gre/modules/AddonManager.sys.mjs"
);
const { HttpServer } = ChromeUtils.importESModule(
  "resource://testing-common/httpd.sys.mjs"
);
const { UrlbarTestUtils } = ChromeUtils.importESModule(
  "resource://testing-common/UrlbarTestUtils.sys.mjs"
);

UrlbarTestUtils.init(this);

const secureFixture =
  getRootDirectory(gTestPath).replace(
    "chrome://mochitests/content",
    "https://example.com"
  ) + "flex-island-fixture.html";
let lazyURL;
let requests = 0;

add_setup(function startAtlasFixture() {
  const server = new HttpServer();
  server.registerPathHandler("/atlas", (_request, response) => {
    requests++;
    response.setHeader("Content-Type", "text/html");
    response.write("<!doctype html><title>Atlas lazy fixture</title>");
  });
  server.start(-1);
  // eslint-disable-next-line sdl/no-insecure-url
  lazyURL = "http://localhost:" + server.identity.primaryPort + "/atlas";
  registerCleanupFunction(() => new Promise(resolve => server.stop(resolve)));
});

function toggle(win) {
  return win.document.getElementById("zoar-atlas-button");
}

function panel(win) {
  return win.document.getElementById("zoar-tab-atlas");
}

function click(win, target) {
  EventUtils.synthesizeMouseAtCenter(target, {}, win);
}

async function openAtlas(win) {
  await TestUtils.waitForCondition(
    () => toggle(win),
    "The toolbar button mounted"
  );
  await SimpleTest.promiseFocus(win);
  click(win, toggle(win));
  await TestUtils.waitForCondition(() => panel(win), "The Atlas opens");
  const atlas = panel(win);
  await win.document.l10n.translateFragment(atlas);
  await Promise.all(atlas.getAnimations().map(animation => animation.finished));
  return atlas;
}

async function execute(win, input, expected = "applied") {
  const commands = ZoarWindow.getCommands(win);
  const result = await commands.execute({
    expectedRevision: commands.getSnapshot().graphRevision,
    ...input,
  });
  Assert.equal(result.status, expected, input.type);
  return result;
}

async function atlasWindow(options) {
  const win = await BrowserTestUtils.openNewBrowserWindow(options);
  registerCleanupFunction(async () => {
    if (!win.closed) {
      await BrowserTestUtils.closeWindow(win);
    }
  });
  await TestUtils.waitForCondition(() => ZoarWindow.getPhase(win) === "ready");
  if (!options?.private) {
    await TestUtils.waitForCondition(() => toggle(win));
  }
  return win;
}

function ownedTabId(win, tab) {
  return TestUtils.waitForCondition(
    () =>
      ZoarWindow.getTabRegistry(win)
        .getSnapshot()
        .tabs.find(item => item.url === tab.linkedBrowser.currentURI?.spec)
        ?.persistentId,
    "The native tab has a persistent identity"
  );
}

function card(atlas, name) {
  return [...atlas.querySelectorAll(".zoar-atlas-card")].find(
    element =>
      element.querySelector(".zoar-atlas-card-title").textContent === name
  );
}

async function openFolder(win, atlas, target) {
  const folderId = target.dataset.atlasFolder;
  target.scrollIntoView({ block: "nearest", inline: "nearest" });
  await TestUtils.waitForCondition(() => {
    const rect = target.getBoundingClientRect();
    return target.contains(
      win.document.elementFromPoint(
        rect.left + rect.width / 2,
        rect.top + rect.height / 2
      )
    );
  }, `Pointer reaches ${target.textContent}`);
  click(win, target);
  await TestUtils.waitForCondition(
    () =>
      atlas.querySelector("[aria-current=location]")?.dataset.atlasFolder ===
      folderId,
    "The clicked folder is the current Atlas location"
  );
}

function chooseWorkspace(win, atlas, id) {
  atlas.querySelector(".zoar-atlas-workspace").click();
  atlas.querySelector(`[data-atlas-workspace-choice="${id}"]`).click();
  return TestUtils.waitForCondition(
    () => ZoarWindow.getCommands(win).getSnapshot().selectedWorkspaceId === id,
    "The workspace selection changed through the facade"
  );
}

add_task(
  async function test_atlas_graph_native_selection_and_window_ownership() {
    const first = await atlasWindow();
    const second = await atlasWindow();
    const gBrowser = first.gBrowser;
    const initial = gBrowser.selectedTab;
    const { id: workspaceId } = await execute(
      first,
      {
        type: "workspace.create",
        name: "Research",
        color: "#bfa7f7",
        order: 20,
      },
      "committed"
    );
    const { id: emptyWorkspace } = await execute(
      first,
      {
        type: "workspace.create",
        name: "Empty workspace",
        color: "#e7ddf7",
        order: 21,
      },
      "committed"
    );
    const { id: folderId } = await execute(
      first,
      {
        type: "folder.create",
        workspaceId,
        parentId: null,
        name: "<Case studies>",
        position: { x: 0, y: 0 },
        order: 0,
      },
      "committed"
    );
    const { id: nestedId } = await execute(
      first,
      {
        type: "folder.create",
        workspaceId,
        parentId: folderId,
        name: "Nested",
        position: { x: 0, y: 0 },
        order: 0,
      },
      "committed"
    );
    await execute(
      first,
      {
        type: "folder.create",
        workspaceId,
        parentId: folderId,
        name: "Empty folder",
        position: { x: 0, y: 0 },
        order: 1,
      },
      "committed"
    );

    const activeURL = secureFixture + "?atlas=active";
    const existing = await BrowserTestUtils.openNewForegroundTab(
      gBrowser,
      activeURL
    );
    const existingId = await ownedTabId(first, existing);
    await execute(first, {
      type: "tab.move",
      tabId: existingId,
      workspaceId,
      folderId: nestedId,
    });
    await execute(first, {
      type: "tab.setFavorite",
      tabId: existingId,
      favorite: true,
    });
    gBrowser.pinTab(existing);
    gBrowser.selectedTab = initial;

    const targetURL = lazyURL + "?target";
    const target = gBrowser.addWebTab(targetURL, { createLazyBrowser: true });
    const other = gBrowser.addWebTab(lazyURL + "?other", {
      createLazyBrowser: true,
    });
    const targetId = await TestUtils.waitForCondition(
      () =>
        ZoarWindow.getTabRegistry(first)
          .getSnapshot()
          .tabs.find(row => row.url === targetURL)?.persistentId
    );
    await execute(first, {
      type: "tab.move",
      tabId: targetId,
      workspaceId,
      folderId: nestedId,
    });
    let inserted = 0;
    target.addEventListener("TabBrowserInserted", () => inserted++);
    const beforeRequests = requests;
    const beforeCount = gBrowser.tabs.length;

    const atlas = await openAtlas(first);
    Assert.equal(atlas.getAttribute("role"), "dialog");
    Assert.equal(
      first.document.activeElement,
      atlas.querySelector(".zoar-atlas-workspace")
    );
    Assert.equal(toggle(first).getAttribute("aria-expanded"), "true");
    Assert.ok(
      first.document
        .getElementById("TabsToolbar")
        .contains(gBrowser.tabContainer),
      "The native tab DOM remains inside its toolbar"
    );
    await chooseWorkspace(first, atlas, emptyWorkspace);
    await TestUtils.waitForCondition(() =>
      atlas.querySelector(".zoar-atlas-empty").matches(":not([hidden])")
    );
    await chooseWorkspace(first, atlas, workspaceId);
    Assert.notEqual(
      ZoarWindow.getCommands(second).getSnapshot().selectedWorkspaceId,
      workspaceId
    );
    Assert.ok(
      ZoarWindow.getCommands(second)
        .getSnapshot()
        .graph.folders.some(folder => folder.id === nestedId)
    );
    const rootFolder = await TestUtils.waitForCondition(() =>
      card(atlas, "<Case studies>")
    );
    Assert.ok(
      !rootFolder.querySelector("case"),
      "Folder text was rendered as text"
    );
    await openFolder(first, atlas, rootFolder);
    const emptyFolder = await TestUtils.waitForCondition(
      () => card(atlas, "Empty folder"),
      "The root folder exposes its empty child"
    );
    await openFolder(first, atlas, emptyFolder);
    Assert.ok(!atlas.querySelector(".zoar-atlas-empty").hidden);
    await first.document.l10n.translateFragment(atlas);
    Assert.stringContains(
      atlas.querySelector(".zoar-atlas-empty").textContent,
      "This folder"
    );
    await openFolder(
      first,
      atlas,
      atlas.querySelector(`.zoar-atlas-crumb[data-atlas-folder="${folderId}"]`)
    );
    await openFolder(
      first,
      atlas,
      await TestUtils.waitForCondition(() => card(atlas, "Nested"))
    );
    const existingCard = atlas.querySelector(
      '[data-atlas-tab="' + existingId + '"]'
    );
    const lazyCard = atlas.querySelector('[data-atlas-tab="' + targetId + '"]');
    Assert.ok(
      !existingCard.querySelector('[data-atlas-state="pinned"]').hidden
    );
    Assert.ok(
      !existingCard.querySelector('[data-atlas-state="favorite"]').hidden
    );
    Assert.ok(!lazyCard.querySelector('[data-atlas-state="unloaded"]').hidden);
    Assert.ok(!lazyCard.querySelector('[data-atlas-state="pending"]').hidden);
    EventUtils.synthesizeMouseAtCenter(lazyCard, { type: "mousemove" }, first);
    Assert.ok(!target.linkedPanel && !other.linkedPanel);
    Assert.equal(inserted, 0);
    Assert.equal(requests, beforeRequests);
    Assert.equal(gBrowser.selectedTab, initial);

    existingCard.focus();
    await SpecialPowers.spawn(existing.linkedBrowser, [], () => {
      content.document.title = "Updated Atlas title";
    });
    await TestUtils.waitForCondition(
      () => existing.label === "Updated Atlas title",
      "The native tab receives the content title"
    );
    await TestUtils.waitForCondition(
      () => card(atlas, "Updated Atlas title"),
      "Atlas renders the new native tab title"
    );
    Assert.equal(card(atlas, "Updated Atlas title"), existingCard);
    Assert.equal(first.document.activeElement, existingCard);
    existingCard.click();
    await TestUtils.waitForCondition(() => !panel(first));
    Assert.equal(gBrowser.selectedTab, existing);
    Assert.equal(gBrowser.tabs.length, beforeCount);
    await TestUtils.waitForCondition(
      () => first.document.activeElement === existing.linkedBrowser,
      "Successful Atlas selection restores native content focus"
    );

    const reopenNested = async () => {
      const opened = await openAtlas(first);
      for (const name of ["<Case studies>", "Nested"]) {
        const folder = await TestUtils.waitForCondition(() =>
          card(opened, name)
        );
        await openFolder(first, opened, folder);
      }
      return opened;
    };
    const reopened = await reopenNested();
    const selectedCard = reopened.querySelector(
      '[data-atlas-tab="' + existingId + '"]'
    );
    Assert.equal(selectedCard.getAttribute("aria-current"), "true");
    const load = BrowserTestUtils.waitForLocationChange(
      first.gBrowser,
      targetURL
    );
    const targetCard = reopened.querySelector(
      '[data-atlas-tab="' + targetId + '"]'
    );
    targetCard.focus();
    EventUtils.synthesizeKey("KEY_Enter", {}, first);
    await load;
    await TestUtils.waitForCondition(
      () => !panel(first) && requests > beforeRequests
    );
    Assert.equal(gBrowser.selectedTab, target);
    Assert.equal(gBrowser.tabs.length, beforeCount);
    Assert.equal(inserted, 1);
    Assert.equal(requests, beforeRequests + 1);
    Assert.ok(!other.linkedPanel);

    const staleAtlas = await reopenNested();
    const staleCard = staleAtlas.querySelector(
      '[data-atlas-tab="' + existingId + '"]'
    );
    gBrowser.removeTab(existing, { animate: false });
    staleCard.click();
    const status = staleAtlas.querySelector('[role="status"]');
    await TestUtils.waitForCondition(
      () => status.getAttribute("data-l10n-id") === "zoar-atlas-tab-error",
      "A card clicked as its native tab closes shows an actual selection error"
    );
    Assert.equal(gBrowser.selectedTab, target);
    click(first, staleAtlas.querySelector("[data-atlas-close]"));

    const adopted = second.gBrowser.adoptTab(target, { tabIndex: 1 });
    Assert.ok(adopted);
    const stale = await execute(
      first,
      { type: "tab.select", tabId: targetId },
      "invalid-target"
    );
    Assert.equal(stale.reason, "tab-unavailable");
    Assert.notEqual(gBrowser.selectedTab, target);
    await BrowserTestUtils.closeWindow(second);
    await BrowserTestUtils.closeWindow(first);
  }
);

add_task(async function test_atlas_native_surface_priority_and_keyboard() {
  const win = await atlasWindow();
  const browser = (
    await BrowserTestUtils.openNewForegroundTab(win.gBrowser, secureFixture)
  ).linkedBrowser;
  const atlas = await openAtlas(win);
  const bounds = atlas.getBoundingClientRect();
  const nativeBar = win.gURLBar;
  Assert.greater(bounds.top, nativeBar.getBoundingClientRect().bottom);
  Assert.lessOrEqual(bounds.width, 676);
  const island = win.document
    .getElementById("zoar-flex-island-surface")
    .getBoundingClientRect();
  const trigger = toggle(win).getBoundingClientRect();
  Assert.ok(
    trigger.left >= island.left && trigger.right <= island.right + 1,
    "Atlas stays inside the island alongside the native extension button"
  );
  Assert.equal(win.getComputedStyle(atlas).animationDuration, "0.24s");
  EventUtils.synthesizeKey("KEY_Escape", {}, win);
  Assert.ok(!panel(win));
  Assert.equal(win.document.activeElement, toggle(win));
  const closing = win.document.querySelector("[data-atlas-closing]");
  Assert.ok(closing?.inert, "The closing surface cannot capture input");
  await Promise.allSettled(
    closing.getAnimations().map(animation => animation.finished)
  );
  Assert.ok(!closing.isConnected);
  Assert.ok(closing.hidden, "The closing frame was released before removal");

  await openAtlas(win);
  toggle(win).doCommand();
  const interrupted = win.document.querySelector("[data-atlas-closing]");
  Assert.ok(interrupted?.isConnected, "The outro is still running");
  toggle(win).doCommand();
  Assert.ok(panel(win), "The Atlas can reopen during the outro");
  Assert.ok(
    interrupted.hidden && !interrupted.isConnected,
    "Reopening also releases the previous closing frame"
  );
  await UrlbarTestUtils.openTrustPanel(win);
  Assert.ok(!panel(win));
  Assert.equal(win.document.getElementById("trustpanel-popup").state, "open");
  await UrlbarTestUtils.closeTrustPanel(win);

  await openAtlas(win);
  const popup = win.PopupNotifications.panel;
  const shown = BrowserTestUtils.waitForEvent(popup, "popupshown");
  const permission = SpecialPowers.spawn(
    browser,
    [],
    () =>
      new Promise(resolve =>
        content.navigator.geolocation.getCurrentPosition(
          () => resolve(0),
          error => resolve(error.code)
        )
      )
  );
  await shown;
  Assert.ok(!panel(win));
  Assert.equal(
    win.PopupNotifications.getNotification("geolocation").anchorElement.id,
    "geo-notification-icon"
  );
  const hidden = BrowserTestUtils.waitForEvent(popup, "popuphidden");
  popup.querySelector(".popup-notification-secondary-button").click();
  await hidden;
  Assert.equal(await permission, 1);

  await openAtlas(win);
  win.document.getElementById("Browser:OpenLocation").doCommand();
  await TestUtils.waitForCondition(() => nativeBar.focused);
  Assert.ok(!panel(win));
  Assert.equal(win.gURLBar, nativeBar);
  await BrowserTestUtils.closeWindow(win);
});

add_task(async function test_atlas_direction_and_dpi() {
  await SpecialPowers.pushPrefEnv({
    set: [
      ["intl.l10n.pseudo", "bidi"],
      ["layout.css.devPixelsPerPx", "1.25"],
    ],
  });
  let win;
  try {
    win = await atlasWindow();
    const atlas = await openAtlas(win);
    const bounds = atlas.getBoundingClientRect();
    Assert.equal(win.devicePixelRatio, 1.25);
    Assert.equal(win.getComputedStyle(atlas).direction, "rtl");
    Assert.ok(win.gNavToolbox.hasAttribute("data-zoar-tab-strip-hidden"));
    Assert.ok(win.document.getElementById("TabsToolbar").collapsed);
    Assert.ok(bounds.left >= 0 && bounds.right <= win.innerWidth);
    Assert.equal(
      win.document.activeElement,
      atlas.querySelector(".zoar-atlas-workspace")
    );
  } finally {
    if (win && !win.closed) {
      await BrowserTestUtils.closeWindow(win);
    }
    await SpecialPowers.popPrefEnv();
  }
});

add_task(async function test_atlas_black_shell_narrow_and_accessibility() {
  const win = await atlasWindow();
  const original = Services.prefs.getStringPref("extensions.activeThemeID");
  registerCleanupFunction(async () => {
    await (await AddonManager.getAddonByID(original)).enable();
  });
  for (const theme of ["light", "dark"]) {
    await (
      await AddonManager.getAddonByID(
        "firefox-compact-" + theme + "@mozilla.org"
      )
    ).enable();
    await TestUtils.waitForCondition(() => toggle(win));
    await SimpleTest.promiseFocus(win);
    win.gBrowser.selectedBrowser.focus();
    const bar = win.gURLBar;
    await TestUtils.waitForCondition(() => !bar.hasAttribute("open"));
    Assert.equal(
      win.getComputedStyle(
        win.document.getElementById("zoar-flex-island-surface")
      ).backgroundColor,
      "rgb(11, 11, 13)",
      theme
    );
    Assert.equal(
      win.getComputedStyle(bar.inputField).color,
      "rgb(253, 251, 255)",
      theme
    );
  }
  win.resizeTo(660, 650);
  await TestUtils.waitForCondition(() => Math.abs(win.outerWidth - 660) <= 10);
  await SpecialPowers.pushPrefEnv({ set: [["ui.prefersReducedMotion", 1]] });
  try {
    const atlas = await openAtlas(win);
    const bounds = atlas.getBoundingClientRect();
    Assert.ok(bounds.left >= 0 && bounds.right <= win.innerWidth);
    Assert.equal(win.getComputedStyle(atlas).animationName, "none");
    await SpecialPowers.pushPrefEnv({ set: [["ui.useAccessibilityTheme", 1]] });
    try {
      await TestUtils.waitForCondition(() => !toggle(win));
      Assert.ok(!panel(win));
      Assert.ok(win.document.getElementById("TabsToolbar"));
      Assert.ok(ZoarWindow.getCommands(win).getSnapshot().graph);
    } finally {
      await SpecialPowers.popPrefEnv();
    }
    await TestUtils.waitForCondition(() => toggle(win));
    const privateWin = await atlasWindow({ private: true });
    Assert.ok(!toggle(privateWin));
    await BrowserTestUtils.closeWindow(privateWin);
  } finally {
    await SpecialPowers.popPrefEnv();
    await BrowserTestUtils.closeWindow(win);
  }
});
