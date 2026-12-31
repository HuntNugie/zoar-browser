/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

const {
  buildCodexCliCommand,
  buildGenericStdioConfigJson,
  configureMcpClient,
  detectInstalledMcpClients,
  removeMcpClientConfiguration,
} = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/mcp/McpClientSetup.sys.mjs"
);
const {
  StreamableHttpTransportBoundary,
  TRANSPORT_KINDS,
} = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/mcp/TransportAdapter.sys.mjs"
);
const {
  P0_TOOL_NAMES,
  evaluateExecutionPolicy,
} = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/mcp/ExecutionPolicy.sys.mjs"
);
const { ZoarMcpGatewayController } = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/mcp/ZoarMcpGateway.sys.mjs"
);
const { ISOLATED_PROFILE_MARKER_NAME, ISOLATED_PROFILE_PREF } =
  ChromeUtils.importESModule(
    "moz-src:///browser/components/zoar/mcp/ProfileEligibility.sys.mjs"
  );

function makeTempDir(prefix) {
  const dir = Services.dirsvc.get("TmpD", Ci.nsIFile);
  dir.append(`${prefix}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`);
  dir.createUnique(Ci.nsIFile.DIRECTORY_TYPE, 0o700);
  return dir;
}

add_task(async function test_antigravity_detection_non_destructive_merge_and_removal() {
  const sandbox = makeTempDir("zoar-mcp-client-setup");
  const homeDir = PathUtils.join(sandbox.path, "home");
  const agyDir = PathUtils.join(homeDir, ".gemini", "config");
  const agyCfg = PathUtils.join(agyDir, "mcp_config.json");
  await IOUtils.makeDirectory(agyDir, { createAncestors: true, permissions: 0o700 });

  const existing = {
    theme: "dark",
    mcpServers: {
      figma: { command: "npx", args: ["-y", "figma-mcp"] },
    },
  };
  await IOUtils.writeUTF8(agyCfg, JSON.stringify(existing, null, 2));

  const sidecarPath = "/opt/zoar/zoar-mcp-sidecar/dist/src/index.js";
  const endpointPath = "/home/user/.local/share/zoar-browser/profiles/default/zoar-mcp/endpoint.json";
  const envOverrides = {
    os: "Linux",
    homeDir,
    xdgConfigHome: PathUtils.join(homeDir, ".config"),
    appDataDir: "",
  };

  // 1. Detect prioritizes Antigravity first.
  const before = await detectInstalledMcpClients({
    sidecarPath,
    endpointPath,
    envOverrides,
  });
  Assert.equal(before[0].id, "antigravity", "Antigravity is prioritized first");
  Assert.equal(before[0].detected, true, "Antigravity config dir detected");
  Assert.equal(before[0].status, "not_configured");

  // 2. Non-destructive merge writes ONLY static secret-free mcpServers.zoar.
  const res = await configureMcpClient("antigravity", {
    sidecarPath,
    endpointPath,
    envOverrides,
  });
  Assert.equal(res.ok, true, "Antigravity configuration succeeded");
  Assert.ok(res.reloadGuidance.includes("Refresh"), "Truthful reload guidance returned");

  const merged = JSON.parse(await IOUtils.readUTF8(agyCfg));
  Assert.equal(merged.theme, "dark", "Unrelated top-level key preserved");
  Assert.deepEqual(
    merged.mcpServers.figma,
    existing.mcpServers.figma,
    "Existing MCP server entry preserved"
  );
  Assert.equal(merged.mcpServers.zoar.command, "node");
  Assert.deepEqual(merged.mcpServers.zoar.args, [sidecarPath]);
  Assert.equal(merged.mcpServers.zoar.env.ZOAR_MCP_MODE, "ipc");
  Assert.equal(merged.mcpServers.zoar.env.ZOAR_MCP_ENDPOINT, endpointPath);
  Assert.equal(
    "ZOAR_MCP_PAIRING_TICKET" in merged.mcpServers.zoar.env,
    false,
    "Zero pairing ticket or secret written to client config"
  );

  // 3. Re-detection reports configured cleanly.
  const after = await detectInstalledMcpClients({
    sidecarPath,
    endpointPath,
    envOverrides,
  });
  Assert.equal(after[0].status, "configured");
  Assert.equal(after[0].hasZoarEntry, true);

  if (Services.appinfo.OS === "Linux") {
    const legacy = merged.mcpServers.zoar;
    delete legacy.env.ZOAR_MCP_ENDPOINT;
    legacy.env.ZOAR_MCP_PAIRING_TICKET = "obsolete-test-ticket";
    legacy.env.HARMLESS_CUSTOM_SETTING = "preserve-me";
    await IOUtils.writeJSON(agyCfg, merged);
    const repaired = await configureMcpClient("antigravity", {
      sidecarPath, endpointPath, envOverrides, repairOnly: true,
    });
    Assert.ok(repaired.changed, "Repair updates a recognizable legacy Zoar entry");
    const repairedConfig = await IOUtils.readJSON(agyCfg);
    Assert.equal(repairedConfig.mcpServers.zoar.env.ZOAR_MCP_ENDPOINT, endpointPath);
    Assert.equal(repairedConfig.mcpServers.zoar.env.HARMLESS_CUSTOM_SETTING, "preserve-me");
    Assert.ok(!("ZOAR_MCP_PAIRING_TICKET" in repairedConfig.mcpServers.zoar.env));
    Assert.deepEqual(repairedConfig.mcpServers.figma, existing.mcpServers.figma);

    repairedConfig.mcpServers.zoar.env.ZOAR_MCP_ENDPOINT = "/other/profile/zoar-mcp/endpoint.json";
    await IOUtils.writeJSON(agyCfg, repairedConfig);
    const untouched = await configureMcpClient("antigravity", {
      sidecarPath, endpointPath, envOverrides, repairOnly: true,
    });
    Assert.equal(untouched.changed, false, "Repair cannot replace an explicitly different profile");
    Assert.deepEqual(await IOUtils.readJSON(agyCfg), repairedConfig);
  }

  // 4. Removal removes ONLY mcpServers.zoar and preserves figma + theme.
  const rmRes = await removeMcpClientConfiguration("antigravity", {
    envOverrides,
  });
  Assert.equal(rmRes.ok, true);
  Assert.equal(rmRes.removed, true);
  const afterRemove = JSON.parse(await IOUtils.readUTF8(agyCfg));
  Assert.equal(afterRemove.theme, "dark");
  Assert.deepEqual(afterRemove.mcpServers.figma, existing.mcpServers.figma);
  Assert.equal("zoar" in afterRemove.mcpServers, false);

  // 5. Generic stdio snippet & Codex command are static & secret-free.
  const genericJson = JSON.parse(
    buildGenericStdioConfigJson({ sidecarPath, endpointPath })
  );
  Assert.equal(genericJson.mcpServers.zoar.env.ZOAR_MCP_MODE, "ipc");
  Assert.equal("ZOAR_MCP_PAIRING_TICKET" in genericJson.mcpServers.zoar.env, false);

  const codexCmd = buildCodexCliCommand({ sidecarPath, endpointPath });
  Assert.ok(codexCmd.includes("codex mcp add zoar"));
  Assert.ok(!codexCmd.includes("PAIRING_TICKET"));

  await IOUtils.remove(sandbox.path, { recursive: true });
});

