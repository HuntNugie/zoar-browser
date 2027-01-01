/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

const {
  McpAuditLog,
  sanitizeAuditLabel,
} = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/mcp/McpAuditLog.sys.mjs"
);
const { ZoarMcpGatewayController } = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/mcp/ZoarMcpGateway.sys.mjs"
);
const { IPC_PROTOCOL_VERSION } = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/mcp/IpcFraming.sys.mjs"
);
const {
  CAP_FOLDERS_READ,
  CAP_TABS_READ,
  CAP_WORKSPACES_READ,
} = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/mcp/CapabilityPolicy.sys.mjs"
);

function makeFakeSnapshot() {
  return {
    health: "ready",
    selectedWorkspaceId: "ws-secret-finance",
    graph: {
      defaultWorkspaceId: "ws-secret-finance",
      workspaces: [
        { id: "ws-secret-finance", name: "Confidential Q4 Taxes", order: 0 },
      ],
      folders: [
        {
          id: "fld-1",
          workspaceId: "ws-secret-finance",
          parentId: null,
          name: "Private Payroll Docs",
          order: 0,
        },
      ],
    },
    tabs: [
      {
        persistentId: "tab-uuid-1",
        title: "Secret Bank Statement - Account 9999",
        url: "https://bank.example.invalid/statement?token=supersecret123#hash",
        pinned: false,
        selected: true,
        discarded: false,
        pending: false,
        membership: {
          workspaceId: "ws-secret-finance",
          folderId: "fld-1",
        },
      },
    ],
  };
}

function makeFakeTransportHarness() {
  let callbacks = null;
  let running = false;
  let stopCalls = 0;
  const connections = new Map();
  let nextConn = 1;

  const factory = opts => {
    callbacks = opts;
    return {
      get running() {
        return running;
      },
      async start() {
        running = true;
        return {
          transport: "unix",
          socketPath: "/tmp/fake-zoar.sock",
          endpointPath: "/tmp/fake-endpoint.json",
        };
      },
      stop() {
        running = false;
        stopCalls += 1;
        for (const c of connections.values()) {
          c.closed = true;
        }
      },
      getDescriptor() {
        return running
          ? {
              transport: "unix",
              socketPath: "/tmp/fake-zoar.sock",
              endpointPath: "/tmp/fake-endpoint.json",
            }
          : null;
      },
    };
  };

  function connectClient() {
    const connectionId = `conn-${nextConn++}`;
    const sent = [];
    const waiters = new Map();
    const conn = {
      connectionId,
      closed: false,
      sent,
      send(msg) {
        if (this.closed) {
          return;
        }
        sent.push(msg);
        if (msg?.id && waiters.has(msg.id)) {
          const resolve = waiters.get(msg.id);
          waiters.delete(msg.id);
          resolve(msg);
        }
      },
      close() {
        if (!this.closed) {
          this.closed = true;
          callbacks.onDisconnect(connectionId);
        }
      },
      request(msg) {
        return new Promise(resolve => {
          waiters.set(msg.id, resolve);
          callbacks.onMessage(conn, msg);
        });
      },
    };
    const accepted = callbacks.onAccept(conn);
    Assert.ok(accepted, "Connection accepted by registry");
    connections.set(connectionId, conn);
    return conn;
  }

  return {
    factory,
    connectClient,
    get running() {
      return running;
    },
    get stopCalls() {
      return stopCalls;
    },
  };
}

add_task(function test_audit_log_bounding_and_aggressive_redaction() {
  const log = new McpAuditLog({ maxEntries: 100 });
  Assert.equal(log.maxEntries, 100);

  // Insert 135 entries -> must stay strictly bounded to 100 (newest preserved)
  for (let i = 1; i <= 135; i++) {
    log.record({
      action: "tool.tab_list",
      outcome: "allowed",
      reasonCode: "OK",
      agentId: "agent-0123456789abcdef",
      claimedLabel: `Agent ${i}`,
      // Forbidden extra fields must NEVER be retained!
      credential: "deadbeefcafebabe0123456789abcdef0123456789abcdef",
      url: "https://private.example.com/secret?auth=xyz",
      title: "Private Medical Record",
      workspaceName: "Confidential Finance",
      rawArgs: { query: "passwords" },
      rawResult: { tabs: [{ url: "https://secret.example" }] },
    });
  }
  Assert.equal(log.count, 100, "Audit log strictly bounded to 100 entries");
  const all = log.list({ limit: 150 });
  Assert.equal(all.length, 100);
  Assert.equal(all[0].seq, 135, "Newest entry returned first");
  Assert.equal(all[99].seq, 36, "Oldest 35 entries evicted cleanly");

  // Aggressive sanitization on malicious claimedLabel containing URL, path, and hex token
  const dirtyLabel = sanitizeAuditLabel(
    "Bot https://evil.test/steal?k=1 /home/user/.mozilla/firefox deadbeefcafebabe0123456789abcdef"
  );
  Assert.ok(!dirtyLabel.includes("https://"), "URL stripped from audit label");
  Assert.ok(!dirtyLabel.includes("/home/user"), "Path stripped from audit label");
  Assert.ok(!dirtyLabel.includes("deadbeefcafebabe"), "Hex token stripped from audit label");

  log.record({
    action: "ipc.rejected",
    outcome: "denied",
    reasonCode: "PERMISSION_DENIED",
    agentId: "https://spoofed-agent-id.example",
    claimedLabel: "Bearer secret_token_12345678901234567890 https://bank.example/a",
  });
  const serialized = JSON.stringify(log.list({ limit: 100 }));
  for (const forbidden of [
    "deadbeefcafebabe",
    "private.example.com",
    "Private Medical Record",
    "Confidential Finance",
    "secret_token_",
    "bank.example",
    "spoofed-agent-id",
    "rawArgs",
    "rawResult",
  ]) {
    Assert.ok(
      !serialized.includes(forbidden),
      `Audit log never retains forbidden sensitive string: ${forbidden}`
    );
  }

  const cleared = log.clear();
  Assert.equal(cleared, 100);
  Assert.equal(log.count, 0);
});

