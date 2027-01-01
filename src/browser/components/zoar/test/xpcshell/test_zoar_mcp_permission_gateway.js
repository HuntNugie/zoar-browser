/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

"use strict";

const {
  ALL_METADATA_CAPABILITIES,
  CAP_FOLDERS_READ,
  CAP_TABS_READ,
  CAP_WORKSPACES_READ,
  capabilitiesToSupportedTools,
  validateRequestedMetadataCapabilities,
} = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/mcp/CapabilityPolicy.sys.mjs"
);
const {
  MAX_PENDING_PERMISSION_REQUESTS,
  MAX_PERMISSION_REQUESTS_PER_WINDOW,
  MetadataGrantService,
} = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/mcp/MetadataGrantService.sys.mjs"
);
const {
  sanitizeMetadataText,
  sanitizeMetadataUrl,
} = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/mcp/MetadataProjection.sys.mjs"
);
const { ZoarPermissionGateway } = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/mcp/ZoarPermissionGateway.sys.mjs"
);
const { validateIpcRequest } = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/mcp/IpcFraming.sys.mjs"
);

function makeSampleSnapshot({
  revision = 1,
  graphRevision = 1,
  extraTabs = [],
  tabOverrides = {},
} = {}) {
  const baseTabs = [
    {
      id: "tab-1",
      persistentId: "uuid-tab-alpha-1",
      url: "https://user:secret@docs.example.com/private/roadmap?token=abc123#frag",
      title: "Alpha \u202eDocs\x00 Title",
      selected: true,
      pinned: true,
      hidden: false,
      pending: false,
      busy: false,
      residency: "inserted",
      membership: { workspaceId: "ws-alpha", folderId: "fld-alpha-root" },
    },
    {
      id: "tab-2",
      persistentId: "uuid-tab-alpha-2",
      url: "https://research.example.org/deep/path?session=s1",
      title: "Unloaded Pending Research Tab",
      selected: false,
      pinned: false,
      hidden: false,
      pending: true,
      busy: false,
      residency: "unloaded",
      membership: { workspaceId: "ws-alpha", folderId: "fld-alpha-child" },
    },
    {
      id: "tab-3",
      persistentId: "uuid-tab-alpha-local",
      url: "http://127.0.0.1:41234/fixture/page?secret=1",
      title: "Authorized Local Fixture",
      selected: false,
      pinned: false,
      hidden: false,
      pending: true,
      busy: false,
      residency: "unloaded",
      membership: { workspaceId: "ws-alpha", folderId: null },
    },
    {
      id: "tab-4",
      persistentId: "uuid-tab-alpha-internal",
      url: "about:config",
      title: "Secret Internal Config",
      selected: false,
      pinned: false,
      hidden: false,
      pending: false,
      busy: false,
      residency: "inserted",
      membership: { workspaceId: "ws-alpha", folderId: null },
    },
    {
      id: "tab-5",
      persistentId: "uuid-tab-beta-secret",
      url: "https://mail.secret.example/inbox?id=99",
      title: "Secret Beta Workspace Tab",
      selected: false,
      pinned: false,
      hidden: false,
      pending: false,
      busy: false,
      residency: "inserted",
      membership: { workspaceId: "ws-beta", folderId: "fld-beta-secret" },
    },
  ].map(t => (tabOverrides[t.persistentId] ? { ...t, ...tabOverrides[t.persistentId] } : t));

  const activity = new Map([
    ["tab-1", { lastAccessed: 1700000001000 }],
    ["tab-2", { lastAccessed: 1700000002000 }],
    ["tab-3", { lastAccessed: 1700000003000 }],
    ["tab-4", { lastAccessed: 1700000004000 }],
    ["tab-5", { lastAccessed: 1700000005000 }],
  ]);

  return {
    window: { closed: false },
    tabActivity: activity,
    snapshot: {
      revision,
      graphRevision,
      health: "ready",
      selectedWorkspaceId: "ws-alpha",
      graph: {
        schemaVersion: 1,
        defaultWorkspaceId: "ws-alpha",
        workspaces: [
          { id: "ws-alpha", name: "Alpha\x07 Space", color: "#BFA7F7", order: 0 },
          { id: "ws-beta", name: "Beta Private", color: "#9980FA", order: 1 },
        ],
        folders: [
          { id: "fld-alpha-root", workspaceId: "ws-alpha", parentId: null, name: "Specs", order: 0 },
          { id: "fld-alpha-child", workspaceId: "ws-alpha", parentId: "fld-alpha-root", name: "Nested", order: 0 },
          { id: "fld-alpha-empty", workspaceId: "ws-alpha", parentId: null, name: "Empty Folder", order: 1 },
          { id: "fld-beta-secret", workspaceId: "ws-beta", parentId: null, name: "Secret Folder", order: 0 },
        ],
      },
      tabs: [...baseTabs, ...extraTabs],
    },
  };
}

