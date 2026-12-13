/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

const { HttpServer } = ChromeUtils.importESModule(
  "resource://testing-common/httpd.sys.mjs"
);
const { PromptTestUtils } = ChromeUtils.importESModule(
  "resource://testing-common/PromptTestUtils.sys.mjs"
);
const { SessionStore } = ChromeUtils.importESModule(
  "resource:///modules/sessionstore/SessionStore.sys.mjs"
);
const { sinon } = ChromeUtils.importESModule(
  "resource://testing-common/Sinon.sys.mjs"
);
const { ZoarProfileLifecycle } = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/ZoarStartup.sys.mjs"
);
const { ZoarWindow, ZoarWindowLifecycle } = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/ZoarWindow.sys.mjs"
);

let fixture;
let lazyRequests = 0;

add_setup(function startFixture() {
  const server = new HttpServer();
  for (const page of ["first", "second", "lazy", "refusal"]) {
    server.registerPathHandler("/" + page, (_request, response) => {
      if (page === "lazy") {
        lazyRequests++;
      }
      response.setHeader("Content-Type", "text/html; charset=utf-8", false);
      response.setHeader("Cache-Control", "no-store", false);
      response.write(
        `<!doctype html><title>Zoar ${page}</title><p>Local fixture</p>`
      );
    });
  }
  server.start(-1);
  // eslint-disable-next-line sdl/no-insecure-url
  fixture = "http://localhost:" + server.identity.primaryPort;
  registerCleanupFunction(() => new Promise(resolve => server.stop(resolve)));
});

async function openTestWindow(options) {
  const win = await BrowserTestUtils.openNewBrowserWindow(options);
  registerCleanupFunction(async () => {
    if (!win.closed) {
      await BrowserTestUtils.closeWindow(win);
    }
  });
  await TestUtils.waitForCondition(
    () => ZoarWindow.getPhase(win) === "ready",
    "Zoar reached native readiness"
  );
  return win;
}

function row(registry, id) {
  return registry.getSnapshot().tabs.find(tab => tab.id === id);
}

function waitForRow(registry, predicate, message) {
  return TestUtils.waitForCondition(
    () => registry.getSnapshot().tabs.find(predicate),
    message
  );
}

