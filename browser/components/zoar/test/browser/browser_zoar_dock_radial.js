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

add_task(async function test_dynamic_dock_access_and_invariants() {
  const ctx = await openNavWindow();
  const ws = ctx.commands.getSnapshot().selectedWorkspaceId;
  const folder = (
    await exec(ctx, "folder.create", {
      workspaceId: ws,
      parentId: null,
      name: "Backend",
      position: { x: 2, y: 1 },
      order: 0,
    })
  ).id;

  const pinnedTab = await addLoadedTab(ctx, "pinned-board", "Sprint Board");
  ctx.win.gBrowser.pinTab(pinnedTab.tab);
  const favTab = await addLoadedTab(ctx, "fav-docs", "Vue Docs");
  await exec(ctx, "tab.setFavorite", { tabId: favTab.id, favorite: true });
  const lazyTab = await addLazyTab(ctx, "lazy-spec", "Unloaded Spec");

  let insertions = 0;
  lazyTab.tab.addEventListener("TabBrowserInserted", () => insertions++);
  const docsBefore = docRequests;

  // Hidden when unused.
  Assert.ok(
    !ctx.win.document.getElementById("zoar-dynamic-dock"),
    "Dynamic Dock is absent from DOM when closed"
  );

  // Open explicitly via Alt+Shift+D while chrome is focused.
  focusChrome(ctx.win);
  EventUtils.synthesizeKey("D", { altKey: true, shiftKey: true }, ctx.win);
  const dock = await TestUtils.waitForCondition(() =>
    ctx.win.document.getElementById("zoar-dynamic-dock")
  );
  Assert.ok(dock, "Dynamic Dock opened via Alt+Shift+D");

  // Verify pinned, favorite, recent, and folder shortcut appear deduplicated.
  Assert.ok(
    dock.querySelector(`[data-dock-key="tab:${pinnedTab.id}"][data-dock-group="pinned"]`),
    "Pinned tab shown in pinned group"
  );
  Assert.ok(
    dock.querySelector(`[data-dock-key="tab:${favTab.id}"][data-dock-group="favorite"]`),
    "Favorite tab shown in favorite group"
  );
  Assert.ok(
    dock.querySelector(`[data-dock-key="tab:${lazyTab.id}"][data-dock-group="recent"]`),
    "Unloaded tab shown in recent group"
  );
  Assert.ok(
    dock.querySelector(`[data-dock-key="folder:${folder}"][data-dock-group="folder"]`),
    "Folder shortcut shown in Dock"
  );

  // Hover & keyboard focus do NOT activate pending tab.
  const lazyBtn = dock.querySelector(`[data-dock-key="tab:${lazyTab.id}"]`);
  lazyBtn.dispatchEvent(new ctx.win.MouseEvent("mouseover", { bubbles: true }));
  lazyBtn.focus();
  EventUtils.synthesizeKey("KEY_ArrowRight", {}, ctx.win);
  EventUtils.synthesizeKey("KEY_ArrowLeft", {}, ctx.win);
  Assert.ok(!lazyTab.tab.linkedPanel, "Hover/focus in Dock does not wake pending tab");
  Assert.equal(insertions, 0);
  Assert.equal(docRequests, docsBefore);

  // Escape closes Dock cleanly.
  EventUtils.synthesizeKey("KEY_Escape", {}, ctx.win);
  await TestUtils.waitForCondition(
    () => !ctx.win.document.getElementById("zoar-dynamic-dock")
  );

  // Reopen via Tab Atlas header tool button & activate folder shortcut -> opens Atlas in folder!
  ctx.win.document.getElementById("zoar-atlas-button").doCommand();
  const atlas = await TestUtils.waitForCondition(() =>
    ctx.win.document.getElementById("zoar-tab-atlas")
  );
  atlas.querySelector("[data-atlas-dock]").click();
  const dock2 = await TestUtils.waitForCondition(() =>
    ctx.win.document.getElementById("zoar-dynamic-dock")
  );
  Assert.ok(
    !ctx.win.document.getElementById("zoar-tab-atlas"),
    "Opening Dock closes Tab Atlas via overlay coordinator"
  );
  dock2.querySelector(`[data-dock-key="folder:${folder}"]`).click();
  await TestUtils.waitForCondition(
    () =>
      !ctx.win.document.getElementById("zoar-dynamic-dock") &&
      ctx.win.document
        .getElementById("zoar-tab-atlas")
        ?.querySelector(`[data-atlas-folder="${folder}"][aria-current="location"]`)
  );
  Assert.ok(true, "Folder shortcut opened Tab Atlas directly inside folder context");

  // Select existing native tab from Dock without duplicating tabs.
  const tabCountBefore = ctx.win.gBrowser.tabs.length;
  ctx.win.document.getElementById("zoar-tab-atlas").querySelector("[data-atlas-dock]").click();
  const dock3 = await TestUtils.waitForCondition(() =>
    ctx.win.document.getElementById("zoar-dynamic-dock")
  );
  dock3.querySelector(`[data-dock-key="tab:${pinnedTab.id}"]`).click();
  await TestUtils.waitForCondition(
    () =>
      !ctx.win.document.getElementById("zoar-dynamic-dock") &&
      ctx.win.gBrowser.selectedTab === pinnedTab.tab
  );
  Assert.equal(
    ctx.win.gBrowser.tabs.length,
    tabCountBefore,
    "Dock tab selection never duplicates native tabs"
  );
  Assert.equal(insertions, 0);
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
  const pendingNode = radial.querySelector(`[data-radial-tab="${tPending1.id}"]`);
  pendingNode.dispatchEvent(new ctx.win.PointerEvent("pointerover", { bubbles: true }));
  Assert.equal(
    radial.querySelector('[data-radial-highlighted]').dataset.radialTab,
    tPending1.id,
    "Pointer hover updates preview highlight"
  );
  Assert.equal(ctx.win.gBrowser.selectedTab, tA.tab, "Hover does not switch active tab");
  Assert.ok(!tPending1.tab.linkedPanel && !tPending2.tab.linkedPanel);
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

  // Close tB while Radial is open -> pruned safely without reshuffling tC/tA.
  ctx.win.gBrowser.removeTab(tB.tab, { animate: false });
  await TestUtils.waitForCondition(
    () => !radial3.querySelector(`[data-radial-tab="${tB.id}"]`)
  );
  Assert.equal(
    radial3.querySelector('[data-radial-highlighted]').dataset.radialTab,
    tA.id,
    "Frozen session kept highlight stable after another tab closed"
  );

  // Confirm pending tab via mouse click -> restores ONLY tPending1, NOT tPending2!
  const loadedPending1 = BrowserTestUtils.browserLoaded(
    ctx.win.gBrowser.selectedBrowser,
    false,
    tPending1.url
  ).catch(() => {});
  radial3.querySelector(`[data-radial-tab="${tPending1.id}"]`).click();
  await TestUtils.waitForCondition(
    () =>
      !ctx.win.document.getElementById("zoar-radial-switcher") &&
      ctx.win.gBrowser.selectedTab === tPending1.tab &&
      Boolean(tPending1.tab.linkedPanel)
  );
  await BrowserTestUtils.browserLoaded(
    tPending1.tab.linkedBrowser,
    false,
    tPending1.url
  ).catch(() => {});
  void loadedPending1;
  Assert.equal(pending1Ins, 1, "Explicit selection loaded only target pending tab");
  Assert.equal(pending2Ins, 0, "Other pending tab remained unloaded");
  Assert.ok(!tPending2.tab.linkedPanel);

  // Add enough lazy tabs to exceed ring capacity (8) and verify overflow list + narrow fallback.
  for (let i = 0; i < 6; i++) {
    await addLazyTab(ctx, `extra-${i}`, `Extra Tab ${i}`);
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
    ctx.win.gBrowser.openTabs.length,
    "Narrow list fallback makes every open tab reachable"
  );
  EventUtils.synthesizeKey("KEY_Escape", {}, ctx.win);
  await TestUtils.waitForCondition(
    () => !ctx.win.document.getElementById("zoar-radial-switcher")
  );

  // Native Ctrl+Tab remains preserved (switches tab natively, does NOT open Radial).
  registerCleanupFunction(() => {
    Services.prefs.clearUserPref("browser.engagement.ctrlTab.has-used");
  });
  const beforeCtrlTab = ctx.win.gBrowser.selectedTab;
  EventUtils.synthesizeKey("KEY_Tab", { ctrlKey: true }, ctx.win);
  await TestUtils.waitForCondition(
    () => ctx.win.gBrowser.selectedTab !== beforeCtrlTab
  );
  Assert.ok(
    !ctx.win.document.getElementById("zoar-radial-switcher"),
    "Native Ctrl+Tab preserved and not hijacked by Radial"
  );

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
