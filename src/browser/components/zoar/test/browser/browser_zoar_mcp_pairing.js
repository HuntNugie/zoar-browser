/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

const { ZoarWindow } = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/ZoarWindow.sys.mjs"
);
const {
  ZOAR_SETTINGS_URL,
  openZoarFocusSettings,
} = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/ZoarAboutSettings.sys.mjs"
);
const { ZoarMcpGateway } = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/mcp/ZoarMcpGateway.sys.mjs"
);
const {
  ISOLATED_PROFILE_MARKER_NAME,
  ISOLATED_PROFILE_PREF,
} = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/mcp/ProfileEligibility.sys.mjs"
);
const { showPairingDialog } = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/ui/mcp/PairingDialog.sys.mjs"
);
const { HttpServer } = ChromeUtils.importESModule(
  "resource://testing-common/httpd.sys.mjs"
);

let baseUrl;
let docRequests = 0;

async function provisionDisposableProfile() {
  const norm = PathUtils.normalize(PathUtils.profileDir);
  const markerPath = PathUtils.join(norm, ISOLATED_PROFILE_MARKER_NAME);
  await IOUtils.writeUTF8(
    markerPath,
    JSON.stringify({
      version: 1,
      isolatedTestProfile: true,
      profilePath: norm,
    }) + "\n"
  );
  await IOUtils.setPermissions(markerPath, 0o600);
  Services.prefs.setBoolPref(ISOLATED_PROFILE_PREF, true);
  return markerPath;
}

add_setup(function () {
  const server = new HttpServer();
  server.registerPrefixHandler("/m502/", (request, response) => {
    docRequests++;
    response.setHeader("Content-Type", "text/html; charset=utf-8");
    response.write("<!doctype html><title>M5-02 Fixture</title><p>Pending tab</p>");
  });
  server.start(-1);
  // eslint-disable-next-line sdl/no-insecure-url
  baseUrl = `http://localhost:${server.identity.primaryPort}/m502/`;

  registerCleanupFunction(async () => {
    ZoarMcpGateway.disable("test_cleanup");
    Services.prefs.clearUserPref(ISOLATED_PROFILE_PREF);
    const markerPath = PathUtils.join(
      PathUtils.profileDir,
      ISOLATED_PROFILE_MARKER_NAME
    );
    if (await IOUtils.exists(markerPath)) {
      await IOUtils.remove(markerPath);
    }
    await new Promise(resolve => server.stop(resolve));
  });
});

