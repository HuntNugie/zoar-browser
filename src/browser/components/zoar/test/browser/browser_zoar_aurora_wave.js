/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

const { HttpServer } = ChromeUtils.importESModule(
  "resource://testing-common/httpd.sys.mjs"
);
const { ZoarWindow } = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/ZoarWindow.sys.mjs"
);

function startControlledServer() {
  const server = new HttpServer();
  const pendingSlow = [];

  server.registerPathHandler("/fast", (_request, response) => {
    response.setStatusLine("1.1", 200, "OK");
    response.setHeader("Content-Type", "text/html; charset=utf-8", false);
    response.write("<!doctype html><title>Fast</title><p>Fast page</p>");
  });

  server.registerPathHandler("/slow", (_request, response) => {
    response.processAsync();
    response.setStatusLine("1.1", 200, "OK");
    response.setHeader("Content-Type", "text/html; charset=utf-8", false);
    response.write("<!doctype html><title>Slow</title><p>Loading...");
    pendingSlow.push(() => {
      try {
        response.write("Done</p>");
        response.finish();
      } catch {
        // Ignore if cancelled by browser stop.
      }
    });
  });

  server.start(-1);
  const port = server.identity.primaryPort;
  return {
    baseUrl: `http://localhost:${port}`,
    releaseAllSlow() {
      while (pendingSlow.length) {
        pendingSlow.shift()();
      }
    },
    async stop() {
      this.releaseAllSlow();
      await new Promise(resolve => server.stop(resolve));
    },
  };
}

async function waitForAuroraReady(win) {
  await TestUtils.waitForCondition(
    () =>
      ZoarWindow.getPhase(win) === "ready" &&
      Boolean(win.document.getElementById("zoar-aurora-wave")) &&
      Boolean(win.document.getElementById("zoar-clock-button")),
    "Zoar Soft Aurora Wave and Flex Island mounted"
  );
  return {
    navBar: win.document.getElementById("nav-bar"),
    aurora: win.document.getElementById("zoar-aurora-wave"),
    island: win.document.getElementById("zoar-flex-island-surface"),
    clock: win.document.getElementById("zoar-clock-button"),
  };
}

add_setup(async function setInitialMotionPreference() {
  await SpecialPowers.pushPrefEnv({ set: [["ui.prefersReducedMotion", 0]] });
});