add_task(async function test_native_enumeration_commands_and_metadata() {
  const win = await openTestWindow();
  const browser = win.gBrowser;
  const registry = ZoarWindow.getTabRegistry(win);
  const initial = registry.getSnapshot();
  const nativeSelected = browser.selectedTab;
  Assert.equal(initial.tabs.length, browser.openTabs.length);
  Assert.equal(
    initial.tabs[browser.openTabs.indexOf(nativeSelected)].id,
    initial.selectedTabId,
    "The selected ID corresponds to the native selected tab"
  );
  Assert.ok(Object.isFrozen(initial) && Object.isFrozen(initial.tabs));
  Assert.ok(initial.tabs.every(Object.isFrozen));
  Assert.deepEqual(Object.keys(initial.tabs[0]).sort(), [
    "busy",
    "hidden",
    "id",
    "pending",
    "persistentId",
    "pinned",
    "residency",
    "selected",
    "title",
    "url",
  ]);

  const revisions = [];
  const unsubscribe = registry.subscribe(snapshot =>
    revisions.push(snapshot.revision)
  );

  for (const url of [
    "about:config",
    "chrome://browser/content/browser.xhtml",
    "javascript:0",
    "file:///tmp/zoar",
    "data:text/plain,test",
    "https://user:password@localhost/",
    "/relative",
    null,
  ]) {
    Assert.deepEqual(registry.openTab(url), { status: "invalid-url" });
  }
  await TestUtils.waitForTick();
  Assert.strictEqual(
    registry.getSnapshot(),
    initial,
    "Rejected inputs do not change the snapshot"
  );

  const opened = registry.openTab(fixture + "/first");
  Assert.equal(opened.status, "applied");
  const id = opened.tabId;
  const nativeTab = browser.openTabs.find(tab => tab !== nativeSelected);
  await waitForRow(
    registry,
    tab =>
      tab.id === id &&
      tab.url === fixture + "/first" &&
      tab.title === "Zoar first",
    "Native location and tab title reach the adapter"
  );
  Assert.equal(initial.tabs.length, 1, "Older snapshots remain unchanged");
  Assert.greater(registry.getSnapshot().revision, initial.revision);
  Assert.equal(registry.getSnapshot().selectedTabId, initial.selectedTabId);

  await SpecialPowers.spawn(nativeTab.linkedBrowser, [], () => {
    content.history.pushState(null, "", "#changed");
  });
  await waitForRow(
    registry,
    tab => tab.id === id && tab.url.endsWith("#changed"),
    "Background same-document navigation updates the URL"
  );
  await SpecialPowers.spawn(nativeTab.linkedBrowser, [], () => {
    content.document.title = "Updated native title";
  });
  await waitForRow(
    registry,
    tab => tab.id === id && tab.title === "Updated native title",
    "Native title change is propagated"
  );

  browser.moveTabTo(nativeTab, { tabIndex: 0 });
  await TestUtils.waitForCondition(
    () => registry.getSnapshot().tabs[0].id === id,
    "TabMove updates snapshot order"
  );
  browser.pinTab(nativeTab);
  await waitForRow(
    registry,
    tab => tab.id === id && tab.pinned,
    "Native pin is reflected"
  );
  browser.unpinTab(nativeTab);
  await waitForRow(
    registry,
    tab => tab.id === id && !tab.pinned,
    "Native unpin is reflected"
  );

  const root = win.document.documentElement;
  root.setAttribute("window-modal-open", "true");
  try {
    Assert.deepEqual(registry.selectTab(id), { status: "not-applied" });
    Assert.equal(
      browser.selectedTab,
      nativeSelected,
      "Firefox refused selection during modal state"
    );
    await TestUtils.waitForTick();
    Assert.equal(registry.getSnapshot().selectedTabId, initial.selectedTabId);
  } finally {
    root.removeAttribute("window-modal-open");
  }

  Assert.deepEqual(registry.selectTab(id), { status: "applied" });
  Assert.equal(browser.selectedTab, nativeTab);
  await TestUtils.waitForCondition(
    () => registry.getSnapshot().selectedTabId === id,
    "TabSelect updates the selected ID"
  );
  await browser.prepareDiscardBrowser(nativeTab);
  let closeBeforeRemoval = false;
  nativeTab.addEventListener(
    "TabClose",
    () => {
      closeBeforeRemoval = nativeTab.closing && nativeTab.isConnected;
    },
    { once: true }
  );
  Assert.deepEqual(registry.closeTab(id), { status: "applied" });
  Assert.ok(
    closeBeforeRemoval,
    "TabClose occurs before Firefox detaches the tab"
  );
  await TestUtils.waitForCondition(
    () => !row(registry, id),
    "TabClose removes the row"
  );
  Assert.deepEqual(registry.selectTab(id), { status: "invalid-target" });
  Assert.deepEqual(registry.closeTab(id), { status: "invalid-target" });

  const beforeUndo = new Set(registry.getSnapshot().tabs.map(tab => tab.id));
  SessionStore.undoCloseTab(win, 0);
  const restored = await waitForRow(
    registry,
    tab => !beforeUndo.has(tab.id) && tab.url === fixture + "/first#changed",
    "Native undo close restores the tab and its location"
  );
  Assert.notEqual(restored.id, id, "Undo close receives a new runtime ID");
  Assert.deepEqual(
    revisions,
    revisions.toSorted((a, b) => a - b)
  );
  Assert.equal(
    revisions.length,
    new Set(revisions).size,
    "Revisions are unique"
  );

  unsubscribe();
  const count = revisions.length;
  const blank = registry.openTab("about:blank");
  Assert.equal(blank.status, "applied");
  await waitForRow(
    registry,
    tab => tab.id === blank.tabId && tab.url === "about:blank",
    "The exact about:blank URL is allowed"
  );
  Assert.equal(
    revisions.length,
    count,
    "Unsubscribed listeners are not called"
  );
  await BrowserTestUtils.closeWindow(win);
});

