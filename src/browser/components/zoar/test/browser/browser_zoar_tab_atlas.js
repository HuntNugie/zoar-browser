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
  await TestUtils.waitForCondition(
    () =>
      panel(win) === atlas &&
      atlas.getAnimations().every(
        animation => !animation.pending && animation.playState !== "running"
      ),
    "The Atlas stays open and its opening animations settle"
  );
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

add_task(async function test_cached_favicons_keep_atlas_cards_and_lazy_tabs() {
  const win = await atlasWindow();
  const browser = win.gBrowser;
  const iconA = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAFklEQVR4nGPYIiJJEmIY1TCqYfhqAAA6R+EBlcQgFQAAAABJRU5ErkJggg==";
  const iconB = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAFklEQVR4nGNQKEshCTGMahjVMHw1AAClcvoBbc/zsgAAAABJRU5ErkJggg==";
  const tab = await BrowserTestUtils.openNewForegroundTab(browser, secureFixture);
  const tabId = await ownedTabId(win, tab);
  browser.pinTab(tab);
  browser.setIcon(tab, iconA);
  const lazy = browser.addWebTab(lazyURL, { createLazyBrowser: true });
  const lazyId = await ownedTabId(win, lazy);
  browser.setIcon(lazy, iconB);
  const initialRequests = requests;
  try {
    const atlas = await openAtlas(win);
    const byId = id => atlas.querySelector(`[data-atlas-tab="${id}"]`);
    const loadedImage = (id, source) => {
      const img = byId(id)?.querySelector("img");
      return img?.getAttribute("src") === source && img.naturalWidth > 0 ? img : null;
    };
    const pinnedImage = await TestUtils.waitForCondition(() => loadedImage(tabId, iconA));
    await TestUtils.waitForCondition(() => loadedImage(lazyId, iconB));
    const pinnedCard = byId(tabId);
    browser.setIcon(tab, iconB);
    await TestUtils.waitForCondition(() => loadedImage(tabId, iconB));
    Assert.equal(byId(tabId), pinnedCard, "Icon changes reuse the existing card");
    Assert.equal(loadedImage(tabId, iconB), pinnedImage, "The image node is reused");
    browser.setIcon(tab, "");
    await TestUtils.waitForCondition(() => !pinnedImage.hasAttribute("src"));
    Assert.ok(pinnedImage.hidden, "The themed fallback is visible when the favicon is cleared");
    Assert.ok(lazy.hasAttribute("pending"), "Atlas leaves the lazy tab pending");
    Assert.equal(requests, initialRequests, "Atlas made no request to the lazy tab fixture");
  } finally {
    await BrowserTestUtils.closeWindow(win);
  }
});