add_task(async function test_multi_agent_revoke_disconnect_and_emergency_stop() {
  const prompts = [];
  const harness = makeFakeTransportHarness();
  let nextNonce = 1;
  const auth = (p, op, params = null) => ({
    v: IPC_PROTOCOL_VERSION,
    id: `req-${nextNonce}`,
    op,
    auth: {
      agentId: p.agentId,
      credential: p.credential,
      instanceId: p.instanceId,
      nonce: `nonce-0000000000${nextNonce++}`,
      timestamp: Date.now(),
    },
    ...(params !== null ? { params } : {}),
  });

  const gw = new ZoarMcpGatewayController({
    profileDir: "/tmp/zoar-test-isolated",
    eligibilityEvaluator: () => ({
      eligible: true,
      code: "OK",
      reason: "isolated_test_profile",
      message: "Isolated test profile",
      allowedTestOrigins: [],
    }),
    snapshotResolver: () => ({
      window: { closed: false },
      snapshot: makeFakeSnapshot(),
      tabActivity: new Map(),
    }),
    pairingPrompter: (pairing, controller) => {
      controller.approvePairing(pairing.pairingId, {
        expectedGeneration: pairing.generation,
      });
    },
    permissionPrompter: (permReq, context, controller) => {
      prompts.push(permReq);
      controller.approveMetadataPermission(permReq.requestId, {
        windowId: context.windowId,
        capabilities: permReq.requestedCapabilities,
        selectedWorkspaceIds: ["ws-secret-finance"],
        selectedTabIds: ["tab-uuid-1"],
      });
    },
    transportFactory: harness.factory,
  });

  const enabled = await gw.enable();
  Assert.ok(enabled.ok, "Bridge enabled cleanly");

  // Pair Agent Alpha
  gw.openPairingWindow();
  const connA = harness.connectClient();
  const pairA = await connA.request({
    v: IPC_PROTOCOL_VERSION,
    id: "pair-a",
    op: "pair.request",
    clientLabel: "Agent Alpha",
    clientVersion: "1.0.0",
    requestedCapabilities: ["connection"],
    instanceId: gw.instanceId,
  });
  Assert.ok(pairA.ok, "Agent Alpha paired");

  // Pair Agent Beta
  gw.openPairingWindow();
  const connB = harness.connectClient();
  const pairB = await connB.request({
    v: IPC_PROTOCOL_VERSION,
    id: "pair-b",
    op: "pair.request",
    clientLabel: "Agent Beta",
    clientVersion: "1.0.0",
    requestedCapabilities: ["connection"],
    instanceId: gw.instanceId,
  });
  Assert.ok(pairB.ok, "Agent Beta paired");

  // Initial grant and repeated requests use one explicit approval.
  const permA = await connA.request(
    auth(pairA.result, "permission.request", {
      requestedCapabilities: [CAP_WORKSPACES_READ, CAP_FOLDERS_READ],
    })
  );
  Assert.ok(permA.ok, "Agent Alpha metadata grant approved");
  const repeated = await connA.request(
    auth(pairA.result, "permission.request", {
      requestedCapabilities: [CAP_WORKSPACES_READ],
    })
  );
  Assert.equal(repeated.result.grantId, permA.result.grantId);
  Assert.equal(prompts.length, 1, "Existing access never prompts again");

  const ungranted = await connA.request(auth(pairA.result, "metadata.tab_list"));
  Assert.equal(ungranted.error.code, "PERMISSION_DENIED", "New capabilities require approval");
  const additional = await connA.request(
    auth(pairA.result, "permission.request", {
      requestedCapabilities: [CAP_WORKSPACES_READ, CAP_TABS_READ],
    })
  );
  Assert.ok(additional.ok);
  Assert.equal(additional.result.grantId, permA.result.grantId);
  Assert.equal(additional.result.workspaceCount, permA.result.workspaceCount);
  Assert.equal(additional.result.tabCount, permA.result.tabCount);
  Assert.equal(prompts.length, 2, "New capability prompts once");
  Assert.deepEqual(prompts[1].requestedCapabilities, [CAP_TABS_READ]);

  const crossed = await connB.request(auth(pairA.result, "connection.rotateCredential"));
  Assert.equal(crossed.error.code, "NOT_PAIRED", "Another transport cannot rotate a credential");

  // Alpha succeeds on tab_list; Beta is denied (default-deny)
  const tabsA = await connA.request(auth(pairA.result, "metadata.tab_list"));
  Assert.ok(tabsA.ok, "Agent Alpha can read authorized tab_list");
  const tabsB = await connB.request(auth(pairB.result, "metadata.tab_list"));
  Assert.ok(!tabsB.ok && tabsB.error.code === "PERMISSION_DENIED", "Agent Beta denied");

  // Verify audit log recorded allowed & denied WITHOUT leaking workspace name, tab title, or URL!
  const midAudit = JSON.stringify(gw.getActivityLog({ limit: 50 }));
  Assert.ok(!midAudit.includes("Confidential Q4 Taxes"), "Workspace name never logged");
  Assert.ok(!midAudit.includes("Private Payroll Docs"), "Folder name never logged");
  Assert.ok(!midAudit.includes("Secret Bank Statement"), "Tab title never logged");
  Assert.ok(!midAudit.includes("bank.example.invalid"), "Tab URL never logged");
  Assert.ok(!midAudit.includes(pairA.result.credential), "Credential A never logged");
  Assert.ok(!midAudit.includes(pairB.result.credential), "Credential B never logged");

  // Per-agent revoke on Alpha keeps Alpha connected (connection-only) & Beta unaffected
  gw.revokeMetadataAccess(pairA.result.agentId);
  const tabsAAfterRevoke = await connA.request(
    auth(pairA.result, "metadata.tab_list")
  );
  Assert.ok(
    !tabsAAfterRevoke.ok && tabsAAfterRevoke.error.code === "PERMISSION_DENIED",
    "Alpha metadata access immediately blocked after revoke"
  );
  const statusA = await connA.request(auth(pairA.result, "connection.status"));
  Assert.ok(
    statusA.ok && statusA.result.accessLevel === "connection-only",
    "Alpha stays connected at connection-only after metadata revoke"
  );

  // Per-agent disconnect on Beta closes Beta socket & invalidates credential while Alpha stays live
  gw.disconnectAgent(pairB.result.agentId);
  Assert.ok(connB.closed, "Beta socket closed on disconnect");
  Assert.equal(
    gw.getUiState().connectedAgents.length,
    1,
    "Only Alpha remains connected"
  );

  // Re-grant metadata to Alpha, then test Emergency Stop!
  const permA2 = await connA.request(
    auth(pairA.result, "permission.request", {
      requestedCapabilities: [CAP_WORKSPACES_READ],
    })
  );
  Assert.ok(permA2.ok);
  Assert.equal(prompts.length, 3, "Revoked permissions must be explicitly reapproved");
  Assert.ok(gw.getUiState().connectedAgents[0].metadataGrant, "Alpha grant active");

  // Execute Emergency Stop!
  const stopRes = gw.emergencyStop("user_emergency_stop");
  Assert.ok(stopRes.ok, "Emergency Stop succeeded");
  Assert.equal(gw.enabled, false, "Bridge immediately disabled");
  Assert.equal(harness.running, false, "IPC listener immediately stopped");
  Assert.ok(connA.closed, "Active connection closed immediately");
  Assert.equal(gw.getUiState().connectedAgents.length, 0, "Zero connected agents");
  Assert.equal(stopRes.affectedAgents, 1);
  Assert.equal(stopRes.revokedMetadataGrants, 1);

  // Verify audit log contains stopped + revoked + denied + allowed outcomes!
  const entries = gw.getActivityLog({ limit: 50 });
  const outcomes = new Set(entries.map(e => e.outcome));
  Assert.ok(outcomes.has("allowed"), "Audit records allowed outcome");
  Assert.ok(outcomes.has("denied"), "Audit records denied outcome");
  Assert.ok(outcomes.has("revoked"), "Audit records revoked outcome");
  Assert.ok(outcomes.has("stopped"), "Audit records stopped outcome");
  Assert.equal(entries[0].action, "bridge.emergency_stop");
  Assert.equal(entries[0].outcome, "stopped");
  Assert.equal(entries[0].reasonCode, "EMERGENCY_STOP");

  // Zero silent reconnect: even if user explicitly re-enables bridge, old Alpha credential MUST fail!
  const reEnabled = await gw.enable();
  Assert.ok(reEnabled.ok);
  const connReplay = harness.connectClient();
  const replayRes = await connReplay.request(
    auth(pairA.result, "connection.status")
  );
  Assert.ok(
    !replayRes.ok,
    "Old credential rejected after Emergency Stop + re-enable (zero silent reconnect)"
  );
  gw.disable("test_cleanup");
});
