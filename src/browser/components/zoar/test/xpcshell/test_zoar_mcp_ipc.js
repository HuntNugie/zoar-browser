/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

"use strict";

const {
  IPC_PROTOCOL_VERSION,
  IpcFrameDecoder,
  IpcFrameError,
  MAX_IPC_FRAME_BYTES,
  encodeIpcFrame,
  validateIpcRequest,
} = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/mcp/IpcFraming.sys.mjs"
);
const {
  CredentialService,
  constantTimeEqual,
  sha256Bytes,
} = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/mcp/CredentialService.sys.mjs"
);
const { PairingService, MAX_PENDING_PAIRINGS } = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/mcp/PairingService.sys.mjs"
);
const { ConnectionRegistry } = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/mcp/ConnectionRegistry.sys.mjs"
);
const {
  ISOLATED_PROFILE_MARKER_NAME,
  ISOLATED_PROFILE_PREF,
  evaluateMcpProfileEligibility,
} = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/mcp/ProfileEligibility.sys.mjs"
);
const { cleanupStaleRuntimeFiles } = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/mcp/LocalTransport.sys.mjs"
);
const {
  _setPosixPlatformOverrideForTests,
  getPosixPlatformSupport,
  getSafeRuntimeRoots,
  verifyOwnedNonSymlink,
} = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/mcp/PosixPathSafety.sys.mjs"
);
const { ZoarMcpGatewayController } = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/mcp/ZoarMcpGateway.sys.mjs"
);

async function provisionTestProfile(profileDir, prefs = Services.prefs) {
  const norm = PathUtils.normalize(profileDir);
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
  prefs.setBoolPref(ISOLATED_PROFILE_PREF, true);
  return markerPath;
}

add_task(async function test_ipc_framing_bounds_and_validation() {
  const dec = new IpcFrameDecoder(MAX_IPC_FRAME_BYTES);
  const f1 = encodeIpcFrame({ v: IPC_PROTOCOL_VERSION, id: "req-1", op: "connection.ping" });
  const f2 = encodeIpcFrame({ v: IPC_PROTOCOL_VERSION, id: "req-2", op: "connection.status" });
  const combined = new Uint8Array(f1.length + f2.length);
  combined.set(f1, 0);
  combined.set(f2, f1.length);

  // 1-byte partial chunk reassembly
  const decoded = [];
  for (let i = 0; i < combined.length; i++) {
    decoded.push(...dec.push(combined.subarray(i, i + 1)));
  }
  Assert.equal(decoded.length, 2, "Two frames decoded across 1-byte chunks");
  Assert.equal(decoded[0].id, "req-1");
  Assert.equal(decoded[1].id, "req-2");

  // Pre-allocation oversized frame header rejected immediately on 4-byte header
  const bigHeader = new Uint8Array(4);
  new DataView(bigHeader.buffer).setUint32(0, MAX_IPC_FRAME_BYTES + 1, false);
  Assert.throws(
    () => dec.push(bigHeader),
    err => err instanceof IpcFrameError && err.code === "INVALID_INPUT",
    "Oversized header rejected before payload allocation"
  );

  // Zero-length frame rejected
  const zeroHeader = new Uint8Array(4);
  Assert.throws(
    () => dec.push(zeroHeader),
    err => err instanceof IpcFrameError && err.code === "INVALID_INPUT",
    "Zero-length frame rejected"
  );

  // Deferred browsing metadata ops explicitly denied
  for (const op of ["workspace_list", "folder_list", "tab_list", "tab_get"]) {
    const res = validateIpcRequest({ v: 1, id: "m1", op });
    Assert.equal(res.ok, false);
    Assert.equal(res.code, "PERMISSION_DENIED");
  }

  // Unknown op, wrong version, missing auth, unexpected keys rejected
  Assert.equal(validateIpcRequest({ v: 99, id: "r1", op: "connection.ping" }).ok, false);
  Assert.equal(validateIpcRequest({ v: 1, id: "r1", op: "exec.shell" }).ok, false);
  Assert.equal(validateIpcRequest({ v: 1, id: "r1", op: "connection.status" }).code, "NOT_PAIRED");
  Assert.equal(
    validateIpcRequest({
      v: 1,
      id: "r1",
      op: "pair.request",
      clientLabel: "Test",
      requestedCapabilities: ["connection"],
      extraForbidden: true,
    }).ok,
    false
  );
});

