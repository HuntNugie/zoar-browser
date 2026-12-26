/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

const { HttpServer } = ChromeUtils.importESModule(
  "resource://testing-common/httpd.sys.mjs"
);
const { SessionStore } = ChromeUtils.importESModule(
  "resource:///modules/sessionstore/SessionStore.sys.mjs"
);
const { sinon } = ChromeUtils.importESModule(
  "resource://testing-common/Sinon.sys.mjs"
);
const { ZoarProfile, ZoarProfileLifecycle } = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/ZoarStartup.sys.mjs"
);
const { ZoarWindow, ZoarWindowLifecycle } = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/ZoarWindow.sys.mjs"
);

const TAB_KEY = "zoar.tab.v1";
let address;

add_setup(function startFixture() {
  const server = new HttpServer();
  for (const path of ["/a", "/b"]) {
    server.registerPathHandler(path, (_request, response) => {
      response.setHeader("Content-Type", "text/html; charset=utf-8", false);
      response.setHeader("Cache-Control", "no-store", false);
      response.write(
        "<!doctype html><title>Unload fixture</title><p>Local fixture</p>"
      );
    });
  }
  server.start(-1);
  // eslint-disable-next-line sdl/no-insecure-url
  address = "http://localhost:" + server.identity.primaryPort;
  registerCleanupFunction(() => new Promise(resolve => server.stop(resolve)));
});

async function closeTestWindow(win) {
  if (!win.closed) {
    const closed = BrowserTestUtils.domWindowClosed(win);
    win.close();
    await closed;
  }
}

async function openTestWindow(options) {
  const win = await BrowserTestUtils.openNewBrowserWindow(options);
  registerCleanupFunction(() => closeTestWindow(win));
  await TestUtils.waitForCondition(() => ZoarWindow.getPhase(win) === "ready");
  return win;
}

async function waitForFacade(win, lifecycle = ZoarWindow) {
  const facade = lifecycle.getCommands(win);
  await TestUtils.waitForCondition(
    () => facade?.getSnapshot()?.health === "ready"
  );
  return facade;
}

function raw(tab) {
  return SessionStore.getCustomTabValue(tab, TAB_KEY);
}

async function identify(tab, facade) {
  await TestUtils.waitForCondition(() => {
    const data = JSON.parse(raw(tab) || "null");
    return (
      data?.workspaceId &&
      facade.getSnapshot().tabs.some(row => row.persistentId === data.id)
    );
  });
  return JSON.parse(raw(tab));
}

function execute(facade, type, args) {
  return facade.execute({
    type,
    expectedRevision: facade.getSnapshot().graphRevision,
    ...args,
  });
}

function unload(facade, tabId) {
  return execute(facade, "tab.unload", { tabId });
}

async function loadBackgroundTab(win, path = "/a") {
  const anchor = win.gBrowser.selectedTab;
  const tab = await BrowserTestUtils.openNewForegroundTab(
    win.gBrowser,
    address + path
  );
  await BrowserTestUtils.switchTab(win.gBrowser, anchor);
  return tab;
}

async function loadURL(browser, url) {
  const loaded = BrowserTestUtils.browserLoaded(browser, false, url);
  BrowserTestUtils.startLoadingURIString(browser, url);
  await loaded;
}