add_task(function test_capability_policy_and_framing_strictness() {
  const valid = validateRequestedMetadataCapabilities(ALL_METADATA_CAPABILITIES);
  Assert.equal(valid.ok, true);
  Assert.equal(valid.capabilities.length, 3);

  for (const bad of [
    [],
    ["tab.close"],
    ["page.snapshot"],
    ["cookies.read"],
    ["metadata.workspaces.read", "unknown.cap"],
  ]) {
    const res = validateRequestedMetadataCapabilities(bad);
    Assert.equal(res.ok, false, `Must reject ${JSON.stringify(bad)}`);
  }

  Assert.deepEqual(capabilitiesToSupportedTools([]), ["zoar_status"]);
  Assert.deepEqual(capabilitiesToSupportedTools([CAP_WORKSPACES_READ]), [
    "zoar_status",
    "workspace_list",
  ]);
  Assert.deepEqual(capabilitiesToSupportedTools(ALL_METADATA_CAPABILITIES), [
    "zoar_status",
    "workspace_list",
    "folder_list",
    "tab_list",
    "tab_get",
  ]);

  // Verify mutation operations are explicitly rejected with PERMISSION_DENIED at framing boundary
  for (const mutOp of [
    "tab.open",
    "tab.close",
    "tab.select",
    "folder.create",
    "page.navigate",
    "page.snapshot",
    "page.eval",
  ]) {
    const r = validateIpcRequest({ v: 1, id: "m1", op: mutOp });
    Assert.equal(r.ok, false);
    Assert.equal(r.code, "PERMISSION_DENIED", `Mutation op ${mutOp} must fail closed`);
  }
});

add_task(function test_url_and_text_sanitization_conservative_origin_only() {
  // Strips credentials, path, query, fragment -> origin only!
  const pub = sanitizeMetadataUrl(
    "https://alice:pw123@docs.example.com/org/secret/doc?token=xyz#hash"
  );
  Assert.equal(pub.origin, "https://docs.example.com");
  Assert.equal(pub.sanitizedUrl, "https://docs.example.com");
  Assert.equal(pub.allowed, true);
  Assert.equal(pub.redacted, true);

  // Internal schemes redacted
  for (const u of [
    "about:config",
    "chrome://browser/content/browser.xhtml",
    "resource://gre/modules/AppConstants.sys.mjs",
    "moz-extension://1234/popup.html",
    "view-source:https://example.com/",
  ]) {
    const r = sanitizeMetadataUrl(u);
    Assert.equal(r.origin, "redacted:internal", `Internal scheme redacted: ${u}`);
    Assert.equal(r.allowed, false);
  }

  // Unsupported schemes redacted
  for (const u of [
    "file:///etc/passwd",
    "javascript:alert(1)",
    "data:text/html,<h1>x</h1>",
    "blob:https://example.com/123",
    "ftp://files.example.com/a",
  ]) {
    const r = sanitizeMetadataUrl(u);
    Assert.equal(r.origin, "redacted:unsupported", `Unsupported scheme redacted: ${u}`);
    Assert.equal(r.allowed, false);
  }

  // Local / private network origins redacted by default!
  for (const u of [
    "http://localhost:8080/admin",
    "http://127.0.0.1:41234/fixture",
    "http://192.168.1.1/router",
    "http://10.0.0.5/internal",
    "http://169.254.169.254/latest/meta-data",
    "http://[::1]:3000/secret",
    "http://printer.local/status",
  ]) {
    const r = sanitizeMetadataUrl(u);
    Assert.equal(r.origin, "redacted:local-network", `Local/private redacted: ${u}`);
    Assert.equal(r.allowed, false);
  }

  // Explicitly authorized test fixture origin allowed (still origin-only!)
  const allowedLocal = new Set(["http://127.0.0.1:41234"]);
  const okFix = sanitizeMetadataUrl(
    "http://127.0.0.1:41234/fixture/page?secret=1#top",
    allowedLocal
  );
  Assert.equal(okFix.origin, "http://127.0.0.1:41234");
  Assert.equal(okFix.sanitizedUrl, "http://127.0.0.1:41234");
  Assert.equal(okFix.allowed, true);

  // Different local port STILL redacted
  const otherPort = sanitizeMetadataUrl("http://127.0.0.1:9999/secret", allowedLocal);
  Assert.equal(otherPort.origin, "redacted:local-network");

  // Untrusted text sanitization
  const cleanText = sanitizeMetadataText("Hello \u202eWorld\x00   Test", 12);
  Assert.equal(cleanText, "Hello World");
});

