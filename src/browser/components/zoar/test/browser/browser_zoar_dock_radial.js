/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

const { ZoarWindow } = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/ZoarWindow.sys.mjs"
);
const { HttpServer } = ChromeUtils.importESModule(
  "resource://testing-common/httpd.sys.mjs"
);

let baseUrl;
let docRequests = 0;

add_setup(function () {
  const server = new HttpServer();
  server.registerPrefixHandler("/nav/", (request, response) => {
    docRequests++;
    const name = request.path.slice("/nav/".length) || "page";
    response.setHeader("Content-Type", "text/html; charset=utf-8");
    response.write(`<!doctype html><title>${name}</title><h1>${name}</h1>`);
  });
  server.start(-1);
  // eslint-disable-next-line sdl/no-insecure-url
  baseUrl = `http://localhost:${server.identity.primaryPort}/nav/`;
  registerCleanupFunction(() => new Promise(resolve => server.stop(resolve)));
});

async function openNavWindow(width = 1100, height = 740) {
  const win = await BrowserTestUtils.openNewBrowserWindow();
  registerCleanupFunction(async () => {
    if (!win.closed) {
      await BrowserTestUtils.closeWindow(win);
    }
  });
  win.resizeTo(width, height);
  await TestUtils.waitForCondition(() => win.innerWidth >= 800);
  await TestUtils.waitForCondition(() =>
    win.document.getElementById("zoar-atlas-button")
  );
  await SimpleTest.promiseFocus(win);
  return { win, commands: ZoarWindow.getCommands(win) };
}

function exec(ctx, type, fields) {
  return ctx.commands.execute({
    type,
    expectedRevision: ctx.commands.getSnapshot().graphRevision,
    ...fields,
  });
}

async function addLazyTab(ctx, slug, title) {
  const url = baseUrl + slug;
  const tab = ctx.win.gBrowser.addWebTab(url, {
    createLazyBrowser: true,
    lazyTabTitle: title,
  });
  const id = await TestUtils.waitForCondition(
    () =>
      ctx.commands
        .getSnapshot()
        .tabs.find(row => row.url === url && row.membership)?.persistentId
  );
  return { tab, id, url };
}

async function addLoadedTab(ctx, slug, title) {
  const url = baseUrl + slug;
  const tab = await BrowserTestUtils.openNewForegroundTab(ctx.win.gBrowser, url);
  const id = await TestUtils.waitForCondition(
    () =>
      ctx.commands
        .getSnapshot()
        .tabs.find(row => row.url === url && row.membership)?.persistentId
  );
  return { tab, id, url, title };
}

function focusChrome(win) {
  win.document.getElementById("zoar-atlas-button").focus();
}

