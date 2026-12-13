/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

const { HttpServer } = ChromeUtils.importESModule(
  "resource://testing-common/httpd.sys.mjs"
);
const { SessionStore } = ChromeUtils.importESModule(
  "resource:///modules/sessionstore/SessionStore.sys.mjs"
);
const { TabStateFlusher } = ChromeUtils.importESModule(
  "resource:///modules/sessionstore/TabStateFlusher.sys.mjs"
);
const { sinon } = ChromeUtils.importESModule(
  "resource://testing-common/Sinon.sys.mjs"
);
const { ZoarWindow } = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/ZoarWindow.sys.mjs"
);
const { FirefoxSessionAdapter } = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/adapters/firefox/FirefoxSessionAdapter.sys.mjs"
);
const { TAB_METADATA_KEY, parseTabMetadata } = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/session/TabMetadata.sys.mjs"
);

let fixture;
let lazyRequests = 0;
add_setup(function startIdentityFixture() {
  const server = new HttpServer();
  for (const page of ["one", "two", "duplicate", "lazy", "failure"]) {
    server.registerPathHandler("/" + page, (_request, response) => {
      if (page === "lazy") {
        lazyRequests++;
      }
      response.setHeader("Content-Type", "text/html; charset=utf-8", false);
      response.setHeader("Cache-Control", "no-store", false);
      response.write(
        `<!doctype html><title>${page}</title><p>Zoar fixture</p>`
      );
    });
  }
  server.start(-1);
  // eslint-disable-next-line sdl/no-insecure-url
  fixture = "http://localhost:" + server.identity.primaryPort;
  registerCleanupFunction(() => new Promise(resolve => server.stop(resolve)));
});

function raw(tab) {
  return SessionStore.getCustomTabValue(tab, TAB_METADATA_KEY);
}

function nativeId(tab) {
  return parseTabMetadata(raw(tab)).id ?? null;
}

async function openWindow(options) {
  const win = await BrowserTestUtils.openNewBrowserWindow(options);
  registerCleanupFunction(() => closeWindow(win));
  await TestUtils.waitForCondition(() => ZoarWindow.getPhase(win) === "ready");
  return win;
}

async function closeWindow(win) {
  if (!win.closed) {
    // Firefox's test helper for a fully flushed close inserts lazy browsers.
    const closed = BrowserTestUtils.domWindowClosed(win);
    win.close();
    await closed;
  }
}

function waitForEntry(registry, predicate, message) {
  return TestUtils.waitForCondition(
    () => registry.getSnapshot().tabs.find(predicate),
    message
  );
}

function waitForId(win, tab) {
  const registry = ZoarWindow.getTabRegistry(win);
  return waitForEntry(
    registry,
    entry => entry.persistentId && entry.persistentId === nativeId(tab),
    "The same valid UUID is available through SessionStore and the snapshot"
  );
}