add_task(async function test_sec_b1_b2_b5_hardened_pairing_and_zero_wakeups() {
  // 1. Default-off & SEC-B1 unprovisioned ordinary profile denied fail-closed
  Assert.equal(ZoarMcpGateway.enabled, false, "MCP bridge is disabled by default");
  const deniedBeforeProvision = await ZoarMcpGateway.enable();
  Assert.equal(
    deniedBeforeProvision.ok,
    false,
    "SEC-B1: Unprovisioned profile cannot enable MCP bridge"
  );
  Assert.equal(deniedBeforeProvision.code, "PERMISSION_DENIED");
  Assert.equal(ZoarMcpGateway.getUiState().socketPath, null, "No socket created on denial");

  const win = await BrowserTestUtils.openNewBrowserWindow();
  registerCleanupFunction(async () => {
    ZoarMcpGateway.disable("cleanup");
    if (!win.closed) {
      await BrowserTestUtils.closeWindow(win);
    }
  });
  win.resizeTo(1180, 760);
  await TestUtils.waitForCondition(
    () =>
      win.gNavToolbox.hasAttribute("data-zoar-tab-strip-hidden") &&
      win.document.getElementById("zoar-atlas-button"),
    "Zoar chrome mounted"
  );

  // Seed a pending tab to prove pairing & IPC status cause ZERO passive wakeups
  const lazyUrl = baseUrl + "pending-tab";
  const lazyTab = win.gBrowser.addWebTab(lazyUrl, {
    createLazyBrowser: true,
    lazyTabTitle: "Pending M5-02 Tab",
  });
  const requestsBefore = docRequests;

  // 2. Open about:zoar-settings#ai-agents on unprovisioned profile -> toggle MUST be disabled
  openZoarFocusSettings(win, "#ai-agents");
  const browser = await TestUtils.waitForCondition(() => {
    const b = win.gBrowser.selectedBrowser;
    return b?.currentURI?.spec?.startsWith(ZOAR_SETTINGS_URL) ? b : null;
  }, "about:zoar-settings opened");
  await TestUtils.waitForCondition(
    () => browser.contentDocument?.getElementById("zoar-focus-mcp-enabled"),
    "Local MCP bridge toggle rendered in General settings"
  );
  const doc = browser.contentDocument;
  const toggle = doc.getElementById("zoar-focus-mcp-enabled");
  Assert.equal(toggle.disabled, true, "SEC-B1: Toggle disabled on unprovisioned profile");
  Assert.equal(toggle.checked, false, "Bridge toggle defaults to OFF");

  // 3. Provision disposable isolated profile & reload Settings -> toggle enabled
  await provisionDisposableProfile();
  const reloaded = BrowserTestUtils.browserLoaded(browser, false, url =>
    url.startsWith(ZOAR_SETTINGS_URL)
  );
  browser.reload();
  await reloaded;
  await TestUtils.waitForCondition(
    () => {
      const cb = browser.contentDocument?.getElementById("zoar-focus-mcp-enabled");
      return cb && cb.disabled === false;
    },
    "Toggle unlocked after explicit isolated profile provisioning"
  );
  const doc2 = browser.contentDocument;
  const toggle2 = doc2.getElementById("zoar-focus-mcp-enabled");

  // 4. Explicit user enable -> socket active, pairing window CLOSED by default (SEC-B2)
  toggle2.click();
  await TestUtils.waitForCondition(
    () => ZoarMcpGateway.enabled && ZoarMcpGateway.getUiState().socketPath,
    "Local Unix socket IPC enabled explicitly"
  );
  const enabledState = ZoarMcpGateway.getUiState();
  Assert.equal(enabledState.transport, "unix");
  Assert.equal(enabledState.pairingWindow.open, false, "SEC-B2: Pairing window defaults to CLOSED");
  Assert.equal(
    doc2.getElementById("zoar-focus-mcp-pair-row").hidden,
    false,
    "Pair an agent control visible once enabled"
  );

  // Unsolicited pair request while window closed -> silently denied, ZERO dialog
  const unsol = ZoarMcpGateway.pairingService.createPairingRequest({
    clientLabel: "Unsolicited Agent",
    connectionId: "ui-unsol",
  });
  Assert.equal(unsol.ok, false, "SEC-B2: Unsolicited request denied while window closed");
  Assert.equal(unsol.code, "PERMISSION_DENIED");
  Assert.ok(
    !win.document.getElementById("zoar-mcp-pairing-dialog"),
    "Zero modal popup on unsolicited request"
  );

  // 5. User clicks "Pair an agent" -> bounded 60s window opens -> Escape cancels & closes window
  doc2.getElementById("zoar-focus-mcp-pair-btn").click();
  await TestUtils.waitForCondition(
    () => ZoarMcpGateway.getUiState().pairingWindow.open === true,
    "Pairing window opened by user click"
  );

  const reqCancel = ZoarMcpGateway.pairingService.createPairingRequest({
    clientLabel: "Untrusted Probe Client",
    connectionId: "ui-test-conn-1",
  });
  Assert.equal(reqCancel.ok, true);

  // 2nd concurrent request while 1st pending -> BUSY, does NOT replace 1st dialog (SEC-B2)
  const reqSecond = ZoarMcpGateway.pairingService.createPairingRequest({
    clientLabel: "Second Spam Client",
    connectionId: "ui-test-conn-spam",
  });
  Assert.equal(reqSecond.ok, false);
  Assert.equal(reqSecond.code, "BUSY");

  const closeCancelDlg = showPairingDialog(win, reqCancel.pairing, {
    onApprove: () =>
      ZoarMcpGateway.approvePairing(reqCancel.pairing.pairingId, {
        expectedGeneration: reqCancel.pairing.generation,
      }),
    onCancel: () => ZoarMcpGateway.denyPairing(reqCancel.pairing.pairingId),
  });
  Assert.equal(
    win.document.activeElement?.id,
    "zoar-mcp-pairing-cancel",
    "Cancel button receives initial safe focus"
  );
  // Press Escape -> fails closed AND closes pairing window
  EventUtils.synthesizeKey("KEY_Escape", {}, win);
  const cancelOutcome = await reqCancel.decisionPromise;
  closeCancelDlg();
  Assert.equal(cancelOutcome.ok, false, "Escape cancelled pairing fail-closed");
  Assert.equal(cancelOutcome.code, "USER_DENIED");
  Assert.equal(
    ZoarMcpGateway.getUiState().pairingWindow.open,
    false,
    "Pairing window closed automatically after Cancel"
  );

  // 6. SEC-B5: Open pairing window in normal win, then open Private Browsing window ->
  //    pairing window MUST close automatically with zero background dialog!
  doc2.getElementById("zoar-focus-mcp-pair-btn").click();
  await TestUtils.waitForCondition(
    () => ZoarMcpGateway.getUiState().pairingWindow.open === true,
    "Pairing window opened before private test"
  );
  const pbmWin = await BrowserTestUtils.openNewBrowserWindow({ private: true });
  await TestUtils.waitForCondition(
    () => ZoarMcpGateway.getUiState().pairingWindow.open === false,
    "SEC-B5: Pairing window closed automatically when Private Browsing took foreground"
  );
  openZoarFocusSettings(pbmWin, "#ai-agents");
  const pbmBrowser = await TestUtils.waitForCondition(() => {
    const b = pbmWin.gBrowser.selectedBrowser;
    return b?.currentURI?.spec?.startsWith(ZOAR_SETTINGS_URL) ? b : null;
  });
  await TestUtils.waitForCondition(
    () => pbmBrowser.contentDocument?.getElementById("zoar-focus-mcp-enabled")
  );
  Assert.equal(
    pbmBrowser.contentDocument.getElementById("zoar-focus-mcp-enabled").disabled,
    true,
    "MCP bridge toggle disabled in Private Browsing window"
  );
  await BrowserTestUtils.closeWindow(pbmWin);
  win.focus();

  // 7. Re-open pairing window via "Pair an agent" -> Connect -> UI shows agent (NO credential)
  doc2.getElementById("zoar-focus-mcp-pair-btn").click();
  await TestUtils.waitForCondition(
    () => ZoarMcpGateway.getUiState().pairingWindow.open === true
  );
  const reqApprove = ZoarMcpGateway.pairingService.createPairingRequest({
    clientLabel: "Approved Local MCP Client",
    connectionId: "ui-test-conn-2",
  });
  Assert.equal(reqApprove.ok, true);
  showPairingDialog(win, reqApprove.pairing, {
    onApprove: () =>
      ZoarMcpGateway.approvePairing(reqApprove.pairing.pairingId, {
        expectedGeneration: reqApprove.pairing.generation,
      }),
    onCancel: () => ZoarMcpGateway.denyPairing(reqApprove.pairing.pairingId),
  });
  win.document.getElementById("zoar-mcp-pairing-connect").click();
  const approveOutcome = await reqApprove.decisionPromise;
  Assert.equal(approveOutcome.ok, true, "Connect issued ephemeral grant");
  Assert.equal(
    ZoarMcpGateway.getUiState().pairingWindow.open,
    false,
    "Pairing window auto-closed after Connect"
  );

  await TestUtils.waitForCondition(
    () =>
      !doc2.getElementById("zoar-focus-mcp-agents").hidden &&
      doc2.getElementById("zoar-focus-mcp-agents").textContent.includes(
        "Approved Local MCP Client"
      ),
    "Connected agent visible in trusted settings"
  );
  Assert.ok(
    !doc2.body.textContent.includes(approveOutcome.credential),
    "Raw credential is NEVER rendered in DOM"
  );

  // 8. Revoke all & Disable bridge cleans socket + endpoint cleanly
  doc2.getElementById("zoar-focus-mcp-revoke-all").click();
  await TestUtils.waitForCondition(
    () => ZoarMcpGateway.getUiState().connectedAgents.length === 0
  );
  toggle2.click();
  await TestUtils.waitForCondition(() => !ZoarMcpGateway.enabled);
  Assert.equal(await IOUtils.exists(enabledState.socketPath), false, "Socket cleaned up");
  Assert.equal(await IOUtils.exists(enabledState.endpointPath), false, "Endpoint cleaned up");

  // Zero passive wakeups on pending tab!
  Assert.equal(lazyTab.linkedPanel, null, "Pending tab remained unloaded");
  Assert.equal(docRequests, requestsBefore, "Zero extra fixture document requests");
  Assert.ok(ZoarWindow.getCommands(win), "Existing Zoar window commands unaffected");

  await BrowserTestUtils.closeWindow(win);
});