add_task(async function test_aurora_wave_placement_lifecycle_and_invariants() {
  const srv = startControlledServer();
  const win = await BrowserTestUtils.openNewBrowserWindow();
  registerCleanupFunction(async () => {
    await srv.stop();
    if (!win.closed) {
      await BrowserTestUtils.closeWindow(win);
    }
  });

  win.resizeTo(1280, 760);
  const { navBar, aurora, island, clock } = await waitForAuroraReady(win);
  await TestUtils.waitForCondition(() => win.innerWidth >= 1100);
  await new Promise(r => win.requestAnimationFrame(() => win.requestAnimationFrame(r)));

  // 1. Placement, layering, non-interactivity, and idle zero-animation checks
  Assert.equal(aurora.parentNode, navBar, "Aurora Wave is mounted inside #nav-bar");
  Assert.equal(aurora.getAttribute("aria-hidden"), "true", "Aurora Wave is decorative (aria-hidden)");
  const auroraStyle = win.getComputedStyle(aurora);
  const islandStyle = win.getComputedStyle(island);
  Assert.equal(auroraStyle.pointerEvents, "none", "Aurora Wave is non-interactive");
  Assert.equal(auroraStyle.overflow, "hidden", "Aurora Wave is clipped to toolbar bounds");
  Assert.less(
    Number(auroraStyle.zIndex),
    Number(islandStyle.zIndex),
    `Aurora Wave (z=${auroraStyle.zIndex}) sits strictly behind Flex Island (z=${islandStyle.zIndex})`
  );
  Assert.equal(navBar.hasAttribute("data-zoar-loading"), false, "Idle tab does not activate loading state");
  Assert.equal(aurora.hasAttribute("data-animating"), false, "Idle tab has zero active animation");
  const primaryRibbon = aurora.querySelector(".zoar-aurora-ribbon-primary");
  Assert.ok(primaryRibbon, "Primary organic SVG ribbon present");
  Assert.equal(
    win.getComputedStyle(primaryRibbon).animationName,
    "none",
    "Idle ribbon animation is strictly stopped (animation: none)"
  );

  // Record baseline geometry before loading
  const navRectBefore = navBar.getBoundingClientRect();
  const islandRectBefore = island.getBoundingClientRect();
  const clockRectBefore = clock.getBoundingClientRect();

  // 2. Typing in URL bar MUST NOT activate Aurora Wave
  win.gURLBar.focus();
  win.gURLBar.value = "zoar focus";
  win.gURLBar.inputField.dispatchEvent(new win.Event("input", { bubbles: true }));
  await new Promise(r => win.setTimeout(r, 100));
  Assert.equal(
    navBar.hasAttribute("data-zoar-loading"),
    false,
    "Typing in URL bar does not activate Aurora Wave"
  );
  win.gURLBar.value = "";
  win.gBrowser.selectedBrowser.focus();

  // 3. Active tab slow navigation -> fades in Aurora Wave without shifting Flex Island or Focus Clock
  BrowserTestUtils.startLoadingURIString(win.gBrowser.selectedBrowser, `${srv.baseUrl}/slow?1`);
  await TestUtils.waitForCondition(
    () =>
      navBar.getAttribute("data-zoar-loading") === "true" &&
      aurora.getAttribute("data-animating") === "true",
    "Aurora Wave activates when active tab starts loading"
  );

  Assert.notEqual(
    win.getComputedStyle(primaryRibbon).animationName,
    "none",
    "Aurora ribbon animates smoothly while loading"
  );

  const auroraRect = aurora.getBoundingClientRect();
  const navRectLoading = navBar.getBoundingClientRect();
  const islandRectLoading = island.getBoundingClientRect();
  const clockRectLoading = clock.getBoundingClientRect();
  Assert.lessOrEqual(
    Math.abs(auroraRect.height - navRectLoading.height),
    1,
    "Aurora Wave stays strictly within toolbar height (never extends into content)"
  );
  Assert.lessOrEqual(
    Math.abs(navRectLoading.height - navRectBefore.height),
    0.5,
    "Toolbar height unchanged during loading"
  );
  Assert.lessOrEqual(
    Math.abs(islandRectLoading.left - islandRectBefore.left),
    1,
    "Flex Island horizontal position unchanged during loading"
  );
  Assert.lessOrEqual(
    Math.abs(islandRectLoading.width - islandRectBefore.width),
    1,
    "Flex Island width unchanged during loading"
  );
  Assert.lessOrEqual(
    Math.abs(clockRectLoading.top - clockRectBefore.top),
    1,
    "Focus Clock vertical alignment unchanged during loading"
  );

  // Complete slow load -> fades out cleanly and stops animation work
  srv.releaseAllSlow();
  await TestUtils.waitForCondition(
    () =>
      !navBar.hasAttribute("data-zoar-loading") &&
      !aurora.hasAttribute("data-animating") &&
      win.getComputedStyle(primaryRibbon).animationName === "none",
    "Aurora Wave fades out and stops all CSS animation after load completes"
  );

  // 4. Reload active tab -> activates and fades out cleanly
  BrowserTestUtils.startLoadingURIString(win.gBrowser.selectedBrowser, `${srv.baseUrl}/slow?reload`);
  await TestUtils.waitForCondition(() => navBar.getAttribute("data-zoar-loading") === "true");
  // Cancel navigation via browser Stop -> safely fades out back to idle!
  win.gBrowser.stop();
  await TestUtils.waitForCondition(
    () =>
      !navBar.hasAttribute("data-zoar-loading") &&
      !aurora.hasAttribute("data-animating"),
    "Cancelled navigation fades out Aurora Wave cleanly back to idle"
  );
  srv.releaseAllSlow();

  // 5. Background tab loading MUST NOT activate Aurora Wave; tab switch follows active tab!
  const idleTab = win.gBrowser.selectedTab;
  const bgTab = BrowserTestUtils.addTab(win.gBrowser, `${srv.baseUrl}/slow?bg`);
  await new Promise(r => win.setTimeout(r, 250));
  Assert.equal(
    navBar.hasAttribute("data-zoar-loading"),
    false,
    "Background tab loading does NOT activate visible Aurora Wave"
  );

  // Switch to the loading background tab -> Aurora Wave activates immediately!
  win.gBrowser.selectedTab = bgTab;
  await TestUtils.waitForCondition(
    () => navBar.getAttribute("data-zoar-loading") === "true",
    "Switching to a loading tab activates Aurora Wave"
  );

  // Switch back to idle tab -> Aurora Wave fades out immediately!
  win.gBrowser.selectedTab = idleTab;
  await TestUtils.waitForCondition(
    () => !navBar.hasAttribute("data-zoar-loading"),
    "Switching back to an idle tab deactivates Aurora Wave"
  );

  srv.releaseAllSlow();
  BrowserTestUtils.removeTab(bgTab);

  // 6. Reduced-motion preference disables ribbon motion even during active load
  await SpecialPowers.pushPrefEnv({ set: [["ui.prefersReducedMotion", 1]] });
  BrowserTestUtils.startLoadingURIString(win.gBrowser.selectedBrowser, `${srv.baseUrl}/slow?rm`);
  await TestUtils.waitForCondition(() => navBar.getAttribute("data-zoar-loading") === "true");
  Assert.equal(
    win.getComputedStyle(primaryRibbon).animationName,
    "none",
    "prefers-reduced-motion disables Aurora Wave ribbon movement"
  );
  win.gBrowser.stop();
  srv.releaseAllSlow();
  await SpecialPowers.popPrefEnv();
  await TestUtils.waitForCondition(() => !navBar.hasAttribute("data-zoar-loading"));
});