add_task(async function test_atlas_folder_icon_editor_keeps_draft_and_stores_pixels() {
  const win = await atlasWindow();
  const commands = ZoarWindow.getCommands(win);
  const initial = commands.getSnapshot();
  const { id } = await execute(win, {
    type: "folder.create",
    workspaceId: initial.selectedWorkspaceId,
    parentId: null,
    name: "Icon fixture",
    position: { x: 0, y: 0 },
    order: 0,
  }, "committed");
  const atlas = await openAtlas(win);
  const folder = () => commands.getSnapshot().graph.folders.find(row => row.id === id);
  const chooseMode = (editor, value) => {
    const select = editor.elements.namedItem("iconType");
    select.value = value;
    select.dispatchEvent(new win.Event("change", { bubbles: true }));
  };
  const openEditor = async () => {
    atlas.querySelector(`[data-atlas-edit-id="${id}"]`).click();
    const action = atlas.querySelector('[data-atlas-operation="folder.setIcon"]');
    action.click();
    await win.document.l10n.translateFragment(atlas);
    return atlas.querySelector(".zoar-atlas-editor");
  };
  const { FileUtils } = ChromeUtils.importESModule("resource://gre/modules/FileUtils.sys.mjs");
  const path = await IOUtils.createUniqueFile(PathUtils.tempDir, "zoar-folder-icon.png");
  const bytes = Uint8Array.fromBase64("iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAFklEQVR4nGNQKEshCTGMahjVMHw1AAClcvoBbc/zsgAAAABJRU5ErkJggg==");
  const picker = SpecialPowers.MockFilePicker;
  picker.init();
  try {
    let editor = await openEditor();
    chooseMode(editor, "emoji");
    const input = editor.elements.namedItem("emoji");
    input.value = "🌿";
    input.dispatchEvent(new win.Event("input", { bubbles: true }));
    win.gBrowser.setIcon(win.gBrowser.selectedTab, "chrome://branding/content/zoar-hidden-path-color.svg");
    await new Promise(resolve => win.requestAnimationFrame(() => win.requestAnimationFrame(resolve)));
    Assert.equal(atlas.querySelector(".zoar-atlas-editor input[name=emoji]"), input, "A native tab change reuses the icon draft");
    Assert.equal(editor.querySelector(".zoar-atlas-icon-preview span").textContent, "🌿");
    editor.querySelector("[data-atlas-apply]").click();
    await TestUtils.waitForCondition(() => folder().icon === "emoji:🌿");

    editor = await openEditor();
    chooseMode(editor, "image");
    await IOUtils.writeUTF8(path, '<svg xmlns="http://www.w3.org/2000/svg"/>');
    picker.setFiles([new FileUtils.File(path)]);
    let nativeButton = editor.querySelector(".zoar-atlas-file-button");
    click(win, nativeButton);
    await TestUtils.waitForCondition(() => atlas.querySelector('[data-l10n-id="zoar-atlas-feedback-folder-image"]'));
    Assert.equal(folder().icon, "emoji:🌿", "Unsupported files never change a saved icon");

    await IOUtils.write(path, bytes);
    picker.setFiles([new FileUtils.File(path)]);
    picker.showCallback = () => {
      win.document.getElementById("PanelUI-menu-button").focus();
      return Ci.nsIFilePicker.returnOK;
    };
    nativeButton = editor.querySelector(".zoar-atlas-file-button");
    click(win, nativeButton);
    await TestUtils.waitForCondition(() => editor.querySelector("canvas"), "The selected PNG appears in the preview");
    Assert.equal(panel(win), atlas, "Native picker focus transitions keep Atlas open");
    editor.querySelector("[data-atlas-cancel]").click();
    Assert.equal(folder().icon, "emoji:🌿", "Cancel keeps the saved emoji");

    editor = await openEditor();
    chooseMode(editor, "image");
    click(win, editor.querySelector(".zoar-atlas-file-button"));
    await TestUtils.waitForCondition(() => editor.querySelector("canvas"));
    editor.querySelector("[data-atlas-apply]").click();
    await TestUtils.waitForCondition(() => folder().icon?.startsWith("rgba:"));
    const persisted = await IOUtils.readJSON(
      PathUtils.join(PathUtils.profileDir, "zoar-workspaces.json")
    );
    Assert.ok(
      persisted.folders.find(row => row.id === id).icon === folder().icon,
      "The normalized icon is persisted"
    );
    Assert.ok(!JSON.stringify(persisted).includes(path), "The source path is never saved");
    const tile = atlas.querySelector(`[data-atlas-folder="${id}"] canvas`);
    Assert.equal(tile.width, 24, "Folder cards use normalized pixels");
    Assert.equal(folder().workspaceId, initial.selectedWorkspaceId);
    Assert.equal(folder().name, "Icon fixture");

    editor = await openEditor();
    chooseMode(editor, "default");
    editor.querySelector("[data-atlas-apply]").click();
    await TestUtils.waitForCondition(() => !Object.hasOwn(folder(), "icon"));
    Assert.ok(panel(win), "Reset preserves the folder and the open Atlas");
  } finally {
    picker.cleanup();
    await IOUtils.remove(path, { ignoreAbsent: true });
    if (folder()) {
      await execute(win, { type: "folder.delete", folderId: id, confirmed: true, rehome: "parent" }, "committed");
    }
    await BrowserTestUtils.closeWindow(win);
  }
});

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
      Assert.equal(
        opened.querySelector("[aria-current=location]")?.dataset.atlasFolder,
        nestedId,
        "Reopening Atlas reveals the selected tab's nested folder"
      );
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