add_task(async function test_identity_over_native_load_unload_and_undo() {
  const win = await openWindow();
  const browser = win.gBrowser;
  const registry = ZoarWindow.getTabRegistry(win);
  const originalTab = browser.selectedTab;
  const tab = await BrowserTestUtils.openNewForegroundTab(
    browser,
    fixture + "/one"
  );
  const original = await waitForId(win, tab);
  Assert.equal(
    parseTabMetadata(raw(tab)).status,
    "valid",
    "Fresh tab has valid metadata"
  );
  await TestUtils.waitForCondition(() => JSON.parse(raw(tab)).workspaceId);
  Assert.deepEqual(Object.keys(JSON.parse(raw(tab))).sort(), [
    "favorite",
    "folderId",
    "id",
    "order",
    "position",
    "schemaVersion",
    "workspaceId",
  ]);

  let loaded = BrowserTestUtils.browserLoaded(
    tab.linkedBrowser,
    false,
    fixture + "/two"
  );
  BrowserTestUtils.startLoadingURIString(tab.linkedBrowser, fixture + "/two");
  await loaded;
  await waitForEntry(
    registry,
    entry => entry.id === original.id && entry.url === fixture + "/two"
  );
  Assert.equal(
    (await waitForId(win, tab)).persistentId,
    original.persistentId,
    "Navigation preserves UUID"
  );

  loaded = BrowserTestUtils.browserLoaded(
    tab.linkedBrowser,
    false,
    fixture + "/two"
  );
  tab.linkedBrowser.reload();
  await loaded;
  Assert.equal(
    (await waitForId(win, tab)).persistentId,
    original.persistentId,
    "Reload preserves UUID"
  );

  await BrowserTestUtils.switchTab(browser, originalTab);
  await browser.prepareDiscardBrowser(tab);
  Assert.ok(browser.discardBrowser(tab, true));
  const discarded = await waitForEntry(
    registry,
    entry => entry.id === original.id && entry.residency === "unloaded"
  );
  Assert.equal(discarded.persistentId, original.persistentId);
  Assert.ok(!tab.linkedPanel);
  const restored = BrowserTestUtils.waitForEvent(tab, "SSTabRestored");
  Assert.equal(registry.selectTab(original.id).status, "applied");
  await restored;
  Assert.equal(
    (await waitForId(win, tab)).persistentId,
    original.persistentId,
    "Native restore preserves UUID"
  );

  await browser.prepareDiscardBrowser(tab);
  Assert.equal(registry.closeTab(original.id).status, "applied");
  const reopenedTab = SessionStore.undoCloseTab(win, 0, win);
  const reopened = await waitForId(win, reopenedTab);
  Assert.equal(
    reopened.persistentId,
    original.persistentId,
    "Undo close recovers UUID"
  );
  Assert.notEqual(
    reopened.id,
    original.id,
    "Undo close still creates a new runtime handle"
  );
  await closeWindow(win);
});

add_task(async function test_duplicate_reconciles_after_asynchronous_copy() {
  const win = await openWindow();
  const browser = win.gBrowser;
  const registry = ZoarWindow.getTabRegistry(win);
  const tab = await BrowserTestUtils.openNewForegroundTab(
    browser,
    fixture + "/duplicate"
  );
  const original = await waitForId(win, tab);
  const first = SessionStore.duplicateTab(win, tab, 0, false);
  Assert.equal(
    SessionStore.getCustomTabValueStatus(first),
    null,
    "Native copy starts pending"
  );
  Assert.equal(raw(first), "", "Pending copy has no Zoar metadata");
  const firstEntry = await waitForId(win, first);
  Assert.notEqual(
    firstEntry.persistentId,
    original.persistentId,
    "Native duplicate gets a new UUID"
  );

  const liveIds = new Set(registry.getSnapshot().tabs.map(entry => entry.id));
  const second = SessionStore.duplicateTab(win, tab, 0, false);
  Assert.equal(SessionStore.getCustomTabValueStatus(second), null);
  Assert.equal(
    registry.closeTab(original.id).status,
    "applied",
    "Source closes before the asynchronous copy completes"
  );
  const snapshots = [];
  const unsubscribe = registry.subscribe(snapshot => snapshots.push(snapshot));
  try {
    const secondEntry = await waitForEntry(
      registry,
      entry =>
        !liveIds.has(entry.id) &&
        entry.persistentId &&
        entry.persistentId === nativeId(second)
    );
    Assert.notEqual(
      secondEntry.persistentId,
      original.persistentId,
      "A closed original cannot donate its UUID to a duplicate"
    );
    Assert.notEqual(secondEntry.persistentId, firstEntry.persistentId);
    Assert.ok(
      snapshots.every(snapshot => {
        const ids = snapshot.tabs
          .map(entry => entry.persistentId)
          .filter(Boolean);
        return ids.length === new Set(ids).size;
      }),
      "Native duplicate never publishes a UUID collision"
    );
  } finally {
    unsubscribe();
    await closeWindow(win);
  }
});