add_task(async function test_pinned_only_icon_dock_and_manage_pinned_tabs() {
  const ctx = await openNavWindow();
  const ws = ctx.commands.getSnapshot().selectedWorkspaceId;
  await exec(ctx, "folder.create", {
    workspaceId: ws,
    parentId: null,
    name: "Backend",
    position: { x: 2, y: 1 },
    order: 0,
  });

  const favTab = await addLoadedTab(ctx, "fav-docs", "Vue Docs");
  await exec(ctx, "tab.setFavorite", { tabId: favTab.id, favorite: true });
  const ordinaryTab = await addLoadedTab(ctx, "ordinary-notes", "Design Notes");
  const lazyTab = await addLazyTab(ctx, "lazy-spec", "Unloaded Spec");

  // Assign a safe cached raster data:image favicon (matching Firefox FaviconUtils security policy).
  const safeDataIcon =
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
  ordinaryTab.tab.setAttribute("image", safeDataIcon);

  let lazyInsertions = 0;
  lazyTab.tab.addEventListener("TabBrowserInserted", () => lazyInsertions++);
  const docsBefore = docRequests;

  // Hidden when unused.
  Assert.ok(
    !ctx.win.document.getElementById("zoar-dynamic-dock"),
    "Dynamic Dock is absent from DOM when closed"
  );

  // 1. Open explicitly via Alt+Shift+D with ZERO pinned tabs -> compact empty state + far-right Settings!
  focusChrome(ctx.win);
  EventUtils.synthesizeKey("D", { altKey: true, shiftKey: true }, ctx.win);
  const dock = await TestUtils.waitForCondition(() =>
    ctx.win.document.getElementById("zoar-dynamic-dock")
  );
  Assert.equal(
    dock.querySelectorAll("[data-dock-tab]").length,
    0,
    "Zero pinned tabs: no unpinned favorite, recent, or folder fallback items in Dock"
  );
  Assert.ok(
    !dock.querySelector(".zoar-dock-empty").hidden,
    "Compact empty state shown when no tabs are pinned"
  );
  const settingsBtn = dock.querySelector("[data-dock-manage]");
  Assert.ok(settingsBtn, "Dedicated Manage Pinned Tabs Settings button present on far right");
  Assert.equal(settingsBtn.getAttribute("aria-expanded"), "false");

  // 2. Open Manage Pinned Tabs from Settings button (even when zero pinned tabs!).
  settingsBtn.click();
  const manager = await TestUtils.waitForCondition(
    () => !dock.querySelector("#zoar-dock-manager")?.hidden && dock.querySelector("#zoar-dock-manager")
  );
  Assert.equal(settingsBtn.getAttribute("aria-expanded"), "true");
  const searchInput = manager.querySelector("#zoar-dock-manage-search");
  Assert.equal(
    ctx.win.document.activeElement,
    searchInput,
    "Opening Manage Pinned Tabs moves focus to local search field"
  );
  Assert.greaterOrEqual(
    manager.querySelectorAll("[data-dock-manage-tab]").length,
    4,
    "Manage Pinned Tabs lists all actual open tabs in current window"
  );

  // 3. Local metadata-only search filters open tabs without network requests.
  searchInput.value = "Unloaded Spec";
  searchInput.dispatchEvent(new ctx.win.InputEvent("input", { bubbles: true }));
  Assert.equal(
    manager.querySelectorAll("[data-dock-manage-tab]").length,
    1,
    "Local search filters down to matching open tab"
  );
  Assert.equal(
    manager.querySelector("[data-dock-manage-tab]").dataset.dockManageTab,
    lazyTab.id
  );
  Assert.equal(docRequests, docsBefore, "Local search makes zero network requests");

  // 4. Pin pending/unloaded tab via Manage Pinned Tabs -> ZERO browser insertion, ZERO selection change, ZERO duplicates!
  const tabsBeforePin = ctx.win.gBrowser.tabs.length;
  const activeBeforePin = ctx.win.gBrowser.selectedTab;
  const lazyMembershipBefore = ctx.commands
    .getSnapshot()
    .tabs.find(t => t.persistentId === lazyTab.id)?.membership;
  manager.querySelector(`[data-dock-manage-tab="${lazyTab.id}"]`).click();
  await TestUtils.waitForCondition(
    () =>
      lazyTab.tab.pinned &&
      dock.querySelector(`[data-dock-tab="${lazyTab.id}"]`) &&
      manager
        .querySelector(`[data-dock-manage-tab="${lazyTab.id}"]`)
        ?.getAttribute("aria-checked") === "true"
  );
  Assert.ok(
    !lazyTab.tab.linkedPanel && lazyInsertions === 0,
    "Pinning a pending tab via Manage Pinned Tabs does NOT wake or load it"
  );
  Assert.equal(ctx.win.gBrowser.tabs.length, tabsBeforePin, "Pinning does not duplicate tabs");
  Assert.equal(ctx.win.gBrowser.selectedTab, activeBeforePin, "Pinning does not change active tab");
  Assert.equal(
    ctx.commands.getSnapshot().tabs.find(t => t.persistentId === lazyTab.id)
      ?.membership?.workspaceId,
    lazyMembershipBefore.workspaceId,
    "Pinning preserves workspace membership"
  );

  // 5. Clear search and pin ordinaryTab (with safe favicon) via Manage Pinned Tabs.
  searchInput.value = "";
  searchInput.dispatchEvent(new ctx.win.InputEvent("input", { bubbles: true }));
  manager.querySelector(`[data-dock-manage-tab="${ordinaryTab.id}"]`).click();
  await TestUtils.waitForCondition(
    () =>
      ordinaryTab.tab.pinned &&
      dock.querySelector(`[data-dock-tab="${ordinaryTab.id}"]`)
  );

  // 6. Verify Escape closes Manage Pinned Tabs FIRST and returns focus to Settings button!
  EventUtils.synthesizeKey("KEY_Escape", {}, ctx.win);
  await TestUtils.waitForCondition(() => manager.hidden);
  Assert.ok(
    ctx.win.document.getElementById("zoar-dynamic-dock"),
    "First Escape closes Manage Pinned Tabs while keeping Dynamic Dock open"
  );
  Assert.equal(
    ctx.win.document.activeElement,
    settingsBtn,
    "Closing Manage Pinned Tabs restores focus to Settings control"
  );
  Assert.equal(
    manager.children.length,
    0,
    "Manage Pinned Tabs DOM is released when closed"
  );

  // 7. Verify icon-only default appearance & native pin order (lazyTab pinned first, then ordinaryTab).
  const dockTiles = [...dock.querySelectorAll("[data-dock-tab]")];
  Assert.deepEqual(
    dockTiles.map(n => n.dataset.dockTab),
    [lazyTab.id, ordinaryTab.id],
    "Dock shows ONLY native pinned tabs in native pin order (unpinned favorite & folders excluded)"
  );
  Assert.ok(
    !dock.querySelector(`[data-dock-tab="${favTab.id}"]`),
    "Unpinned favorite tab is NOT in Dynamic Dock"
  );
  const ordinaryTile = dock.querySelector(`[data-dock-tab="${ordinaryTab.id}"]`);
  const lazyTile = dock.querySelector(`[data-dock-tab="${lazyTab.id}"]`);
  Assert.equal(
    ordinaryTile.textContent.trim(),
    "",
    "Icon-only pinned tile renders zero permanent text"
  );
  Assert.ok(
    ordinaryTile.querySelector("img.zoar-dock-favicon"),
    "Safe cached website favicon rendered as image"
  );
  Assert.ok(
    lazyTile.querySelector('.zoar-dock-icon[data-dock-glyph="globe"]'),
    "Missing favicon uses local Lucide globe fallback"
  );
  Assert.ok(
    lazyTile.querySelector('[data-dock-badge="unloaded"]'),
    "Unloaded pinned tab shows minimal unloaded corner indicator"
  );
  Assert.ok(
    lazyTile.getAttribute("aria-label").includes("Unloaded Spec"),
    "Icon has full accessible name even when tooltip is hidden"
  );

  // 8. Verify hover AND keyboard-focus tooltip (passive, zero pending-tab load!).
  const tooltip = dock.querySelector("#zoar-dock-tooltip");
  Assert.ok(tooltip.hidden, "Tooltip is hidden before hover or focus");
  lazyTile.dispatchEvent(new ctx.win.PointerEvent("pointerover", { bubbles: true }));
  Assert.ok(!tooltip.hidden, "Tooltip appears on pointer hover");
  Assert.equal(
    tooltip.querySelector(".zoar-dock-tooltip-title").textContent,
    "Unloaded Spec",
    "Hover tooltip displays actual tab title"
  );
  lazyTile.dispatchEvent(new ctx.win.PointerEvent("pointerout", { bubbles: true }));
  Assert.ok(tooltip.hidden, "Tooltip hides when pointer leaves");

  // Keyboard focus also displays tooltip without activating pending tab.
  lazyTile.focus();
  Assert.ok(!tooltip.hidden, "Tooltip appears on keyboard focus");
  Assert.equal(
    tooltip.querySelector(".zoar-dock-tooltip-title").textContent,
    "Unloaded Spec"
  );
  Assert.ok(!lazyTab.tab.linkedPanel && lazyInsertions === 0);
  Assert.equal(docRequests, docsBefore);

  // 9. Unpin ordinaryTab via Manage Pinned Tabs -> icon removed from Dock WITHOUT closing tab!
  settingsBtn.click();
  await TestUtils.waitForCondition(() => !manager.hidden);
  Assert.ok(tooltip.hidden, "Opening Manage Pinned Tabs hides hover/focus tooltip");
  manager.querySelector(`[data-dock-manage-tab="${ordinaryTab.id}"]`).click();
  await TestUtils.waitForCondition(
    () =>
      !ordinaryTab.tab.pinned &&
      !dock.querySelector(`[data-dock-tab="${ordinaryTab.id}"]`)
  );
  Assert.ok(
    ordinaryTab.tab.isConnected && !ordinaryTab.tab.closing,
    "Unpinning removes icon from Dock without closing the native tab"
  );
  EventUtils.synthesizeKey("KEY_Escape", {}, ctx.win);
  await TestUtils.waitForCondition(() => manager.hidden);

  // 10. Overflow with many pinned tabs: Settings button stays visible on far right inside viewport!
  const extraPinned = [];
  for (let i = 0; i < 14; i++) {
    const t = await addLazyTab(ctx, `pin-overflow-${i}`, `Pinned Overflow ${i}`);
    ctx.win.gBrowser.pinTab(t.tab);
    extraPinned.push(t);
  }
  await TestUtils.waitForCondition(
    () => dock.querySelectorAll("[data-dock-tab]").length === 15
  );
  const settingsRect = settingsBtn.getBoundingClientRect();
  const barRect = dock.querySelector(".zoar-dock-bar").getBoundingClientRect();
  Assert.ok(
    settingsRect.width >= 32 &&
      settingsRect.right <= barRect.right + 1 &&
      settingsRect.right <= ctx.win.innerWidth,
    "Settings button remains visible on far right during pinned-tab overflow"
  );

  // Second Escape closes Dynamic Dock cleanly.
  EventUtils.synthesizeKey("KEY_Escape", {}, ctx.win);
  await TestUtils.waitForCondition(
    () => !ctx.win.document.getElementById("zoar-dynamic-dock"),
    "Second Escape closes Dynamic Dock"
  );

  // 11. Explicit click on a pinned tab via Dock selects existing native tab without duplicating!
  ctx.win.gBrowser.pinTab(ordinaryTab.tab);
  ctx.win.gBrowser.selectedTab = favTab.tab;
  await TestUtils.waitForCondition(
    () =>
      ctx.commands
        .getSnapshot()
        .tabs.find(t => t.persistentId === ordinaryTab.id)?.pinned,
    "Pinned state reflected in snapshot"
  );
  const tabCountBeforeSelect = ctx.win.gBrowser.tabs.length;
  focusChrome(ctx.win);
  EventUtils.synthesizeKey("D", { altKey: true, shiftKey: true }, ctx.win);
  const dock2 = await TestUtils.waitForCondition(
    () => ctx.win.document.getElementById("zoar-dynamic-dock"),
    "Dynamic Dock reopens via Alt+Shift+D"
  );
  const targetTile = await TestUtils.waitForCondition(
    () => dock2.querySelector(`[data-dock-tab="${ordinaryTab.id}"]`),
    "Pinned ordinaryTab tile present in Dock"
  );
  targetTile.scrollIntoView({ block: "nearest", inline: "nearest" });
  targetTile.click();
  await TestUtils.waitForCondition(
    () =>
      !ctx.win.document.getElementById("zoar-dynamic-dock") &&
      ctx.win.gBrowser.selectedTab === ordinaryTab.tab,
    "Clicking pinned tile selects ordinaryTab and closes Dock"
  );
  Assert.equal(
    ctx.win.gBrowser.tabs.length,
    tabCountBeforeSelect,
    "Clicking pinned icon selects existing native tab without duplicating"
  );
  Assert.equal(lazyInsertions, 0);
  Assert.equal(docRequests, docsBefore);

  await BrowserTestUtils.closeWindow(ctx.win);
});