add_task(async function test_sec_b1_profile_eligibility_and_master_switch() {
  const baseProfile = do_get_profile().path;
  const subProfA = PathUtils.join(baseProfile, "sec-b1-prof-a");
  const subProfB = PathUtils.join(baseProfile, "sec-b1-prof-b");
  await IOUtils.makeDirectory(subProfA, { permissions: 0o700 });
  await IOUtils.makeDirectory(subProfB, { permissions: 0o700 });

  const enabledFlags = { enabled: true };
  const disabledFlags = { enabled: false };

  // 1. Default pref is false -> ordinary profile denied
  Services.prefs.clearUserPref(ISOLATED_PROFILE_PREF);
  const ordRes = evaluateMcpProfileEligibility({
    profileDir: subProfA,
    featureFlags: enabledFlags,
  });
  Assert.equal(ordRes.eligible, false, "Ordinary unprovisioned profile denied");
  Assert.equal(ordRes.code, "PERMISSION_DENIED");

  // 2. Pref true alone WITHOUT marker file -> denied
  Services.prefs.setBoolPref(ISOLATED_PROFILE_PREF, true);
  const noMarker = evaluateMcpProfileEligibility({
    profileDir: subProfA,
    featureFlags: enabledFlags,
  });
  Assert.equal(noMarker.eligible, false, "Pref without marker denied");

  // 3. Copied marker bound to subProfA placed in subProfB -> denied
  await provisionTestProfile(subProfA);
  const copiedPath = PathUtils.join(subProfB, ISOLATED_PROFILE_MARKER_NAME);
  await IOUtils.copy(
    PathUtils.join(subProfA, ISOLATED_PROFILE_MARKER_NAME),
    copiedPath
  );
  await IOUtils.setPermissions(copiedPath, 0o600);
  const copiedRes = evaluateMcpProfileEligibility({
    profileDir: subProfB,
    featureFlags: enabledFlags,
  });
  Assert.equal(copiedRes.eligible, false, "Copied marker from another profile denied");
  Assert.equal(copiedRes.reason, "copied_or_mismatched_marker");

  // 4. Overly permissive marker (0o644) -> denied
  const markerA = PathUtils.join(subProfA, ISOLATED_PROFILE_MARKER_NAME);
  await IOUtils.setPermissions(markerA, 0o644);
  const permRes = evaluateMcpProfileEligibility({
    profileDir: subProfA,
    featureFlags: enabledFlags,
  });
  Assert.equal(permRes.eligible, false, "Overly permissive marker denied");
  await IOUtils.setPermissions(markerA, 0o600);

  // 5. Latched Zoar master switch disabled -> denied EVEN with valid provisioned profile
  const disRes = evaluateMcpProfileEligibility({
    profileDir: subProfA,
    featureFlags: disabledFlags,
  });
  Assert.equal(disRes.eligible, false, "Master switch disabled denied");
  Assert.equal(disRes.reason, "zoar_master_disabled");

  // 6. Gateway.enable() fails closed on ineligible profile with ZERO listener/endpoint created
  const gwDisabled = new ZoarMcpGatewayController({
    profileDir: subProfA,
    featureFlags: disabledFlags,
  });
  const enDis = await gwDisabled.enable();
  Assert.equal(enDis.ok, false);
  Assert.equal(enDis.code, "PERMISSION_DENIED");
  Assert.equal(gwDisabled.enabled, false);
  Assert.equal(
    await IOUtils.exists(PathUtils.join(subProfA, "zoar-mcp", "endpoint.json")),
    false,
    "No endpoint.json created on denial"
  );

  // 7. Valid provisioned profile + active latched master switch -> eligible!
  const validRes = evaluateMcpProfileEligibility({
    profileDir: subProfA,
    featureFlags: enabledFlags,
  });
  Assert.equal(validRes.eligible, true, "Provisioned isolated profile passes eligibility");
  Services.prefs.clearUserPref(ISOLATED_PROFILE_PREF);
});