add_task(async function test_atlas_window_lifecycle_with_motion() {
  // Set the mode for this test so the runner's desktop accessibility
  // preference cannot change which lifecycle path it exercises.
  await SpecialPowers.pushPrefEnv({ set: [["ui.prefersReducedMotion", 0]] });
  let win;
  try {
    win = await atlasWindow();
    const atlas = await openAtlas(win);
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
  } finally {
    try {
      if (win && !win.closed) {
        await BrowserTestUtils.closeWindow(win);
      }
    } finally {
      await SpecialPowers.popPrefEnv();
    }
  }
});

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
    EventUtils.synthesizeKey("KEY_Escape", {}, win);
    Assert.ok(!atlas.isConnected, "Reduced motion removes the Atlas immediately");
    Assert.ok(
      !win.document.querySelector("[data-atlas-closing]"),
      "Reduced motion leaves no animated closing surface"
    );
    Assert.equal(win.document.activeElement, toggle(win));
    await openAtlas(win);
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
    Assert.ok(toggle(privateWin), "Private navigation has an independent toolbar button");
    Assert.equal(ZoarWindow.getWorkspaceRepository(privateWin), null);
    await BrowserTestUtils.closeWindow(privateWin);
  } finally {
    await SpecialPowers.popPrefEnv();
    await BrowserTestUtils.closeWindow(win);
  }
});