add_task(async function test_radial_mru_tab_switcher_semantics_and_overflow() {
  const ctx = await openNavWindow();
  // Create ordinary non-favorite, non-pinned open tabs + pending tabs.
  const tA = await addLoadedTab(ctx, "github", "GitHub");
  const tB = await addLoadedTab(ctx, "notion", "Notion");
  const tC = await addLoadedTab(ctx, "laravel", "Laravel Docs");
  const tPending1 = await addLazyTab(ctx, "pending-one", "Pending One");
  const tPending2 = await addLazyTab(ctx, "pending-two", "Pending Two");
  const { id: workspaceId } = await exec(ctx, "workspace.create", {
    name: "Radial fixture",
    color: "#6750aa",
    order: 10,
  });
  const parent = await exec(ctx, "folder.create", {
    workspaceId,
    parentId: null,
    name: "Radial parent",
    order: 0,
    position: { x: 0, y: 0 },
  });
  const { id: folderId } = await exec(ctx, "folder.create", {
    workspaceId,
    parentId: parent.id,
    name: "Radial child",
    order: 0,
    position: { x: 0, y: 0 },
  });
  for (const { id } of [tC, tPending1]) {
    await exec(ctx, "tab.move", { tabId: id, workspaceId, folderId });
  }

  let pending1Ins = 0;
  let pending2Ins = 0;
  tPending1.tab.addEventListener("TabBrowserInserted", () => pending1Ins++);
  tPending2.tab.addEventListener("TabBrowserInserted", () => pending2Ins++);

  // Switch natively: tC -> tB -> tA so MRU is: [tA (active), tB (prev), tC, ...]
  ctx.win.gBrowser.selectedTab = tC.tab;
  ctx.win.gBrowser.selectedTab = tB.tab;
  ctx.win.gBrowser.selectedTab = tA.tab;
  await TestUtils.waitForCondition(
    () => ctx.commands.getSnapshot().tabs.find(t => t.selected)?.persistentId === tA.id
  );
  const docsBefore = docRequests;

  // Open Radial via Alt+Shift+R.
  focusChrome(ctx.win);
  EventUtils.synthesizeKey("R", { altKey: true, shiftKey: true }, ctx.win);
  const radial = await TestUtils.waitForCondition(() =>
    ctx.win.document.getElementById("zoar-radial-switcher")
  );
  Assert.equal(radial.dataset.radialLayout, "ring");

  // Active tab = tA (index 0); Initial highlight = previous MRU tab tB (index 1)!
  const activeNode = radial.querySelector('[data-radial-active]');
  const highlightedNode = radial.querySelector('[data-radial-highlighted]');
  Assert.equal(activeNode.dataset.radialTab, tA.id, "Current active tab clearly indicated");
  Assert.equal(
    highlightedNode.dataset.radialTab,
    tB.id,
    "Initial highlight points to previous MRU tab (ordinary non-favorite tab)"
  );
  Assert.equal(
    ctx.win.gBrowser.selectedTab,
    tA.tab,
    "Opening Radial does not switch native tab"
  );

  // Hover and keyboard cycling update highlight ONLY without changing active tab or waking pending tabs.
  EventUtils.synthesizeKey("KEY_ArrowRight", {}, ctx.win);
  Assert.equal(
    radial.querySelector('[data-radial-highlighted]').dataset.radialTab,
    tC.id,
    "ArrowRight advances MRU highlight to Laravel Docs"
  );
  const backgroundNode = radial.querySelector(`[data-radial-tab="${tB.id}"]`);
  backgroundNode.dispatchEvent(new ctx.win.PointerEvent("pointerover", { bubbles: true }));
  Assert.equal(
    radial.querySelector("[data-radial-highlighted]").dataset.radialTab,
    tB.id,
    "Pointer hover updates the live preview highlight"
  );
  for (const { tab, id } of [tPending1, tPending2]) {
    Assert.ok(!radial.querySelector(`[data-radial-tab="${id}"]`), "No pending candidate");
    Assert.ok(!tab.linkedPanel, "Opening and browsing Radial leaves pending tabs unloaded");
  }
  Assert.equal(ctx.win.gBrowser.selectedTab, tA.tab, "Hover does not switch active tab");
  Assert.equal(pending1Ins, 0);
  Assert.equal(docRequests, docsBefore);

  // Escape cancels with zero tab change and zero MRU mutation.
  EventUtils.synthesizeKey("KEY_Escape", {}, ctx.win);
  await TestUtils.waitForCondition(
    () => !ctx.win.document.getElementById("zoar-radial-switcher")
  );
  Assert.equal(ctx.win.gBrowser.selectedTab, tA.tab, "Escape preserves current active tab");

  // Re-open Radial: MRU must STILL be [tA, tB, tC] (cancellation did NOT mutate MRU!).
  focusChrome(ctx.win);
  EventUtils.synthesizeKey("R", { altKey: true, shiftKey: true }, ctx.win);
  const radial2 = await TestUtils.waitForCondition(() =>
    ctx.win.document.getElementById("zoar-radial-switcher")
  );
  Assert.equal(
    radial2.querySelector('[data-radial-highlighted]').dataset.radialTab,
    tB.id,
    "MRU unchanged after cancelled switch"
  );

  // Cycle to tC (Laravel Docs) and confirm with Enter -> switches exactly once!
  let selectEvents = 0;
  const onSelect = () => selectEvents++;
  ctx.win.gBrowser.tabContainer.addEventListener("TabSelect", onSelect);
  EventUtils.synthesizeKey("KEY_ArrowRight", {}, ctx.win);
  Assert.equal(radial2.querySelector('[data-radial-highlighted]').dataset.radialTab, tC.id);
  EventUtils.synthesizeKey("KEY_Enter", {}, ctx.win);
  await TestUtils.waitForCondition(
    () =>
      !ctx.win.document.getElementById("zoar-radial-switcher") &&
      ctx.win.gBrowser.selectedTab === tC.tab
  );
  ctx.win.gBrowser.tabContainer.removeEventListener("TabSelect", onSelect);
  Assert.equal(selectEvents, 1, "Confirmation triggers native tab selection exactly once");

  // Re-open Radial: updated MRU must now have tC active and tA as previous MRU highlight!
  focusChrome(ctx.win);
  EventUtils.synthesizeKey("R", { altKey: true, shiftKey: true }, ctx.win);
  const radial3 = await TestUtils.waitForCondition(() =>
    ctx.win.document.getElementById("zoar-radial-switcher")
  );
  Assert.equal(radial3.querySelector('[data-radial-active]').dataset.radialTab, tC.id);
  Assert.equal(
    radial3.querySelector('[data-radial-highlighted]').dataset.radialTab,
    tA.id,
    "Updated MRU puts prior active tab (GitHub) as previous MRU highlight"
  );

  // A real visit remains in Places after the tab closes.
  const { PlacesTestUtils } = ChromeUtils.importESModule(
    "resource://testing-common/PlacesTestUtils.sys.mjs"
  );
  await PlacesTestUtils.addVisits(tB.url);
  ctx.win.gBrowser.removeTab(tB.tab, { animate: false });
  await TestUtils.waitForCondition(
    () => !radial3.querySelector(`[data-radial-tab="${tB.id}"]`)
  );
  Assert.equal(
    radial3.querySelector('[data-radial-highlighted]').dataset.radialTab,
    tA.id,
    "Frozen session kept highlight stable after another tab closed"
  );

  // Discarding a live tab removes it during the same open switcher session.
  Assert.ok(ctx.win.gBrowser.discardBrowser(tA.tab, true));
  await TestUtils.waitForCondition(
    () => !radial3.querySelector(`[data-radial-tab="${tA.id}"]`)
  );
  Assert.ok(!tA.tab.linkedPanel, "Discarded tab remains suspended");
  const staleSelection = await exec(ctx, "tab.selectLive", { tabId: tA.id });
  Assert.equal(staleSelection.status, "invalid-target", "A stale selection cannot wake the discarded tab");
  Assert.equal(ctx.win.gBrowser.selectedTab, tC.tab);
  Assert.equal(pending1Ins + pending2Ins, 0, "Pending browsers were never inserted");
  const { PlacesUtils } = ChromeUtils.importESModule(
    "resource://gre/modules/PlacesUtils.sys.mjs"
  );
  Assert.ok(await PlacesUtils.history.fetch(tB.url), "The closed tab remains in history");
  Assert.ok(!radial3.querySelector(`[data-radial-tab="${tB.id}"]`), "Closed tab stays excluded");

  const newURL = baseUrl + "radial-open-live";
  const newTab = ctx.win.gBrowser.addWebTab(newURL);
  const newId = await TestUtils.waitForCondition(
    () => ctx.commands.getSnapshot().tabs.find(row => row.url === newURL)?.persistentId
  );
  await TestUtils.waitForCondition(
    () => radial3.querySelector(`[data-radial-tab="${newId}"]`),
    "A new live background tab appears in the existing switcher"
  );
  Assert.equal(ctx.win.gBrowser.selectedTab, tC.tab);
  ctx.win.gBrowser.removeTab(newTab, { animate: false });
  EventUtils.synthesizeKey("KEY_Escape", {}, ctx.win);

  // Ring capacity and narrow overflow are measured against live tabs only.
  for (let i = 0; i < 8; i++) {
    await addLoadedTab(ctx, `extra-${i}`, `Extra Tab ${i}`);
  }
  focusChrome(ctx.win);
  EventUtils.synthesizeKey("R", { altKey: true, shiftKey: true }, ctx.win);
  const radialOverflow = await TestUtils.waitForCondition(() =>
    ctx.win.document.getElementById("zoar-radial-switcher")
  );
  Assert.equal(
    radialOverflow.querySelectorAll(".zoar-radial-node").length,
    8,
    "Radial ring capped at 8 candidates"
  );
  const toggleBtn = radialOverflow.querySelector("[data-radial-overflow-toggle]");
  Assert.ok(!toggleBtn.hidden, "Overflow list toggle shown when > 8 tabs open");
  toggleBtn.click();
  Assert.greater(
    radialOverflow.querySelectorAll(".zoar-radial-row").length,
    0,
    "Overflow tabs reachable via accessible list"
  );

  // Narrow viewport switches Radial to accessible vertical list fallback.
  ctx.win.resizeTo(500, 700);
  await TestUtils.waitForCondition(
    () => radialOverflow.dataset.radialLayout === "list",
    "Narrow viewport switches Radial to accessible vertical list fallback"
  );
  Assert.equal(
    radialOverflow.querySelectorAll(".zoar-radial-row").length,
    ctx.win.gBrowser.openTabs.filter(tab => tab.linkedPanel && !tab.hasAttribute("pending")).length,
    "Narrow list fallback makes every live tab reachable"
  );
  EventUtils.synthesizeKey("KEY_Escape", {}, ctx.win);
  await TestUtils.waitForCondition(
    () => !ctx.win.document.getElementById("zoar-radial-switcher")
  );

  // Radial Switcher replaces Ctrl+Tab in Zoar mode: forward, reverse, Escape cancel,
  // release-Ctrl commit, zero pending-tab loading on highlight, and clean native fallback.
  registerCleanupFunction(() => {
    Services.prefs.clearUserPref("browser.engagement.ctrlTab.has-used");
    Services.prefs.clearUserPref("zoar.ui.radial.enabled");
  });
  await SimpleTest.promiseFocus(ctx.win);
  ctx.win.resizeTo(1100, 740);
  await TestUtils.waitForCondition(() => ctx.win.innerWidth >= 800);
  focusChrome(ctx.win);
  const beforeCtrlTab = ctx.win.gBrowser.selectedTab;
  const reqBeforeCtrlTab = docRequests;

  // 1. Ctrl+Tab opens Radial Switcher in ctrlTabMode highlighting index 1 (next MRU)
  EventUtils.synthesizeKey(
    "KEY_Tab",
    { ctrlKey: true, type: "keydown" },
    ctx.win
  );
  const radialCtrl = await TestUtils.waitForCondition(
    () => ctx.win.document.getElementById("zoar-radial-switcher"),
    "Ctrl+Tab opens Radial Switcher in Zoar mode"
  );
  Assert.ok(
    radialCtrl.hasAttribute("data-radial-ctrltab"),
    "Radial opened via Ctrl+Tab marks ctrlTab release-to-confirm mode"
  );
  Assert.equal(
    ctx.win.gBrowser.selectedTab,
    beforeCtrlTab,
    "Ctrl+Tab highlight does not immediately switch tabs before release"
  );
  Assert.equal(
    radialCtrl.querySelector("[data-radial-highlighted]")?.dataset.radialIndex,
    "1",
    "Ctrl+Tab initially highlights next MRU tab (index 1)"
  );

  // 2. Holding Ctrl + Tab cycles forward; Ctrl+Shift+Tab cycles backward without loading pending tabs
  EventUtils.synthesizeKey(
    "KEY_Tab",
    { ctrlKey: true, type: "keydown" },
    ctx.win
  );
  Assert.equal(
    radialCtrl.querySelector("[data-radial-highlighted]")?.dataset.radialIndex,
    "2",
    "Repeated Ctrl+Tab advances highlight forward"
  );
  EventUtils.synthesizeKey(
    "KEY_Tab",
    { ctrlKey: true, shiftKey: true, type: "keydown" },
    ctx.win
  );
  Assert.equal(
    radialCtrl.querySelector("[data-radial-highlighted]")?.dataset.radialIndex,
    "1",
    "Ctrl+Shift+Tab steps highlight backward"
  );
  Assert.ok(
    !tPending2.tab.linkedPanel,
    "Cycling Ctrl+Tab highlights never loads pending tabs"
  );
  Assert.equal(
    docRequests,
    reqBeforeCtrlTab,
    "Zero document requests while cycling Ctrl+Tab Radial highlights"
  );

  // 3. Escape cancels without switching tabs, and subsequent Ctrl release is ignored
  EventUtils.synthesizeKey("KEY_Escape", { ctrlKey: true }, ctx.win);
  await TestUtils.waitForCondition(
    () => !ctx.win.document.getElementById("zoar-radial-switcher"),
    "Escape cancels Ctrl+Tab Radial Switcher"
  );
  EventUtils.synthesizeKey(
    "KEY_Control",
    { type: "keyup" },
    ctx.win
  );
  Assert.equal(
    ctx.win.gBrowser.selectedTab,
    beforeCtrlTab,
    "Escape cancellation keeps the original tab active"
  );

  // 4. Ctrl+Shift+Tab from closed opens Radial Switcher highlighting last MRU tab (reverse)
  EventUtils.synthesizeKey(
    "KEY_Tab",
    { ctrlKey: true, shiftKey: true, type: "keydown" },
    ctx.win
  );
  const radialRev = await TestUtils.waitForCondition(
    () => ctx.win.document.getElementById("zoar-radial-switcher"),
    "Ctrl+Shift+Tab opens Radial Switcher in reverse"
  );
  const lastIdx = String(
    ctx.win.gBrowser.openTabs.filter(tab => tab.linkedPanel && !tab.hasAttribute("pending")).length - 1
  );
  Assert.equal(
    radialRev.querySelector("[data-radial-highlighted]")?.dataset.radialIndex,
    lastIdx,
    "Ctrl+Shift+Tab highlights reverse MRU tab"
  );
  EventUtils.synthesizeKey("KEY_Escape", {}, ctx.win);
  await TestUtils.waitForCondition(
    () => !ctx.win.document.getElementById("zoar-radial-switcher")
  );

  // 5. Ctrl+Tab + releasing Ctrl commits the highlighted tab switch cleanly
  EventUtils.synthesizeKey(
    "KEY_Tab",
    { ctrlKey: true, type: "keydown" },
    ctx.win
  );
  const radialCommit = await TestUtils.waitForCondition(() =>
    ctx.win.document.getElementById("zoar-radial-switcher")
  );
  const targetTabId = radialCommit.querySelector("[data-radial-highlighted]")
    ?.dataset.radialTab;
  Assert.ok(targetTabId, "Highlighted target tab ID present before release");
  EventUtils.synthesizeKey("KEY_Control", { type: "keyup" }, ctx.win);
  await TestUtils.waitForCondition(
    () =>
      !ctx.win.document.getElementById("zoar-radial-switcher") &&
      ctx.win.gBrowser.selectedTab !== beforeCtrlTab,
    "Releasing Ctrl confirms selection and closes Radial Switcher"
  );
  Assert.ok(
    !tPending2.tab.linkedPanel,
    "Unselected pending tab remains unloaded after Ctrl+Tab commit"
  );

  // 6. Disabling zoar.ui.radial.enabled restores native Ctrl+Tab with zero Radial overlay
  Services.prefs.setBoolPref("zoar.ui.radial.enabled", false);
  await new Promise(r => ctx.win.setTimeout(r, 80));
  const beforeNativeCtrlTab = ctx.win.gBrowser.selectedTab;
  EventUtils.synthesizeKey("KEY_Tab", { ctrlKey: true }, ctx.win);
  await TestUtils.waitForCondition(
    () => ctx.win.gBrowser.selectedTab !== beforeNativeCtrlTab,
    "Native Ctrl+Tab resumes cleanly when Radial Switcher is disabled"
  );
  Assert.ok(
    !ctx.win.document.getElementById("zoar-radial-switcher"),
    "No Radial overlay mounted when zoar.ui.radial.enabled is false"
  );
  Services.prefs.clearUserPref("zoar.ui.radial.enabled");
  await new Promise(r => ctx.win.setTimeout(r, 80));

  // Multiwindow & Private isolation check.
  const otherWin = await BrowserTestUtils.openNewBrowserWindow();
  registerCleanupFunction(async () => {
    if (!otherWin.closed) {
      await BrowserTestUtils.closeWindow(otherWin);
    }
  });
  await TestUtils.waitForCondition(() =>
    ZoarWindow.getCommands(otherWin)?.getSnapshot()?.graph
  );
  const otherTab = await BrowserTestUtils.openNewForegroundTab(
    otherWin.gBrowser,
    baseUrl + "other-window-only"
  );
  const otherId = await TestUtils.waitForCondition(
    () =>
      ZoarWindow.getCommands(otherWin)
        .getSnapshot()
        .tabs.find(row => row.url.includes("other-window-only"))?.persistentId
  );
  await SimpleTest.promiseFocus(ctx.win);
  ctx.win.resizeTo(1100, 740);
  await TestUtils.waitForCondition(() => ctx.win.innerWidth >= 800);
  focusChrome(ctx.win);
  EventUtils.synthesizeKey("R", { altKey: true, shiftKey: true }, ctx.win);
  const radialIsolated = await TestUtils.waitForCondition(() =>
    ctx.win.document.getElementById("zoar-radial-switcher")
  );
  Assert.ok(
    !radialIsolated.querySelector(`[data-radial-tab="${otherId}"]`),
    "Radial isolates candidates to current native window"
  );
  EventUtils.synthesizeKey("KEY_Escape", {}, ctx.win);

  const privWin = await BrowserTestUtils.openNewBrowserWindow({ private: true });
  registerCleanupFunction(async () => {
    if (!privWin.closed) {
      await BrowserTestUtils.closeWindow(privWin);
    }
  });
  Assert.equal(
    ZoarWindow.getCommands(privWin),
    null,
    "Private browsing window does not attach permanent Zoar storage"
  );

  await BrowserTestUtils.closeWindow(privWin);
  await BrowserTestUtils.closeWindow(otherWin);
  await BrowserTestUtils.closeWindow(ctx.win);
});

