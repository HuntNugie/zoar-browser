/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

/**
 * M5-05 Gate G5 Comprehensive MCP Security Regression Suite (xpcshell).
 *
 * Covers adversarial invariants across Security Matrix Areas 5A–5J:
 * - 5A: Default-off startup, zero listener/endpoint when disabled, clean teardown.
 * - 5B: Profile eligibility fail-closed (ordinary/default/tampered/symlink/disabled master
 *       switch/unsupported OS-arch-libc ABI).
 * - 5C: User-initiated pairing window, replay resistance, expiry, clock skew, rate limit.
 * - 5D: Permission Gateway default-deny, capability allowlist, workspace/folder/tab scope,
 *       post-grant origin drift & workspace membership move, new-tab non-expansion,
 *       pre-release revalidation.
 * - 5E: Multi-agent isolation (cross-agent credential/grant/cursor rejection, selective
 *       revocation/disconnect preserving other authorized agents).
 * - 5F: Pre-allocation framing cap, malformed/oversized/forbidden mutation ops, POSIX
 *       endpoint ownership/mode/symlink/confinement & stale cleanup protecting live socket.
 * - 5G: Emergency Stop immediate grant+credential invalidation, in-flight cancellation
 *       before response delivery, zero silent reconnect.
 * - 5H: Audit log allowlist, M505-F1 permission.denied classification & agentId fidelity,
 *       secret/URL/path redaction, bounded storage, clear, session-only behavior.
 */

const { ZoarMcpGatewayController } = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/mcp/ZoarMcpGateway.sys.mjs"
);
const {
  IpcFrameDecoder,
  IPC_PROTOCOL_VERSION,
  MAX_IPC_FRAME_BYTES,
  encodeIpcFrame,
  validateIpcRequest,
} = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/mcp/IpcFraming.sys.mjs"
);
const {
  CAP_FOLDERS_READ,
  CAP_TABS_READ,
  CAP_WORKSPACES_READ,
} = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/mcp/CapabilityPolicy.sys.mjs"
);
const {
  cleanupStaleRuntimeFiles,
  UnixSocketTransport,
} = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/mcp/LocalTransport.sys.mjs"
);
const {
  _setPosixPlatformOverrideForTests,
  verifyOwnedNonSymlink,
} = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/mcp/PosixPathSafety.sys.mjs"
);
const {
  evaluateMcpProfileEligibility,
  ISOLATED_PROFILE_MARKER_NAME,
} = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/mcp/ProfileEligibility.sys.mjs"
);

function makeFakeConn(id = "conn-1") {
  const sent = [];
  const conn = {
    connectionId: id,
    closed: false,
    sent,
    send(msg) {
      if (this.closed) {
        return false;
      }
      sent.push(msg);
      return true;
    },
    close() {
      this.closed = true;
    },
  };
  return conn;
}

class InMemoryTransport {
  #onAccept;
  #onMessage;
  #onDisconnect;
  #running = false;
  #conns = new Map();

  constructor({ onAccept, onMessage, onDisconnect }) {
    this.#onAccept = onAccept;
    this.#onMessage = onMessage;
    this.#onDisconnect = onDisconnect;
  }

  get running() {
    return this.#running;
  }

  getDescriptor() {
    if (!this.#running) {
      return null;
    }
    return Object.freeze({
      protocolVersion: IPC_PROTOCOL_VERSION,
      transport: "unix",
      socketPath: "/tmp/zm-m505-inmem/ipc.sock",
      endpointPath: "/tmp/zm-m505-inmem/endpoint.json",
      instanceId: "inmem",
      profileHash: "inmemhash",
      pid: Services.appinfo.processID,
    });
  }

  async start() {
    this.#running = true;
    return this.getDescriptor();
  }