add_task(
  async function test_atlas_r2_hierarchy_states_glass_and_compact_toolbar() {
    const win = await atlasWindow();
    const gBrowser = win.gBrowser;
    const initial = gBrowser.selectedTab;
    try {
      const { id: wsId } = await execute(
        win,
        {
          type: "workspace.create",
          name: "Product Studio",
          color: "#7354b1",
          order: 30,
        },
        "committed"
      );
      const { id: parentId } = await execute(
        win,
        {
          type: "folder.create",
          workspaceId: wsId,
          parentId: null,
          name: "Design Systems",
          position: { x: 0, y: 0 },
          order: 0,
        },
        "committed"
      );
      const { id: childId } = await execute(
        win,
        {
          type: "folder.create",
          workspaceId: wsId,
          parentId: parentId,
          name: "Foundations with a long nested folder label",
          position: { x: 0, y: 0 },
          order: 0,
        },
        "committed"
      );
      const { id: grandChildId } = await execute(
        win,
        {
          type: "folder.create",
          workspaceId: wsId,
          parentId: childId,
          name: "Tokens and motion specification folder",
          position: { x: 0, y: 0 },
          order: 0,
        },
        "committed"
      );
      const { id: pinnedOnlyFolderId } = await execute(
        win,
        {
          type: "folder.create",
          workspaceId: wsId,
          parentId: null,
          name: "Pinned Only Folder",
          position: { x: 0, y: 0 },
          order: 1,
        },
        "committed"
      );

      // Pinned tab assigned to Pinned Only Folder: must NOT inflate its folder count.
      const pinnedTab = await BrowserTestUtils.openNewForegroundTab(
        gBrowser,
        secureFixture + "?r2=pinned"
      );
      const pinnedId = await ownedTabId(win, pinnedTab);
      await execute(win, {
        type: "tab.move",
        tabId: pinnedId,
        workspaceId: wsId,
        folderId: pinnedOnlyFolderId,
      });
      gBrowser.pinTab(pinnedTab);

      // Background loaded tab as loose tab at Product Studio root.
      const loadedTab = await BrowserTestUtils.openNewForegroundTab(
        gBrowser,
        secureFixture + "?r2=loaded"
      );
      const loadedId = await ownedTabId(win, loadedTab);
      await execute(win, {
        type: "tab.move",
        tabId: loadedId,
        workspaceId: wsId,
        folderId: null,
      });

      // Active tab at Product Studio root.
      const activeTab = await BrowserTestUtils.openNewForegroundTab(
        gBrowser,
        secureFixture + "?r2=active"
      );
      const activeId = await ownedTabId(win, activeTab);
      await execute(win, {
        type: "tab.move",
        tabId: activeId,
        workspaceId: wsId,
        folderId: null,
      });

      // Single unloaded tab inside grandchild folder.
      const lazyTargetURL = lazyURL + "?r2-single";
      const lazyTab = gBrowser.addWebTab(lazyTargetURL, {
        createLazyBrowser: true,
        lazyTabTitle: "Single Lazy Reference",
      });
      let lazyInsertions = 0;
      lazyTab.addEventListener("TabBrowserInserted", () => lazyInsertions++);
      const requestsBefore = requests;
      const lazyId = await TestUtils.waitForCondition(
        () =>
          ZoarWindow.getTabRegistry(win)
            .getSnapshot()
            .tabs.find(row => row.url === lazyTargetURL)?.persistentId
      );
      await execute(win, {
        type: "tab.move",
        tabId: lazyId,
        workspaceId: wsId,
        folderId: grandChildId,
      });

      win.resizeTo(1280, 740);
      await TestUtils.waitForCondition(() => win.innerWidth >= 1200);
      const atlas = await openAtlas(win);
      await chooseWorkspace(win, atlas, wsId);
      await win.document.l10n.translateFragment(atlas);

      // Workspace label must not truncate prematurely when ample space exists.
      const wsLabel = atlas.querySelector(".zoar-atlas-workspace bdi");
      Assert.lessOrEqual(
        wsLabel.scrollWidth,
        wsLabel.clientWidth + 1,
        "Short workspace name fits without premature ellipsis"
      );

      // Liquid Glass translucent surface & reduced-transparency fallback.
      const glassBg = InspectorUtils.colorToRGBA(
        win.getComputedStyle(atlas).backgroundColor
      );
      Assert.ok(
        glassBg.a > 0.7 && glassBg.a < 0.95,
        "Atlas uses balanced translucent Liquid Glass surface"
      );
      Assert.stringContains(
        win.getComputedStyle(atlas).backdropFilter,
        "blur(",
        "Atlas applies CSS backdrop-filter blur"
      );

      // Folder subfolder visual distinction and accurate counts.
      const parentCard = await TestUtils.waitForCondition(() =>
        card(atlas, "Design Systems")
      );
      Assert.ok(
        parentCard.hasAttribute("data-has-subfolders"),
        "Folder with subfolders carries data-has-subfolders"
      );
      Assert.ok(
        parentCard.querySelector(".zoar-atlas-folder-icon[data-nested]"),
        "Folder with subfolders uses stacked Lucide folders icon"
      );
      Assert.stringContains(
        parentCard.querySelector(".zoar-atlas-card-location").textContent,
        "1 folder · 1 tab",
        "Parent folder displays accurate subfolder and non-pinned tab counts"
      );

      // Pinned-only folder does not show contradictory count.
      const pinnedOnlyCard = card(atlas, "Pinned Only Folder");
      Assert.ok(
        pinnedOnlyCard.hasAttribute("data-empty-folder"),
        "Folder containing only hoisted pinned tab is marked empty"
      );
      Assert.equal(
        pinnedOnlyCard.querySelector(".zoar-atlas-card-location").textContent,
        "Empty",
        "Pinned-only folder count does not contradict its folder contents"
      );

      // Native tab states: Active vs Loaded at root.
      const activeCard = atlas.querySelector(`[data-atlas-tab="${activeId}"]`);
      const loadedCard = atlas.querySelector(`[data-atlas-tab="${loadedId}"]`);
      Assert.ok(!activeCard.querySelector('[data-atlas-state="selected"]').hidden);
      Assert.ok(activeCard.querySelector('[data-atlas-state="loaded"]').hidden);
      Assert.ok(!loadedCard.querySelector('[data-atlas-state="loaded"]').hidden);
      Assert.ok(loadedCard.querySelector('[data-atlas-state="selected"]').hidden);
      Assert.ok(
        loadedCard.querySelector('[data-atlas-state="loaded"]').title,
        "Loaded badge provides an accessible tooltip"
      );

      // Drill down 3 levels and verify single-line breadcrumb + compact single-tab card.
      await openFolder(win, atlas, parentCard);
      await openFolder(
        win,
        atlas,
        await TestUtils.waitForCondition(() =>
          card(atlas, "Foundations with a long nested folder label")
        )
      );
      await openFolder(
        win,
        atlas,
        await TestUtils.waitForCondition(() =>
          card(atlas, "Tokens and motion specification folder")
        )
      );
      await win.document.l10n.translateFragment(atlas);
      const crumbs = [...atlas.querySelectorAll(".zoar-atlas-crumb")];
      Assert.equal(crumbs.length, 4, "Four breadcrumb segments are present");
      const crumbRows = new Set(
        crumbs.map(node => Math.round(node.getBoundingClientRect().top))
      );
      Assert.equal(crumbRows.size, 1, "Long breadcrumbs stay on a single line");

      const singleCard = atlas.querySelector(`[data-atlas-tab="${lazyId}"]`);
      const singleWidth = singleCard.getBoundingClientRect().width;
      Assert.less(
        singleWidth,
        260,
        "Single tab card preserves grid card proportions instead of stretching full width"
      );
      const unloadedBadge = singleCard.querySelector(
        '[data-atlas-state="unloaded"]'
      );
      Assert.ok(!unloadedBadge.hidden, "Unloaded state is visible");
      Assert.ok(unloadedBadge.title, "Unloaded state provides a tooltip");
      Assert.equal(lazyInsertions, 0, "Passive Atlas browsing does not insert lazy tab");
      Assert.equal(requests, requestsBefore, "No passive document requests occurred");

      // Reduced transparency fallback returns solid surface.
      await SpecialPowers.pushPrefEnv({
        set: [["ui.prefersReducedTransparency", 1]],
      });
      try {
        await TestUtils.waitForCondition(
          () => win.getComputedStyle(atlas).backdropFilter === "none",
          "Reduced transparency disables backdrop blur"
        );
        const solidBg = InspectorUtils.colorToRGBA(
          win.getComputedStyle(atlas).backgroundColor
        );
        Assert.equal(solidBg.a, 1, "Reduced transparency uses a solid surface");
      } finally {
        await SpecialPowers.popPrefEnv();
      }

      // Compact 500px window: Flex Island keeps Atlas button inside shell without colliding with Settings.
      win.resizeTo(500, 700);
      await TestUtils.waitForCondition(() => win.innerWidth <= 510);
      const islandRect = win.document
        .getElementById("zoar-flex-island-surface")
        .getBoundingClientRect();
      const atlasBtnRect = toggle(win).getBoundingClientRect();
      const panelBtnRect = win.document
        .getElementById("PanelUI-button")
        .getBoundingClientRect();
      Assert.ok(
        atlasBtnRect.left >= islandRect.left - 1 &&
          atlasBtnRect.right <= islandRect.right + 1,
        "At 500px, Tab Atlas button stays inside Flex Island"
      );
      Assert.lessOrEqual(
        atlasBtnRect.right,
        panelBtnRect.left + 1,
        "At 500px, Tab Atlas button does not collide with Settings button"
      );

      gBrowser.selectedTab = initial;
    } finally {
      await BrowserTestUtils.closeWindow(win);
    }
  }
);