add_task(async function test_adoption_and_failed_swap() {
  const first = await openWindow();
  const second = await openWindow();
  const a = ZoarWindow.getTabRegistry(first);
  const b = ZoarWindow.getTabRegistry(second);
  const tab = await BrowserTestUtils.openNewForegroundTab(
    first.gBrowser,
    fixture + "/one"
  );
  const original = await waitForId(first, tab);
  Assert.notEqual(
    original.persistentId,
    (await waitForId(second, second.gBrowser.selectedTab)).persistentId
  );
  const originalRaw = raw(tab);
  SessionStore.setCustomTabValue(tab, "test.zoar-adoption", "native value");

  const failedSwap = sinon
    .stub(second.gBrowser, "swapBrowsersAndCloseOther")
    .returns(false);
  try {
    Assert.equal(second.gBrowser.adoptTab(tab, { tabIndex: 1 }), null);
    Assert.ok(
      failedSwap.calledOnce,
      "Injected refusal reached the native rollback path"
    );
    await TestUtils.waitForTick();
    Assert.equal(
      raw(tab),
      originalRaw,
      "Failed adoption leaves native source metadata intact"
    );
    Assert.equal(
      SessionStore.getCustomTabValue(tab, "test.zoar-adoption"),
      "native value",
      "Other custom values also survive the failed swap"
    );
    Assert.equal(
      (await waitForId(first, tab)).persistentId,
      original.persistentId
    );
  } finally {
    failedSwap.restore();
  }

  let publishedCollision = false;
  const checkSnapshots = () => {
    const ids = [...a.getSnapshot().tabs, ...b.getSnapshot().tabs]
      .map(entry => entry.persistentId)
      .filter(Boolean);
    publishedCollision ||= ids.length !== new Set(ids).size;
  };
  const unsubA = a.subscribe(checkSnapshots);
  const unsubB = b.subscribe(checkSnapshots);
  try {
    const movedTab = second.gBrowser.adoptTab(tab, { tabIndex: 1 });
    Assert.ok(movedTab);
    const moved = await waitForId(second, movedTab);
    Assert.equal(
      moved.persistentId,
      original.persistentId,
      "Adoption preserves persistent UUID"
    );
    Assert.notEqual(moved.id, original.id);
    Assert.equal(
      SessionStore.getCustomTabValue(movedTab, "test.zoar-adoption"),
      "native value",
      "Native custom values move with the confirmed adoption"
    );
    Assert.equal(a.selectTab(original.id).status, "invalid-target");
    Assert.ok(
      !publishedCollision,
      "No snapshot exposed simultaneous owners during adoption"
    );
  } finally {
    unsubA();
    unsubB();
    await closeWindow(first);
    await closeWindow(second);
  }
});

