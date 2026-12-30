/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

const {
  ZOAR_WELCOME_PREFS,
  ZOAR_WELCOME_URL,
  isOnboardingCompleted,
  openZoarWelcome,
  resetOnboardingSessionGuardForTests,
} = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/ZoarAboutWelcome.sys.mjs"
);
const { ZOAR_SETTINGS_URL } = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/ZoarAboutSettings.sys.mjs"
);
const { ZoarMcpGateway } = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/mcp/ZoarMcpGateway.sys.mjs"
);
const { HttpServer } = ChromeUtils.importESModule(
  "resource://testing-common/httpd.sys.mjs"
);

let baseUrl;

add_setup(function () {
  const server = new HttpServer();
  server.registerPrefixHandler("/welcome-probe/", (_request, response) => {
    response.setHeader("Content-Type", "text/html; charset=utf-8");
    response.write(
      `<!doctype html><meta charset="utf-8"><title>Probe</title>` +
        `<iframe id="probe" src="${ZOAR_WELCOME_URL}"></iframe>`
    );
  });
  server.start(-1);
  // eslint-disable-next-line sdl/no-insecure-url
  baseUrl = `http://localhost:${server.identity.primaryPort}/welcome-probe/`;

  registerCleanupFunction(async () => {
    Services.prefs.clearUserPref(ZOAR_WELCOME_PREFS.ENABLED);
    Services.prefs.clearUserPref(ZOAR_WELCOME_PREFS.COMPLETED);
    resetOnboardingSessionGuardForTests();
    await new Promise(resolve => server.stop(resolve));
  });
});

add_task(async function test_untrusted_web_cannot_embed_welcome() {
  const tab = await BrowserTestUtils.openNewForegroundTab(
    gBrowser,
    `${baseUrl}test`
  );
  registerCleanupFunction(() => BrowserTestUtils.removeTab(tab));

  const frameUri = await SpecialPowers.spawn(tab.linkedBrowser, [], () => {
    const iframe = content.document.getElementById("probe");
    try {
      return iframe?.contentWindow?.location?.href || "";
    } catch {
      return "blocked";
    }
  });
  Assert.notEqual(
    frameUri,
    ZOAR_WELCOME_URL,
    "Untrusted web page must not load or embed about:zoar-welcome"
  );
});