add_task(async function test_atlas_reveals_selected_tab_across_moves() {
  const win = await atlasWindow();
  win.resizeTo(1160, 670);
  await TestUtils.waitForCondition(() => win.innerWidth >= 1050);
  const browser = win.gBrowser;
  const commands = ZoarWindow.getCommands(win);
  const originalWorkspace = commands.getSnapshot().selectedWorkspaceId;
  const { id: workspaceId } = await execute(win, {
    type: "workspace.create",
    name: "Reveal workspace",
    color: "#6750aa",
    order: 12,
  }, "committed");
  const createFolder = async (name, parentId = null) =>
    (await execute(win, {
      type: "folder.create",
      name,
      parentId,
      workspaceId,
      order: 0,
      position: { x: 0, y: 0 },
    }, "committed")).id;
  const parentId = await createFolder("Reveal parent");
  const childId = await createFolder("Reveal child", parentId);
  const deepestId = await createFolder("Reveal deepest", childId);
  const active = await BrowserTestUtils.openNewForegroundTab(
    browser,
    secureFixture + "?active-reveal"
  );
  const tabId = await ownedTabId(win, active);
  const move = (destination, folderId) =>
    execute(win, { type: "tab.move", tabId, workspaceId: destination, folderId });
  await move(workspaceId, deepestId);
  await execute(win, {
    type: "tab.setPosition",
    tabId,
    position: { x: 1, y: 24 },
  });
  const pending = browser.addWebTab(lazyURL + "?reveal-pending", {
    createLazyBrowser: true,
  });
  await execute(win, {
    type: "tab.move",
    tabId: await TestUtils.waitForCondition(
      () => commands.getSnapshot().tabs.find(row => row.url === lazyURL + "?reveal-pending")?.persistentId
    ),
    workspaceId,
    folderId: deepestId,
  });
  const initialRequests = requests;

  for (const reducedMotion of [0, 1]) {
    await SpecialPowers.pushPrefEnv({
      set: [["ui.prefersReducedMotion", reducedMotion]],
    });
    try {
      await TestUtils.waitForCondition(
        () =>
          win.matchMedia("(prefers-reduced-motion: reduce)").matches ===
          Boolean(reducedMotion),
        "The requested motion preference is active"
      );
      const atlas = await openAtlas(win);
      const highlighted = atlas.querySelector(`[data-atlas-tab="${tabId}"][aria-current="true"]`);
      Assert.ok(highlighted, "Selected card is accessible and highlighted");
      Assert.deepEqual(
        [...atlas.querySelectorAll(".zoar-atlas-crumb")].map(node => node.dataset.atlasFolder),
        ["", parentId, childId, deepestId],
        "Atlas opens with the complete active tab breadcrumb"
      );
      Assert.equal(commands.getSnapshot().selectedWorkspaceId, originalWorkspace,
        "Revealing a tab does not persist a workspace change");
      const scroller = atlas.querySelector(".zoar-atlas-scroll");
      const insideViewport = () => {
        const bounds = highlighted.getBoundingClientRect();
        const viewport = scroller.getBoundingClientRect();
        return scroller.scrollTop > 0 && bounds.top >= viewport.top &&
          bounds.bottom <= viewport.bottom + 1;
      };
      await TestUtils.waitForCondition(insideViewport, "The off-screen selected card scrolls into view");
      const parent = atlas.querySelector(`.zoar-atlas-crumb[data-atlas-folder="${childId}"]`);
      await openFolder(win, atlas, parent);
      Assert.ok(!highlighted.isConnected, "The parent folder can be browsed normally");
      await openFolder(win, atlas, atlas.querySelector(".zoar-atlas-crumb[data-atlas-folder='']"));
      Assert.ok(atlas.querySelector(`.zoar-atlas-card[data-atlas-folder="${parentId}"]`));
      await chooseWorkspace(win, atlas, originalWorkspace);
      await TestUtils.waitForCondition(
        () => !atlas.querySelector(`.zoar-atlas-card[data-atlas-folder="${parentId}"]`),
        "The workspace picker can return to the stored workspace"
      );
      EventUtils.synthesizeKey("KEY_Escape", {}, win);
      await TestUtils.waitForCondition(() => !panel(win));
    } finally {
      await SpecialPowers.popPrefEnv();
    }
  }

  const atlas = await openAtlas(win);
  await move(workspaceId, parentId);
  await TestUtils.waitForCondition(
    () => atlas.querySelector("[aria-current=location]")?.dataset.atlasFolder === parentId,
    "The visible location follows an active tab moved within its workspace"
  );
  await move(originalWorkspace, null);
  await TestUtils.waitForCondition(
    () => !atlas.querySelector("[aria-current=location]") ||
      atlas.querySelector("[aria-current=location]").dataset.atlasFolder === "",
    "Moving the active tab out of its folder reveals the new workspace root"
  );
  Assert.ok(atlas.querySelector(`[data-atlas-tab="${tabId}"][aria-current="true"]`));
  EventUtils.synthesizeKey("KEY_Escape", {}, win);
  await TestUtils.waitForCondition(() => !panel(win));
  const reopened = await openAtlas(win);
  Assert.ok(reopened.querySelector(`[data-atlas-tab="${tabId}"][aria-current="true"]`));
  Assert.ok(!pending.linkedPanel, "The saved tab was never loaded by Atlas");
  Assert.equal(requests, initialRequests, "No requests were made for the saved tab");
  await BrowserTestUtils.closeWindow(win);
});
