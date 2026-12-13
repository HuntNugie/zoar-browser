/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

const { ZoarProfile, ZoarProfileLifecycle } = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/ZoarStartup.sys.mjs"
);
const { ZoarWindow, ZoarWindowLifecycle } = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/ZoarWindow.sys.mjs"
);

async function openZoarTestWindow(options) {
  const win = await BrowserTestUtils.openNewBrowserWindow(options);
  registerCleanupFunction(async () => {
    if (!win.closed) {
      await BrowserTestUtils.closeWindow(win);
    }
  });
  await TestUtils.waitForCondition(
    () => ZoarWindow.getPhase(win) === "ready",
    "Native window categories advanced the Zoar phase to ready"
  );
  return win;
}

add_task(async function test_native_window_lifecycle() {
  Assert.ok(Services.prefs.getBoolPref("zoar.enabled"), "Enabled at startup");
  const first = await openZoarTestWindow();
  const second = await openZoarTestWindow();
  Assert.ok(ZoarProfile.initialized, "The profile lifecycle is initialized");

  ZoarWindow.init(first);
  await ZoarWindow.onDelayedStartup(first);
  Assert.equal(ZoarWindow.getPhase(first), "ready", "Duplicate init is inert");

  await BrowserTestUtils.closeWindow(first);
  Assert.equal(ZoarWindow.getPhase(first), null, "Native unload clears state");
  ZoarWindow.uninit(first);
  Assert.equal(ZoarWindow.getPhase(first), null, "Duplicate cleanup is inert");
  Assert.equal(ZoarWindow.getPhase(second), "ready", "Second window stays ready");
  Assert.ok(ZoarProfile.initialized, "Closing a window leaves the profile active");

  await BrowserTestUtils.closeWindow(second);
  const reopened = await openZoarTestWindow();
  Assert.equal(ZoarWindow.getPhase(reopened), "ready", "New windows still initialize");
  await BrowserTestUtils.closeWindow(reopened);
});

add_task(async function test_private_popup_lifecycle() {
  const win = await openZoarTestWindow({
    private: true,
    all: false,
    features: "width=420,height=320,toolbar=no",
  });
  Assert.ok(PrivateBrowsingUtils.isWindowPrivate(win), "The window is private");
  Assert.ok(!win.toolbar.visible, "The window is a popup");
  await BrowserTestUtils.closeWindow(win);
  Assert.equal(ZoarWindow.getPhase(win), null, "Private popup is cleaned up");
});

add_task(async function test_native_immediate_close() {
  const win = OpenBrowserWindow();
  const closed = BrowserTestUtils.domWindowClosed(win);
  Assert.ok(
    !win.gBrowserInit?.delayedStartupFinished,
    "The test closes the window before native delayed startup finishes"
  );
  win.close();
  await closed;
  Assert.equal(ZoarWindow.getPhase(win), null, "Early native close clears state");
});