add_task(async function test_session_credential_rotation_replay_and_revocation() {
  let fakeNow = 1_700_000_000_000;
  const creds = new CredentialService({
    instanceId: "inst-alpha",
    profileHash: "prof-hash-1",
    now: () => fakeNow,
  });

  Assert.ok(constantTimeEqual(sha256Bytes("abc"), sha256Bytes("abc")));
  Assert.ok(!constantTimeEqual(sha256Bytes("abc"), sha256Bytes("abd")));

  // Non-connection capability rejected
  Assert.throws(
    () => creds.issueGrant({ claimedLabel: "Bad", capabilities: ["tab_read"] }),
    /connection-only/
  );

  const issued = creds.issueGrant({ claimedLabel: "Test Agent" });
  Assert.equal(issued.credential.length, 64, "256-bit hex credential issued");
  Assert.equal(issued.grant.instanceId, "inst-alpha");

  // Valid authentication passes once
  const ok1 = creds.authenticate({
    agentId: issued.grant.agentId,
    credential: issued.credential,
    instanceId: "inst-alpha",
    nonce: "nonce-1",
    requestId: "req-1",
    timestamp: fakeNow,
  });
  Assert.equal(ok1.ok, true);

  // Replay nonce & requestId rejected
  Assert.equal(
    creds.authenticate({
      agentId: issued.grant.agentId,
      credential: issued.credential,
      instanceId: "inst-alpha",
      nonce: "nonce-1",
      requestId: "req-2",
      timestamp: fakeNow,
    }).code,
    "PERMISSION_DENIED"
  );
  Assert.equal(
    creds.authenticate({
      agentId: issued.grant.agentId,
      credential: issued.credential,
      instanceId: "inst-alpha",
      nonce: "nonce-2",
      requestId: "req-1",
      timestamp: fakeNow,
    }).ok,
    false
  );

  fakeNow += 16 * 60_000;
  const sessionAuth = {
    agentId: issued.grant.agentId,
    credential: issued.credential,
    instanceId: "inst-alpha",
    nonce: "nonce-6",
    requestId: "req-6",
    timestamp: fakeNow,
  };
  Assert.ok(creds.authenticate(sessionAuth).ok, "Session remains authenticated beyond 15 minutes");
  const rotated = creds.rotateCredential(issued.grant.agentId);
  const next = { ...sessionAuth, nonce: "nonce-7", requestId: "req-7" };
  Assert.ok(!creds.authenticate(next).ok, "Rotation invalidates the previous credential");
  Assert.ok(!creds.authenticate({ ...sessionAuth, credential: rotated }).ok, "Rotation preserves replay protection");
  Assert.ok(!creds.authenticate({ ...next, credential: rotated, timestamp: fakeNow - 61_000 }).ok,
    "Rotation preserves timestamp checks");
  Assert.ok(creds.authenticate({ ...next, credential: rotated }).ok, "Rotation preserves the paired identity");
  Assert.ok(creds.revokeAgent(issued.grant.agentId));
  Assert.ok(!creds.authenticate({
    ...next,
    credential: rotated,
    nonce: "nonce-8",
    requestId: "req-8",
  }).ok, "Explicit revocation invalidates the rotated credential");

  // Revocation bumps epoch and invalidates all active grants
  const issued2 = creds.issueGrant({ claimedLabel: "Second Agent" });
  const epochBefore = creds.revocationEpoch;
  creds.revokeAll();
  Assert.equal(creds.revocationEpoch, epochBefore + 1);
  Assert.equal(creds.isGrantCurrentlyValid(issued2.grant.agentId, epochBefore), false);
});