add_task(async function test_lazy_metadata_never_inserts_or_loads() {
  const win = await openTestWindow();
  const browser = win.gBrowser;
  const registry = ZoarWindow.getTabRegistry(win);
  const url = fixture + "/lazy";
  const requestsBefore = lazyRequests;
  let insertions = 0;
  const tabs = new Set();
  function onInsert(event) {
    if (tabs.has(event.target)) {
      insertions++;
    }
  }
  browser.tabContainer.addEventListener("TabBrowserInserted", onInsert);
  try {
    for (let i = 0; i < 5; i++) {
      const tab = browser.addWebTab(url + "?" + i, {
        createLazyBrowser: true,
        lazyTabTitle: "Unloaded " + i,
      });
      tabs.add(tab);
      Assert.ok(!tab.linkedPanel, "Native tab has no inserted panel");
    }
    await TestUtils.waitForCondition(
      () =>
        registry.getSnapshot().tabs.filter(tab => tab.url.startsWith(url))
          .length === tabs.size,
      "All five native TabOpen events are reflected"
    );
    for (let i = 0; i < tabs.size; i++) {
      const tab = registry
        .getSnapshot()
        .tabs.find(entry => entry.url === url + "?" + i);
      Assert.equal(tab.title, "Unloaded " + i);
      Assert.equal(tab.residency, "unloaded");
      Assert.ok(tab.pending);
    }

    browser.moveTabTo([...tabs].at(-1), { tabIndex: 0 });
    await TestUtils.waitForCondition(
      () => registry.getSnapshot().tabs[0].url === url + "?4",
      "A second reconciliation reads the same unloaded browsers"
    );
    await TestUtils.waitForTick();
    Assert.ok(
      [...tabs].every(tab => !tab.linkedPanel),
      "All five native panels remain uninserted"
    );
    Assert.equal(insertions, 0, "No TabBrowserInserted event occurred");
    Assert.equal(
      lazyRequests,
      requestsBefore,
      "The HTTP fixture received zero lazy document requests"
    );
    info(
      `Lazy metadata for ${tabs.size} tabs: ${insertions} insertions and ${lazyRequests - requestsBefore} HTTP requests`
    );
  } finally {
    browser.tabContainer.removeEventListener("TabBrowserInserted", onInsert);
    // The browser-chrome closeWindow helper inserts lazy browsers for its flush.
    const closed = BrowserTestUtils.domWindowClosed(win);
    win.close();
    await closed;
  }
});

add_task(async function test_native_refusal_and_last_tab_behavior() {
  const win = await openTestWindow();
  const registry = ZoarWindow.getTabRegistry(win);
  const nativeTab = await BrowserTestUtils.openNewForegroundTab(
    win.gBrowser,
    fixture + "/refusal"
  );
  const entry = await waitForRow(
    registry,
    tab => tab.url === fixture + "/refusal",
    "Native tab is registered"
  );
  await SpecialPowers.spawn(nativeTab.linkedBrowser, [], () => {
    content.addEventListener(
      "click",
      () => {
        content.onbeforeunload = event => event.preventDefault();
      },
      { once: true }
    );
  });
  await BrowserTestUtils.synthesizeMouseAtCenter(
    "p",
    {},
    nativeTab.linkedBrowser
  );
  try {
    await TestUtils.waitForCondition(
      () => nativeTab.linkedBrowser.hasBeforeUnload,
      "The loaded fixture installed its beforeunload handler with user activation"
    );
    const dialog = PromptTestUtils.handleNextPrompt(
      win,
      { modalType: Ci.nsIPrompt.MODAL_TYPE_CONTENT, promptType: "confirmEx" },
      { buttonNumClick: 1 }
    );
    Assert.deepEqual(registry.closeTab(entry.id), {
      status: "not-applied",
    });
    await dialog;
    Assert.ok(
      nativeTab.isConnected && !nativeTab.closing,
      "Firefox kept the tab after Cancel"
    );
    Assert.ok(
      row(registry, entry.id),
      "The registry kept the tab Firefox refused to close"
    );
  } finally {
    await SpecialPowers.spawn(nativeTab.linkedBrowser, [], () => {
      content.onbeforeunload = null;
    });
  }
  Assert.deepEqual(registry.closeTab(entry.id), { status: "applied" });
  await TestUtils.waitForCondition(() => !row(registry, entry.id));

  await SpecialPowers.pushPrefEnv({
    set: [["browser.tabs.closeWindowWithLastTab", false]],
  });
  try {
    const last = registry.getSnapshot().selectedTabId;
    Assert.deepEqual(registry.closeTab(last), { status: "applied" });
    await TestUtils.waitForCondition(
      () => registry.getSnapshot().tabs.length === 1 && !row(registry, last),
      "Firefox keeps the window open with a replacement tab"
    );
    Assert.ok(!win.closed);
  } finally {
    await SpecialPowers.popPrefEnv();
  }

  await SpecialPowers.pushPrefEnv({
    set: [["browser.tabs.closeWindowWithLastTab", true]],
  });
  try {
    const last = registry.getSnapshot().selectedTabId;
    const closed = BrowserTestUtils.domWindowClosed(win);
    Assert.deepEqual(registry.closeTab(last), { status: "applied" });
    await closed;
    await TestUtils.waitForCondition(
      () => !registry.getSnapshot().tabs.length,
      "The last-tab fast path closes the window and native unload clears the registry"
    );
    Assert.equal(ZoarWindow.getTabRegistry(win), null);
  } finally {
    await SpecialPowers.popPrefEnv();
  }
});

