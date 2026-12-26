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
const {
  CAP_FOLDERS_READ,
  CAP_TABS_READ,
  CAP_WORKSPACES_READ,
} = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/mcp/CapabilityPolicy.sys.mjs"
);

add_task(async function test_ai_agents_settings_multi_agent_audit_and_emergency_stop() {
  const win = await BrowserTestUtils.openNewBrowserWindow();
  registerCleanupFunction(async () => {
    ZoarMcpGateway.disable("test_cleanup");
    ZoarMcpGateway.clearActivityLog();
    Services.prefs.clearUserPref(ISOLATED_PROFILE_PREF);
    try {
      await IOUtils.remove(
        PathUtils.join(PathUtils.profileDir, ISOLATED_PROFILE_MARKER_NAME),
        { ignoreAbsent: true }
      );
    } catch {
      // Ignore.
    }
    if (!win.closed) {
      await BrowserTestUtils.closeWindow(win);
    }
  });

  await TestUtils.waitForCondition(
    () => ZoarWindow.getPhase(win) === "ready",
    "Zoar window ready"
  );

  // Pure Focus invariant: NO AI sidebar and NO permanent AI button in Flex Island / nav-bar
  Assert.ok(
    !win.document.querySelector(
      "#nav-bar [id^='zoar-ai'], #nav-bar [id^='zoar-agent'], #nav-bar [id^='zoar-mcp']"
    ),
    "Zero permanent AI/Agent button added to Flex Island or nav-bar"
  );

  // Provision isolated test profile for M5-04 settings verification
  await provisionDisposableProfile();
  Assert.ok(Services.prefs.getBoolPref(ISOLATED_PROFILE_PREF, false));

  // Open dedicated about:zoar-settings#ai-agents
  openZoarFocusSettings(win, "#ai-agents");
  const browser = await TestUtils.waitForCondition(() => {
    const b = win.gBrowser.selectedBrowser;
    return b?.currentURI?.spec?.startsWith(ZOAR_SETTINGS_URL) ? b : null;
  }, "about:zoar-settings#ai-agents opened");

  const doc = await TestUtils.waitForCondition(() => {
    const d = browser.contentDocument;
    return d?.getElementById("zoar-agents-emergency-stop") ? d : null;
  }, "AI & Agents detail view rendered");

  // Default-off: Emergency Stop disabled when idle, bridge disabled
  const stopBtn = doc.getElementById("zoar-agents-emergency-stop");
  const enableToggle = doc.getElementById("zoar-focus-mcp-enabled");
  Assert.ok(!enableToggle.checked, "MCP bridge defaults to disabled");
  Assert.ok(stopBtn.disabled, "Emergency Stop disabled while bridge is idle");

  // Enable bridge via switch
  enableToggle.click();
  await TestUtils.waitForCondition(() => ZoarMcpGateway.enabled, "Bridge enabled");
  await TestUtils.waitForCondition(() => !stopBtn.disabled, "Emergency Stop enabled");

  // Issue 2 authenticated ephemeral agents (Agent One + Agent Two)
  const a1 = ZoarMcpGateway.credentialService.issueGrant({
    claimedLabel: "Agent One",
    capabilities: ["connection"],
  });
  const a2 = ZoarMcpGateway.credentialService.issueGrant({
    claimedLabel: "Agent Two",
    capabilities: ["connection"],
  });
  // Grant scoped read-only metadata to Agent One ONLY
  const winId = win.docShell.outerWindowID;
  const grantRes = ZoarMcpGateway.permissionGateway.grantFromUserSelection({
    agentId: a1.grant.agentId,
    claimedLabel: "Agent One",
    windowId: winId,
    capabilities: [CAP_WORKSPACES_READ, CAP_FOLDERS_READ, CAP_TABS_READ],
    selectedWorkspaceIds: [
      ZoarWindow.getCommands(win).getSnapshot().graph.defaultWorkspaceId,
    ],
    ttlMs: 300_000,
  });
  Assert.ok(grantRes.ok, "Metadata grant issued for Agent One");
  ZoarMcpGateway.auditLog.record({
    action: "permission.granted",
    outcome: "allowed",
    reasonCode: "OK",
    agentId: a1.grant.agentId,
    claimedLabel: "Agent One",
    counts: { workspaceCount: 1, tabCount: 1 },
  });
  ZoarMcpGateway.auditLog.record({
    action: "tool.tab_list",
    outcome: "denied",
    reasonCode: "PERMISSION_DENIED",
    agentId: a2.grant.agentId,
    claimedLabel: "Agent Two",
  });
  // Trigger UI sync via subscribe
  ZoarMcpGateway.openPairingWindow(win);
  ZoarMcpGateway.closePairingWindow("USER_DENIED", "Sync UI");

  await TestUtils.waitForCondition(
    () => doc.querySelectorAll("#zoar-focus-mcp-agents .zf-mcp-agent-row").length === 2,
    "Both connected agents displayed truthfully"
  );

  // Verify Agent One shows capability pills & expiry countdown; Agent Two shows Connection only
  const row1 = doc.querySelector(`[data-agent-id="${a1.grant.agentId}"]`);
  const row2 = doc.querySelector(`[data-agent-id="${a2.grant.agentId}"]`);
  Assert.equal(row1.dataset.agentStatus, "metadata_active");
  Assert.equal(row2.dataset.agentStatus, "connection_only");
  Assert.equal(row1.querySelectorAll(".zf-cap-pill").length, 3, "All 3 read-only capability chips rendered");
  Assert.ok(row1.querySelector(".zf-agent-expiry"), "Expiry display present on Agent One");
  Assert.ok(row2.querySelector(".zf-agent-expiry"), "Expiry display present on Agent Two");

  // Per-agent revoke on Agent One drops Agent One to connection-only without affecting Agent Two
  row1.querySelector(`[data-revoke-metadata-agent="${a1.grant.agentId}"]`).click();
  await TestUtils.waitForCondition(
    () =>
      doc.querySelector(`[data-agent-id="${a1.grant.agentId}"]`)?.dataset.agentStatus ===
      "connection_only",
    "Agent One dropped to connection-only after revoke"
  );
  Assert.ok(
    doc.querySelector(`[data-agent-id="${a2.grant.agentId}"]`),
    "Agent Two still connected"
  );

  // Per-agent disconnect on Agent Two removes Agent Two only
  doc.querySelector(`[data-disconnect-agent="${a2.grant.agentId}"]`).click();
  await TestUtils.waitForCondition(
    () =>
      doc.querySelectorAll("#zoar-focus-mcp-agents .zf-mcp-agent-row").length === 1,
    "Agent Two disconnected cleanly"
  );

  // Open Allow Browser Context dialog for Agent One, then hit Emergency Stop!
  ZoarMcpGateway.openMetadataPermissionDialogForAgent(win, a1.grant.agentId);
  await TestUtils.waitForCondition(
    () => win.document.getElementById("zoar-mcp-perm-backdrop"),
    "Allow browser context dialog open"
  );

  stopBtn.click();
  await TestUtils.waitForCondition(
    () =>
      !ZoarMcpGateway.enabled &&
      !win.document.getElementById("zoar-mcp-perm-backdrop") &&
      stopBtn.disabled &&
      doc.getElementById("zoar-focus-mcp-agents").hidden,
    "Emergency Stop closed open dialog, revoked agents, and disabled bridge"
  );

  // Verify redacted activity log rendered emergency stop & never exposes raw credential
  const activityItems = doc.querySelectorAll("#zoar-agents-activity-list .zf-activity-item");
  Assert.ok(activityItems.length >= 3, "Activity log lists recent redacted events");
  Assert.equal(
    activityItems[0].dataset.auditAction,
    "bridge.emergency_stop",
    "Newest activity entry is Emergency Stop"
  );
  Assert.equal(activityItems[0].dataset.auditOutcome, "stopped");
  const activityText = doc.getElementById("zoar-agents-activity").textContent;
  Assert.ok(!activityText.includes(a1.credential), "No credential leaked in activity DOM");
  Assert.ok(!activityText.includes(a2.credential), "No credential leaked in activity DOM");

  // Clear local activity log
  doc.getElementById("zoar-agents-clear-activity").click();
  await TestUtils.waitForCondition(
    () => doc.getElementById("zoar-agents-activity-list").hidden,
    "Activity log cleared cleanly"
  );

  // Private Browsing window MUST block AI & Agents controls
  const pbmWin = await BrowserTestUtils.openNewBrowserWindow({ private: true });
  registerCleanupFunction(async () => {
    if (!pbmWin.closed) {
      await BrowserTestUtils.closeWindow(pbmWin);
    }
  });
  openZoarFocusSettings(pbmWin, "#ai-agents");
  const pbmBrowser = await TestUtils.waitForCondition(() => {
    const b = pbmWin.gBrowser.selectedBrowser;
    return b?.currentURI?.spec?.startsWith(ZOAR_SETTINGS_URL) ? b : null;
  }, "Private about:zoar-settings#ai-agents opened");
  const pbmToggle = await TestUtils.waitForCondition(
    () => pbmBrowser.contentDocument?.getElementById("zoar-focus-mcp-enabled"),
    "Private AI & Agents rendered"
  );
  Assert.ok(pbmToggle.disabled, "MCP bridge disabled in Private Browsing");
  Assert.ok(
    pbmBrowser.contentDocument.getElementById("zoar-agents-private-notice"),
    "Private Browsing restriction notice visible"
  );

  await BrowserTestUtils.closeWindow(pbmWin);
  await BrowserTestUtils.closeWindow(win);
});