add_task(async function test_sec_b2_user_initiated_pairing_window_and_single_pending() {
  Assert.equal(MAX_PENDING_PAIRINGS, 1, "MAX_PENDING_PAIRINGS strictly 1");
  const creds = new CredentialService({
    instanceId: "inst-pair",
    profileHash: "prof-pair",
  });
  let now = 1_000;
  const pairing = new PairingService({
    credentialService: creds,
    maxAttemptsPerWindow: 6,
    now: () => now,
  });

  // 1. Pairing window is CLOSED by default -> unsolicited request denied silently
  Assert.equal(pairing.getWindowState().open, false, "Pairing window defaults to CLOSED");
  const unsolicited = pairing.createPairingRequest({
    clientLabel: "Unsolicited Client",
    connectionId: "c0",
  });
  Assert.equal(unsolicited.ok, false);
  Assert.equal(unsolicited.code, "PERMISSION_DENIED");

  // 2. Open user-initiated window -> 1st request succeeds, 2nd concurrent request gets BUSY
  const w1 = pairing.openPairingWindow({ contextId: "win-1" });
  Assert.equal(w1.ok, true);
  Assert.equal(pairing.getWindowState().open, true);

  const req1 = pairing.createPairingRequest({
    clientLabel: "Valid Client",
    connectionId: "c1",
  });
  Assert.equal(req1.ok, true);
  Assert.equal(req1.pairing.generation, w1.generation);

  const req2Concurrent = pairing.createPairingRequest({
    clientLabel: "Second Spam Client",
    connectionId: "c2",
  });
  Assert.equal(req2Concurrent.ok, false, "2nd concurrent request rejected");
  Assert.equal(req2Concurrent.code, "BUSY");

  // 3. Wrong generation approval rejected; valid approval settles once AND immediately closes window
  const wrongGen = pairing.approve(req1.pairing.pairingId, {
    expectedGeneration: w1.generation + 99,
  });
  Assert.equal(wrongGen.ok, false);
  Assert.equal(wrongGen.code, "TARGET_STALE");
  const outcomeWrong = await req1.decisionPromise;
  Assert.equal(outcomeWrong.ok, false);
  Assert.equal(pairing.getWindowState().open, false, "Window closed after settlement");

  // 4. Fresh window -> approve -> immediately closes window & rejects replay
  const w2 = pairing.openPairingWindow({ contextId: "win-1" });
  now += 120_001;
  Assert.ok(pairing.getWindowState().open, "Waiting for a client has no deadline");
  const reqApprove = pairing.createPairingRequest({
    clientLabel: "Approved Client",
    connectionId: "c3",
  });
  Assert.equal(reqApprove.ok, true);
  now += 120_001;
  Assert.equal(pairing.listPending().length, 1, "Waiting for approval has no deadline");
  Assert.equal(creds.listActiveGrants().length, 0, "Waiting grants no access");
  const appRes = pairing.approve(reqApprove.pairing.pairingId, {
    expectedGeneration: w2.generation,
  });
  Assert.equal(appRes.ok, true);
  const appOut = await reqApprove.decisionPromise;
  Assert.equal(appOut.ok, true);
  Assert.equal(appOut.credential.length, 64);
  Assert.equal(pairing.getWindowState().open, false, "Window auto-closed after Connect");

  // Replay approval rejected
  Assert.equal(pairing.approve(reqApprove.pairing.pairingId).code, "TARGET_STALE");

  // Late request after auto-close rejected silently
  const afterClose = pairing.createPairingRequest({
    clientLabel: "Late Client",
    connectionId: "c4",
  });
  Assert.equal(afterClose.ok, false);
  Assert.equal(afterClose.code, "PERMISSION_DENIED");
});