add_task(async function test_adoption_and_close_during_native_duplicate() {
  const first = await openWindow();
  const second = await openWindow();
  const source = await BrowserTestUtils.openNewForegroundTab(
    first.gBrowser,
    fixture + "/duplicate"
  );
  const original = await waitForId(first, source);
  const key = "test.pending-native-copy";
  SessionStore.setCustomTabValue(source, key, "ordinary custom value");
  const browser = source.linkedBrowser;
  await TabStateFlusher.flush(browser);
  const anchor = second.gBrowser.selectedTab;
  try {
    const toClose = SessionStore.duplicateTab(first, source, 0, false, true);
    first.gBrowser.removeTab(toClose);
    const toReplace = SessionStore.duplicateTab(first, source, 0, false, true);
    SessionStore.setTabState(
      toReplace,
      JSON.stringify({
        entries: [{ url: fixture + "/two" }],
        extData: { [key]: "newer restore" },
      })
    );
    const toMove = SessionStore.duplicateTab(first, source, 0, false, true);
    Assert.equal(SessionStore.getCustomTabValueStatus(toMove), null);
    const moved = second.gBrowser.adoptTab(toMove, { tabIndex: 1 });
    Assert.ok(moved, "Firefox accepted a pending duplicate in another window");
    const movedAgain = first.gBrowser.adoptTab(moved, { tabIndex: 1 });
    Assert.ok(movedAgain, "Firefox accepted a second adoption before flush");
    Assert.equal(SessionStore.getCustomTabValueStatus(movedAgain), null);
    const closingWindow = SessionStore.duplicateTab(
      second,
      source,
      0,
      false,
      true
    );
    Assert.equal(SessionStore.getCustomTabValueStatus(closingWindow), null);
    Assert.equal(second.gBrowser.selectedTab, anchor);
    await closeWindow(second);
    await TestUtils.waitForCondition(
      () =>
        SessionStore.getCustomTabValue(movedAgain, key) ===
        "ordinary custom value",
      "The native history copy finished on the current tab"
    );
    Assert.equal(first.gBrowser.selectedTab, source);
    Assert.notEqual(
      (await waitForId(first, movedAgain)).persistentId,
      original.persistentId
    );
    Assert.equal(
      (await waitForId(first, source)).persistentId,
      original.persistentId
    );
    Assert.ok(!first.gBrowser.openTabs.includes(toClose));
    Assert.equal(
      SessionStore.getCustomTabValue(toReplace, key),
      "newer restore"
    );
    Assert.equal(
      JSON.parse(SessionStore.getTabState(toReplace)).entries.at(-1).url,
      fixture + "/two",
      "A late duplicate cannot overwrite the replacement state"
    );
    const state = JSON.parse(SessionStore.getTabState(movedAgain));
    Assert.equal(state.entries.at(-1).url, fixture + "/duplicate");
  } finally {
    await closeWindow(second);
    await closeWindow(first);
  }
});

add_task(async function test_native_collision_and_metadata_versions() {
  const win = await openWindow();
  const browser = win.gBrowser;
  const registry = ZoarWindow.getTabRegistry(win);
  const owner = await BrowserTestUtils.openNewForegroundTab(
    browser,
    fixture + "/one"
  );
  const identity = await waitForId(win, owner);
  const newcomer = browser.addWebTab(fixture + "/two");
  SessionStore.setCustomTabValue(newcomer, TAB_METADATA_KEY, raw(owner));
  const repaired = await waitForEntry(
    registry,
    entry =>
      entry.persistentId &&
      entry.persistentId !== identity.persistentId &&
      entry.persistentId === nativeId(newcomer)
  );
  Assert.equal(
    nativeId(owner),
    identity.persistentId,
    "Current live owner keeps its UUID"
  );

  const malformed = '{"schemaVersion":1,"id":"malformed","extension":true}';
  SessionStore.setCustomTabValue(newcomer, TAB_METADATA_KEY, malformed);
  browser.pinTab(newcomer);
  const repairedAgain = await waitForEntry(
    registry,
    entry =>
      entry.id === repaired.id &&
      entry.persistentId &&
      entry.persistentId !== repaired.persistentId
  );
  Assert.equal(
    JSON.parse(raw(newcomer)).extension,
    true,
    "Repair preserves other fields in the recognized schema"
  );
  Assert.equal(repairedAgain.persistentId, nativeId(newcomer));

  const unsupported = '{"schemaVersion":42,"id":"untouched","extension":true}';
  SessionStore.setCustomTabValue(newcomer, TAB_METADATA_KEY, unsupported);
  browser.unpinTab(newcomer);
  await waitForEntry(
    registry,
    entry => entry.id === repaired.id && entry.persistentId === null
  );
  Assert.equal(
    raw(newcomer),
    unsupported,
    "Newer schema is preserved byte for byte"
  );
  Assert.equal(
    registry.selectTab(repaired.id).status,
    "applied",
    "Runtime handles remain usable without a UUID"
  );

  const previous = raw(owner);
  await browser.prepareDiscardBrowser(owner);
  Assert.equal(registry.closeTab(identity.id).status, "applied");
  await TestUtils.waitForCondition(() =>
    registry.getSnapshot().tabs.every(entry => entry.id !== identity.id)
  );
  const replacement = browser.addWebTab("about:blank");
  SessionStore.setCustomTabValue(replacement, TAB_METADATA_KEY, previous);
  Assert.equal(
    (await waitForId(win, replacement)).persistentId,
    identity.persistentId
  );
  const reopened = SessionStore.undoCloseTab(win, 0, win);
  const undoEntry = await waitForId(win, reopened);
  Assert.notEqual(
    undoEntry.persistentId,
    identity.persistentId,
    "Undo close repairs a collision with a live owner"
  );
  Assert.equal(nativeId(replacement), identity.persistentId);
  await closeWindow(win);
});