add_task(async function test_onboarding_steps_mcp_default_off_and_completion() {
  Services.prefs.setBoolPref(ZOAR_WELCOME_PREFS.COMPLETED, false);
  const tab = await BrowserTestUtils.openNewForegroundTab(
    gBrowser,
    ZOAR_WELCOME_URL
  );
  registerCleanupFunction(() => {
    if (tab && !tab.closing && tab.parentNode) {
      BrowserTestUtils.removeTab(tab);
    }
  });

  const doc = tab.linkedBrowser.contentDocument;
  await TestUtils.waitForCondition(
    () => Boolean(doc?.getElementById("zoar-welcome-next")),
    "Onboarding page loaded"
  );

  // Verify official colored Hidden Path logo
  const heroLogo = doc.querySelector(".zw-hero-logo");
  Assert.ok(heroLogo, "Hero logo is rendered");
  Assert.equal(
    heroLogo.getAttribute("src"),
    "chrome://branding/content/zoar-hidden-path-color.svg",
    "Onboarding uses official colored Hidden Path SVG"
  );

  // Verify all 8 required product areas are introduced across the 4 steps
  const fullText = doc.body.textContent;
  for (const concept of [
    "Zero Tab Interface",
    "Flex Island",
    "Tab Atlas",
    "Workspaces",
    "Radial Switcher",
    "Focus Clock",
    "Soft Aurora Wave",
    "Disabled by default",
    "zoar_status",
    "workspace_list",
    "folder_list",
    "tab_list",
    "tab_get",
  ]) {
    Assert.ok(
      fullText.includes(concept),
      `Onboarding introduces required concept: ${concept}`
    );
  }

  // Step through 1 -> 2 -> 3 -> 4
  const nextBtn = doc.getElementById("zoar-welcome-next");
  const backBtn = doc.getElementById("zoar-welcome-back");
  Assert.ok(backBtn.hidden, "Back button hidden on Step 1");
  Assert.equal(nextBtn.textContent.trim(), "Continue", "Step 1 CTA is Continue");

  nextBtn.click();
  Assert.ok(!doc.getElementById("zw-step-1").hidden, "Step 2 visible");
  Assert.ok(!backBtn.hidden, "Back button visible on Step 2");

  nextBtn.click();
  Assert.ok(!doc.getElementById("zw-step-2").hidden, "Step 3 visible");

  nextBtn.click();
  Assert.ok(!doc.getElementById("zw-step-3").hidden, "Step 4 visible");
  Assert.equal(
    nextBtn.textContent.trim(),
    "Start Browsing",
    "Final step CTA is Start Browsing"
  );

  // Verify MCP remains strictly disabled by default
  const mcpBadge = doc.getElementById("zoar-welcome-mcp-status");
  Assert.equal(
    mcpBadge.textContent.trim(),
    "Disabled by default",
    "MCP badge explicitly communicates Disabled by default"
  );
  Assert.equal(
    Services.prefs.getBoolPref("zoar.mcp.isolatedTestProfile", false),
    false,
    "Isolated MCP opt-in remains false"
  );
  Assert.equal(
    ZoarMcpGateway.enabled,
    false,
    "MCP gateway remains disabled after viewing onboarding"
  );

  // Click Start Browsing -> completes onboarding and navigates to about:newtab
  const loaded = BrowserTestUtils.browserLoaded(
    tab.linkedBrowser,
    false,
    "about:newtab"
  );
  nextBtn.click();
  await loaded;

  Assert.ok(isOnboardingCompleted(), "Onboarding marked completed on finish");
  Assert.equal(
    tab.linkedBrowser.currentURI.spec,
    "about:newtab",
    "Finishing onboarding navigates to about:newtab"
  );
});

add_task(async function test_onboarding_skip_and_escape_dismissal() {
  // Test Skip button
  Services.prefs.setBoolPref(ZOAR_WELCOME_PREFS.COMPLETED, false);
  const tab = await BrowserTestUtils.openNewForegroundTab(
    gBrowser,
    ZOAR_WELCOME_URL
  );
  registerCleanupFunction(() => {
    if (tab && !tab.closing && tab.parentNode) {
      BrowserTestUtils.removeTab(tab);
    }
  });

  const skipBtn = tab.linkedBrowser.contentDocument.getElementById(
    "zoar-welcome-skip"
  );
  Assert.ok(skipBtn, "Skip button is visible");
  const skippedLoad = BrowserTestUtils.browserLoaded(
    tab.linkedBrowser,
    false,
    "about:newtab"
  );
  skipBtn.click();
  await skippedLoad;
  Assert.ok(isOnboardingCompleted(), "Skip button marks onboarding completed");

  // Test Escape key dismissal
  Services.prefs.setBoolPref(ZOAR_WELCOME_PREFS.COMPLETED, false);
  const opened = BrowserTestUtils.browserLoaded(
    tab.linkedBrowser,
    false,
    ZOAR_WELCOME_URL
  );
  tab.linkedBrowser.fixupAndLoadURIString(ZOAR_WELCOME_URL, {
    triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
  });
  await opened;

  const escLoaded = BrowserTestUtils.browserLoaded(
    tab.linkedBrowser,
    false,
    "about:newtab"
  );
  const win = tab.linkedBrowser.contentWindow;
  win.dispatchEvent(
    new win.KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
    })
  );
  await escLoaded;
  Assert.ok(isOnboardingCompleted(), "Escape marks onboarding completed");

  // Test Open Focus Settings CTA on Step 4
  Services.prefs.setBoolPref(ZOAR_WELCOME_PREFS.COMPLETED, false);
  const step4Loaded = BrowserTestUtils.browserLoaded(
    tab.linkedBrowser,
    false,
    `${ZOAR_WELCOME_URL}#step-4`
  );
  tab.linkedBrowser.fixupAndLoadURIString(`${ZOAR_WELCOME_URL}#step-4`, {
    triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
  });
  await step4Loaded;
  const settingsBtn = tab.linkedBrowser.contentDocument.getElementById(
    "zoar-welcome-settings"
  );
  Assert.ok(settingsBtn && !settingsBtn.hidden, "Settings CTA visible on Step 4");
  const settingsLoaded = BrowserTestUtils.browserLoaded(
    tab.linkedBrowser,
    false,
    url => url.startsWith(ZOAR_SETTINGS_URL)
  );
  settingsBtn.click();
  await settingsLoaded;
  Assert.ok(
    isOnboardingCompleted(),
    "Opening Focus Settings from onboarding marks onboarding completed"
  );
});