add_task(async function test_aurora_wave_multiwindow_and_private_isolation() {
  const srv = startControlledServer();
  const win1 = await BrowserTestUtils.openNewBrowserWindow();
  const win2 = await BrowserTestUtils.openNewBrowserWindow();
  const privWin = await BrowserTestUtils.openNewBrowserWindow({ private: true });
  registerCleanupFunction(async () => {
    await srv.stop();
    for (const w of [privWin, win2, win1]) {
      if (!w.closed) {
        await BrowserTestUtils.closeWindow(w);
      }
    }
  });

  const a1 = await waitForAuroraReady(win1);
  const a2 = await waitForAuroraReady(win2);
  const aPriv = await waitForAuroraReady(privWin);

  // Loading in win1 MUST NOT activate win2 or privWin
  await SimpleTest.promiseFocus(win1);
  await TestUtils.waitForCondition(() => !win1.document.hidden, "Window 1 is visible");
  BrowserTestUtils.startLoadingURIString(win1.gBrowser.selectedBrowser, `${srv.baseUrl}/slow?w1`);
  await TestUtils.waitForCondition(() => a1.navBar.getAttribute("data-zoar-loading") === "true");
  Assert.equal(a2.navBar.hasAttribute("data-zoar-loading"), false, "Window 2 remains idle while Window 1 loads");
  Assert.equal(aPriv.navBar.hasAttribute("data-zoar-loading"), false, "Private window remains isolated and idle");

  // Private window can independently animate its own active tab load
  await SimpleTest.promiseFocus(privWin);
  await TestUtils.waitForCondition(() => !privWin.document.hidden, "The private window is visible");
  BrowserTestUtils.startLoadingURIString(privWin.gBrowser.selectedBrowser, `${srv.baseUrl}/slow?priv`);
  await TestUtils.waitForCondition(() => aPriv.navBar.getAttribute("data-zoar-loading") === "true");
  Assert.equal(a2.navBar.hasAttribute("data-zoar-loading"), false, "Window 2 still idle");

  win1.gBrowser.stop();
  privWin.gBrowser.stop();
  srv.releaseAllSlow();
  await TestUtils.waitForCondition(
    () =>
      !a1.navBar.hasAttribute("data-zoar-loading") &&
      !aPriv.navBar.hasAttribute("data-zoar-loading")
  );
});