add_task(async function test_write_failure_falls_back_and_can_recover() {
  const win = await openWindow();
  const registry = ZoarWindow.getTabRegistry(win);
  const realWrite = FirefoxSessionAdapter.prototype.write;
  let target;
  let fail = true;
  const write = sinon
    .stub(FirefoxSessionAdapter.prototype, "write")
    .callsFake(function (tab, data) {
      realWrite.call(this, tab, data);
      if (tab === target && fail) {
        throw new Error(
          "Simulated delayed-save failure after writing to memory"
        );
      }
    });
  try {
    target = win.gBrowser.addWebTab(fixture + "/failure");
    const unavailable = await waitForEntry(
      registry,
      entry => entry.url === fixture + "/failure" && entry.persistentId === null
    );
    Assert.ok(
      nativeId(target),
      "The failed setter had modified only the in-memory value"
    );
    Assert.equal(registry.selectTab(unavailable.id).status, "applied");
    fail = false;
    win.gBrowser.pinTab(target);
    const recovered = await waitForId(win, target);
    Assert.equal(
      recovered.id,
      unavailable.id,
      "Recovery keeps the command handle"
    );
    Assert.ok(write.callCount > 1);
  } finally {
    write.restore();
    await closeWindow(win);
  }
});

add_task(async function test_lazy_identity_and_private_exclusion() {
  const win = await openWindow();
  const browser = win.gBrowser;
  const registry = ZoarWindow.getTabRegistry(win);
  const privateWin = await openWindow({ private: true });
  const privateTab = await BrowserTestUtils.openNewForegroundTab(
    privateWin.gBrowser,
    fixture + "/one"
  );
  Assert.equal(ZoarWindow.getTabRegistry(privateWin), null);
  Assert.equal(raw(privateTab), "", "Private tab has no persisted UUID");
  await closeWindow(privateWin);

  let insertions = 0;
  const lazyTabs = new Set();
  const observeInsertions = event => {
    if (lazyTabs.has(event.target)) {
      insertions++;
    }
  };
  const requestsBefore = lazyRequests;
  browser.tabContainer.addEventListener(
    "TabBrowserInserted",
    observeInsertions
  );
  try {
    for (let i = 0; i < 5; i++) {
      const tab = browser.addWebTab(fixture + "/lazy?" + i, {
        createLazyBrowser: true,
        lazyTabTitle: "Dormant " + i,
      });
      lazyTabs.add(tab);
      Assert.ok(!tab.linkedPanel);
    }
    const entries = await Promise.all(
      [...lazyTabs].map(tab => waitForId(win, tab))
    );
    Assert.equal(new Set(entries.map(entry => entry.persistentId)).size, 5);
    const moved = [...lazyTabs].at(-1);
    browser.moveTabTo(moved, { tabIndex: 0 });
    await TestUtils.waitForCondition(
      () => registry.getSnapshot().tabs[0]?.persistentId === nativeId(moved)
    );
    Assert.ok(
      [...lazyTabs].every(tab => !tab.linkedPanel),
      "All native browsers are still unloaded"
    );
    Assert.equal(insertions, 0);
    Assert.equal(lazyRequests, requestsBefore);
    info(
      `Lazy UUIDs: ${entries.length} tabs, ${insertions} insertions, ${lazyRequests - requestsBefore} HTTP requests`
    );
  } finally {
    await closeWindow(win);
    browser.tabContainer.removeEventListener(
      "TabBrowserInserted",
      observeInsertions
    );
  }
});
