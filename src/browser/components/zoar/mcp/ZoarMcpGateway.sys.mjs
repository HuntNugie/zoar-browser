/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Parent-process Zoar MCP Gateway singleton (M5-02–M5-05 P0 Read-Only Metadata).
 *
 * Security & product invariants:
 * - Default-off at every startup: zero IPC listener, zero background sidecar,
 *   zero pairing sessions, zero active credentials until explicitly enabled by
 *   the user in trusted chrome on a supported Zoar profile.
 * - SEC-B1: Fail-closed profile eligibility enforced in parent process (latched
 *   Zoar master switch active, non-private context, explicitly provisioned
 *   isolated test profile with bound 0o600 marker, non-default profile).
 * - SEC-B2 / SEC-B5: User-initiated pairing window (default CLOSED),
 *   strict MAX_PENDING_PAIRINGS = 1, bound strictly to the originating non-private
 *   browser window and pairing generation (zero unsolicited dialogs, zero 2nd-dialog
 *   DOM overwrite, zero fallback to background windows when a private window is active).
 * - SEC-B3 / SEC-B4: Safe POSIX ownership/mode/confinement/symlink checks and
 *   liveness-verified startup cleanup of dead SIGKILL crash artifacts.
 * - P0 read-only metadata scope: authentication never implies metadata permission;
 *   explicit short-lived user grants are required via ZoarPermissionGateway; page
 *   content access and browser mutations remain strictly PERMISSION_DENIED.
 */

import { setTimeout, clearTimeout } from "resource://gre/modules/Timer.sys.mjs";
import { ZoarFeatureFlags } from "moz-src:///browser/components/zoar/ZoarFeatureFlags.sys.mjs";
import {
  IPC_PROTOCOL_VERSION,
  validateIpcRequest,
} from "moz-src:///browser/components/zoar/mcp/IpcFraming.sys.mjs";
import {
  CredentialService,
  constantTimeEqual,
  randomHex,
  sha256Bytes,
  sha256Hex,
} from "moz-src:///browser/components/zoar/mcp/CredentialService.sys.mjs";
import { PairingService } from "moz-src:///browser/components/zoar/mcp/PairingService.sys.mjs";
import { ConnectionRegistry } from "moz-src:///browser/components/zoar/mcp/ConnectionRegistry.sys.mjs";
import {
  cleanupStaleTransportFiles,
  createLocalTransportAdapter,
  getHostPlatformTransportKind,
} from "moz-src:///browser/components/zoar/mcp/TransportAdapter.sys.mjs";
import { evaluateExecutionPolicy } from "moz-src:///browser/components/zoar/mcp/ExecutionPolicy.sys.mjs";
import {
  buildGenericStdioConfigJson,
  configureMcpClient,
  detectInstalledMcpClients,
  removeMcpClientConfiguration,
  repairManagedMcpClientConfigs,
} from "moz-src:///browser/components/zoar/mcp/McpClientSetup.sys.mjs";
import {
  evaluateMcpProfileEligibility,
  installedSidecarPath,
} from "moz-src:///browser/components/zoar/mcp/ProfileEligibility.sys.mjs";
import { isWindowsPlatform, verifyWindowsNonSymlinkPath } from "moz-src:///browser/components/zoar/mcp/WindowsPathSafety.sys.mjs";
import { verifyNoSymlinkAncestors, verifyOwnedNonSymlink } from "moz-src:///browser/components/zoar/mcp/PosixPathSafety.sys.mjs";
import {
  ALL_METADATA_CAPABILITIES,
  METADATA_IPC_OPS,
  RESEARCH_IPC_OPS,
} from "moz-src:///browser/components/zoar/mcp/CapabilityPolicy.sys.mjs";
import {
  ZoarPermissionGateway,
  getWindowOuterId,
} from "moz-src:///browser/components/zoar/mcp/ZoarPermissionGateway.sys.mjs";
import { McpAuditLog } from "moz-src:///browser/components/zoar/mcp/McpAuditLog.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
  showPairingDialog:
    "moz-src:///browser/components/zoar/ui/mcp/PairingDialog.sys.mjs",
  showPermissionDialog:
    "moz-src:///browser/components/zoar/ui/mcp/PermissionDialog.sys.mjs",
});

const REQUEST_PROCESSING_TIMEOUT_MS = 5_000;
const PAIRING_CHALLENGE_TTL_MS = 30_000;
const PAIRING_CHALLENGE_ROTATION_MS = 15_000;
const RESEARCH_REQUEST_PROCESSING_TIMEOUT_MS = 20_000;
const SHUTDOWN_TOPICS = ["profile-before-change", "xpcom-shutdown"];

function isForegroundWindowPrivate() {
  try {
    const top = Services.wm.getMostRecentBrowserWindow();
    return Boolean(
      top && !top.closed && lazy.PrivateBrowsingUtils.isWindowPrivate(top)
    );
  } catch {
    return false;
  }
}

function safeProfileDir() {
  try {
    return PathUtils.profileDir || "";
  } catch {
    return "";
  }
}

function opToAuditAction(op) {
  switch (op) {
    case "connection.status":
      return "tool.zoar_status";
    case "metadata.workspace_list":
      return "tool.workspace_list";
    case "metadata.folder_list":
      return "tool.folder_list";
    case "metadata.tab_list":
      return "tool.tab_list";
    case "metadata.tab_get":
      return "tool.tab_get";
    case "research.web_search":
      return "tool.web_search";
    case "research.tab_open":
      return "tool.tab_open";
    case "research.tab_switch":
      return "tool.tab_switch";
    case "research.tab_close":
      return "tool.tab_close";
    case "research.page_read":
      return "tool.page_read";
    case "research.page_search":
      return "tool.page_search";
    case "research.page_links":
      return "tool.page_links";
    case "research.page_screenshot":
      return "tool.page_screenshot";
    case "research.page_extract":
      return "tool.page_extract";
    case "research.page_scroll":
      return "tool.page_scroll";
    case "research.page_wait":
      return "tool.page_wait";
    case "connection.disconnect":
      return "agent.disconnected";
    default:
      return null;
  }
}

function errorCodeToAuditOutcome(code, stopped = false) {
  if (stopped || code === "EMERGENCY_STOP" || code === "BRIDGE_DISABLED") {
    return "stopped";
  }
  if (
    code === "APPROVAL_EXPIRED" ||
    code === "EXPIRED" ||
    code === "CREDENTIAL_EXPIRED" ||
    code === "PAIRING_EXPIRED"
  ) {
    return "expired";
  }
  if (code === "REVOKED") {
    return "revoked";
  }
  return "denied";
}

export class ZoarMcpGatewayController {
  #instanceId;
  #profileHash;
  #profileDir;
  #featureFlags;
  #prefs;
  #eligibilityEvaluator;
  #credentialService;
  #pairingService;
  #connectionRegistry;
  #permissionGateway;
  #auditLog;
  #transport = null;
  #enabled = false;
  #starting = false;
  #productionSession = false;
  #pairingTickets = [];
  #pairingChallengeTimer = null;
  #pairingChallengePath = null;
  #pendingUnifiedSelection = new Map();
  #productionAgents = new Map();
  #shuttingDown = false;
  #emergencyStopEpoch = 0;
  #lastEmergencyStopAt = null;
  #observersRegistered = false;
  #startupCleaned = false;
  #listeners = new Set();
  #activeDialogs = new Map();
  #activePermissionDialogs = new Map();
  #pairingPrompter;
  #permissionPrompter;
  #transportFactory;

  // SEC-B2 / SEC-B5: Originating non-private window binding for active pairing window.
  #pairingOriginWindowRef = null;
  #pairingOriginCleanup = null;

  constructor({
    profileDir = null,
    featureFlags = ZoarFeatureFlags,
    prefs = Services.prefs,
    eligibilityEvaluator = evaluateMcpProfileEligibility,
    credentialTtlMs = undefined,
    metadataGrantTtlMs = undefined,
    metadataMinTtlMs = undefined,
    metadataPromptTtlMs = undefined,
    auditMaxEntries = undefined,
    snapshotResolver = undefined,
    pairingPrompter = null,
    permissionPrompter = null,
    transportFactory = null,
  } = {}) {
    this.#profileDir = profileDir ?? safeProfileDir();
    this.#featureFlags = featureFlags;
    this.#prefs = prefs;
    this.#eligibilityEvaluator = eligibilityEvaluator;
    this.#instanceId = `zoar-inst-${randomHex(8)}`;
    this.#profileHash = sha256Hex(
      `${this.#profileDir || "ephemeral"}:${this.#instanceId}`
    ).slice(0, 24);
    this.#auditLog = new McpAuditLog({ maxEntries: auditMaxEntries });