add_task(async function test_client_setup_refuses_malformed_json() {
  const sandbox = makeTempDir("zoar-mcp-bad-json");
  const homeDir = PathUtils.join(sandbox.path, "home");
  const agyDir = PathUtils.join(homeDir, ".gemini", "config");
  const agyCfg = PathUtils.join(agyDir, "mcp_config.json");
  await IOUtils.makeDirectory(agyDir, { createAncestors: true, permissions: 0o700 });
  const rawBroken = "{ not valid json";
  await IOUtils.writeUTF8(agyCfg, rawBroken);

  const res = await configureMcpClient("antigravity", {
    sidecarPath: "/opt/zoar/index.js",
    endpointPath: "/tmp/endpoint.json",
    envOverrides: {
      os: "Linux",
      homeDir,
      xdgConfigHome: PathUtils.join(homeDir, ".config"),
      appDataDir: "",
    },
  });
  Assert.equal(res.ok, false, "Malformed JSON refused");
  Assert.equal(
    await IOUtils.readUTF8(agyCfg),
    rawBroken,
    "Existing broken file left completely untouched"
  );

  await IOUtils.remove(sandbox.path, { recursive: true });
});

add_task(async function test_streamable_http_boundary_disabled_and_execution_policy() {
  Assert.deepEqual(
    [...P0_TOOL_NAMES],
    ["zoar_status", "workspace_list", "folder_list", "tab_list", "tab_get"],
    "Strictly 5 P0 read-only tools registered"
  );

  const httpStub = new StreamableHttpTransportBoundary();
  Assert.equal(httpStub.kind, TRANSPORT_KINDS.STREAMABLE_HTTP);
  Assert.equal(httpStub.enabledInV1, false);
  Assert.equal(httpStub.running, false);
  await Assert.rejects(
    httpStub.start(),
    err => err.code === "PERMISSION_DENIED",
    "Streamable HTTP transport fails closed in V1"
  );

  const remoteDeny = evaluateExecutionPolicy({
    op: "connection.status",
    transportKind: TRANSPORT_KINDS.STREAMABLE_HTTP,
    enabled: true,
    shuttingDown: false,
    eligibility: { eligible: true },
  });
  Assert.equal(remoteDeny.allowed, false);
  Assert.equal(remoteDeny.code, "PERMISSION_DENIED");

  const mutationDeny = evaluateExecutionPolicy({
    op: "tab.close",
    transportKind: TRANSPORT_KINDS.UNIX,
    enabled: true,
    shuttingDown: false,
    eligibility: { eligible: true },
  });
  Assert.equal(mutationDeny.allowed, false);
  Assert.equal(mutationDeny.code, "PERMISSION_DENIED");

  const localAllow = evaluateExecutionPolicy({
    op: "metadata.workspace_list",
    transportKind: TRANSPORT_KINDS.WIN32_NAMED_PIPE,
    enabled: true,
    shuttingDown: false,
    eligibility: { eligible: true },
  });
  Assert.equal(localAllow.allowed, true);
});