add_task(async function test_radial_ctrl_tab_preserves_a_single_live_tab() {
  await SpecialPowers.pushPrefEnv({ set: [["ui.prefersReducedMotion", 1]] });
  const ctx = await openNavWindow();
  const browser = ctx.win.gBrowser;
  const active = browser.selectedTab;
  try {
    const pending = await addLazyTab(ctx, "single-live-pending", "Saved");
    let insertions = 0;
    pending.tab.addEventListener("TabBrowserInserted", () => insertions++);
    focusChrome(ctx.win);
    EventUtils.synthesizeKey("KEY_Tab", { ctrlKey: true }, ctx.win);
    await new Promise(resolve => ctx.win.requestAnimationFrame(resolve));
    Assert.ok(!ctx.win.document.getElementById("zoar-radial-switcher"),
      "Ctrl+Tab is a no-op when there is no other live tab");
    Assert.equal(browser.selectedTab, active);
    Assert.equal(insertions, 0);

    EventUtils.synthesizeKey("R", { altKey: true, shiftKey: true }, ctx.win);
    const radial = await TestUtils.waitForCondition(
      () => ctx.win.document.getElementById("zoar-radial-switcher")
    );
    Assert.equal(radial.querySelectorAll('[data-radial-tab]').length, 1);
    Assert.equal(ctx.win.getComputedStyle(radial).animationName, "none");
    EventUtils.synthesizeKey("KEY_Enter", {}, ctx.win);
    await TestUtils.waitForCondition(() => !radial.isConnected);
    Assert.equal(browser.selectedTab, active);
    Assert.ok(!pending.tab.linkedPanel);
  } finally {
    await SpecialPowers.popPrefEnv();
    await BrowserTestUtils.closeWindow(ctx.win);
  }
});