add_task(async function test_native_manual_unload_and_restore_history() {
  const win = await openTestWindow();
  const facade = await waitForFacade(win);
  const t = await loadBackgroundTab(win);
  const { id } = await identify(t, facade);
  await loadURL(t.linkedBrowser, address + "/b");

  const created = await execute(facade, "workspace.create", {
    name: "Unload",
    color: "#BFA7F7",
    order: 1,
  });
  Assert.equal(created.status, "committed");
  const workspaceId = created.id;
  const folder = await execute(facade, "folder.create", {
    workspaceId,
    parentId: null,
    name: "Persisted",
    position: { x: 3, y: 5 },
    order: 1,
  });
  Assert.equal(folder.status, "committed");
  for (const [type, args] of [
    ["tab.move", { workspaceId, folderId: folder.id }],
    ["tab.setFavorite", { favorite: true }],
    ["tab.reorder", { order: 8 }],
    ["tab.setPosition", { position: { x: 7, y: -4 } }],
  ]) {
    Assert.equal(
      (await execute(facade, type, { tabId: id, ...args })).status,
      "applied"
    );
  }
  await win.gBrowser.prepareDiscardBrowser(t);
  const initialHistory = JSON.parse(SessionStore.getTabState(t)).entries.map(
    entry => entry.url
  );
  Assert.deepEqual(initialHistory, [address + "/a", address + "/b"]);
  const metadata = raw(t);
  const previousSelection = win.gBrowser.selectedTab;
  const tabCount = win.gBrowser.openTabs.length;
  let closed = false;
  t.addEventListener("TabClose", () => {
    closed = true;
  });
  const discarded = BrowserTestUtils.waitForEvent(t, "TabBrowserDiscarded");
  const nativeDiscard = sinon.spy(win.gBrowser, "discardBrowser");
  try {
    Assert.equal((await unload(facade, id)).status, "unloaded");
    await discarded;
    Assert.ok(
      nativeDiscard.calledOnceWithExactly(t, false),
      "Firefox received a non-force discard"
    );
  } finally {
    nativeDiscard.restore();
  }
  Assert.ok(!t.linkedPanel);
  Assert.equal(raw(t), metadata);
  Assert.equal(SessionStore.getLazyTabValue(t, "url"), address + "/b");
  Assert.equal(win.gBrowser.openTabs.length, tabCount);
  Assert.equal(win.gBrowser.selectedTab, previousSelection);
  Assert.ok(!closed, "The native tab was never closed");
  await TestUtils.waitForCondition(
    () =>
      facade.getSnapshot().tabs.find(row => row.persistentId === id)
        ?.residency === "unloaded"
  );
  Assert.deepEqual(await unload(facade, id), {
    status: "unchanged",
    reason: "already-unloaded",
  });
  Assert.ok(!t.linkedPanel);

  const inserted = BrowserTestUtils.waitForEvent(t, "TabBrowserInserted");
  const restored = BrowserTestUtils.waitForEvent(t, "SSTabRestored");
  await BrowserTestUtils.switchTab(win.gBrowser, t);
  await Promise.all([inserted, restored]);
  Assert.equal(t.linkedBrowser.currentURI.spec, address + "/b");
  await win.gBrowser.prepareDiscardBrowser(t);
  Assert.deepEqual(
    JSON.parse(SessionStore.getTabState(t)).entries.map(entry => entry.url),
    initialHistory
  );
  Assert.equal(
    raw(t),
    metadata,
    "UUID and all graph metadata survived native restore"
  );
  Assert.ok(t.linkedBrowser.canGoBack, "Restored history is usable");
  await closeTestWindow(win);
});