add_task(async function test_sec_b3_b4_transport_confinement_and_stale_crash_cleanup() {
  const reg = new ConnectionRegistry({
    maxConnections: 2,
    maxPendingPerConnection: 2,
    maxTotalPending: 3,
    idleTimeoutMs: 0,
  });
  let closedA = false;
  Assert.equal(reg.register("cA", () => (closedA = true)), true);
  Assert.equal(reg.register("cB", () => {}), true);
  Assert.equal(reg.register("cC", () => {}), false, "Max connections enforced");
  const r1 = reg.beginRequest("cA");
  Assert.ok(r1);
  reg.bindAgent("cA", "agent-1");
  reg.closeForAgent("agent-1", "revoked");
  Assert.equal(closedA, true);
  Assert.equal(r1.signal.aborted, true);
  reg.closeAll();

  const tempProfile = PathUtils.join(do_get_profile().path, "sec-b3-b4-prof");
  await IOUtils.makeDirectory(tempProfile, { permissions: 0o700 });
  await provisionTestProfile(tempProfile);

  // SEC-B3: Overly permissive zoar-mcp dir (0o755) refused WITHOUT auto-chmodding!
  const epDir = PathUtils.join(tempProfile, "zoar-mcp");
  await IOUtils.makeDirectory(epDir, { permissions: 0o755 });
  await IOUtils.setPermissions(epDir, 0o755);
  const gwPermFail = new ZoarMcpGatewayController({
    profileDir: tempProfile,
    featureFlags: { enabled: true },
  });
  const permFailRes = await gwPermFail.enable();
  Assert.equal(permFailRes.ok, false, "Refused overly-permissive zoar-mcp dir");
  await IOUtils.remove(epDir);

  // Valid start & SEC-B4 live-instance protection vs dead-socket cleanup!
  const gw = new ZoarMcpGatewayController({
    profileDir: tempProfile,
    featureFlags: { enabled: true },
  });
  const en = await gw.enable();
  Assert.equal(en.ok, true, `UnixSocketTransport enabled cleanly on provisioned profile: ${JSON.stringify(en)}`);
  const { socketPath, endpointPath } = en.descriptor;

  // SEC-B4: While gw is LIVE, cleanupStaleRuntimeFiles MUST detect live listener and NOT delete it!
  const liveCleanup = await cleanupStaleRuntimeFiles(tempProfile);
  Assert.equal(liveCleanup.skippedReason, "live_instance_detected", "Live socket protected");
  Assert.equal(await IOUtils.exists(socketPath), true, "Live socket NOT deleted");
  Assert.equal(await IOUtils.exists(endpointPath), true, "Live endpoint.json NOT deleted");

  // Simulate abrupt crash artifacts: write a fake stale descriptor pointing to a dead managed socket
  gw.disable("normal_stop");
  Assert.equal(await IOUtils.exists(socketPath), false, "Socket deleted on disable");
  Assert.equal(await IOUtils.exists(endpointPath), false, "endpoint.json deleted on disable");

  // SEC-B4: Unconfined arbitrary target path in endpoint.json MUST NOT be unlinked!
  const victimFile = PathUtils.join(tempProfile, "do-not-delete.txt");
  await IOUtils.writeUTF8(victimFile, "precious\n");
  await IOUtils.makeDirectory(epDir, { permissions: 0o700 });
  await IOUtils.setPermissions(epDir, 0o700);
  await IOUtils.writeUTF8(
    endpointPath,
    JSON.stringify({
      protocolVersion: 1,
      transport: "unix",
      socketPath: victimFile,
      instanceId: "dead-inst",
      profileHash: "dead-hash",
    })
  );
  await IOUtils.setPermissions(endpointPath, 0o600);
  const unconfinedCleanup = await cleanupStaleRuntimeFiles(tempProfile);
  Assert.ok(
    unconfinedCleanup.skippedReason?.startsWith("unconfined_socket_path:"),
    "Unconfined path refused cleanly"
  );
  Assert.equal(await IOUtils.exists(victimFile), true, "Arbitrary file untouched");

  // SEC-B4: Valid stale descriptor pointing to missing/dead confined path IS cleaned safely
  await IOUtils.writeUTF8(
    endpointPath,
    JSON.stringify({
      protocolVersion: 1,
      transport: "unix",
      socketPath: "/tmp/zm-dead00-12345678/ipc.sock",
      instanceId: "dead-inst",
      profileHash: "dead-hash",
    })
  );
  await IOUtils.setPermissions(endpointPath, 0o600);
  const staleCleanup = await cleanupStaleRuntimeFiles(tempProfile);
  Assert.equal(staleCleanup.cleanedEndpoint, true, "Stale owned endpoint.json swept");
  Assert.equal(await IOUtils.exists(endpointPath), false, "Stale endpoint.json removed");

  Services.prefs.clearUserPref(ISOLATED_PROFILE_PREF);
});