add_task(function test_permission_gateway_default_deny_scope_oracle_and_mutations() {
  let fakeNow = 1_700_000_000_000;
  let currentSnap = makeSampleSnapshot({ revision: 1, graphRevision: 1 });
  const allowedOrigin = "http://127.0.0.1:41234";

  const gw = new ZoarPermissionGateway({
    instanceId: "inst-1",
    profileHash: "prof-hash-1",
    profileDir: "/tmp/iso-prof",
    now: () => fakeNow,
    snapshotResolver: winId => (winId === 101 ? currentSnap : null),
  });

  // 1. Default-deny: authenticated agent WITHOUT grant gets PERMISSION_DENIED on all 4 ops
  for (const [op, params] of [
    ["metadata.workspace_list", {}],
    ["metadata.folder_list", { workspaceId: "ws-alpha" }],
    ["metadata.tab_list", {}],
    ["metadata.tab_get", { tabId: "uuid-tab-alpha-1" }],
  ]) {
    const r = gw.executeMetadataOp({
      op,
      params,
      agentId: "agent-A",
      browserInstanceId: "inst-1",
      profileHash: "prof-hash-1",
    });
    Assert.equal(r.ok, false);
    Assert.equal(r.code, "PERMISSION_DENIED", `Default-deny on ${op}`);
  }

  // 2. Partial capability grant: workspaces ONLY -> folderCount & tabCount MUST be 0 (no count leakage!)
  const wsOnly = gw.grantFromUserSelection({
    agentId: "agent-A",
    claimedLabel: "Agent A",
    windowId: 101,
    capabilities: [CAP_WORKSPACES_READ],
    selectedWorkspaceIds: ["ws-alpha"],
    allowedLocalOrigins: [allowedOrigin],
  });
  Assert.equal(wsOnly.ok, true);

  const wsRes = gw.executeMetadataOp({
    op: "metadata.workspace_list",
    params: {},
    agentId: "agent-A",
    browserInstanceId: "inst-1",
    profileHash: "prof-hash-1",
  });
  Assert.equal(wsRes.ok, true);
  Assert.equal(wsRes.result.mode, "ipc");
  Assert.equal(wsRes.result.browserConnected, true);
  Assert.equal(wsRes.result.total, 1, "Only authorized ws-alpha visible");
  Assert.equal(wsRes.result.workspaces[0].workspaceId, "ws-alpha");
  Assert.equal(wsRes.result.workspaces[0].synthetic, false);
  Assert.equal(wsRes.result.workspaces[0].folderCount, 0, "Zero folder count leakage without folders cap");
  Assert.equal(wsRes.result.workspaces[0].tabCount, 0, "Zero tab count leakage without tabs cap");

  // folder_list & tab_list still PERMISSION_DENIED
  Assert.equal(
    gw.executeMetadataOp({
      op: "metadata.folder_list",
      params: { workspaceId: "ws-alpha" },
      agentId: "agent-A",
      browserInstanceId: "inst-1",
      profileHash: "prof-hash-1",
    }).code,
    "PERMISSION_DENIED"
  );

  // 3. Full P0 read-only metadata grant scoped STRICTLY to ws-alpha
  const fullGrant = gw.grantFromUserSelection({
    agentId: "agent-A",
    claimedLabel: "Agent A",
    windowId: 101,
    capabilities: ALL_METADATA_CAPABILITIES,
    selectedWorkspaceIds: ["ws-alpha"],
    allowedLocalOrigins: [allowedOrigin],
  });
  Assert.equal(fullGrant.ok, true);

  // Cross-agent reuse MUST fail closed!
  const crossAgent = gw.executeMetadataOp({
    op: "metadata.workspace_list",
    params: {},
    agentId: "agent-B",
    browserInstanceId: "inst-1",
    profileHash: "prof-hash-1",
  });
  Assert.equal(crossAgent.ok, false);
  Assert.equal(crossAgent.code, "PERMISSION_DENIED", "Cross-agent reuse blocked");

  // Cross-instance & cross-profile MUST fail closed!
  Assert.equal(
    gw.executeMetadataOp({
      op: "metadata.workspace_list",
      params: {},
      agentId: "agent-A",
      browserInstanceId: "inst-OTHER",
      profileHash: "prof-hash-1",
    }).code,
    "PERMISSION_DENIED"
  );
  Assert.equal(
    gw.executeMetadataOp({
      op: "metadata.workspace_list",
      params: {},
      agentId: "agent-A",
      browserInstanceId: "inst-1",
      profileHash: "prof-hash-OTHER",
    }).code,
    "PERMISSION_DENIED"
  );

  // Workspace list counts strictly authorized items (3 alpha folders, 4 alpha tabs; zero beta!)
  const wsFull = gw.executeMetadataOp({
    op: "metadata.workspace_list",
    params: {},
    agentId: "agent-A",
    browserInstanceId: "inst-1",
    profileHash: "prof-hash-1",
  });
  Assert.equal(wsFull.ok, true);
  Assert.equal(wsFull.result.workspaces[0].folderCount, 3);
  Assert.equal(wsFull.result.workspaces[0].tabCount, 4);

  // Folder list: nested & empty folders in ws-alpha; uniform non-oracle error on ws-beta vs nonexistent
  const flAlpha = gw.executeMetadataOp({
    op: "metadata.folder_list",
    params: { workspaceId: "ws-alpha", includeEmpty: true },
    agentId: "agent-A",
    browserInstanceId: "inst-1",
    profileHash: "prof-hash-1",
  });
  Assert.equal(flAlpha.ok, true);
  Assert.equal(flAlpha.result.total, 3);
  const emptyFld = flAlpha.result.folders.find(f => f.folderId === "fld-alpha-empty");
  Assert.equal(emptyFld.isEmpty, true, "Empty folder accurately represented");
  const childFld = flAlpha.result.folders.find(f => f.folderId === "fld-alpha-child");
  Assert.equal(childFld.parentFolderId, "fld-alpha-root");
  Assert.equal(childFld.depth, 1);

  const flBeta = gw.executeMetadataOp({
    op: "metadata.folder_list",
    params: { workspaceId: "ws-beta" },
    agentId: "agent-A",
    browserInstanceId: "inst-1",
    profileHash: "prof-hash-1",
  });
  const flGhost = gw.executeMetadataOp({
    op: "metadata.folder_list",
    params: { workspaceId: "ws-does-not-exist" },
    agentId: "agent-A",
    browserInstanceId: "inst-1",
    profileHash: "prof-hash-1",
  });
  Assert.equal(flBeta.code, "PERMISSION_DENIED");
  Assert.equal(flBeta.code, flGhost.code, "Zero workspace existence oracle");
  Assert.equal(flBeta.message, flGhost.message, "Identical non-oracle message");

  // Tab get: uniform non-oracle NOT_FOUND for secret ws-beta tab vs nonexistent tab
  const tgBeta = gw.executeMetadataOp({
    op: "metadata.tab_get",
    params: { tabId: "uuid-tab-beta-secret" },
    agentId: "agent-A",
    browserInstanceId: "inst-1",
    profileHash: "prof-hash-1",
  });
  const tgGhost = gw.executeMetadataOp({
    op: "metadata.tab_get",
    params: { tabId: "uuid-nonexistent" },
    agentId: "agent-A",
    browserInstanceId: "inst-1",
    profileHash: "prof-hash-1",
  });
  Assert.equal(tgBeta.code, "NOT_FOUND");
  Assert.equal(tgBeta.code, tgGhost.code, "Zero tab existence oracle");
  Assert.equal(tgBeta.message, tgGhost.message);

  // Tab get on authorized tab returns conservative origin-only URL (no user/pass/path/query/frag)
  const tgAlpha1 = gw.executeMetadataOp({
    op: "metadata.tab_get",
    params: { tabId: "uuid-tab-alpha-1" },
    agentId: "agent-A",
    browserInstanceId: "inst-1",
    profileHash: "prof-hash-1",
  });
  Assert.equal(tgAlpha1.ok, true);
  Assert.equal(tgAlpha1.result.tab.sanitizedUrl, "https://docs.example.com");
  Assert.equal(tgAlpha1.result.tab.origin, "https://docs.example.com");
  Assert.equal(tgAlpha1.result.tab.residency, "active");
  Assert.equal(tgAlpha1.result.tab.pinned, true);
  Assert.equal(tgAlpha1.result.tab.title, "Alpha Docs Title");

  // Internal about:config tab is redacted
  const tgInternal = gw.executeMetadataOp({
    op: "metadata.tab_get",
    params: { tabId: "uuid-tab-alpha-internal" },
    agentId: "agent-A",
    browserInstanceId: "inst-1",
    profileHash: "prof-hash-1",
  });
  Assert.equal(tgInternal.ok, true);
  Assert.equal(tgInternal.result.tab.origin, "redacted:internal");
  Assert.equal(tgInternal.result.tab.title, "Redacted Page");

  // 4. Pagination & Scoped Cursor Enforcement
  const page1 = gw.executeMetadataOp({
    op: "metadata.tab_list",
    params: { limit: 2 },
    agentId: "agent-A",
    browserInstanceId: "inst-1",
    profileHash: "prof-hash-1",
  });
  Assert.equal(page1.ok, true);
  Assert.equal(page1.result.tabs.length, 2);
  Assert.equal(page1.result.total, 4);
  Assert.ok(page1.result.nextCursor, "Cursor issued");

  // Cross-scope cursor reuse (changing pinned filter) MUST fail closed!
  const crossScopeCur = gw.executeMetadataOp({
    op: "metadata.tab_list",
    params: { limit: 2, pinned: true, cursor: page1.result.nextCursor },
    agentId: "agent-A",
    browserInstanceId: "inst-1",
    profileHash: "prof-hash-1",
  });
  Assert.equal(crossScopeCur.ok, false);
  Assert.equal(crossScopeCur.code, "PERMISSION_DENIED", "Cross-scope cursor reuse rejected");

  // Valid page 2 works cleanly
  const page2 = gw.executeMetadataOp({
    op: "metadata.tab_list",
    params: { limit: 2, cursor: page1.result.nextCursor },
    agentId: "agent-A",
    browserInstanceId: "inst-1",
    profileHash: "prof-hash-1",
  });
  Assert.equal(page2.ok, true);
  Assert.equal(page2.result.tabs.length, 2);
  Assert.equal(page2.result.nextCursor, null);

  // 5. Scope Drift & Stale Snapshot Revision Tests (NO auto-expansion!)
  // - Add a newly opened tab to ws-alpha
  // - Move beta-secret tab INTO ws-alpha
  // - Move alpha-2 tab OUT to ws-beta
  // - Navigate alpha-1 to a different origin (https://bank.example/account)
  currentSnap = makeSampleSnapshot({
    revision: 2,
    graphRevision: 1,
    extraTabs: [
      {
        id: "tab-new",
        persistentId: "uuid-tab-new-after-grant",
        url: "https://new.example.com/",
        title: "Opened After Grant",
        selected: false,
        pinned: false,
        hidden: false,
        pending: false,
        busy: false,
        residency: "inserted",
        membership: { workspaceId: "ws-alpha", folderId: null },
      },
    ],
    tabOverrides: {
      "uuid-tab-beta-secret": {
        membership: { workspaceId: "ws-alpha", folderId: null },
      },
      "uuid-tab-alpha-2": {
        membership: { workspaceId: "ws-beta", folderId: null },
      },
      "uuid-tab-alpha-1": {
        url: "https://bank.example/account",
      },
    },
  });

  // Stale cursor from revision 1 MUST be rejected!
  const staleCur = gw.executeMetadataOp({
    op: "metadata.tab_list",
    params: { limit: 2, cursor: page1.result.nextCursor },
    agentId: "agent-A",
    browserInstanceId: "inst-1",
    profileHash: "prof-hash-1",
  });
  Assert.equal(staleCur.ok, false);
  Assert.equal(staleCur.code, "INVALID_INPUT", "Stale revision cursor rejected");

  // Fresh tab_list shows ONLY the 2 tabs that stayed in ws-alpha with unchanged origin!
  const afterDrift = gw.executeMetadataOp({
    op: "metadata.tab_list",
    params: {},
    agentId: "agent-A",
    browserInstanceId: "inst-1",
    profileHash: "prof-hash-1",
  });
  Assert.equal(afterDrift.ok, true);
  const visibleIds = afterDrift.result.tabs.map(t => t.tabId);
  Assert.ok(!visibleIds.includes("uuid-tab-new-after-grant"), "New tab NOT auto-granted");
  Assert.ok(!visibleIds.includes("uuid-tab-beta-secret"), "Moved-in tab NOT auto-granted");
  Assert.ok(!visibleIds.includes("uuid-tab-alpha-2"), "Moved-out tab immediately excluded");
  Assert.ok(!visibleIds.includes("uuid-tab-alpha-1"), "Origin-changed tab immediately excluded");
  Assert.equal(visibleIds.length, 2, "Only unchanged in-scope tabs remain");

  // 6. Pre-release in-flight revocation blocks response delivery!
  const inFlightRevoked = gw.executeMetadataOp({
    op: "metadata.tab_list",
    params: {},
    agentId: "agent-A",
    browserInstanceId: "inst-1",
    profileHash: "prof-hash-1",
    preReleaseCheck: () => {
      gw.revokeAgent("agent-A");
      return false;
    },
  });
  Assert.equal(inFlightRevoked.ok, false);
  Assert.equal(inFlightRevoked.code, "PERMISSION_DENIED", "In-flight revocation blocks release");

  // 7. Approved permissions survive the previous maximum duration.
  gw.grantFromUserSelection({
    agentId: "agent-A",
    claimedLabel: "Agent A",
    windowId: 101,
    capabilities: [CAP_WORKSPACES_READ],
    selectedWorkspaceIds: ["ws-alpha"],
  });
  fakeNow += 16 * 60_000;
  const sessionRes = gw.executeMetadataOp({
    op: "metadata.workspace_list",
    params: {},
    agentId: "agent-A",
    browserInstanceId: "inst-1",
    profileHash: "prof-hash-1",
  });
  Assert.ok(sessionRes.ok, "Metadata remains available beyond 15 minutes");
  Assert.equal(sessionRes.result.workspaces[0].workspaceId, "ws-alpha", "Scope is preserved");
});