add_task(async function test_protections_native_refusal_and_live_audio() {
  const win = await openTestWindow();
  const facade = await waitForFacade(win);
  const anchor = win.gBrowser.selectedTab;
  const t = await BrowserTestUtils.openNewForegroundTab(
    win.gBrowser,
    "https://example.com/browser/browser/components/tabbrowser/test/browser/tabs/file_mediaPlayback.html"
  );
  const { id } = await identify(t, facade);

  Assert.equal((await unload(facade, id)).reason, "selected");
  await SpecialPowers.spawn(t.linkedBrowser, [], () =>
    content.document.querySelector("audio").play()
  );
  const media = t.linkedBrowser.browsingContext.mediaController;
  await TestUtils.waitForCondition(
    () => t.soundPlaying || media.isPlaying,
    "Firefox recognized playing media"
  );
  await BrowserTestUtils.switchTab(win.gBrowser, anchor);
  Assert.equal((await unload(facade, id)).reason, "media");
  await SpecialPowers.spawn(t.linkedBrowser, [], () => {
    content.document.querySelector("audio").pause();
  });
  await TestUtils.waitForCondition(() => !t.soundPlaying && !media.isPlaying);

  win.gBrowser.pinTab(t);
  Assert.equal((await unload(facade, id)).reason, "pinned");
  win.gBrowser.unpinTab(t);
  for (const [attribute, reason] of [
    ["multiselected", "multiselected"],
    ["undiscardable", "undiscardable"],
    ["busy", "loading"],
    ["pending", "restoring"],
    ["pictureinpicture", "picture-in-picture"],
  ]) {
    t.setAttribute(attribute, "true");
    try {
      Assert.equal(
        (await unload(facade, id)).reason,
        reason,
        "Controlled native marker " + attribute
      );
    } finally {
      t.removeAttribute(attribute);
    }
  }

  win.gBrowser.updateBrowserSharing(t.linkedBrowser, {
    webRTC: { screen: "WindowPaused", sharing: "screen", paused: true },
  });
  Assert.equal(
    (await unload(facade, id)).reason,
    "sharing",
    "Paused screen capture still blocks the unload via Firefox sharing state"
  );
  win.gBrowser.resetBrowserSharing(t.linkedBrowser);

  await SpecialPowers.spawn(t.linkedBrowser, [], () => {
    content.onbeforeunload = event => event.preventDefault();
  });
  try {
    await TestUtils.waitForCondition(() => t.linkedBrowser.hasBeforeUnload);
    Assert.equal((await unload(facade, id)).reason, "beforeunload");
    Assert.ok(
      t.linkedPanel,
      "The actual page's beforeunload protection kept the document alive"
    );
  } finally {
    await SpecialPowers.spawn(t.linkedBrowser, [], () => {
      content.onbeforeunload = null;
    });
  }
  await TestUtils.waitForCondition(() => !t.linkedBrowser.hasBeforeUnload);

  const { dialog, closedPromise } = win.gBrowser
    .getTabDialogBox(t.linkedBrowser)
    .open(getRootDirectory(gTestPath) + "unload-dialog.xhtml", {
      modalType: Ci.nsIPrompt.MODAL_TYPE_CONTENT,
    });
  try {
    await dialog._dialogReady;
    Assert.equal((await unload(facade, id)).reason, "dialog");
  } finally {
    dialog.abort();
    await closedPromise;
  }

  const refused = sinon
    .stub(t.linkedBrowser, "permitUnload")
    .returns({ permitUnload: false });
  const discard = sinon.spy(win.gBrowser, "discardBrowser");
  try {
    Assert.deepEqual(await unload(facade, id), {
      status: "refused",
      reason: "native-discard-refused",
    });
    Assert.ok(discard.calledOnceWithExactly(t, false));
    Assert.ok(refused.calledOnceWithExactly("dontUnload"));
    Assert.ok(
      t.linkedPanel,
      "Controlled native refusal produced no optimistic unload"
    );
  } finally {
    discard.restore();
    refused.restore();
  }
  await closeTestWindow(win);
});

function holdPreparation(tabbrowser, target) {
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  const nativePrepare = tabbrowser.prepareDiscardBrowser;
  const prepare = sinon
    .stub(tabbrowser, "prepareDiscardBrowser")
    .callsFake(async function (tab) {
      await nativePrepare.call(this, tab);
      if (tab === target) {
        entered.resolve();
        await release.promise;
      }
    });
  return {
    entered: entered.promise,
    release: release.resolve,
    cleanup() {
      release.resolve();
      prepare.restore();
    },
  };
}