add_task(async function test_native_discard_and_restore() {
  const win = await openTestWindow();
  const browser = win.gBrowser;
  const registry = ZoarWindow.getTabRegistry(win);
  const original = browser.selectedTab;
  const url = fixture + "/second";
  const tab = await BrowserTestUtils.openNewForegroundTab(browser, url);
  const { id } = await waitForRow(
    registry,
    entry => entry.url === url && entry.residency === "inserted",
    "A normal native selection loads the fixture"
  );
  await BrowserTestUtils.switchTab(browser, original);
  await browser.prepareDiscardBrowser(tab);
  Assert.ok(
    browser.discardBrowser(tab, true),
    "Firefox discarded the background tab"
  );
  await waitForRow(
    registry,
    entry =>
      entry.id === id && entry.url === url && entry.residency === "unloaded",
    "TabBrowserDiscarded updates the snapshot without changing its ID"
  );
  Assert.ok(!tab.linkedPanel);

  const inserted = BrowserTestUtils.waitForEvent(tab, "TabBrowserInserted");
  const restored = BrowserTestUtils.waitForEvent(tab, "SSTabRestored");
  // Selection restores the native tab as usual.
  Assert.deepEqual(registry.selectTab(id), { status: "applied" });
  await Promise.all([inserted, restored]);
  await waitForRow(
    registry,
    entry =>
      entry.id === id &&
      entry.url === url &&
      entry.selected &&
      entry.residency === "inserted" &&
      !entry.pending,
    "Native restore reconciles residency, selection and location"
  );
  await BrowserTestUtils.closeWindow(win);
});

