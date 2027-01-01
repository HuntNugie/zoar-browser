/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

"use strict";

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
const {
  ALL_METADATA_CAPABILITIES,
  CAP_PAGE_READ,
} = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/mcp/CapabilityPolicy.sys.mjs"
);
const {
  getWindowOuterId,
} = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/mcp/ZoarPermissionGateway.sys.mjs"
);
const { showPermissionDialog } = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/ui/mcp/PermissionDialog.sys.mjs"
);
const { HttpServer } = ChromeUtils.importESModule(
  "resource://testing-common/httpd.sys.mjs"
);

let baseUrl;
let allowedOrigin;
let docRequests = 0;

async function provisionIsolatedProfileWithOrigin(origin) {
  const norm = PathUtils.normalize(PathUtils.profileDir);
  const markerPath = PathUtils.join(norm, ISOLATED_PROFILE_MARKER_NAME);
  await IOUtils.writeUTF8(
    markerPath,
    JSON.stringify({
      version: 1,
      isolatedTestProfile: true,
      profilePath: norm,
      allowedTestOrigins: [origin],
    }) + "\n"
  );
  await IOUtils.setPermissions(markerPath, 0o600);
  Services.prefs.setBoolPref(ISOLATED_PROFILE_PREF, true);
}

add_setup(function () {
  const server = new HttpServer();
  server.registerPrefixHandler("/m503/", (_request, response) => {
    docRequests++;
    response.setHeader("Content-Type", "text/html; charset=utf-8");
    response.write("<!doctype html><title>M5-03 Controlled Fixture</title><p>Fixture</p>");
  });
  server.start(-1);
  // eslint-disable-next-line sdl/no-insecure-url
  allowedOrigin = `http://localhost:${server.identity.primaryPort}`;
  baseUrl = `${allowedOrigin}/m503/`;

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

add_task(async function test_m503_permission_dialog_scoped_metadata_and_zero_wakeups() {
  await provisionIsolatedProfileWithOrigin(allowedOrigin);

  const win = await BrowserTestUtils.openNewBrowserWindow();
  registerCleanupFunction(async () => {
    ZoarMcpGateway.disable("cleanup");
    if (!win.closed) {
      await BrowserTestUtils.closeWindow(win);
    }
  });
  win.resizeTo(1180, 760);

  await TestUtils.waitForCondition(
    () => ZoarWindow.getPhase(win) === "ready" && ZoarWindow.getCommands(win)?.getSnapshot()?.graph,
    "Zoar commands & workspace snapshot ready"
  );

  const commands = ZoarWindow.getCommands(win);
  let snap = commands.getSnapshot();
  const alphaWsId = snap.graph.defaultWorkspaceId;

  // Create second unauthorized workspace "Beta Confidential" + folders in both workspaces
  let res = await commands.execute({
    type: "workspace.create",
    expectedRevision: snap.graphRevision,
    name: "Beta Confidential",
    color: "#9980FA",
    order: 1,
  });
  Assert.equal(res.status, "committed", "Created second workspace");
  await TestUtils.waitForCondition(
    () => commands.getSnapshot().graph.workspaces.length >= 2
  );
  snap = commands.getSnapshot();
  const betaWs = snap.graph.workspaces.find(w => w.id !== alphaWsId);

  // Create root folder + empty folder in Alpha, secret folder in Beta
  res = await commands.execute({
    type: "folder.create",
    expectedRevision: snap.graphRevision,
    workspaceId: alphaWsId,
    parentId: null,
    name: "Alpha Root Folder",
    position: { x: 0, y: 0 },
    order: 0,
  });
  Assert.equal(res.status, "committed");
  await TestUtils.waitForCondition(
    () => commands.getSnapshot().graph.folders.some(f => f.name === "Alpha Root Folder")
  );
  snap = commands.getSnapshot();
  const alphaRootFld = snap.graph.folders.find(f => f.name === "Alpha Root Folder");

  res = await commands.execute({
    type: "folder.create",
    expectedRevision: snap.graphRevision,
    workspaceId: alphaWsId,
    parentId: alphaRootFld.id,
    name: "Alpha Nested Empty",
    position: { x: 0, y: 0 },
    order: 0,
  });
  Assert.equal(res.status, "committed");

  await TestUtils.waitForCondition(
    () => commands.getSnapshot().graph.folders.some(f => f.name === "Alpha Nested Empty")
  );
  snap = commands.getSnapshot();

  res = await commands.execute({
    type: "folder.create",
    expectedRevision: snap.graphRevision,
    workspaceId: betaWs.id,
    parentId: null,
    name: "Beta Secret Folder",
    position: { x: 0, y: 0 },
    order: 0,
  });
  Assert.equal(res.status, "committed");

  // Seed unloaded pending tab in Alpha + unloaded secret tab in Beta
  const lazyAlphaTab = win.gBrowser.addWebTab(`${baseUrl}alpha?secret=tok#frag`, {
    createLazyBrowser: true,
    lazyTabTitle: "Alpha Pending Spec",
  });
  const lazyBetaTab = win.gBrowser.addWebTab(`${baseUrl}beta?secret=beta`, {
    createLazyBrowser: true,
    lazyTabTitle: "Beta Secret Doc",
  });

  await TestUtils.waitForCondition(() => {
    const s = commands.getSnapshot();
    return (
      s.tabs.some(t => t.title === "Alpha Pending Spec" && t.persistentId && t.membership) &&
      s.tabs.some(t => t.title === "Beta Secret Doc" && t.persistentId && t.membership)
    );
  }, "Pending tabs indexed with persistent IDs");

  snap = commands.getSnapshot();
  const alphaPendingRow = snap.tabs.find(t => t.title === "Alpha Pending Spec");
  const betaPendingRow = snap.tabs.find(t => t.title === "Beta Secret Doc");

  // Move Alpha pending tab into Alpha Root Folder, and Beta pending tab into Beta workspace
  await commands.execute({
    type: "tab.move",
    expectedRevision: snap.graphRevision,
    tabId: alphaPendingRow.persistentId,
    workspaceId: alphaWsId,
    folderId: alphaRootFld.id,
  });
  await TestUtils.waitForCondition(
    () =>
      commands
        .getSnapshot()
        .tabs.find(t => t.persistentId === alphaPendingRow.persistentId)
        ?.membership?.folderId === alphaRootFld.id
  );
  snap = commands.getSnapshot();
  await commands.execute({
    type: "tab.move",
    expectedRevision: snap.graphRevision,
    tabId: betaPendingRow.persistentId,
    workspaceId: betaWs.id,
    folderId: null,
  });
  await TestUtils.waitForCondition(
    () =>
      commands
        .getSnapshot()
        .tabs.find(t => t.persistentId === betaPendingRow.persistentId)
        ?.membership?.workspaceId === betaWs.id
  );

  const requestsBefore = docRequests;

  // Enable bridge & pair an agent
  const en = await ZoarMcpGateway.enable({ window: win });
  Assert.equal(en.ok, true, "Bridge enabled on verified isolated profile");

  const issued = ZoarMcpGateway.credentialService.issueGrant({
    claimedLabel: "M5-03 UI Agent",
    capabilities: ["connection"],
  });
  const agentId = issued.grant.agentId;

  // 1. Default-deny before metadata permission
  const deniedBefore = ZoarMcpGateway.permissionGateway.executeMetadataOp({
    op: "metadata.workspace_list",
    params: {},
    agentId,
    browserInstanceId: ZoarMcpGateway.instanceId,
    profileHash: ZoarMcpGateway.profileHash,
  });
  Assert.equal(deniedBefore.ok, false);
  Assert.equal(deniedBefore.code, "PERMISSION_DENIED", "Connection-only agent denied");

  // 2. Native "Allow browser context" dialog: Deny initial focus + Escape cancels & restores focus
  const windowId = getWindowOuterId(win);
  const ctx = ZoarMcpGateway.permissionGateway.getSelectableContextForWindow(
    windowId,
    new Set([allowedOrigin])
  );
  Assert.ok(ctx && ctx.workspaces.length >= 2, "Real workspaces loaded into dialog");

  const atlasBtn = win.document.getElementById("zoar-atlas-button");
  atlasBtn.focus();
  let deniedCalled = false;
  const closeDeny = showPermissionDialog(
    win,
    {
      requestId: "ui-deny-test",
      agentId,
      claimedLabel: "M5-03 UI Agent",
      requestedCapabilities: [...ALL_METADATA_CAPABILITIES],
    },
    ctx,
    { onAllow: () => {}, onDeny: () => { deniedCalled = true; } }
  );
  Assert.equal(
    win.document.activeElement?.id,
    "zoar-mcp-perm-deny",
    "Deny button receives initial safe focus"
  );
  const bdRect = win.document
    .getElementById("zoar-mcp-perm-backdrop")
    .getBoundingClientRect();
  const navRect = win.document
    .getElementById("nav-bar")
    .getBoundingClientRect();
  Assert.greaterOrEqual(
    bdRect.top,
    Math.floor(navRect.bottom) - 1,
    "Permission dialog never obscures Flex Island"
  );
  EventUtils.synthesizeKey("KEY_Escape", {}, win);
  closeDeny();
  Assert.equal(deniedCalled, true, "Escape denied permission fail-closed");
  Assert.equal(
    win.document.activeElement?.id,
    "zoar-atlas-button",
    "Previous focus restored after dialog Escape"
  );

  // 3. Approve ONLY Alpha workspace via Allow access button
  let allowedSelection = null;
  showPermissionDialog(
    win,
    {
      requestId: "ui-allow-test",
      agentId,
      claimedLabel: "M5-03 UI Agent",
      requestedCapabilities: [...ALL_METADATA_CAPABILITIES],
    },
    ctx,
    {
      onAllow: sel => {
        allowedSelection = sel;
        ZoarMcpGateway.permissionGateway.grantFromUserSelection({
          agentId,
          claimedLabel: "M5-03 UI Agent",
          windowId,
          capabilities: sel.capabilities,
          selectedWorkspaceIds: sel.selectedWorkspaceIds,
          selectedTabIds: sel.selectedTabIds,
          allowedLocalOrigins: [allowedOrigin],
        });
      },
      onDeny: () => {},
    }
  );
  Assert.ok(
    !win.document.getElementById("zoar-mcp-perm-duration"),
    "Permission approval has no duration selector"
  );
  // Ensure only alphaWsId is checked
  for (const cb of win.document.querySelectorAll("#zoar-mcp-perm-dialog input[data-workspace-id]")) {
    cb.checked = cb.dataset.workspaceId === alphaWsId;
  }
  win.document.getElementById("zoar-mcp-perm-allow").click();
  Assert.ok(allowedSelection, "Allow access captured selection");

  let additional = null;
  showPermissionDialog(
    win,
    {
      requestId: "ui-extend-test",
      agentId,
      claimedLabel: "M5-03 UI Agent",
      requestedCapabilities: [CAP_PAGE_READ],
      extendGrantId: "existing-grant",
    },
    ctx,
    { onAllow: selection => { additional = selection; }, onDeny: () => {} }
  );
  const extension = win.document.getElementById("zoar-mcp-perm-dialog");
  Assert.deepEqual(
    [...extension.querySelectorAll("input[data-capability]")].map(input => input.value),
    [CAP_PAGE_READ],
    "Only the new capability is shown for approval"
  );
  Assert.ok(!extension.querySelector("input[data-workspace-id]"), "Existing workspace scope is preserved");
  extension.querySelector("#zoar-mcp-perm-allow").click();
  Assert.deepEqual(additional.capabilities, [CAP_PAGE_READ], "The new permission is explicitly approved");

  // 4. Verify actual authorized metadata matches native state with ZERO Beta leakage
  const wsList = ZoarMcpGateway.permissionGateway.executeMetadataOp({
    op: "metadata.workspace_list",
    params: {},
    agentId,
    browserInstanceId: ZoarMcpGateway.instanceId,
    profileHash: ZoarMcpGateway.profileHash,
  });
  Assert.equal(wsList.ok, true);
  Assert.equal(wsList.result.total, 1, "Only Alpha workspace returned");
  Assert.equal(wsList.result.workspaces[0].workspaceId, alphaWsId);

  const fldList = ZoarMcpGateway.permissionGateway.executeMetadataOp({
    op: "metadata.folder_list",
    params: { workspaceId: alphaWsId, includeEmpty: true },
    agentId,
    browserInstanceId: ZoarMcpGateway.instanceId,
    profileHash: ZoarMcpGateway.profileHash,
  });
  Assert.equal(fldList.ok, true);
  Assert.ok(fldList.result.folders.some(f => f.name === "Alpha Root Folder"));
  Assert.ok(fldList.result.folders.some(f => f.name === "Alpha Nested Empty" && f.isEmpty === true));
  Assert.ok(!fldList.result.folders.some(f => f.name === "Beta Secret Folder"));

  const tabGetAlpha = ZoarMcpGateway.permissionGateway.executeMetadataOp({
    op: "metadata.tab_get",
    params: { tabId: alphaPendingRow.persistentId },
    agentId,
    browserInstanceId: ZoarMcpGateway.instanceId,
    profileHash: ZoarMcpGateway.profileHash,
  });
  Assert.equal(tabGetAlpha.ok, true);
  Assert.equal(tabGetAlpha.result.tab.sanitizedUrl, allowedOrigin, "Origin-only sanitized URL");
  Assert.equal(tabGetAlpha.result.tab.residency, "unloaded", "Pending tab reported as unloaded");
  Assert.equal(tabGetAlpha.result.tab.folderId, alphaRootFld.id);

  // Beta tab returns uniform NOT_FOUND
  const tabGetBeta = ZoarMcpGateway.permissionGateway.executeMetadataOp({
    op: "metadata.tab_get",
    params: { tabId: betaPendingRow.persistentId },
    agentId,
    browserInstanceId: ZoarMcpGateway.instanceId,
    profileHash: ZoarMcpGateway.profileHash,
  });
  Assert.equal(tabGetBeta.ok, false);
  Assert.equal(tabGetBeta.code, "NOT_FOUND");

  // 5. Open Settings -> verify Revoke access button revokes metadata while keeping connection
  openZoarFocusSettings(win, "#ai-agents");
  const browser = await TestUtils.waitForCondition(() => {
    const b = win.gBrowser.selectedBrowser;
    return b?.currentURI?.spec?.startsWith(ZOAR_SETTINGS_URL) ? b : null;
  });
  const revokeMetaBtn = await TestUtils.waitForCondition(() =>
    browser.contentDocument?.querySelector(`[data-revoke-metadata-agent="${agentId}"]`)
  );
  revokeMetaBtn.click();
  await TestUtils.waitForCondition(
    () => !ZoarMcpGateway.permissionGateway.grantService.getGrantForAgent(agentId)
  );
  const afterRevoke = ZoarMcpGateway.permissionGateway.executeMetadataOp({
    op: "metadata.workspace_list",
    params: {},
    agentId,
    browserInstanceId: ZoarMcpGateway.instanceId,
    profileHash: ZoarMcpGateway.profileHash,
  });
  Assert.equal(afterRevoke.code, "PERMISSION_DENIED", "Revoked metadata immediately denied");

  // ZERO passive browser insertions & ZERO fixture document requests!
  Assert.equal(lazyAlphaTab.linkedPanel, null, "Alpha pending tab remained unloaded");
  Assert.equal(lazyBetaTab.linkedPanel, null, "Beta pending tab remained unloaded");
  Assert.equal(docRequests, requestsBefore, "Zero fixture document requests caused by MCP metadata");

  ZoarMcpGateway.disable("done");
  await BrowserTestUtils.closeWindow(win);
});