add_task(async function test_revalidation_during_native_preparation() {
  const win = await openTestWindow();
  const other = await openTestWindow();
  const facade = await waitForFacade(win);
  const browser = win.gBrowser;
  const anchor = browser.selectedTab;

  for (const change of [
    "select",
    "close",
    "adopt",
    "navigate",
    "share",
    "window-close",
  ]) {
    const t = await loadBackgroundTab(win);
    const { id } = await identify(t, facade);
    const held = holdPreparation(browser, t);
    const nativeDiscard = sinon.spy(browser, "discardBrowser");
    const operation = unload(facade, id);
    try {
      await held.entered;
      let expected;
      switch (change) {
        case "select": {
          Assert.deepEqual(await unload(facade, id), {
            status: "blocked",
            reason: "preparation-in-progress",
          });
          const inbox = facade.getSnapshot().graph.defaultWorkspaceId;
          Assert.equal(
            (await execute(facade, "workspace.select", { workspaceId: inbox }))
              .status,
            "unchanged",
            "The profile queue remains available during the native flush"
          );
          await BrowserTestUtils.switchTab(browser, t);
          await BrowserTestUtils.switchTab(browser, anchor);
          expected = { status: "blocked", reason: "selected" };
          break;
        }
        case "close":
          browser.removeTab(t);
          expected = { status: "stale", reason: "tab-changed" };
          break;
        case "adopt":
          Assert.ok(other.gBrowser.adoptTab(t, { tabIndex: 1 }));
          expected = { status: "stale", reason: "tab-changed" };
          break;
        case "navigate":
          await loadURL(t.linkedBrowser, address + "/b");
          expected = { status: "stale", reason: "navigated" };
          break;
        case "share":
          browser.updateBrowserSharing(t.linkedBrowser, {
            webRTC: { sharing: "screen", screen: "Window" },
          });
          expected = { status: "blocked", reason: "sharing" };
          break;
        case "window-close":
          await closeTestWindow(win);
          Assert.deepEqual(
            await operation,
            { status: "closed" },
            "Closing the window completes Zoar's wait before the shared preparation resolves"
          );
          expected = { status: "closed" };
          break;
      }
      held.release();
      Assert.deepEqual(await operation, expected, change);
      Assert.ok(
        nativeDiscard.notCalled,
        "No discard reached a stale or protected target: " + change
      );
    } finally {
      held.cleanup();
      nativeDiscard.restore();
    }
    if (!win.closed && t.isConnected && !t.closing) {
      browser.resetBrowserSharing(t.linkedBrowser);
      browser.removeTab(t);
    }
  }
  await closeTestWindow(other);
});

add_task(
  async function test_profile_shutdown_cancels_unload_and_private_is_excluded() {
    const privateWin = await openTestWindow({ private: true });
    Assert.equal(ZoarWindow.getCommands(privateWin), null);
    Assert.ok(privateWin.gBrowser.selectedTab);
    await closeTestWindow(privateWin);

    const win = await openTestWindow();
    const repository = ZoarProfile.workspaceRepository;
    // A controlled profile notification can run against the real tab without quitting the harness.
    const profile = new ZoarProfileLifecycle(
      { addObserver() {}, removeObserver() {} },
      undefined,
      () => ({ view: repository.view, ...repository.view, shutdown() {} })
    );
    const lifecycle = new ZoarWindowLifecycle(profile);
    lifecycle.init(win);
    await lifecycle.onDelayedStartup(win);
    const facade = await waitForFacade(win, lifecycle);
    const t = await loadBackgroundTab(win);
    const { id } = await identify(t, facade);
    const held = holdPreparation(win.gBrowser, t);
    const discard = sinon.spy(win.gBrowser, "discardBrowser");
    try {
      const operation = unload(facade, id);
      await held.entered;
      profile.observe(null, "profile-before-change");
      Assert.deepEqual(await operation, { status: "closed" });
      Assert.ok(discard.notCalled);
      Assert.ok(t.linkedPanel);
      Assert.equal(lifecycle.getCommands(win), null);
      held.release();
    } finally {
      held.cleanup();
      discard.restore();
      profile.shutdown();
      await closeTestWindow(win);
    }
  }
);