    this.#credentialService = new CredentialService({
      instanceId: this.#instanceId,
      profileHash: this.#profileHash,
      ttlMs: credentialTtlMs,
    });
    this.#pairingService = new PairingService({
      credentialService: this.#credentialService,
      onStateChange: () => {
        if (!this.#pairingService.getWindowState().open) {
          this.#detachPairingWindowWatchers();
        }
        this.#emitChange();
      },
    });
    this.#connectionRegistry = new ConnectionRegistry();
    this.#permissionGateway = new ZoarPermissionGateway({
      instanceId: this.#instanceId,
      profileHash: this.#profileHash,
      profileDir: this.#profileDir,
      defaultTtlMs: metadataGrantTtlMs,
      minTtlMs: metadataMinTtlMs,
      promptTtlMs: metadataPromptTtlMs,
      onStateChange: () => this.#emitChange(),
      snapshotResolver,
    });
    this.#pairingPrompter = pairingPrompter;
    this.#permissionPrompter = permissionPrompter;
    this.#transportFactory = transportFactory;
  }

  get enabled() {
    return this.#enabled;
  }

  get instanceId() {
    return this.#instanceId;
  }

  get profileHash() {
    return this.#profileHash;
  }

  get credentialService() {
    return this.#credentialService;
  }

  get pairingService() {
    return this.#pairingService;
  }

  get connectionRegistry() {
    return this.#connectionRegistry;
  }

  get permissionGateway() {
    return this.#permissionGateway;
  }

  get auditLog() {
    return this.#auditLog;
  }

  getActivityLog(options = {}) {
    return this.#auditLog.list(options);
  }

  clearActivityLog() {
    const cleared = this.#auditLog.clear();
    this.#emitChange();
    return { ok: true, cleared };
  }

  #recordAudit(entry) {
    try {
      this.#auditLog.record(entry);
    } catch {
      // Never allow audit failure to break fail-closed security paths.
    }
  }

  #resolveProfileDir() {
    if (!this.#profileDir) {
      this.#profileDir = safeProfileDir();
    }
    return this.#profileDir;
  }

  /**
   * SEC-B1: Evaluates fail-closed profile & master-switch eligibility in parent process.
   */
  checkEligibility(window = null) {
    const result = this.#eligibilityEvaluator({
      profileDir: this.#resolveProfileDir(),
      featureFlags: this.#featureFlags,
      prefs: this.#prefs,
      window,
    });
    if (this.#enabled && this.#productionSession && result.eligible &&
        result.profileKind !== "production") {
      return Object.freeze({ eligible: false, code: "PERMISSION_DENIED",
        reason: "profile_changed", message: "The active Zoar profile changed." });
    }
    return result;
  }

  /**
   * SEC-B4: Runs liveness-verified crash artifact cleanup once on browser startup.
   * Always keeps bridge default-off and never recovers credentials.
   */
  async cleanupStaleOnStartup() {
    if (this.#startupCleaned || this.#enabled || this.#shuttingDown) {
      return { checked: false, skippedReason: "already_cleaned_or_active" };
    }
    this.#startupCleaned = true;
    const dir = this.#resolveProfileDir();
    return await cleanupStaleTransportFiles(dir);
  }

  /**
   * Returns safe, secret-free UI state for trusted chrome controls.
   */
  getUiState(window = null) {
    const now = Date.now();
    const eligibility = this.checkEligibility(window);
    const grants = this.#credentialService.listActiveGrants();
    const pending = this.#pairingService.listPending();
    const pairingWindow = this.#pairingService.getWindowState();
    const desc = this.#transport?.getDescriptor() ?? null;
    const connectedAgents = Object.freeze(
      grants.map(g => {
        const metaSummary =
          this.#permissionGateway.grantService.getSummaryForAgent(g.agentId);
        const metadataGrant = metaSummary
          ? Object.freeze({
              ...metaSummary,
              remainingMs: Math.max(0, metaSummary.expiresAt - now),
            })
          : null;
        return Object.freeze({
          agentId: g.agentId,
          claimedLabel: g.claimedLabel,
          capabilities: g.capabilities,
          issuedAt: g.issuedAt,
          expiresAt: g.expiresAt,
          remainingMs: Math.max(0, g.expiresAt - now),
          status: metadataGrant ? "metadata_active" : "connection_only",
          metadataGrant,
        });
      })
    );
    const metadataGrantCount = connectedAgents.filter(a =>
      Boolean(a.metadataGrant)
    ).length;
    const pendingPermissions = Object.freeze(
      this.#permissionGateway.grantService.listPending().map(p =>
        Object.freeze({
          requestId: p.requestId,
          agentId: p.agentId,
          claimedLabel: p.claimedLabel,
          requestedCapabilities: p.requestedCapabilities,
          expiresAt: p.expiresAt,
          remainingMs: Math.max(0, p.expiresAt - now),
        })
      )
    );
    const pendingPairings = Object.freeze(
      pending.map(p =>
        Object.freeze({
          pairingId: p.pairingId,
          generation: p.generation,
          claimedLabel: p.claimedLabel,
        })
      )
    );
    const researchGrantCount = connectedAgents.filter(a =>
      Boolean(a.metadataGrant?.hasResearch)
    ).length;
    return Object.freeze({
      enabled: this.#enabled,
      eligibility,
      mode:
        researchGrantCount > 0
          ? "research"
          : metadataGrantCount > 0
            ? "read-only-metadata"
            : "connection-only",
      transport: desc?.transport ?? null,
      socketPath: desc?.socketPath ?? null,
      endpointPath: desc?.endpointPath ?? null,
      instanceId: this.#instanceId,
      revocationEpoch: this.#credentialService.revocationEpoch,
      emergencyStopEpoch: this.#emergencyStopEpoch,
      lastEmergencyStopAt: this.#lastEmergencyStopAt,
      activeConnectionCount: this.#connectionRegistry.activeCount,
      accessSummary: Object.freeze({
        connectedCount: connectedAgents.length,
        metadataGrantCount,
        pendingCount: pendingPairings.length + pendingPermissions.length,
        activeConnectionCount: this.#connectionRegistry.activeCount,
      }),
      pairingWindow,
      connectedAgents,
      pendingPermissions,
      pendingPairings,
      activityCount: this.#auditLog.count,
      activityMaxEntries: this.#auditLog.maxEntries,
      recentActivity: this.#auditLog.list({ limit: 40 }),
    });
  }

  subscribe(listener) {
    if (typeof listener !== "function") {
      return () => {};
    }
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  #emitChange() {
    const snapshot = this.getUiState();
    for (const fn of [...this.#listeners]) {
      try {
        fn(snapshot);
      } catch {
        // Isolate subscriber errors.
      }
    }
  }

  #registerShutdownObservers() {
    if (this.#observersRegistered) {
      return;
    }
    for (const topic of SHUTDOWN_TOPICS) {
      try {
        Services.obs.addObserver(this, topic);
      } catch {
        // Ignore if unavailable.
      }
    }
    this.#observersRegistered = true;
  }

  #unregisterShutdownObservers() {
    if (!this.#observersRegistered) {
      return;
    }
    for (const topic of SHUTDOWN_TOPICS) {
      try {
        Services.obs.removeObserver(this, topic);
      } catch {
        // Ignore if already removed.
      }
    }
    this.#observersRegistered = false;
  }

  observe(_subject, topic) {
    if (SHUTDOWN_TOPICS.includes(topic)) {
      this.#shuttingDown = true;
      this.disable("browser_shutdown");
    }
  }

  #isSafeChallengeDirectory(endpointDir) {
    return isWindowsPlatform()
      ? verifyWindowsNonSymlinkPath(endpointDir, { expectedType: "dir" }).ok
      : verifyNoSymlinkAncestors(endpointDir).ok &&
          verifyOwnedNonSymlink(endpointDir, {
            expectedType: "dir",
            requireRestrictiveMode: true,
          }).ok;
  }

  #writePairingChallengeSync({ challengeId, pairingTicket, expiresAt }) {
    const endpointPath = this.#transport?.getDescriptor()?.endpointPath;
    if (!endpointPath) {
      return false;
    }
    let tmpFile;
    try {
      const endpointDir = PathUtils.parent(endpointPath);
      if (!this.#isSafeChallengeDirectory(endpointDir)) {
        return false;
      }
      const dirFile = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
      dirFile.initWithPath(endpointDir);
      if (!dirFile.exists() || dirFile.isSymlink() || !dirFile.isDirectory()) {
        return false;
      }
      const targetPath = PathUtils.join(endpointDir, "pairing-challenge.json");
      const targetFile = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
      targetFile.initWithPath(targetPath);
      if (targetFile.exists() && (targetFile.isSymlink() || !targetFile.isFile())) {
        return false;
      }
      const tmpName = `challenge.tmp.${randomHex(6)}`;
      tmpFile = dirFile.clone();
      tmpFile.append(tmpName);
      const fos = Cc["@mozilla.org/network/file-output-stream;1"].createInstance(
        Ci.nsIFileOutputStream
      );
      // PR_WRONLY (0x02) | PR_CREATE_FILE (0x08) | PR_EXCL (0x80)
      fos.init(tmpFile, 0x02 | 0x08 | 0x80, 0o600, 0);
      const payload =
        JSON.stringify(
          {
            version: 1,
            challengeId,
            pairingTicket,
            instanceId: this.#instanceId,
            expiresAt,
          },
          null,
          2
        ) + "\n";
      const bytes = new TextEncoder().encode(payload);
      const bos = Cc["@mozilla.org/binaryoutputstream;1"].createInstance(
        Ci.nsIBinaryOutputStream
      );
      bos.setOutputStream(fos);
      bos.writeByteArray(bytes);
      bos.close();
      fos.close();
      if (targetFile.exists() && targetFile.isSymlink()) {
        return false;
      }
      tmpFile.renameTo(dirFile, "pairing-challenge.json");
      tmpFile = null;
      this.#pairingChallengePath = targetPath;
      return true;
    } catch {
      return false;
    } finally {
      try {
        tmpFile?.remove(false);
      } catch {
        // Best effort cleanup of an unpublished temporary file.
      }
    }
  }

  #rotatePairingChallenge() {
    if (!this.#pairingService.getWindowState().open) {
      return false;
    }
    const now = ChromeUtils.now();
    const nowWall = Date.now();
    this.#pairingTickets = this.#pairingTickets.filter(ticket =>
      ticket.deadline > now && ticket.expiresAt > nowWall
    );
    const pairingTicket = randomHex(16);
    const expiresAt = nowWall + PAIRING_CHALLENGE_TTL_MS;
    const written = this.#writePairingChallengeSync({
      challengeId: `ch-${randomHex(8)}`,
      pairingTicket,
      expiresAt,
    });
    if (written) {
      this.#pairingTickets = this.#pairingTickets.slice(-1);
      this.#pairingTickets.push({
        digest: sha256Bytes(pairingTicket),
        deadline: now + PAIRING_CHALLENGE_TTL_MS,
        expiresAt,
      });
    }
    this.#pairingChallengeTimer = setTimeout(() => {
      this.#pairingChallengeTimer = null;
      if (this.#pairingService.getWindowState().open && !this.#pairingService.listPending().length) {
        this.#rotatePairingChallenge();
      }
    }, PAIRING_CHALLENGE_ROTATION_MS);
    return written;
  }

  #clearPairingChallenges() {
    if (this.#pairingChallengeTimer !== null) {
      clearTimeout(this.#pairingChallengeTimer);
      this.#pairingChallengeTimer = null;
    }
    this.#pairingTickets = [];
    this.#removePairingChallengeSync();
  }

  #removePairingChallengeSync() {
    const candidate =
      this.#pairingChallengePath ||
      (this.#transport?.getDescriptor()?.endpointPath
        ? PathUtils.join(
            PathUtils.parent(this.#transport.getDescriptor().endpointPath),
            "pairing-challenge.json"
          )
        : null);
    this.#pairingChallengePath = null;
    if (!candidate || !this.#isSafeChallengeDirectory(PathUtils.parent(candidate))) {
      return;
    }
    try {
      const f = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
      f.initWithPath(candidate);
      if (f.exists() && !f.isSymlink() && f.isFile()) {
        f.remove(false);
      }
    } catch {
      // Ignore removal races.
    }
  }

  #detachPairingWindowWatchers() {
    this.#clearPairingChallenges();
    if (this.#pairingOriginCleanup) {
      const cleanup = this.#pairingOriginCleanup;
      this.#pairingOriginCleanup = null;
      try {
        cleanup();
      } catch {
        // Ignore cleanup errors.
      }
    }
    this.#pairingOriginWindowRef = null;
  }

  /**
   * SEC-B2 / SEC-B5: Explicitly opens a pairing window
   * initiated by the user inside a trusted non-private browser window.
   */
  openPairingWindow(originWindow = null, { userConsent = false } = {}) {
    if (this.#shuttingDown || !this.#enabled) {
      return {
        ok: false,
        code: "BRIDGE_DISABLED",
        message: "Enable local MCP IPC before starting agent pairing.",
      };
    }

    const eligibility = this.checkEligibility(originWindow);
    if (!eligibility.eligible) {
      return {
        ok: false,
        code: eligibility.code,
        reason: eligibility.reason,
        message: eligibility.message,
      };
    }
    if (this.#productionSession && !userConsent) {
      return { ok: false, code: "PERMISSION_DENIED", message: "Open pairing from AI & Agents settings." };
    }

    // Production chrome path requires an explicit live non-private originating window.
    if (!this.#pairingPrompter) {
      if (
        !originWindow ||
        originWindow.closed ||
        lazy.PrivateBrowsingUtils.isWindowPrivate(originWindow) ||
        isForegroundWindowPrivate()
      ) {
        return {
          ok: false,
          code: "PERMISSION_DENIED",
          message:
            "Agent pairing must be started from an active non-private Zoar window.",
        };
      }
    }

    this.closePairingWindow("CANCELLED", "Starting a fresh pairing window.");

    let contextId = "test-prompter";
    if (originWindow && !originWindow.closed) {
      contextId = `win-${randomHex(6)}`;
      this.#pairingOriginWindowRef = new WeakRef(originWindow);

      const onWindowGone = () => {
        this.closePairingWindow(
          "CANCELLED",
          "Originating browser window was closed."
        );
      };
      const checkPrivateTakeover = () => {
        if (originWindow.closed || isForegroundWindowPrivate()) {
          this.closePairingWindow(
            "PERMISSION_DENIED",
            "Pairing window closed because a Private Browsing window became active."
          );
        }
      };
      const windowObserver = {
        observe: (subject, topic) => {
          if (topic === "domwindowopened") {
            const openedWin = subject;
            try {
              openedWin.addEventListener(
                "load",
                () => checkPrivateTakeover(),
                { once: true }
              );
            } catch {
              // Ignore non-DOM subjects.
            }
            checkPrivateTakeover();
          } else if (topic === "browser-delayed-startup-finished") {
            checkPrivateTakeover();
          }
        },
      };

      originWindow.addEventListener("unload", onWindowGone, { once: true });
      originWindow.addEventListener("deactivate", checkPrivateTakeover);
      try {
        Services.obs.addObserver(windowObserver, "domwindowopened");
        Services.obs.addObserver(
          windowObserver,
          "browser-delayed-startup-finished"
        );
      } catch {
        // Ignore if obs unavailable in xpcshell.
      }

      this.#pairingOriginCleanup = () => {
        try {
          originWindow.removeEventListener("unload", onWindowGone);
          originWindow.removeEventListener("deactivate", checkPrivateTakeover);
        } catch {
          // Window may already be gone.
        }
        try {
          Services.obs.removeObserver(windowObserver, "domwindowopened");
          Services.obs.removeObserver(
            windowObserver,
            "browser-delayed-startup-finished"
          );
        } catch {
          // Ignore.
        }
      };
    }

    const opened = this.#pairingService.openPairingWindow({ contextId });
    if (opened.ok) {
      if (!this.#rotatePairingChallenge() && this.#productionSession) {
        this.closePairingWindow("PERMISSION_DENIED", "Pairing challenge could not be written safely.");
        return { ok: false, code: "PERMISSION_DENIED", message: "Pairing challenge could not be written safely." };
      }
      this.#recordAudit({
        action: "pairing.window_opened",
        outcome: "allowed",
        reasonCode: "OK",
      });
    }
    this.#emitChange();
    return opened;
  }

  /**
   * Returns the static, secret-free MCP JSON configuration snippet for generic
   * local stdio clients (zero pairing tickets or credentials in JSON).
   */
  getStaticAgentConfiguration(window = null) {
    const eligibility = this.checkEligibility(window);
    if (!eligibility.eligible) {
      return null;
    }
    const sidecarPath = eligibility.sidecarPath || installedSidecarPath();
    if (!sidecarPath) {
      return null;
    }
    const profileDir = this.#resolveProfileDir();
    const endpointPath =
      this.#transport?.getDescriptor()?.endpointPath ||
      (profileDir ? PathUtils.join(profileDir, "zoar-mcp", "endpoint.json") : null);
    return buildGenericStdioConfigJson({ sidecarPath, endpointPath });
  }

  /**
   * Backward-compatible configuration helper: now returns static, secret-free
   * JSON so pairing tickets are managed internally and never copied by users.
   */
  getAgentConfiguration(window) {
    const eligibility = this.checkEligibility(window);
    if (
      !eligibility.eligible ||
      !window ||
      window.closed ||
      isForegroundWindowPrivate()
    ) {
      return null;
    }
    return this.getStaticAgentConfiguration(window);
  }

  /**
   * Lists detected local MCP clients (prioritizing Antigravity) and their
   * non-destructive configuration state.
   */
  async listDetectedClients(window = null) {
    const eligibility = this.checkEligibility(window);
    const sidecarPath = eligibility.sidecarPath || installedSidecarPath();
    const profileDir = this.#resolveProfileDir();
    const endpointPath =
      this.#transport?.getDescriptor()?.endpointPath ||
      (profileDir ? PathUtils.join(profileDir, "zoar-mcp", "endpoint.json") : null);
    return await detectInstalledMcpClients({ sidecarPath, endpointPath });
  }

  /**
   * Explicitly configures a detected local MCP client with user consent,
   * preserving all existing client servers and settings.
   */
  async configureClient(clientId, window = null, { userConsent = false } = {}) {
    if (!userConsent || !window || window.closed || isForegroundWindowPrivate()) {
      return {
        ok: false,
        code: "PERMISSION_DENIED",
        message: "Configure MCP clients from AI & Agents settings in a normal Zoar window.",
      };
    }
    const eligibility = this.checkEligibility(window);
    if (!eligibility.eligible) {
      return {
        ok: false,
        code: eligibility.code,
        message: eligibility.message,
      };
    }
    const sidecarPath = eligibility.sidecarPath || installedSidecarPath();
    const profileDir = this.#resolveProfileDir();
    const endpointPath =
      this.#transport?.getDescriptor()?.endpointPath ||
      (profileDir ? PathUtils.join(profileDir, "zoar-mcp", "endpoint.json") : null);
    return await configureMcpClient(clientId, { sidecarPath, endpointPath });
  }

  async removeClientConfiguration(clientId, window = null, { userConsent = false } = {}) {
    if (!userConsent || !window || window.closed || isForegroundWindowPrivate()) {
      return {
        ok: false,
        code: "PERMISSION_DENIED",
        message: "Manage MCP clients from AI & Agents settings.",
      };
    }
    return await removeMcpClientConfiguration(clientId);
  }

  /**
   * Simplified Connect -> Approve -> Connected entry point: enables the local
   * session bridge if needed and immediately opens a pairing window
   * with an internal single-use pairing challenge.
   */
  async startConnectFlow(originWindow = null, { userConsent = false } = {}) {
    if (!this.#enabled || !this.#transport?.running) {
      const enabledRes = await this.enable({
        window: originWindow,
        userConsent,
      });
      if (!enabledRes.ok) {
        return enabledRes;
      }
    }
    const opened = this.openPairingWindow(originWindow, { userConsent });
    if (opened.ok && userConsent && this.#productionSession) {
      const sidecarPath = this.checkEligibility(originWindow).sidecarPath || installedSidecarPath();
      const endpointPath = this.#transport?.getDescriptor()?.endpointPath;
      if (sidecarPath && endpointPath) {
        void repairManagedMcpClientConfigs({ sidecarPath, endpointPath }).then(
          () => this.#emitChange(),
          () => {}
        );
      }
    }
    return opened;
  }

  closePairingWindow(
    code = "USER_DENIED",
    message = "Pairing window was closed."
  ) {
    const wasOpen = this.#pairingService.getWindowState().open;
    this.#closeAllDialogs();
    this.#detachPairingWindowWatchers();
    this.#pairingService.closePairingWindow(code, message);
    if (wasOpen) {
      this.#recordAudit({
        action: "pairing.window_closed",
        outcome: errorCodeToAuditOutcome(code),
        reasonCode: code,
      });
    }
    this.#emitChange();
  }

  /**
   * Explicitly enables the local IPC listener in an eligible Zoar profile.
   * Must ONLY be called from trusted native browser chrome (never web/agent).
   * Starts with pairing window strictly CLOSED (SEC-B2).
   */
  async enable({ window = null, userConsent = false } = {}) {
    if (this.#shuttingDown) {
      return {
        ok: false,
        code: "BRIDGE_DISABLED",
        message: "Browser is shutting down.",
      };
    }

    // SEC-B1: Enforce fail-closed profile & master-switch eligibility BEFORE creating listener.
    const eligibility = this.checkEligibility(window);
    if (!eligibility.eligible) {
      this.#recordAudit({
        action: "bridge.enabled",
        outcome: "denied",
        reasonCode: eligibility.code || "PERMISSION_DENIED",
      });
      return {
        ok: false,
        code: eligibility.code,
        reason: eligibility.reason,
        message: eligibility.message,
      };
    }
    const production = eligibility.profileKind === "production";
    if (production && (!userConsent || !window || window.closed || isForegroundWindowPrivate())) {
      return { ok: false, code: "PERMISSION_DENIED", message: "Enable the bridge from AI & Agents settings." };
    }

    if (this.#enabled && this.#transport?.running) {
      return {
        ok: true,
        descriptor: this.#transport.getDescriptor(),
      };
    }
    if (this.#starting) {
      return { ok: false, code: "BUSY", message: "The local MCP Bridge is already starting." };
    }

    const factory =
      this.#transportFactory ??
      (opts => createLocalTransportAdapter(opts));

    const profileDir = this.#resolveProfileDir();
    const transport = factory({
      instanceId: this.#instanceId,
      profileHash: this.#profileHash,
      profileDir,
      helperPath: eligibility.pipeHelperPath || null,
      onAccept: conn =>
        this.#connectionRegistry.register(conn.connectionId, () =>
          conn.close()
        ),
      onMessage: (conn, rawMsg) => {
        void this.#handleMessage(conn, rawMsg);
      },
      onDisconnect: connId => {
        const agent = this.#productionAgents.get(connId);
        this.#productionAgents.delete(connId);
        if (agent) {
          this.#credentialService.revokeAgent(agent);
          this.#permissionGateway.revokeAgent(agent);
        }
        this.#pairingService.cancelForConnection(connId);
        this.#permissionGateway.grantService.cancelPendingForConnection(connId);
        this.#connectionRegistry.closeConnection(connId, "client_disconnect");
        this.#emitChange();
      },
    });

    this.#transport = transport;
    this.#starting = true;
    try {
      const descriptor = await transport.start();
      const current = this.checkEligibility(window);
      if (this.#transport !== transport || this.#shuttingDown || !current.eligible ||
          (production && (current.profileKind !== "production" || window.closed || isForegroundWindowPrivate()))) {
        throw new Error("The bridge activation is no longer valid.");
      }
      this.#productionSession = production;
      this.#enabled = true;
      this.#registerShutdownObservers();
      this.#recordAudit({
        action: "bridge.enabled",
        outcome: "allowed",
        reasonCode: "OK",
      });
      this.#emitChange();
      return { ok: true, descriptor };
    } catch {
      transport.stop();
      this.#transport = null;
      this.#enabled = false;
      return {
        ok: false,
        code: "INTERNAL_ERROR",
        message: "Failed to start the local MCP Bridge safely.",
      };
    } finally {
      this.#starting = false;
    }
  }

  /**
   * Immediately stops the local IPC listener, closes pairing window, cancels pending
   * requests, revokes all active ephemeral grants, closes all sockets, and deletes
   * managed runtime socket & endpoint files.
   */
  disable(reason = "bridge_disabled") {
    const wasEnabled = this.#enabled || this.#transport !== null;
    const activeAgents = this.#credentialService.listActiveGrants().length;
    const activeConns = this.#connectionRegistry.activeCount;
    const pendingReqs = this.#connectionRegistry.totalPending;
    this.#enabled = false;
    this.#closeAllDialogs();
    this.#closeAllPermissionDialogs();
    this.#detachPairingWindowWatchers();
    this.#pairingService.cancelAll(
      "BRIDGE_DISABLED",
      "Local MCP bridge was disabled."
    );
    const revokedMeta = this.#permissionGateway.revokeAll();
    this.#credentialService.revokeAll();
    this.#connectionRegistry.closeAll(reason);
    if (this.#transport) {
      this.#transport.stop();
      this.#transport = null;
    }
    this.#unregisterShutdownObservers();
    if (wasEnabled) {
      this.#recordAudit({
        action: "bridge.disabled",
        outcome: "stopped",
        reasonCode: reason === "browser_shutdown" ? "BROWSER_SHUTDOWN" : "BRIDGE_DISABLED",
        counts: {
          affectedAgents: activeAgents,
          revokedMetadataGrants: revokedMeta,
          cancelledConnections: activeConns,
          cancelledPendingRequests: pendingReqs,
        },
      });
      this.#emitChange();
    }
    return { ok: true };
  }

  /**
   * M5-04 Global Emergency Stop:
   * Synchronously and atomically invalidates ALL metadata grants and connection
   * credentials, closes all pending pairing/permission dialogs, aborts and closes
   * all in-flight/pending IPC requests and sockets, shuts down the local Unix IPC
   * listener, removes managed runtime files, disables the bridge with zero silent
   * reconnect, and records a redacted stopped audit event.
   * Never terminates unrelated processes or browser processes.
   */
  emergencyStop(reason = "user_emergency_stop") {
    const stoppedAt = Date.now();
    this.#emergencyStopEpoch += 1;
    this.#lastEmergencyStopAt = stoppedAt;
    this.#enabled = false;

    const activeAgents = this.#credentialService.listActiveGrants().length;
    const cancelledConnections = this.#connectionRegistry.activeCount;
    const cancelledPendingRequests =
      this.#connectionRegistry.totalPending +
      this.#pairingService.listPending().length +
      this.#permissionGateway.grantService.listPending().length;

    // 1. Immediately revoke all metadata grants & credentials (pre-release guards fail synchronously).
    const revokedMetadataGrants = this.#permissionGateway.revokeAll();
    const revokedCredentials = this.#credentialService.revokeAll();

    // 2. Close all open pairing/permission chrome dialogs and detach watchers.
    this.#closeAllDialogs();
    this.#closeAllPermissionDialogs();
    this.#detachPairingWindowWatchers();
    this.#pairingService.cancelAll(
      "EMERGENCY_STOP",
      "Stopped by Zoar Emergency Stop."
    );

    // 3. Abort all in-flight request AbortControllers & close all IPC sockets.
    this.#connectionRegistry.closeAll("emergency_stop");

    // 4. Stop local Unix socket listener & clean managed runtime socket/descriptor files.
    if (this.#transport) {
      this.#transport.stop();
      this.#transport = null;
    }
    this.#unregisterShutdownObservers();

    const affectedAgents = Math.max(activeAgents, revokedCredentials.length);
    this.#recordAudit({
      action: "bridge.emergency_stop",
      outcome: "stopped",
      reasonCode: "EMERGENCY_STOP",
      counts: {
        affectedAgents,
        revokedMetadataGrants,
        cancelledConnections,
        cancelledPendingRequests,
      },
    });
    this.#emitChange();

    return Object.freeze({
      ok: true,
      reason,
      stoppedAt,
      emergencyStopEpoch: this.#emergencyStopEpoch,
      affectedAgents,
      revokedMetadataGrants,
      cancelledConnections,
      cancelledPendingRequests,
    });
  }

  disconnectAgent(agentId) {
    const existing = this.#credentialService
      .listActiveGrants()
      .find(g => g.agentId === agentId);
    this.#permissionGateway.revokeAgent(agentId);
    const revoked = this.#credentialService.revokeAgent(agentId);
    this.#connectionRegistry.closeForAgent(agentId, "user_disconnect");
    if (revoked || existing) {
      this.#recordAudit({
        action: "agent.disconnected",
        outcome: "revoked",
        reasonCode: "USER_DISCONNECTED",
        agentId,
        claimedLabel: existing?.claimedLabel ?? null,
      });
    }
    this.#emitChange();
    return { ok: revoked, agentId };
  }

  revokeMetadataAccess(agentId) {
    const existing = this.#credentialService
      .listActiveGrants()
      .find(g => g.agentId === agentId);
    const revoked = this.#permissionGateway.revokeAgent(agentId);
    if (revoked) {
      this.#recordAudit({
        action: "permission.revoked",
        outcome: "revoked",
        reasonCode: "USER_REVOKED",
        agentId,
        claimedLabel: existing?.claimedLabel ?? null,
      });
    }
    this.#emitChange();
    return { ok: revoked, agentId };
  }

  onWindowClosed(win) {
    const windowId = getWindowOuterId(win);
    if (windowId) {
      const count = this.#permissionGateway.revokeWindow(windowId);
      if (count > 0) {
        this.#recordAudit({
          action: "permission.revoked",
          outcome: "revoked",
          reasonCode: "WINDOW_CLOSED",
          counts: { revokedMetadataGrants: count },
        });
      }
    }
  }

  revokeAll() {
    this.#closeAllDialogs();
    this.#closeAllPermissionDialogs();
    this.#detachPairingWindowWatchers();
    this.#pairingService.cancelAll(
      "USER_DENIED",
      "All agent connections were revoked by the user."
    );
    const revokedMeta = this.#permissionGateway.revokeAll();
    const revokedIds = this.#credentialService.revokeAll();
    const closedConns = this.#connectionRegistry.activeCount;
    this.#connectionRegistry.closeAll("user_revoked");
    this.#recordAudit({
      action: "agent.revoked_all",
      outcome: "revoked",
      reasonCode: "USER_REVOKED_ALL",
      counts: {
        affectedAgents: revokedIds.length,
        revokedMetadataGrants: revokedMeta,
        cancelledConnections: closedConns,
      },
    });
    this.#emitChange();
    return { ok: true, revokedCount: revokedIds.length };
  }

  /**
   * Opens the native "Allow browser context" dialog directly from trusted chrome
   * (e.g. about:zoar-settings#general) for an already-connected agent.
   */
  openMetadataPermissionDialogForAgent(win, agentId) {
    if (!this.#enabled || this.#shuttingDown || !win || win.closed) {
      return {
        ok: false,
        code: "PERMISSION_DENIED",
        message: "Active non-private Zoar window required.",
      };
    }
    const eligibility = this.checkEligibility(win);
    if (!eligibility.eligible) {
      return {
        ok: false,
        code: eligibility.code,
        message: eligibility.message,
      };
    }
    const agent = this.#credentialService
      .listActiveGrants()
      .find(g => g.agentId === agentId);
    if (!agent) {
      return {
        ok: false,
        code: "NOT_PAIRED",
        message: "Agent is no longer connected.",
      };
    }
    const windowId = getWindowOuterId(win);
    const context = this.#permissionGateway.getSelectableContextForWindow(
      windowId,
      new Set(eligibility.allowedTestOrigins || [])
    );
    if (!context || !context.workspaces.length) {
      return {
        ok: false,
        code: "PERMISSION_DENIED",
        message: "No ready workspace context in this window.",
      };
    }
    const stopEpochAtOpen = this.#emergencyStopEpoch;
    const dialogId = `ui-perm-${agentId}`;
    const closeHandle = lazy.showPermissionDialog(
      win,
      {
        requestId: dialogId,
        agentId: agent.agentId,
        claimedLabel: agent.claimedLabel,
        requestedCapabilities: [...ALL_METADATA_CAPABILITIES],
      },
      context,
      {
        onAllow: selection => {
          this.#activePermissionDialogs.delete(dialogId);
          if (
            !this.#enabled ||
            this.#shuttingDown ||
            this.#emergencyStopEpoch !== stopEpochAtOpen ||
            !this.#credentialService.isGrantCurrentlyValid(
              agent.agentId,
              agent.revocationEpoch
            )
          ) {
            this.#recordAudit({
              action: "permission.denied",
              outcome:
                this.#emergencyStopEpoch !== stopEpochAtOpen
                  ? "stopped"
                  : "revoked",
              reasonCode:
                this.#emergencyStopEpoch !== stopEpochAtOpen
                  ? "EMERGENCY_STOP"
                  : "NOT_PAIRED",
              agentId: agent.agentId,
              claimedLabel: agent.claimedLabel,
            });
            this.#emitChange();
            return;
          }
          const granted = this.#permissionGateway.grantFromUserSelection({
            agentId: agent.agentId,
            claimedLabel: agent.claimedLabel,
            windowId,
            capabilities: selection.capabilities,
            selectedWorkspaceIds: selection.selectedWorkspaceIds,
            selectedTabIds: selection.selectedTabIds,
            allowedLocalOrigins: eligibility.allowedTestOrigins || [],
            ttlMs: selection.ttlMs,
          });
          if (granted.ok) {
            this.#recordAudit({
              action: "permission.granted",
              outcome: "allowed",
              reasonCode: "OK",
              agentId: agent.agentId,
              claimedLabel: agent.claimedLabel,
              counts: {
                workspaceCount: granted.grant.workspaceIds.size,
                tabCount: granted.grant.authorizedTabs.size,
              },
            });
          } else {
            this.#recordAudit({
              action: "permission.denied",
              outcome: "denied",
              reasonCode: granted.code || "PERMISSION_DENIED",
              agentId: agent.agentId,
              claimedLabel: agent.claimedLabel,
            });
          }
          this.#emitChange();
        },
        onDeny: () => {
          this.#activePermissionDialogs.delete(dialogId);
          this.#recordAudit({
            action: "permission.denied",
            outcome:
              this.#emergencyStopEpoch !== stopEpochAtOpen
                ? "stopped"
                : "denied",
            reasonCode:
              this.#emergencyStopEpoch !== stopEpochAtOpen
                ? "EMERGENCY_STOP"
                : "USER_DENIED",
            agentId: agent.agentId,
            claimedLabel: agent.claimedLabel,
          });
          this.#emitChange();
        },
      }
    );
    this.#activePermissionDialogs.set(dialogId, closeHandle);
    return { ok: true };
  }

  approveMetadataPermission(requestId, selection) {
    this.#closePermissionDialog(requestId);
    const eligibility = this.checkEligibility();
    if (!eligibility.eligible) {
      return this.#permissionGateway.grantService.denyPending(
        requestId,
        eligibility.code,
        eligibility.message
      );
    }
    return this.#permissionGateway.approvePendingRequest(requestId, {
      ...selection,
      allowedLocalOrigins:
        selection.allowedLocalOrigins ?? eligibility.allowedTestOrigins ?? [],
    });
  }

  denyMetadataPermission(
    requestId,
    code = "USER_DENIED",
    message = "User denied browser metadata access."
  ) {
    this.#closePermissionDialog(requestId);
    return this.#permissionGateway.grantService.denyPending(
      requestId,
      code,
      message
    );
  }

  #closePermissionDialog(requestId) {
    const closeFn = this.#activePermissionDialogs.get(requestId);
    if (closeFn) {
      this.#activePermissionDialogs.delete(requestId);
      try {
        closeFn();
      } catch {
        // Ignore.
      }
    }
  }

  #closeAllPermissionDialogs() {
    for (const reqId of [...this.#activePermissionDialogs.keys()]) {
      this.#closePermissionDialog(reqId);
    }
  }

  approvePairing(pairingId, opts = {}) {
    this.#closeDialog(pairingId);
    if (opts && opts.metadataSelection) {
      this.#pendingUnifiedSelection.set(pairingId, opts.metadataSelection);
    }
    const res = this.#pairingService.approve(pairingId, opts);
    if (!res.ok) {
      this.#pendingUnifiedSelection.delete(pairingId);
    }
    if (!this.#pairingService.getWindowState().open) {
      this.#detachPairingWindowWatchers();
    }
    return res;
  }

  denyPairing(pairingId, code = "USER_DENIED", message = undefined) {
    this.#closeDialog(pairingId);
    this.#pendingUnifiedSelection.delete(pairingId);
    const res = this.#pairingService.deny(pairingId, code, message);
    if (!this.#pairingService.getWindowState().open) {
      this.#detachPairingWindowWatchers();
    }
    return res;
  }

  #closeDialog(pairingId) {
    const closeFn = this.#activeDialogs.get(pairingId);
    if (closeFn) {
      this.#activeDialogs.delete(pairingId);
      try {
        closeFn();
      } catch {
        // Ignore already-closed dialog errors.
      }
    }
  }

  #closeAllDialogs() {
    for (const pairingId of [...this.#activeDialogs.keys()]) {
      this.#closeDialog(pairingId);
    }
  }

  #sendError(conn, id, code, message) {
    conn.send({
      v: IPC_PROTOCOL_VERSION,
      id: id ?? null,
      ok: false,
      error: { code, message },
    });
  }

  async #handleMessage(conn, rawMsg) {
    const reqId = typeof rawMsg?.id === "string" ? rawMsg.id : null;
    if (!this.#enabled || this.#shuttingDown) {
      this.#sendError(conn, reqId, "BRIDGE_DISABLED", "Local MCP bridge is disabled.");
      return;
    }

    // SEC-B1: Re-check profile & master-switch eligibility on every incoming message.
    const eligibility = this.checkEligibility();
    if (!eligibility.eligible) {
      this.disable(eligibility.reason);
      this.#sendError(conn, reqId, eligibility.code, eligibility.message);
      return;
    }

    this.#connectionRegistry.touch(conn.connectionId);

    const validated = validateIpcRequest(rawMsg);
    if (!validated.ok) {
      this.#sendError(conn, reqId, validated.code, validated.message);
      return;
    }
    const req = validated.request;

    const policyDecision = evaluateExecutionPolicy({
      op: req.op,
      transportKind:
        this.#transport?.getDescriptor()?.transport ||
        getHostPlatformTransportKind(),
      enabled: this.#enabled,
      shuttingDown: this.#shuttingDown,
      eligibility,
    });
    if (!policyDecision.allowed) {
      this.#sendError(conn, req.id, policyDecision.code, policyDecision.message);
      return;
    }

    const reqController = this.#connectionRegistry.beginRequest(conn.connectionId);
    if (!reqController) {
      this.#sendError(
        conn,
        req.id,
        "BUSY",
        "Too many concurrent pending IPC requests."
      );
      return;
    }

    const stopEpochAtStart = this.#emergencyStopEpoch;
    let activeGrant = null;
    try {
      if (req.op === "pair.request") {
        await this.#handlePairingRequest(
          conn,
          req,
          reqController.signal,
          eligibility
        );
        return;
      }

      if (this.#productionSession && this.#productionAgents.get(conn.connectionId) !== req.auth.agentId) {
        this.#sendError(conn, req.id, "NOT_PAIRED", "Pair this connection from AI & Agents settings.");
        return;
      }
      // Authenticated operations: validate credential, instance, expiry, revocation, capability, replay.
      const authResult = this.#credentialService.authenticate({
        agentId: req.auth.agentId,
        credential: req.auth.credential,
        instanceId: req.auth.instanceId,
        nonce: req.auth.nonce,
        timestamp: req.auth.timestamp,
        requestId: req.id,
        requiredCapability: "connection",
      });
      if (!authResult.ok) {
        const auditAction = opToAuditAction(req.op) || "ipc.rejected";
        this.#recordAudit({
          action: auditAction,
          outcome: errorCodeToAuditOutcome(
            authResult.code,
            this.#emergencyStopEpoch !== stopEpochAtStart
          ),
          reasonCode: authResult.code || "PERMISSION_DENIED",
          agentId: req.auth?.agentId ?? null,
        });
        this.#emitChange();
        this.#sendError(conn, req.id, authResult.code, authResult.message);
        return;
      }

      const grant = authResult.grant;
      activeGrant = grant;
      this.#connectionRegistry.bindAgent(conn.connectionId, grant.agentId);

      if (req.op === "permission.request") {
        await this.#handlePermissionRequest(
          conn,
          req,
          grant,
          reqController.signal,
          eligibility
        );
        return;
      }

      const responsePayload = await this.#runBoundedAuthenticatedOp(
        req,
        grant,
        reqController.signal
      );

      // Revalidate eligibility, bridge state, stop epoch, abort signal, and grant immediately before releasing response.
      const postElig = this.checkEligibility();
      const wasStopped = this.#emergencyStopEpoch !== stopEpochAtStart;
      const auditAction = opToAuditAction(req.op);
      if (!postElig.eligible) {
        this.disable(postElig.reason);
        if (auditAction) {
          this.#recordAudit({
            action: auditAction,
            outcome: "stopped",
            reasonCode: postElig.code || "PERMISSION_DENIED",
            agentId: grant.agentId,
            claimedLabel: grant.claimedLabel,
          });
          this.#emitChange();
        }
        this.#sendError(conn, req.id, postElig.code, postElig.message);
        return;
      }
      if (
        wasStopped ||
        !this.#enabled ||
        this.#shuttingDown ||
        reqController.signal.aborted ||
        conn.closed
      ) {
        if (auditAction) {
          this.#recordAudit({
            action: auditAction,
            outcome: wasStopped || !this.#enabled ? "stopped" : "revoked",
            reasonCode: wasStopped ? "EMERGENCY_STOP" : "PRE_RELEASE_INVALIDATED",
            agentId: grant.agentId,
            claimedLabel: grant.claimedLabel,
          });
          this.#emitChange();
        }
        this.#sendError(
          conn,
          req.id,
          wasStopped ? "EMERGENCY_STOP" : "CANCELLED",
          wasStopped
            ? "Stopped by Zoar Emergency Stop before response could be delivered."
            : "Request authorization ended before response could be delivered."
        );
        return;
      }
      if (
        req.op !== "connection.disconnect" &&
        !this.#credentialService.isGrantCurrentlyValid(
          grant.agentId,
          grant.revocationEpoch
        )
      ) {
        if (auditAction) {
          this.#recordAudit({
            action: auditAction,
            outcome: "revoked",
            reasonCode: "PRE_RELEASE_INVALIDATED",
            agentId: grant.agentId,
            claimedLabel: grant.claimedLabel,
          });
          this.#emitChange();
        }
        this.#sendError(
          conn,
          req.id,
          "PERMISSION_DENIED",
          "Agent credential is no longer valid."
        );
        return;
      }

      conn.send({
        v: IPC_PROTOCOL_VERSION,
        id: req.id,
        ok: true,
        result: responsePayload,
      });

      if (auditAction) {
        this.#recordAudit({
          action: auditAction,
          outcome: req.op === "connection.disconnect" ? "revoked" : "allowed",
          reasonCode:
            req.op === "connection.disconnect" ? "CLIENT_DISCONNECTED" : "OK",
          agentId: grant.agentId,
          claimedLabel: grant.claimedLabel,
        });
        this.#emitChange();
      }

      if (req.op === "connection.disconnect") {
        this.#connectionRegistry.closeForAgent(
          grant.agentId,
          "client_disconnect_request"
        );
      }
    } catch (err) {
      const wasStopped = this.#emergencyStopEpoch !== stopEpochAtStart;
      const code = wasStopped
        ? "EMERGENCY_STOP"
        : err?.code && typeof err.code === "string"
          ? err.code
          : reqController.signal.aborted
            ? "CANCELLED"
            : "INTERNAL_ERROR";
      const message =
        err?.code && typeof err.message === "string"
          ? err.message
          : "IPC request could not be completed.";
      const auditAction = opToAuditAction(req.op) || "ipc.rejected";
      this.#recordAudit({
        action: auditAction,
        outcome: errorCodeToAuditOutcome(code, wasStopped || !this.#enabled),
        reasonCode: code,
        agentId: activeGrant?.agentId ?? req.auth?.agentId ?? null,
        claimedLabel: activeGrant?.claimedLabel ?? null,
      });
      this.#emitChange();
      this.#sendError(conn, req.id, code, message);
    } finally {
      this.#connectionRegistry.endRequest(conn.connectionId, reqController);
    }
  }

  async #handlePairingRequest(conn, req, signal, eligibility) {
    const ticketRequired = this.#productionSession || Boolean(req.pairingTicket);
    if (ticketRequired) {
      const digest = req.pairingTicket && sha256Bytes(req.pairingTicket);
      const now = ChromeUtils.now();
      const nowWall = Date.now();
      if (
        !digest ||
        (this.#productionSession && this.#productionAgents.has(conn.connectionId)) ||
        !this.#pairingTickets.some(ticket =>
          ticket.deadline > now && ticket.expiresAt > nowWall &&
            constantTimeEqual(ticket.digest, digest)
        )
      ) {
        this.#sendError(
          conn,
          req.id,
          "PERMISSION_DENIED",
          "No matching pairing request is open."
        );
        return;
      }
    }
    // SEC-B2 & SEC-B5: Strict originating non-private window binding; NEVER fall back
    // to a background normal window and NEVER open dialogs when a private window is active.
    let originWin = null;
    let isPrivateContext = false;
    if (!this.#pairingPrompter) {
      if (isForegroundWindowPrivate()) {
        this.closePairingWindow(
          "PERMISSION_DENIED",
          "Pairing denied while a Private Browsing window is active."
        );
        isPrivateContext = true;
      } else {
        const candidate = this.#pairingOriginWindowRef?.deref() ?? null;
        if (
          candidate &&
          !candidate.closed &&
          !lazy.PrivateBrowsingUtils.isWindowPrivate(candidate)
        ) {
          originWin = candidate;
        }
      }
    }

    const created = this.#pairingService.createPairingRequest({
      clientLabel: req.clientLabel,
      clientVersion: req.clientVersion,
      requestedCapabilities: req.requestedCapabilities,
      requestedInstanceId: req.instanceId,
      connectionId: conn.connectionId,
      isPrivateContext,
    });

    if (!created.ok) {
      this.#recordAudit({
        action: "pairing.denied",
        outcome: errorCodeToAuditOutcome(created.code),
        reasonCode: created.code || "PERMISSION_DENIED",
        claimedLabel: req.clientLabel,
      });
      this.#emitChange();
      this.#sendError(conn, req.id, created.code, created.message);
      return;
    }

    const { pairing, decisionPromise } = created;
    // Consume the single-use internal pairing challenge immediately on receipt.
    this.#clearPairingChallenges();
    this.#connectionRegistry.setAwaitingPairingDecision(conn.connectionId, true);

    const dialogPairing = Object.freeze({
      ...pairing,
      environmentLabel: eligibility.message,
    });

    const onAbort = () => {
      this.denyPairing(
        pairing.pairingId,
        "CANCELLED",
        "Pairing request cancelled."
      );
    };
    signal.addEventListener("abort", onAbort, { once: true });

    let originWindowId = null;
    try {
      if (this.#pairingPrompter) {
        Promise.resolve(this.#pairingPrompter(dialogPairing, this)).catch(() => {
          this.denyPairing(
            pairing.pairingId,
            "USER_DENIED",
            "Pairing confirmation failed closed."
          );
        });
      } else if (originWin && !originWin.closed && !isForegroundWindowPrivate()) {
        originWindowId = getWindowOuterId(originWin);
        let selectableContext = null;
        try {
          const ctx = this.#permissionGateway.getSelectableContextForWindow(
            originWindowId,
            new Set(eligibility.allowedTestOrigins || [])
          );
          if (ctx && ctx.workspaces.length > 0) {
            selectableContext = ctx;
          }
        } catch {
          selectableContext = null;
        }
        const closeHandle = lazy.showPairingDialog(originWin, dialogPairing, {
          selectableContext,
          onApprove: metadataSelection =>
            this.approvePairing(pairing.pairingId, {
              expectedGeneration: pairing.generation,
              metadataSelection,
            }),
          onCancel: () =>
            this.denyPairing(
              pairing.pairingId,
              "USER_DENIED",
              "User cancelled agent pairing."
            ),
        });
        this.#activeDialogs.set(pairing.pairingId, closeHandle);
      } else {
        this.denyPairing(
          pairing.pairingId,
          "PERMISSION_DENIED",
          "Originating non-private Zoar window is no longer available to confirm pairing."
        );
      }

      const outcome = await decisionPromise;
      this.#closeDialog(pairing.pairingId);
      const unifiedSelection =
        this.#pendingUnifiedSelection.get(pairing.pairingId) ?? null;
      this.#pendingUnifiedSelection.delete(pairing.pairingId);

      // Re-verify eligibility, bridge enabled state, and connection alive before delivering credential.
      const postElig = this.checkEligibility();
      if (
        !outcome.ok ||
        !postElig.eligible ||
        !this.#enabled ||
        signal.aborted ||
        conn.closed
      ) {
        if (outcome.ok && outcome.grant?.agentId) {
          this.#credentialService.revokeAgent(outcome.grant.agentId);
        }
        const failCode = !postElig.eligible
          ? postElig.code
          : outcome.code || "USER_DENIED";
        const failOutcome = errorCodeToAuditOutcome(failCode, !this.#enabled);
        this.#recordAudit({
          action:
            failOutcome === "expired"
              ? "pairing.expired"
              : failOutcome === "stopped"
                ? "pairing.stopped"
                : "pairing.denied",
          outcome: failOutcome,
          reasonCode: failCode,
          claimedLabel: req.clientLabel,
        });
        this.#emitChange();
        this.#sendError(
          conn,
          req.id,
          failCode,
          !postElig.eligible
            ? postElig.message
            : outcome.message || "Agent pairing denied."
        );
        return;
      }

      this.#connectionRegistry.bindAgent(
        conn.connectionId,
        outcome.grant.agentId
      );
      if (this.#productionSession) {
        this.#productionAgents.set(conn.connectionId, outcome.grant.agentId);
      }
      this.#recordAudit({
        action: "pairing.approved",
        outcome: "allowed",
        reasonCode: "OK",
        agentId: outcome.grant.agentId,
        claimedLabel: outcome.grant.claimedLabel,
      });

      // If the user chose "Connect & Allow" in the unified dialog, apply their
      // explicit scoped short-lived read-only metadata grant immediately.
      let metadataGranted = false;
      if (unifiedSelection && originWindowId) {
        const granted = this.#permissionGateway.grantFromUserSelection({
          agentId: outcome.grant.agentId,
          claimedLabel: outcome.grant.claimedLabel,
          windowId: originWindowId,
          capabilities: unifiedSelection.capabilities,
          selectedWorkspaceIds: unifiedSelection.selectedWorkspaceIds,
          selectedTabIds: unifiedSelection.selectedTabIds || [],
          allowedLocalOrigins: postElig.allowedTestOrigins || [],
          ttlMs: unifiedSelection.ttlMs,
        });
        if (granted.ok) {
          metadataGranted = true;
          this.#recordAudit({
            action: "permission.granted",
            outcome: "allowed",
            reasonCode: "OK",
            agentId: outcome.grant.agentId,
            claimedLabel: outcome.grant.claimedLabel,
            counts: {
              workspaceCount: granted.grant.workspaceIds.size,
              tabCount: granted.grant.authorizedTabs.size,
            },
          });
        }
      }

      this.#emitChange();
      conn.send({
        v: IPC_PROTOCOL_VERSION,
        id: req.id,
        ok: true,
        result: {
          paired: true,
          metadataGranted,
          agentId: outcome.grant.agentId,
          claimedLabel: outcome.grant.claimedLabel,
          instanceId: outcome.grant.instanceId,
          credential: outcome.credential,
          capabilities: outcome.grant.capabilities,
          issuedAt: outcome.grant.issuedAt,
          expiresAt: outcome.grant.expiresAt,
          revocationEpoch: outcome.grant.revocationEpoch,
        },
      });
    } finally {
      this.#connectionRegistry.setAwaitingPairingDecision(conn.connectionId, false);
      signal.removeEventListener("abort", onAbort);
    }
  }

  async #handlePermissionRequest(conn, req, authGrant, signal, eligibility) {
    // Reject immediately if Private Browsing window is active (SEC-B5).
    let targetWin = null;
    let windowId = null;
    if (!this.#permissionPrompter) {
      if (isForegroundWindowPrivate()) {
        this.#recordAudit({
          action: "permission.denied",
          outcome: "denied",
          reasonCode: "PRIVATE_WINDOW_ACTIVE",
          agentId: authGrant.agentId,
          claimedLabel: authGrant.claimedLabel,
        });
        this.#emitChange();
        this.#sendError(
          conn,
          req.id,
          "PERMISSION_DENIED",
          "Metadata permission prompts are disabled while a Private Browsing window is active."
        );
        return;
      }
      const top = Services.wm.getMostRecentBrowserWindow();
      if (
        !top ||
        top.closed ||
        lazy.PrivateBrowsingUtils.isWindowPrivate(top)
      ) {
        this.#recordAudit({
          action: "permission.denied",
          outcome: "denied",
          reasonCode: "NO_ELIGIBLE_WINDOW",
          agentId: authGrant.agentId,
          claimedLabel: authGrant.claimedLabel,
        });
        this.#emitChange();
        this.#sendError(
          conn,
          req.id,
          "PERMISSION_DENIED",
          "An active non-private Zoar window is required to approve metadata access."
        );
        return;
      }
      targetWin = top;
      windowId = getWindowOuterId(top);
    } else {
      windowId = "test-window";
    }

    const context = this.#permissionGateway.getSelectableContextForWindow(
      windowId,
      new Set(eligibility.allowedTestOrigins || [])
    );
    if (!context || !context.workspaces.length) {
      this.#recordAudit({
        action: "permission.denied",
        outcome: "denied",
        reasonCode: "NO_WORKSPACE_CONTEXT",
        agentId: authGrant.agentId,
        claimedLabel: authGrant.claimedLabel,
      });
      this.#emitChange();
      this.#sendError(
        conn,
        req.id,
        "PERMISSION_DENIED",
        "No ready normal Zoar browser workspace context is available."
      );
      return;
    }

    const created = this.#permissionGateway.grantService.createPendingRequest({
      agentId: authGrant.agentId,
      claimedLabel: authGrant.claimedLabel,
      windowId,
      requestedCapabilities: req.params.requestedCapabilities,
      requestedDurationMs: req.params.requestedDurationMs,
      connectionId: conn.connectionId,
    });
    if (!created.ok) {
      this.#recordAudit({
        action: "permission.denied",
        outcome: errorCodeToAuditOutcome(created.code),
        reasonCode: created.code || "PERMISSION_DENIED",
        agentId: authGrant.agentId,
        claimedLabel: authGrant.claimedLabel,
      });
      this.#emitChange();
      this.#sendError(conn, req.id, created.code, created.message);
      return;
    }

    const { request: permReq, decisionPromise } = created;
    const onAbort = () => {
      this.denyMetadataPermission(
        permReq.requestId,
        "CANCELLED",
        "Permission request cancelled."
      );
    };
    signal.addEventListener("abort", onAbort, { once: true });

    try {
      if (this.#permissionPrompter) {
        Promise.resolve(
          this.#permissionPrompter(permReq, context, this)
        ).catch(() => {
          this.denyMetadataPermission(
            permReq.requestId,
            "USER_DENIED",
            "Metadata permission confirmation failed closed."
          );
        });
      } else if (targetWin && !targetWin.closed && !isForegroundWindowPrivate()) {
        const closeHandle = lazy.showPermissionDialog(
          targetWin,
          permReq,
          context,
          {
            onAllow: selection =>
              this.approveMetadataPermission(permReq.requestId, {
                windowId,
                capabilities: selection.capabilities,
                selectedWorkspaceIds: selection.selectedWorkspaceIds,
                selectedTabIds: selection.selectedTabIds,
                allowedLocalOrigins: eligibility.allowedTestOrigins || [],
                ttlMs: selection.ttlMs,
              }),
            onDeny: () =>
              this.denyMetadataPermission(
                permReq.requestId,
                "USER_DENIED",
                "User denied browser metadata access."
              ),
          }
        );
        this.#activePermissionDialogs.set(permReq.requestId, closeHandle);
      } else {
        this.denyMetadataPermission(
          permReq.requestId,
          "PERMISSION_DENIED",
          "Normal Zoar window is unavailable for metadata confirmation."
        );
      }

      const outcome = await decisionPromise;
      this.#closePermissionDialog(permReq.requestId);

      const postElig = this.checkEligibility();
      if (
        !outcome.ok ||
        !postElig.eligible ||
        !this.#enabled ||
        signal.aborted ||
        conn.closed ||
        !this.#credentialService.isGrantCurrentlyValid(
          authGrant.agentId,
          authGrant.revocationEpoch
        )
      ) {
        if (outcome.ok && outcome.grant?.agentId) {
          this.#permissionGateway.revokeAgent(outcome.grant.agentId);
        }
        const failCode = !postElig.eligible
          ? postElig.code
          : outcome.code || "USER_DENIED";
        const failOutcome = errorCodeToAuditOutcome(failCode, !this.#enabled);
        this.#recordAudit({
          action:
            failOutcome === "expired"
              ? "permission.expired"
              : "permission.denied",
          outcome: failOutcome,
          reasonCode: failCode,
          agentId: authGrant.agentId,
          claimedLabel: authGrant.claimedLabel,
        });
        this.#emitChange();
        this.#sendError(
          conn,
          req.id,
          failCode,
          !postElig.eligible
            ? postElig.message
            : outcome.message || "Metadata permission denied."
        );
        return;
      }

      const granted = outcome.grant;
      this.#recordAudit({
        action: "permission.granted",
        outcome: "allowed",
        reasonCode: "OK",
        agentId: granted.agentId,
        claimedLabel: authGrant.claimedLabel,
        counts: {
          workspaceCount: granted.workspaceIds.size,
          tabCount: granted.authorizedTabs.size,
        },
      });
      this.#emitChange();
      conn.send({
        v: IPC_PROTOCOL_VERSION,
        id: req.id,
        ok: true,
        result: {
          granted: true,
          grantId: granted.grantId,
          agentId: granted.agentId,
          capabilities: granted.capabilities,
          workspaceCount: granted.workspaceIds.size,
          tabCount: granted.authorizedTabs.size,
          issuedAt: granted.issuedAt,
          expiresAt: granted.expiresAt,
          revocationEpoch: granted.revocationEpoch,
        },
      });
    } finally {
      signal.removeEventListener("abort", onAbort);
    }
  }

  async #runBoundedAuthenticatedOp(req, grant, signal) {
    const opTimeoutMs = RESEARCH_IPC_OPS.has(req.op)
      ? RESEARCH_REQUEST_PROCESSING_TIMEOUT_MS
      : REQUEST_PROCESSING_TIMEOUT_MS;
    let timerId = null;
    const timeoutPromise = new Promise((_resolve, reject) => {
      timerId = setTimeout(() => {
        const err = new Error("Authenticated IPC request timed out.");
        err.code = "TIMEOUT";
        reject(err);
      }, opTimeoutMs);
    });

    const workPromise = (async () => {
      if (signal.aborted) {
        const err = new Error("Request cancelled.");
        err.code = "CANCELLED";
        throw err;
      }

      if (req.op === "connection.status") {
        const metaStatus = this.#permissionGateway.getStatusSummaryForAgent(
          grant.agentId
        );
        return {
          ok: true,
          mode: "ipc",
          browserConnected: true,
          authenticated: true,
          realProfileAccessed: false,
          metadataToolsEnabled: metaStatus.metadataToolsEnabled,
          researchToolsEnabled: metaStatus.researchToolsEnabled,
          accessLevel: metaStatus.accessLevel,
          agentId: grant.agentId,
          claimedLabel: grant.claimedLabel,
          instanceId: grant.instanceId,
          capabilities: grant.capabilities,
          authorizedCapabilities: metaStatus.authorizedCapabilities,
          supportedCapabilities: metaStatus.supportedCapabilities,
          metadataGrantExpiresAt: metaStatus.metadataGrantExpiresAt,
          expiresAt: grant.expiresAt,
          revocationEpoch: grant.revocationEpoch,
          notice: metaStatus.researchToolsEnabled
            ? "Authenticated IPC active with short-lived scoped Research & Page Understanding permission (M6-02A). Form automation, arbitrary JS, cookies, and Private Browsing remain disabled."
            : metaStatus.metadataToolsEnabled
              ? "Authenticated IPC active with short-lived scoped read-only metadata permission (M5-03). Page content and mutations remain disabled."
              : "Authenticated connection-only IPC active. Explicit user permission is required before reading workspace metadata or conducting research.",
        };
      }

      if (req.op === "connection.ping") {
        const metaStatus = this.#permissionGateway.getStatusSummaryForAgent(
          grant.agentId
        );
        return {
          ok: true,
          pong: true,
          serverTime: Date.now(),
          instanceId: grant.instanceId,
          accessLevel: metaStatus.accessLevel,
        };
      }

      if (req.op === "connection.disconnect") {
        this.#permissionGateway.revokeAgent(grant.agentId);
        this.#credentialService.revokeAgent(grant.agentId);
        this.#emitChange();
        return {
          ok: true,
          disconnected: true,
          agentId: grant.agentId,
        };
      }

      if (METADATA_IPC_OPS.has(req.op)) {
        const res = this.#permissionGateway.executeMetadataOp({
          op: req.op,
          params: req.params || {},
          agentId: grant.agentId,
          browserInstanceId: grant.instanceId,
          profileHash: grant.profileHash,
          signal,
          preReleaseCheck: () =>
            this.#enabled &&
            !this.#shuttingDown &&
            this.checkEligibility().eligible &&
            this.#credentialService.isGrantCurrentlyValid(
              grant.agentId,
              grant.revocationEpoch
            ),
        });
        if (!res.ok) {
          const err = new Error(res.message || "Metadata access denied.");
          err.code = res.code || "PERMISSION_DENIED";
          throw err;
        }
        return res.result;
      }

      if (RESEARCH_IPC_OPS.has(req.op)) {
        const res = await this.#permissionGateway.executeResearchOp({
          op: req.op,
          params: req.params || {},
          agentId: grant.agentId,
          browserInstanceId: grant.instanceId,
          profileHash: grant.profileHash,
          signal,
          prefs: this.#prefs,
          preReleaseCheck: () =>
            this.#enabled &&
            !this.#shuttingDown &&
            this.checkEligibility().eligible &&
            this.#credentialService.isGrantCurrentlyValid(
              grant.agentId,
              grant.revocationEpoch
            ),
        });
        if (!res.ok) {
          const err = new Error(res.message || "Research access denied.");
          err.code = res.code || "PERMISSION_DENIED";
          throw err;
        }
        return res.result;
      }

      const err = new Error(`Unsupported operation: ${req.op}`);
      err.code = "INVALID_INPUT";
      throw err;
    })();

    try {
      return await Promise.race([workPromise, timeoutPromise]);
    } finally {
      if (timerId !== null) {
        clearTimeout(timerId);
      }
    }
  }
}

export const ZoarMcpGateway = new ZoarMcpGatewayController();