add_task(
  async function test_multiwindow_adoption_private_and_listener_cleanup() {
    const first = await openTestWindow();
    const second = await openTestWindow();
    const privateWin = await openTestWindow({ private: true });
    const a = ZoarWindow.getTabRegistry(first);
    const b = ZoarWindow.getTabRegistry(second);
    Assert.equal(
      ZoarWindow.getTabRegistry(privateWin),
      null,
      "Private windows have no registry"
    );
    Assert.ok(
      privateWin.gBrowser.selectedTab,
      "Native private browsing is available"
    );
    await BrowserTestUtils.closeWindow(privateWin);

    const tab = await BrowserTestUtils.openNewForegroundTab(
      first.gBrowser,
      fixture + "/second"
    );
    const old = await waitForRow(
      a,
      entry => entry.url === fixture + "/second",
      "First window sees its tab"
    );
    const untouched = b.getSnapshot();
    Assert.deepEqual(b.selectTab(old.id), { status: "invalid-target" });
    Assert.deepEqual(b.closeTab(old.id), { status: "invalid-target" });
    Assert.strictEqual(b.getSnapshot(), untouched);

    const adopted = second.gBrowser.adoptTab(tab, { tabIndex: 1 });
    Assert.ok(adopted, "Firefox adopted the tab natively");
    await TestUtils.waitForCondition(
      () => !row(a, old.id),
      "First window drops the adopted tab"
    );
    const entry = await waitForRow(
      b,
      candidate => candidate.url === fixture + "/second",
      "Second window sees the adopted tab"
    );
    Assert.notEqual(
      entry.id,
      old.id,
      "Adoption gives the tab a new window-local identity"
    );
    Assert.deepEqual(a.selectTab(old.id), { status: "invalid-target" });
    const ids = [...a.getSnapshot().tabs, ...b.getSnapshot().tabs].map(
      candidate => candidate.id
    );
    Assert.equal(
      new Set(ids).size,
      ids.length,
      "Live tab IDs are unique across windows"
    );

    const removed = sinon.spy(
      first.gBrowser.tabContainer,
      "removeEventListener"
    );
    const removeProgress = sinon.spy(
      first.gBrowser,
      "removeTabsProgressListener"
    );
    try {
      await BrowserTestUtils.closeWindow(first);
      const listener = removeProgress
        .getCalls()
        .map(call => call.args[0])
        .find(candidate => candidate?.constructor.name === "FirefoxTabAdapter");
      Assert.ok(
        listener,
        "Window close removed the Zoar tabs progress listener"
      );
      const events = removed
        .getCalls()
        .filter(call => call.args[1] === listener)
        .map(call => call.args[0]);
      for (const type of [
        "TabOpen",
        "TabClose",
        "TabSelect",
        "TabMove",
        "TabAttrModified",
        "TabShow",
        "TabHide",
        "TabPinned",
        "TabUnpinned",
        "TabBrowserInserted",
        "TabBrowserDiscarded",
        "SSTabRestoring",
        "SSTabRestored",
      ]) {
        Assert.equal(
          events.filter(event => event === type).length,
          1,
          "Removed " + type
        );
      }
      Assert.equal(ZoarWindow.getTabRegistry(first), null);
      Assert.deepEqual(a.getSnapshot().tabs, []);
      Assert.deepEqual(a.openTab("about:blank"), { status: "unavailable" });
      Assert.equal(ZoarWindow.getTabRegistry(second), b);
      Assert.ok(row(b, entry.id), "Second registry remains active");
    } finally {
      removeProgress.restore();
      removed.restore();
      await BrowserTestUtils.closeWindow(second);
    }
  }
);

add_task(async function test_profile_shutdown_disposes_registry() {
  const win = await openTestWindow();
  // Exercise the profile notification without shutting down the test browser.
  const profile = new ZoarProfileLifecycle(
    { addObserver() {}, removeObserver() {} },
    undefined,
    () => null
  );
  const lifecycle = new ZoarWindowLifecycle(profile);
  lifecycle.init(win);
  Assert.equal(
    lifecycle.getTabRegistry(win),
    null,
    "Readiness gates the registry"
  );
  await lifecycle.onDelayedStartup(win);
  const registry = lifecycle.getTabRegistry(win);
  const removeProgress = sinon.spy(win.gBrowser, "removeTabsProgressListener");
  try {
    let notifications = 0;
    registry.subscribe(() => notifications++);
    win.gBrowser.pinTab(win.gBrowser.selectedTab);
    profile.observe(null, "profile-before-change");
    await TestUtils.waitForTick();
    Assert.equal(
      notifications,
      0,
      "Profile shutdown cancels queued notifications"
    );
    Assert.ok(
      removeProgress.calledOnce,
      "Profile shutdown detached the progress listener"
    );
    Assert.deepEqual(registry.getSnapshot().tabs, []);
    Assert.equal(lifecycle.getTabRegistry(win), null);
    Assert.equal(registry.openTab("about:blank").status, "unavailable");
  } finally {
    profile.shutdown();
    removeProgress.restore();
    await BrowserTestUtils.closeWindow(win);
  }
});