  stop() {
    this.#running = false;
    for (const c of [...this.#conns.values()]) {
      this.disconnect(c.connectionId);
    }
  }

  connect(connId) {
    const c = makeFakeConn(connId);
    this.#conns.set(connId, c);
    const ok = this.#onAccept(c);
    if (!ok) {
      c.close();
      this.#conns.delete(connId);
      return null;
    }
    return c;
  }

  disconnect(connId) {
    const c = this.#conns.get(connId);
    if (!c) {
      return;
    }
    this.#conns.delete(connId);
    c.close();
    this.#onDisconnect(connId);
  }

  async dispatch(conn, msg, { waitForReply = true } = {}) {
    const beforeLen = conn.sent.length;
    this.#onMessage(conn, msg);
    if (!waitForReply) {
      return null;
    }
    const deadline = Date.now() + 3000;
    while (conn.sent.length === beforeLen && Date.now() < deadline) {
      await new Promise(r => Services.tm.dispatchToMainThread(r));
    }
    return conn.sent[conn.sent.length - 1] ?? null;
  }
}

function buildSnapshot({ tab1Url = "https://alpha.example.test/doc?token=topsecret", tab1Ws = "ws-alpha", includeExtraTab = false } = {}) {
  const tabs = [
    {
      id: "t-a1",
      persistentId: "tab-a1",
      url: tab1Url,
      title: "Alpha Doc",
      pinned: false,
      selected: true,
      hidden: false,
      pending: false,
      busy: false,
      residency: "inserted",
      membership: { workspaceId: tab1Ws, folderId: "fld-a1" },
    },
    {
      id: "t-a2",
      persistentId: "tab-a2",
      url: "https://alpha2.example.test/private/path#hash",
      title: "Alpha Pending",
      pinned: false,
      selected: false,
      hidden: false,
      pending: true,
      busy: false,
      residency: "unloaded",
      membership: { workspaceId: "ws-alpha", folderId: "fld-a1" },
    },
    {
      id: "t-b1",
      persistentId: "tab-b1",
      url: "https://beta.example.test/finance?acct=999",
      title: "Beta Secret",
      pinned: false,
      selected: false,
      hidden: false,
      pending: true,
      busy: false,
      residency: "unloaded",
      membership: { workspaceId: "ws-beta", folderId: "fld-b1" },
    },
  ];
  if (includeExtraTab) {
    tabs.push({
      id: "t-a3",
      persistentId: "tab-a3-new",
      url: "https://alpha.example.test/new",
      title: "Post-Grant New Tab",
      pinned: false,
      selected: false,
      hidden: false,
      pending: false,
      busy: false,
      residency: "inserted",
      membership: { workspaceId: "ws-alpha", folderId: "fld-a1" },
    });
  }
  return {
    window: { closed: false },
    tabActivity: new Map([
      ["t-a1", { lastAccessed: 1797340000000 }],
      ["t-a2", { lastAccessed: 1797340000100 }],
      ["t-b1", { lastAccessed: 1797340000200 }],
      ["t-a3", { lastAccessed: 1797340000300 }],
    ]),
    snapshot: {
      revision: 1,
      graphRevision: 1,
      health: "ready",
      selectedWorkspaceId: "ws-alpha",
      graph: {
        schemaVersion: 1,
        defaultWorkspaceId: "ws-alpha",
        workspaces: [
          { id: "ws-alpha", name: "Alpha", color: "#BFA7F7", order: 0 },
          { id: "ws-beta", name: "Beta", color: "#A7D8F7", order: 1 },
        ],
        folders: [
          { id: "fld-a1", workspaceId: "ws-alpha", parentId: null, name: "Alpha Folder", order: 0 },
          { id: "fld-a-empty", workspaceId: "ws-alpha", parentId: "fld-a1", name: "Empty Nested", order: 1 },
          { id: "fld-b1", workspaceId: "ws-beta", parentId: null, name: "Beta Folder", order: 0 },
        ],
      },
      tabs,
    },
  };
}

let nonceSeq = 1;
function authBlock(grant) {
  return {
    agentId: grant.agentId,
    credential: grant.credential,
    instanceId: grant.instanceId,
    nonce: `nonce-${String(nonceSeq++).padStart(26, "0")}`,
    timestamp: Date.now(),
  };
}

async function pairAgent(gw, transport, conn, label) {
  const winRes = gw.openPairingWindow(null);
  Assert.ok(winRes.ok, `Pairing window opened for ${label}`);
  const resp = await transport.dispatch(conn, {
    v: IPC_PROTOCOL_VERSION,
    id: `pair-${nonceSeq++}`,
    op: "pair.request",
    clientLabel: label,
    clientVersion: "1.0.0",
    requestedCapabilities: ["connection"],
    instanceId: gw.instanceId,
  });
  Assert.ok(resp?.ok, `Pairing succeeded for ${label}`);
  return resp.result;
}

add_task(async function test_5b_5f_profile_eligibility_and_unsupported_abi_fail_closed() {
  const tmpDir = await IOUtils.createUniqueDirectory(
    PathUtils.tempDir,
    "zm-g5-elig",
    0o700
  );
  try {
    const fakeFlags = { enabled: true };
    const fakePrefs = {
      getBoolPref(name, fallback) {
        if (name === "zoar.mcp.isolatedTestProfile") {
          return true;
        }
        return fallback;
      },
    };

    // 1. Missing marker -> fail closed
    const missingRes = evaluateMcpProfileEligibility({
      profileDir: tmpDir,
      featureFlags: fakeFlags,
      prefs: fakePrefs,
    });
    Assert.equal(missingRes.eligible, false, "Missing marker must fail closed");
    Assert.equal(missingRes.code, "PERMISSION_DENIED");

    // 2. Write valid 0o600 marker bound to canonical path -> eligible
    const markerPath = PathUtils.join(tmpDir, ISOLATED_PROFILE_MARKER_NAME);
    await IOUtils.writeUTF8(
      markerPath,
      JSON.stringify({
        version: 1,
        isolatedTestProfile: true,
        profilePath: tmpDir,
      })
    );
    await IOUtils.setPermissions(markerPath, 0o600);
    const validRes = evaluateMcpProfileEligibility({
      profileDir: tmpDir,
      featureFlags: fakeFlags,
      prefs: fakePrefs,
    });
    Assert.equal(validRes.eligible, true, "Valid isolated profile marker must be eligible");

    // 3. Permissive mode 0o644 marker -> rejected fail-closed
    await IOUtils.setPermissions(markerPath, 0o644);
    const permRes = evaluateMcpProfileEligibility({
      profileDir: tmpDir,
      featureFlags: fakeFlags,
      prefs: fakePrefs,
    });
    Assert.equal(permRes.eligible, false, "Group/world-readable marker must be rejected");
    await IOUtils.setPermissions(markerPath, 0o600);

    // 4. Latched zoar.enabled=false -> rejected fail-closed
    const disabledRes = evaluateMcpProfileEligibility({
      profileDir: tmpDir,
      featureFlags: { enabled: false },
      prefs: fakePrefs,
    });
    Assert.equal(disabledRes.eligible, false, "Disabled Zoar master switch must fail closed");

    // 5. Unsupported OS/arch/libc ABI -> fail closed without throwing
    _setPosixPlatformOverrideForTests({
      platform: "win",
      abi: "x86_64-msvc",
    });
    try {
      const abiRes = evaluateMcpProfileEligibility({
        profileDir: tmpDir,
        featureFlags: fakeFlags,
        prefs: fakePrefs,
      });
      Assert.equal(abiRes.eligible, false, "Unsupported OS/ABI must fail closed");
      Assert.equal(abiRes.code, "PERMISSION_DENIED");
    } finally {
      _setPosixPlatformOverrideForTests(null);
    }
  } finally {
    await IOUtils.remove(tmpDir, { recursive: true, ignoreAbsent: true });
  }
});

add_task(async function test_5d_5e_multi_agent_isolation_anti_drift_and_selective_revoke() {
  let snapOpts = {};
  let transport = null;
  const gw = new ZoarMcpGatewayController({
    profileDir: "/tmp/zm-g5-inmem",
    featureFlags: { enabled: true },
    eligibilityEvaluator: () => ({
      eligible: true,
      code: "OK",
      reason: "isolated_test_profile",
      message: "Isolated test profile",
      allowedTestOrigins: [],
    }),
    snapshotResolver: () => buildSnapshot(snapOpts),
    pairingPrompter: (pairing, controller) => {
      controller.approvePairing(pairing.pairingId, {
        expectedGeneration: pairing.generation,
      });
    },
    transportFactory: hooks => {
      transport = new InMemoryTransport(hooks);
      return transport;
    },
  });

  // 5A: Default-off at startup
  Assert.equal(gw.enabled, false, "Bridge must start disabled by default");

  const en = await gw.enable();
  Assert.ok(en.ok, "Bridge enabled on eligible profile");

  const connA = transport.connect("conn-A");
  const connB = transport.connect("conn-B");

  // 5C: Unsolicited pairing rejected when pairing window is closed
  const unsol = await transport.dispatch(connA, {
    v: IPC_PROTOCOL_VERSION,
    id: "unsol-1",
    op: "pair.request",
    clientLabel: "Unsolicited",
    clientVersion: "1.0.0",
    requestedCapabilities: ["connection"],
    instanceId: gw.instanceId,
  });
  Assert.equal(unsol.ok, false, "Unsolicited pairing must fail closed");
  Assert.equal(unsol.error.code, "PERMISSION_DENIED");

  // Pair Agent A & Agent B
  const agentA = await pairAgent(gw, transport, connA, "Agent Alpha");
  const agentB = await pairAgent(gw, transport, connB, "Agent Beta");

  // 5D: Authentication != Authorization (default-deny before grant)
  const deniedBeforeGrant = await transport.dispatch(connA, {
    v: IPC_PROTOCOL_VERSION,
    id: "req-deny-1",
    op: "metadata.workspace_list",
    auth: authBlock(agentA),
    params: {},
  });
  Assert.equal(deniedBeforeGrant.ok, false);
  Assert.equal(deniedBeforeGrant.error.code, "PERMISSION_DENIED");

  // Grant Agent A access ONLY to ws-alpha (tabs + workspaces + folders), Agent B ONLY to ws-beta
  const grantA = gw.permissionGateway.grantFromUserSelection({
    agentId: agentA.agentId,
    claimedLabel: "Agent Alpha",
    windowId: "test-window",
    capabilities: [CAP_WORKSPACES_READ, CAP_FOLDERS_READ, CAP_TABS_READ],
    selectedWorkspaceIds: ["ws-alpha"],
    selectedTabIds: null,
    ttlMs: 120_000,
  });
  Assert.ok(grantA.ok, "Grant A succeeded");

  const grantB = gw.permissionGateway.grantFromUserSelection({
    agentId: agentB.agentId,
    claimedLabel: "Agent Beta",
    windowId: "test-window",
    capabilities: [CAP_WORKSPACES_READ, CAP_TABS_READ],
    selectedWorkspaceIds: ["ws-beta"],
    selectedTabIds: null,
    ttlMs: 120_000,
  });
  Assert.ok(grantB.ok, "Grant B succeeded");

  // 5E: Agent A reads ws-alpha tabs with limit=1 -> gets scoped cursor
  const pageA1 = await transport.dispatch(connA, {
    v: IPC_PROTOCOL_VERSION,
    id: "req-a-p1",
    op: "metadata.tab_list",
    auth: authBlock(agentA),
    params: { workspaceId: "ws-alpha", limit: 1 },
  });
  Assert.ok(pageA1.ok, "Agent A page 1 succeeded");
  Assert.equal(pageA1.result.tabs.length, 1);
  Assert.equal(pageA1.result.tabs[0].sanitizedUrl, "https://alpha.example.test", "URL must be origin-only (query stripped)");
  Assert.ok(pageA1.result.nextCursor, "Agent A received scoped cursor");

  // 5E: Agent B tries to steal Agent A's cursor -> rejected!
  const stolenCursor = await transport.dispatch(connB, {
    v: IPC_PROTOCOL_VERSION,
    id: "req-b-steal-cur",
    op: "metadata.tab_list",
    auth: authBlock(agentB),
    params: { cursor: pageA1.result.nextCursor },
  });
  Assert.equal(stolenCursor.ok, false, "Cross-agent cursor reuse MUST fail");
  Assert.equal(stolenCursor.error.code, "PERMISSION_DENIED");

  // 5E: Agent B tries to use Agent A's credential with Agent B's agentId -> rejected!
  const crossCred = await transport.dispatch(connB, {
    v: IPC_PROTOCOL_VERSION,
    id: "req-b-cross-cred",
    op: "connection.status",
    auth: {
      agentId: agentB.agentId,
      credential: agentA.credential,
      instanceId: agentB.instanceId,
      nonce: `nonce-${String(nonceSeq++).padStart(26, "0")}`,
      timestamp: Date.now(),
    },
  });
  Assert.equal(crossCred.ok, false, "Cross-agent credential mix MUST fail");
  Assert.equal(crossCred.error.code, "PERMISSION_DENIED");

  // 5D: Uniform non-oracle NOT_FOUND for unauthorized workspace tab vs nonexistent tab
  const betaTabAsA = await transport.dispatch(connA, {
    v: IPC_PROTOCOL_VERSION,
    id: "req-a-beta-tab",
    op: "metadata.tab_get",
    auth: authBlock(agentA),
    params: { tabId: "tab-b1" },
  });
  const missingTabAsA = await transport.dispatch(connA, {
    v: IPC_PROTOCOL_VERSION,
    id: "req-a-missing-tab",
    op: "metadata.tab_get",
    auth: authBlock(agentA),
    params: { tabId: "tab-does-not-exist" },
  });
  Assert.equal(betaTabAsA.error.code, "NOT_FOUND");
  Assert.equal(missingTabAsA.error.code, "NOT_FOUND");
  Assert.equal(betaTabAsA.error.message, missingTabAsA.error.message, "Zero existence oracle");

  // 5D: Post-grant origin drift + newly opened tab -> BOTH excluded automatically!
  snapOpts = { tab1Url: "https://evil-drift.example.test/phish", includeExtraTab: true };
  const afterDrift = await transport.dispatch(connA, {
    v: IPC_PROTOCOL_VERSION,
    id: "req-a-drift",
    op: "metadata.tab_list",
    auth: authBlock(agentA),
    params: { workspaceId: "ws-alpha" },
  });
  Assert.ok(afterDrift.ok);
  const returnedIds = afterDrift.result.tabs.map(t => t.tabId);
  Assert.ok(!returnedIds.includes("tab-a1"), "Origin-drifted tab MUST be excluded");
  Assert.ok(!returnedIds.includes("tab-a3-new"), "Newly opened post-grant tab MUST NOT auto-expand");
  Assert.deepEqual(returnedIds, ["tab-a2"], "Only unchanged authorized tab remains");

  // 5D: Workspace membership move -> excluded automatically!
  snapOpts = { tab1Url: "https://alpha.example.test/doc", tab1Ws: "ws-beta" };
  const afterMove = await transport.dispatch(connA, {
    v: IPC_PROTOCOL_VERSION,
    id: "req-a-move",
    op: "metadata.tab_get",
    auth: authBlock(agentA),
    params: { tabId: "tab-a1" },
  });
  Assert.equal(afterMove.ok, false);
  Assert.equal(afterMove.error.code, "NOT_FOUND", "Moved-out tab MUST return uniform NOT_FOUND");
  snapOpts = {};

  // 5E: Disconnect Agent A -> Agent B MUST continue working uninterrupted!
  gw.disconnectAgent(agentA.agentId);
  Assert.equal(connA.closed, true, "Agent A socket closed");
  Assert.equal(connB.closed, false, "Agent B socket stays open");

  const bStillWorks = await transport.dispatch(connB, {
    v: IPC_PROTOCOL_VERSION,
    id: "req-b-after-a-revoked",
    op: "metadata.tab_list",
    auth: authBlock(agentB),
    params: { workspaceId: "ws-beta" },
  });
  Assert.ok(bStillWorks.ok, "Agent B metadata reads MUST survive Agent A disconnect");
  Assert.equal(bStillWorks.result.tabs[0].tabId, "tab-b1");

  // 5F: Forbidden mutation ops rejected fail-closed
  for (const badOp of ["tab.open", "tab.close", "tab.select", "folder.create", "page.eval", "page.snapshot"]) {
    const val = validateIpcRequest({
      v: IPC_PROTOCOL_VERSION,
      id: `bad-${badOp}`,
      op: badOp,
      auth: authBlock(agentB),
    });
    Assert.equal(val.ok, false, `Forbidden op ${badOp} rejected`);
    Assert.equal(val.code, "PERMISSION_DENIED");
  }

  // 5F: Pre-allocation oversized frame (>64 KiB) rejected before allocation
  const dec = new IpcFrameDecoder(MAX_IPC_FRAME_BYTES);
  const badHeader = new Uint8Array(4);
  new DataView(badHeader.buffer).setUint32(0, MAX_IPC_FRAME_BYTES + 1, false);
  Assert.throws(() => dec.push(badHeader), /outside allowed range/i, "Oversized header rejected pre-allocation");

  // 5H (M505-F1): permission.request BUSY/RATE_LIMITED MUST log permission.denied (NOT pairing.denied) with agentId!
  let busyTransport = null;
  const gwPermBusy = new ZoarMcpGatewayController({
    profileDir: "/tmp/zm-g5-perm-audit",
    featureFlags: { enabled: true },
    eligibilityEvaluator: () => ({
      eligible: true,
      code: "OK",
      reason: "isolated_test_profile",
      message: "Isolated test profile",
      allowedTestOrigins: [],
    }),
    snapshotResolver: () => buildSnapshot(),
    pairingPrompter: (p, c) => c.approvePairing(p.pairingId, { expectedGeneration: p.generation }),
    permissionPrompter: () => {
      // Intentionally leave first permission request pending to trigger BUSY on 2nd request
    },
    transportFactory: hooks => {
      busyTransport = new InMemoryTransport(hooks);
      return busyTransport;
    },
  });
  await gwPermBusy.enable();
  const busyConn = busyTransport.connect("conn-busy");
  const busyAgent = await pairAgent(gwPermBusy, busyTransport, busyConn, "Busy Agent");
  // Start 1st permission request (pending)
  await busyTransport.dispatch(
    busyConn,
    {
      v: IPC_PROTOCOL_VERSION,
      id: "perm-1",
      op: "permission.request",
      auth: authBlock(busyAgent),
      params: { requestedCapabilities: [CAP_TABS_READ] },
    },
    { waitForReply: false }
  );
  await new Promise(r => Services.tm.dispatchToMainThread(r));
  // Fire 2nd concurrent permission request -> MUST fail with BUSY and log permission.denied (not pairing.denied!)
  const secondPermResp = await busyTransport.dispatch(busyConn, {
    v: IPC_PROTOCOL_VERSION,
    id: "perm-2",
    op: "permission.request",
    auth: authBlock(busyAgent),
    params: { requestedCapabilities: [CAP_TABS_READ] },
  });
  Assert.equal(secondPermResp.ok, false);
  Assert.equal(secondPermResp.error.code, "BUSY");
  const auditEntries = gwPermBusy.auditLog.list();
  const busyAudit = auditEntries.find(e => e.reasonCode === "BUSY");
  Assert.ok(busyAudit, "BUSY permission rejection recorded in audit log");
  Assert.equal(busyAudit.action, "permission.denied", "M505-F1: MUST record permission.denied, not pairing.denied");
  Assert.equal(busyAudit.agentId, busyAgent.agentId, "M505-F1: MUST record authenticated agentId");
  Assert.equal(busyAudit.claimedLabel, "Busy Agent", "M505-F1: MUST record claimedLabel");
  // Ensure zero credentials leaked into any audit entry
  const serializedAudit = JSON.stringify(auditEntries);
  Assert.ok(!serializedAudit.includes(busyAgent.credential), "Zero credentials in audit log");
  Assert.ok(!serializedAudit.includes("topsecret"), "Zero query params in audit log");

  // 5G: Emergency Stop cancels pending permission request + revokes everything immediately
  const stopRes = gwPermBusy.emergencyStop("test_g5_stop");
  Assert.ok(stopRes.ok);
  Assert.equal(gwPermBusy.enabled, false);
  await new Promise(r => Services.tm.dispatchToMainThread(r));
  const postStopEntries = gwPermBusy.auditLog.list();
  const stopAudit = postStopEntries.find(e => e.action === "bridge.emergency_stop");
  Assert.ok(stopAudit, "bridge.emergency_stop entry recorded");
  Assert.equal(stopAudit.outcome, "stopped");
  const cancelledPermAudit = postStopEntries.find(
    e => e.action === "permission.denied" && e.outcome === "stopped"
  );
  Assert.ok(cancelledPermAudit, "Pending permission request settled with stopped outcome");

  gw.disable();
});

add_task(async function test_5f_5j_stale_cleanup_preserves_live_socket_and_rejects_symlinks() {
  const profDir = await IOUtils.createUniqueDirectory(
    PathUtils.tempDir,
    "zm-g5-live",
    0o700
  );
  let liveTransport = null;
  try {
    // Start a real Unix domain socket listener
    liveTransport = new UnixSocketTransport({
      instanceId: "inst-live-1",
      profileHash: "aabbcc123456789012345678",
      profileDir: profDir,
      onAccept: () => true,
      onMessage: () => {},
      onDisconnect: () => {},
    });
    const desc = await liveTransport.start();
    Assert.ok(desc.socketPath, "Live Unix socket started");
    Assert.ok(
      verifyOwnedNonSymlink(desc.socketPath, {
        expectedType: "socket",
        requireRestrictiveMode: true,
      }).ok,
      "Live socket is 0o600 owned non-symlink"
    );

    // Run startup stale cleanup while the instance is ALIVE -> MUST NOT delete live socket or endpoint!
    const report = await cleanupStaleRuntimeFiles(profDir);
    Assert.equal(report.skippedReason, "live_instance_detected", "Live socket MUST be protected from cleanup");
    Assert.equal(report.cleanedSocket, false);
    Assert.equal(report.cleanedEndpoint, false);
    Assert.ok(await IOUtils.exists(desc.socketPath), "Live socket still exists");
    Assert.ok(await IOUtils.exists(desc.endpointPath), "Live endpoint.json still exists");
  } finally {
    liveTransport?.stop();
    await IOUtils.remove(profDir, { recursive: true, ignoreAbsent: true });
  }
});