add_task(async function test_internal_pairing_challenge_lifecycle_cleanup() {
  if (Services.appinfo.OS === "WINNT") {
    return;
  }
  const profileDir = makeTempDir("zoar-mcp-challenge-prof");
  const markerPath = PathUtils.join(profileDir.path, ISOLATED_PROFILE_MARKER_NAME);
  await IOUtils.writeUTF8(
    markerPath,
    JSON.stringify({
      version: 1,
      isolatedTestProfile: true,
      profilePath: profileDir.path,
    })
  );
  await IOUtils.setPermissions(markerPath, 0o600);
  Services.prefs.setBoolPref(ISOLATED_PROFILE_PREF, true);

  const gw = new ZoarMcpGatewayController({
    profileDir: profileDir.path,
    featureFlags: { enabled: true },
    pairingPrompter: () => {},
  });

  try {
    const en = await gw.enable();
    Assert.equal(en.ok, true, "Isolated profile bridge enabled");
    const challengePath = PathUtils.join(
      profileDir.path,
      "zoar-mcp",
      "pairing-challenge.json"
    );
    Assert.equal(
      await IOUtils.exists(challengePath),
      false,
      "No pairing-challenge.json while pairing window is closed"
    );

    const opened = gw.openPairingWindow(null);
    Assert.equal(opened.ok, true, "Pairing window opened");
    Assert.equal(
      await IOUtils.exists(challengePath),
      true,
      "Internal pairing-challenge.json written while pairing window is open"
    );
    const parsed = JSON.parse(await IOUtils.readUTF8(challengePath));
    Assert.equal(parsed.version, 1);
    Assert.equal(parsed.instanceId, gw.instanceId);
    Assert.ok(/^[0-9a-f]{32}$/.test(parsed.pairingTicket));

    // Closing the pairing window deletes the challenge file immediately.
    gw.closePairingWindow("USER_DENIED", "Closed");
    Assert.equal(
      await IOUtils.exists(challengePath),
      false,
      "pairing-challenge.json removed immediately on closePairingWindow"
    );

    // Re-open then Emergency Stop -> deletes challenge file immediately too.
    Assert.equal(gw.openPairingWindow(null).ok, true);
    Assert.equal(await IOUtils.exists(challengePath), true);
    gw.emergencyStop("test_stop");
    Assert.equal(
      await IOUtils.exists(challengePath),
      false,
      "pairing-challenge.json removed immediately on Emergency Stop"
    );
  } finally {
    gw.disable("test_cleanup");
    Services.prefs.clearUserPref(ISOLATED_PROFILE_PREF);
    await IOUtils.remove(profileDir.path, { recursive: true });
  }
});