add_task(function test_pending_permission_queue_anti_spam() {
  const svc = new MetadataGrantService({
    instanceId: "inst-spam",
    profileHash: "hash-spam",
    promptTtlMs: 30_000,
  });

  Assert.equal(MAX_PENDING_PERMISSION_REQUESTS, 1);
  const r1 = svc.createPendingRequest({
    agentId: "a1",
    claimedLabel: "Spammer",
    windowId: 10,
    requestedCapabilities: [CAP_WORKSPACES_READ],
    connectionId: "c1",
  });
  Assert.equal(r1.ok, true);

  // Concurrent 2nd request rejected with BUSY
  const r2 = svc.createPendingRequest({
    agentId: "a1",
    claimedLabel: "Spammer",
    windowId: 10,
    requestedCapabilities: [CAP_WORKSPACES_READ],
    connectionId: "c1",
  });
  Assert.equal(r2.ok, false);
  Assert.equal(r2.code, "BUSY");

  svc.denyPending(r1.request.requestId);

  // Exhaust remaining rate limit (r1 and r2 already consumed 2 of 5 window slots)
  for (let i = 2; i < MAX_PERMISSION_REQUESTS_PER_WINDOW; i++) {
    const req = svc.createPendingRequest({
      agentId: "a1",
      claimedLabel: "Spammer",
      windowId: 10,
      requestedCapabilities: [CAP_WORKSPACES_READ],
      connectionId: "c1",
    });
    Assert.equal(req.ok, true);
    svc.denyPending(req.request.requestId);
  }
  const overLimit = svc.createPendingRequest({
    agentId: "a1",
    claimedLabel: "Spammer",
    windowId: 10,
    requestedCapabilities: [CAP_WORKSPACES_READ],
    connectionId: "c1",
  });
  Assert.equal(overLimit.ok, false);
  Assert.equal(overLimit.code, "BUSY", "Rate limit enforced");
});