add_task(async function test_controlled_readiness_and_shutdown() {
  const added = [];
  const removed = [];
  const profile = new ZoarProfileLifecycle({
    addObserver: (...args) => added.push(args),
    removeObserver: (...args) => removed.push(args),
  });
  const sessionReady = Promise.withResolvers();
  const delayed = Promise.withResolvers();
  const lifecycle = new ZoarWindowLifecycle(
    profile,
    () => sessionReady.promise
  );
  const win = { gBrowser: {}, delayedStartupPromise: delayed.promise };
  const otherWin = { gBrowser: {}, delayedStartupPromise: delayed.promise };

  lifecycle.init(win);
  lifecycle.init(win);
  lifecycle.init(otherWin);
  Assert.equal(added.length, 1, "Multiple windows share one profile observer");
  Assert.deepEqual(added[0], [profile, "profile-before-change"]);
  Assert.equal(lifecycle.getPhase(win), "initialized");

  const completion = lifecycle.onDelayedStartup(win);
  const otherCompletion = lifecycle.onDelayedStartup(otherWin);
  Assert.equal(lifecycle.onDelayedStartup(win), undefined, "No duplicate wait");
  delayed.resolve();
  await Promise.resolve();
  Assert.equal(lifecycle.getPhase(win), "waiting", "Window still needs SessionStore");

  lifecycle.uninit(win);
  lifecycle.uninit(win);
  lifecycle.init(win);
  let completionSettled = false;
  completion.then(() => {
    completionSettled = true;
  });
  await TestUtils.waitForCondition(
    () => completionSettled,
    "Window close settles the Zoar wait before SessionStore resolves"
  );
  sessionReady.resolve();
  await Promise.all([completion, otherCompletion]);
  Assert.equal(lifecycle.getPhase(win), null, "Late completion keeps window closed");
  Assert.equal(lifecycle.getPhase(otherWin), "ready", "The other window becomes ready");
  Assert.equal(removed.length, 0, "Window cleanup keeps the profile observer");

  const pending = Promise.withResolvers();
  const closingWin = { gBrowser: {}, delayedStartupPromise: pending.promise };
  lifecycle.init(closingWin);
  const closingCompletion = lifecycle.onDelayedStartup(closingWin);
  profile.observe(null, "profile-before-change");
  profile.shutdown();
  let closingSettled = false;
  closingCompletion.then(() => {
    closingSettled = true;
  });
  await TestUtils.waitForCondition(
    () => closingSettled,
    "Profile shutdown settles the Zoar wait before native startup resolves"
  );
  pending.resolve();
  await closingCompletion;
  Assert.deepEqual(removed, added, "Profile shutdown removes the observer once");
  Assert.ok(profile.signal.aborted);
  Assert.equal(lifecycle.getPhase(otherWin), null, "Shutdown invalidates live state");
  Assert.equal(lifecycle.getPhase(closingWin), null, "Shutdown cancels pending state");
  const lateWin = { gBrowser: {} };
  lifecycle.init(lateWin);
  Assert.equal(lifecycle.getPhase(lateWin), null, "Shutdown blocks new windows");
});

add_task(async function test_late_readiness_rejection_after_cancellation() {
  const profile = new ZoarProfileLifecycle({
    addObserver() {},
    removeObserver() {},
  });
  const sessionReady = Promise.withResolvers();
  const delayed = Promise.withResolvers();
  const lifecycle = new ZoarWindowLifecycle(profile, () => sessionReady.promise);
  const win = { gBrowser: {}, delayedStartupPromise: delayed.promise };
  lifecycle.init(win);
  const completion = lifecycle.onDelayedStartup(win);
  await Promise.resolve();
  lifecycle.uninit(win);

  let settled = false;
  completion.then(() => {
    settled = true;
  });
  await TestUtils.waitForCondition(() => settled, "Zoar wait settles on unload");
  sessionReady.reject(new Error("Expected late SessionStore rejection"));
  delayed.reject(new Error("Expected late native startup rejection"));
  await TestUtils.waitForTick();
  Assert.equal(lifecycle.getPhase(win), null, "Late failures cannot revive state");
  profile.shutdown();
});

add_task(async function test_controlled_readiness_failure_is_contained() {
  const profile = new ZoarProfileLifecycle({
    addObserver() {},
    removeObserver() {},
  });
  const lifecycle = new ZoarWindowLifecycle(profile, () => {
    throw new Error("Expected simulated SessionStore readiness failure");
  });
  const win = { gBrowser: {}, delayedStartupPromise: Promise.resolve() };
  lifecycle.init(win);
  await lifecycle.onDelayedStartup(win);
  Assert.equal(lifecycle.getPhase(win), "failed", "The controller contains failure");
  lifecycle.uninit(win);
  profile.shutdown();
  Assert.equal(lifecycle.getPhase(win), null, "Cleanup works after failure");
});