add_task(async function test_posix_abi_guard_fail_closed() {
  // 1. Verify genuine Linux x86-64 glibc environment passes ABI + struct stat self-check
  const realSupport = getPosixPlatformSupport();
  Assert.equal(realSupport.supported, true, "Linux x86-64 glibc verified");
  Assert.equal(realSupport.platform, "linux");
  Assert.ok(realSupport.abi.startsWith("x86_64-"), `Expected x86_64 ABI, got ${realSupport.abi}`);
  Assert.equal(realSupport.pointerSize, 8, "64-bit pointer size verified");
  Assert.ok(realSupport.glibcVersion, `glibc version detected: ${realSupport.glibcVersion}`);
  Assert.equal(realSupport.statLayoutVerified, true, "struct stat '/' self-check passed");

  const tempProfile = PathUtils.join(
    PathUtils.tempDir,
    `zoar-abi-guard-${Date.now()}`
  );
  await IOUtils.makeDirectory(tempProfile, { permissions: 0o700 });
  await provisionTestProfile(tempProfile);

  try {
    const unsupportedCases = [
      { platform: "macosx", abi: "aarch64-gcc3", pointerSize: 8, expected: "unsupported_os" },
      { platform: "win", abi: "x86_64-msvc", pointerSize: 8, expected: "unsupported_os" },
      { platform: "linux", abi: "aarch64-gcc3", pointerSize: 8, expected: "unsupported_arch_abi" },
      { platform: "linux", abi: "x86-gcc3", pointerSize: 4, expected: "unsupported_arch_abi" },
      { platform: "linux", abi: "x86_64-gcc3", pointerSize: 8, forceLibcFailure: "unsupported_libc", expected: "unsupported_libc" },
      { platform: "linux", abi: "x86_64-gcc3", pointerSize: 8, forceLibcFailure: "stat_abi_mismatch", expected: "stat_abi_mismatch" },
    ];

    for (const c of unsupportedCases) {
      _setPosixPlatformOverrideForTests(c);
      const sup = getPosixPlatformSupport();
      Assert.equal(sup.supported, false, `Must fail closed on ${c.expected}`);
      Assert.equal(sup.reason, c.expected);

      const statCheck = verifyOwnedNonSymlink(tempProfile, {
        expectedType: "dir",
        requireRestrictiveMode: false,
      });
      Assert.equal(statCheck.ok, false, "verifyOwnedNonSymlink fails closed on unsupported ABI");
      Assert.ok(statCheck.reason.startsWith("unsupported_platform_abi:"));

      Assert.deepEqual(getSafeRuntimeRoots(), [], "No runtime roots on unsupported ABI");

      const elig = evaluateMcpProfileEligibility({
        profileDir: tempProfile,
        featureFlags: { enabled: true },
        prefs: Services.prefs,
      });
      Assert.equal(elig.eligible, false, "Profile eligibility fails closed on unsupported ABI");
      Assert.equal(elig.code, "PERMISSION_DENIED");
      Assert.equal(elig.reason, `unsupported_platform_abi:${c.expected}`);

      const cleanup = await cleanupStaleRuntimeFiles(tempProfile);
      Assert.equal(cleanup.checked, false, "Startup cleanup skips safely without throwing");
      Assert.equal(cleanup.skippedReason, `unsupported_platform_abi:${c.expected}`);
    }
  } finally {
    _setPosixPlatformOverrideForTests(null);
    Services.prefs.clearUserPref(ISOLATED_PROFILE_PREF);
    await IOUtils.remove(tempProfile, { recursive: true, ignoreAbsent: true });
  }
});