add_task(async function test_auto_open_on_fresh_window_only_once_and_never_private() {
  Services.prefs.setBoolPref(ZOAR_WELCOME_PREFS.ENABLED, true);
  Services.prefs.setBoolPref(ZOAR_WELCOME_PREFS.COMPLETED, false);
  resetOnboardingSessionGuardForTests();

  // Private window must NEVER auto-open onboarding
  const privWin = await BrowserTestUtils.openNewBrowserWindow({ private: true });
  registerCleanupFunction(async () => {
    if (!privWin.closed) {
      await BrowserTestUtils.closeWindow(privWin);
    }
  });
  await TestUtils.waitForCondition(
    () => privWin.gNavToolbox.hasAttribute("data-zoar-private-chrome"),
    "Private Zoar chrome mounted"
  );
  Assert.notEqual(
    privWin.gBrowser.selectedBrowser.currentURI.spec,
    ZOAR_WELCOME_URL,
    "Private window must not auto-open onboarding"
  );

  // Normal fresh window auto-opens onboarding when enabled & not completed
  const normalWin = await BrowserTestUtils.openNewBrowserWindow();
  registerCleanupFunction(async () => {
    if (!normalWin.closed) {
      await BrowserTestUtils.closeWindow(normalWin);
    }
  });
  await TestUtils.waitForCondition(
    () => normalWin.gBrowser.selectedBrowser.currentURI.spec === ZOAR_WELCOME_URL,
    "Fresh normal window auto-opens about:zoar-welcome"
  );
  Assert.equal(
    normalWin.gBrowser.tabs.length,
    1,
    "Auto-open replaces the initial blank/newtab instead of spawning extra tabs"
  );

  // Re-opening helper reuses the existing tab
  Assert.ok(openZoarWelcome(normalWin), "openZoarWelcome succeeds");
  Assert.equal(
    normalWin.gBrowser.tabs.length,
    1,
    "openZoarWelcome reuses existing onboarding tab"
  );

  // Once completed, a subsequent fresh window does NOT auto-open onboarding
  Services.prefs.setBoolPref(ZOAR_WELCOME_PREFS.COMPLETED, true);
  resetOnboardingSessionGuardForTests();
  const secondWin = await BrowserTestUtils.openNewBrowserWindow();
  registerCleanupFunction(async () => {
    if (!secondWin.closed) {
      await BrowserTestUtils.closeWindow(secondWin);
    }
  });
  await TestUtils.waitForCondition(
    () => secondWin.gNavToolbox.hasAttribute("data-zoar-tab-strip-hidden"),
    "Second window Zoar chrome mounted"
  );
  Assert.notEqual(
    secondWin.gBrowser.selectedBrowser.currentURI.spec,
    ZOAR_WELCOME_URL,
    "Completed onboarding must not auto-open again"
  );
});
