/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Parent-process default-deny Metadata Grant Service (M5-03).
 *
 * Security & lifecycle invariants:
 * - Strictly separated from connection authentication (CredentialService).
 *   An authenticated agent holds NO metadata grant until the user explicitly
 *   approves a scoped grant in trusted browser chrome.
 * - Every grant is short-lived (default 5 minutes, clamped 1..15 minutes in
 *   production), ephemeral (memory-only, NEVER persisted to disk/SessionStore),
 *   and bound to exact:
 *     agentId, browserInstanceId, profileHash, profileDir, normal windowId,
 *     explicit workspaceIds, explicit folderIds, explicit authorizedTabs
 *     (persistentId -> { workspaceId, origin }), capabilities, issuedAt,
 *     expiresAt, revocationEpoch.
 * - Zero automatic scope expansion: newly created tabs, tabs moved from another
 *   workspace, or tabs whose origin changes after approval are NOT authorized.
 * - Anti-spam pending permission request queue: MAX_PENDING_PERMISSION_REQUESTS = 1,
 *   per-agent bounded rate limit, 60s prompt timeout, fail-closed on cancel/close.
 */

import { setTimeout, clearTimeout } from "resource://gre/modules/Timer.sys.mjs";
import { randomHex } from "moz-src:///browser/components/zoar/mcp/CredentialService.sys.mjs";
import {
  CAP_TABS_MANAGE,
  grantHasCapability,
  hasResearchCapabilities,
  validateRequestedMetadataCapabilities,
} from "moz-src:///browser/components/zoar/mcp/CapabilityPolicy.sys.mjs";

export const DEFAULT_METADATA_GRANT_TTL_MS = 5 * 60 * 1000; // 5 minutes
export const MIN_METADATA_GRANT_TTL_MS = 60 * 1000; // 1 minute
export const MAX_METADATA_GRANT_TTL_MS = 15 * 60 * 1000; // 15 minutes
export const DEFAULT_PERMISSION_PROMPT_TTL_MS = 60 * 1000; // 60 seconds
export const MAX_PENDING_PERMISSION_REQUESTS = 1;
export const MAX_PERMISSION_REQUESTS_PER_WINDOW = 5;
export const PERMISSION_RATE_WINDOW_MS = 60 * 1000;

export class MetadataGrantService {
  #instanceId;
  #profileHash;
  #profileDir;
  #defaultTtlMs;
  #minTtlMs;
  #maxTtlMs;
  #promptTtlMs;
  #now;
  #onStateChange;

  #revocationEpoch = 1;
  #grantsByAgent = new Map(); // agentId -> frozen grant
  #agentOpenedTabsByAgent = new Map(); // agentId -> Set<tabId>
  #pendingRequests = new Map(); // requestId -> pending record
  #attemptTimestampsByAgent = new Map(); // agentId -> number[]

  constructor({
    instanceId,
    profileHash,
    profileDir = "",
    defaultTtlMs = DEFAULT_METADATA_GRANT_TTL_MS,
    minTtlMs = MIN_METADATA_GRANT_TTL_MS,
    maxTtlMs = MAX_METADATA_GRANT_TTL_MS,
    promptTtlMs = DEFAULT_PERMISSION_PROMPT_TTL_MS,
    now = () => Date.now(),
    onStateChange = null,
  }) {
    this.#instanceId = instanceId;
    this.#profileHash = profileHash;
    this.#profileDir = profileDir;
    this.#defaultTtlMs = defaultTtlMs;
    this.#minTtlMs = minTtlMs;
    this.#maxTtlMs = maxTtlMs;
    this.#promptTtlMs = promptTtlMs;
    this.#now = now;
    this.#onStateChange = onStateChange;
  }

  get revocationEpoch() {
    return this.#revocationEpoch;
  }

  #clampTtl(rawMs) {
    if (typeof rawMs !== "number" || !Number.isFinite(rawMs)) {
      return this.#defaultTtlMs;
    }
    return Math.min(this.#maxTtlMs, Math.max(this.#minTtlMs, Math.round(rawMs)));
  }

  #emitChange() {
    if (typeof this.#onStateChange === "function") {
      try {
        this.#onStateChange();
      } catch {
        // Isolate subscriber errors.
      }
    }
  }

  /**
   * Issues an explicit, short-lived, scoped metadata grant for an already-authenticated
   * agent after explicit user approval in trusted chrome.
   */
  issueGrant({
    agentId,
    claimedLabel = "",
    windowId,
    capabilities,
    workspaceIds = [],
    folderIds = [],
    authorizedTabs = new Map(),
    allowedLocalOrigins = [],
    ttlMs = undefined,
  }) {
    if (!agentId || typeof agentId !== "string") {
      return {
        ok: false,
        code: "INVALID_INPUT",
        message: "Metadata grant requires a valid authenticated agentId.",
      };
    }
    if (!windowId || (typeof windowId !== "number" && typeof windowId !== "string")) {
      return {
        ok: false,
        code: "PERMISSION_DENIED",
        message: "Metadata grant must be bound to an active non-private browser window.",
      };
    }

    const capCheck = validateRequestedMetadataCapabilities(capabilities);
    if (!capCheck.ok) {
      return capCheck;
    }

    const wsSet = new Set(
      [...workspaceIds].filter(id => typeof id === "string" && id.length > 0)
    );
    const folderSet = new Set(
      [...folderIds].filter(id => typeof id === "string" && id.length > 0)
    );
    const tabMap = new Map();
    if (authorizedTabs instanceof Map) {
      for (const [tabId, meta] of authorizedTabs.entries()) {
        if (
          typeof tabId === "string" &&
          tabId.length > 0 &&
          meta &&
          typeof meta.workspaceId === "string" &&
          typeof meta.origin === "string"
        ) {
          tabMap.set(
            tabId,
            Object.freeze({
              workspaceId: meta.workspaceId,
              origin: meta.origin,
            })
          );
        }
      }
    }

    if (wsSet.size === 0 && tabMap.size === 0) {
      return {
        ok: false,
        code: "INVALID_INPUT",
        message: "At least one workspace or tab must be explicitly selected.",
      };
    }

    const issuedAt = this.#now();
    const clampedTtl = this.#clampTtl(ttlMs);
    const expiresAt = issuedAt + clampedTtl;
    // Bump revocation epoch whenever a grant replaces a prior grant so old cursors die.
    if (this.#grantsByAgent.has(agentId)) {
      this.#revocationEpoch += 1;
    }
    const grantId = `mgrant-${randomHex(8)}`;
    const grant = Object.freeze({
      grantId,
      agentId,
      claimedLabel,
      browserInstanceId: this.#instanceId,
      profileHash: this.#profileHash,
      profileDir: this.#profileDir,
      windowId,
      capabilities: capCheck.capabilities,
      workspaceIds: wsSet,
      folderIds: folderSet,
      authorizedTabs: tabMap,
      allowedLocalOrigins: new Set(
        [...allowedLocalOrigins].filter(o => typeof o === "string" && o.length > 0)
      ),
      issuedAt,
      expiresAt,
      revocationEpoch: this.#revocationEpoch,
    });

    this.#grantsByAgent.set(agentId, grant);
    this.#agentOpenedTabsByAgent.set(agentId, new Set());
    this.#emitChange();
    return { ok: true, grant };
  }

  /**
   * Counts how many research tabs this agent has opened under its active grant.
   */
  countAgentOpenedTabs(agentId) {
    return this.#agentOpenedTabsByAgent.get(agentId)?.size ?? 0;
  }

  /**
   * Registers an explicitly agent-opened research tab into the active grant's
   * authorized tab scope (requires CAP_TABS_MANAGE and authorized workspace).
   */
  registerAgentOpenedTab(agentId, grantId, tabId, { workspaceId, origin }) {
    const grant = this.getGrantForAgent(agentId);
    if (!grant || grant.grantId !== grantId) {
      return {
        ok: false,
        code: "PERMISSION_DENIED",
        message: "Active research grant is no longer valid.",
      };
    }
    if (!grantHasCapability(grant, CAP_TABS_MANAGE)) {
      return {
        ok: false,
        code: "PERMISSION_DENIED",
        message: "Agent does not hold tab management capability.",
      };
    }
    if (!grant.workspaceIds.has(workspaceId)) {
      return {
        ok: false,
        code: "PERMISSION_DENIED",
        message: "Target workspace is outside authorized scope.",
      };
    }
    let openedSet = this.#agentOpenedTabsByAgent.get(agentId);
    if (!openedSet) {
      openedSet = new Set();
      this.#agentOpenedTabsByAgent.set(agentId, openedSet);
    }
    openedSet.add(tabId);
    grant.authorizedTabs.set(
      tabId,
      Object.freeze({
        workspaceId,
        origin,
        agentOpened: true,
      })
    );
    this.#emitChange();
    return { ok: true };
  }

  /**
   * Removes a closed tab from the agent's tracked research tabs.
   */
  unregisterAgentOpenedTab(agentId, grantId, tabId) {
    const grant = this.#grantsByAgent.get(agentId);
    if (grant && grant.grantId === grantId) {
      grant.authorizedTabs.delete(tabId);
    }
    this.#agentOpenedTabsByAgent.get(agentId)?.delete(tabId);
    this.#emitChange();
  }

  /**
   * Default-deny authorization check on every incoming metadata request.
   */
  authorize({ agentId, browserInstanceId, profileHash, requiredCapability }) {
    if (!agentId || typeof agentId !== "string") {
      return {
        ok: false,
        code: "PERMISSION_DENIED",
        message: "Missing authenticated agent identity.",
      };
    }
    if (
      browserInstanceId !== this.#instanceId ||
      (profileHash !== undefined && profileHash !== this.#profileHash)
    ) {
      return {
        ok: false,
        code: "PERMISSION_DENIED",
        message: "Metadata grant does not match this browser instance or profile.",
      };
    }

    const grant = this.#grantsByAgent.get(agentId);
    if (!grant) {
      return {
        ok: false,
        code: "PERMISSION_DENIED",
        message:
          "No active metadata permission grant for this agent. Explicit user approval is required.",
      };
    }

    const now = this.#now();
    if (now >= grant.expiresAt) {
      this.#grantsByAgent.delete(agentId);
      this.#revocationEpoch += 1;
      this.#emitChange();
      return {
        ok: false,
        code: "APPROVAL_EXPIRED",
        message: "Metadata permission grant has expired. Request new user approval.",
      };
    }

    if (grant.browserInstanceId !== this.#instanceId || grant.profileHash !== this.#profileHash) {
      this.#grantsByAgent.delete(agentId);
      this.#emitChange();
      return {
        ok: false,
        code: "PERMISSION_DENIED",
        message: "Metadata grant binding mismatch.",
      };
    }

    if (!grantHasCapability(grant, requiredCapability)) {
      return {
        ok: false,
        code: "PERMISSION_DENIED",
        message: `Metadata capability '${requiredCapability}' was not granted to this agent.`,
      };
    }

    return { ok: true, grant };
  }

  /**
   * Pre-release revalidation guard called immediately before delivering any
   * metadata response to defend against in-flight revoke, expiry, or replacement.
   */
  isGrantCurrentlyValid(agentId, grantId, revocationEpoch) {
    const grant = this.#grantsByAgent.get(agentId);
    if (!grant) {
      return false;
    }
    if (this.#now() >= grant.expiresAt) {
      this.#grantsByAgent.delete(agentId);
      this.#revocationEpoch += 1;
      this.#emitChange();
      return false;
    }
    return (
      grant.grantId === grantId &&
      grant.revocationEpoch === revocationEpoch &&
      grant.browserInstanceId === this.#instanceId &&
      grant.profileHash === this.#profileHash
    );
  }

  /**
   * Returns active metadata grant for a given agent (or null if missing/expired).
   */
  getGrantForAgent(agentId) {
    const grant = this.#grantsByAgent.get(agentId);
    if (!grant) {
      return null;
    }
    if (this.#now() >= grant.expiresAt) {
      this.#grantsByAgent.delete(agentId);
      this.#revocationEpoch += 1;
      this.#emitChange();
      return null;
    }
    return grant;
  }

  /**
   * Returns secret-free metadata grant summary for UI & zoar_status.
   */
  getSummaryForAgent(agentId) {
    const grant = this.getGrantForAgent(agentId);
    if (!grant) {
      return null;
    }
    return Object.freeze({
      grantId: grant.grantId,
      agentId: grant.agentId,
      windowId: grant.windowId,
      capabilities: grant.capabilities,
      hasResearch: hasResearchCapabilities(grant.capabilities),
      workspaceCount: grant.workspaceIds.size,
      tabCount: grant.authorizedTabs.size,
      issuedAt: grant.issuedAt,
      expiresAt: grant.expiresAt,
      revocationEpoch: grant.revocationEpoch,
    });
  }

  listActiveGrants() {
    const now = this.#now();
    const out = [];
    let expiredAny = false;
    for (const [agentId, grant] of [...this.#grantsByAgent.entries()]) {
      if (now >= grant.expiresAt) {
        this.#grantsByAgent.delete(agentId);
        expiredAny = true;
        continue;
      }
      out.push(
        Object.freeze({
          grantId: grant.grantId,
          agentId: grant.agentId,
          claimedLabel: grant.claimedLabel,
          windowId: grant.windowId,
          capabilities: grant.capabilities,
          workspaceCount: grant.workspaceIds.size,
          tabCount: grant.authorizedTabs.size,
          issuedAt: grant.issuedAt,
          expiresAt: grant.expiresAt,
          revocationEpoch: grant.revocationEpoch,
        })
      );
    }
    if (expiredAny) {
      this.#revocationEpoch += 1;
      this.#emitChange();
    }
    return Object.freeze(out);
  }

  revokeAgent(agentId) {
    const existed = this.#grantsByAgent.delete(agentId);
    this.#agentOpenedTabsByAgent.delete(agentId);
    this.cancelPendingForAgent(
      agentId,
      "USER_DENIED",
      "Agent metadata permission was revoked."
    );
    if (existed) {
      this.#revocationEpoch += 1;
      this.#emitChange();
    }
    return existed;
  }

  revokeWindow(windowId) {
    let revoked = 0;
    for (const [agentId, grant] of [...this.#grantsByAgent.entries()]) {
      if (grant.windowId === windowId) {
        this.#grantsByAgent.delete(agentId);
        this.#agentOpenedTabsByAgent.delete(agentId);
        revoked += 1;
      }
    }
    for (const [reqId, rec] of [...this.#pendingRequests.entries()]) {
      if (rec.windowId === windowId) {
        this.#settlePending(reqId, {
          ok: false,
          code: "CANCELLED",
          message: "Bound browser window was closed.",
        });
      }
    }
    if (revoked > 0) {
      this.#revocationEpoch += 1;
      this.#emitChange();
    }
    return revoked;
  }

  revokeAll() {
    const count = this.#grantsByAgent.size;
    this.#grantsByAgent.clear();
    this.#agentOpenedTabsByAgent.clear();
    this.cancelAllPending(
      "USER_DENIED",
      "All metadata permissions were revoked."
    );
    if (count > 0) {
      this.#revocationEpoch += 1;
      this.#emitChange();
    }
    return count;
  }

  // -------------------------------------------------------------------------
  // Bounded pending permission request queue (anti-spam, single active dialog)
  // -------------------------------------------------------------------------

  #recordAndCheckRateLimit(agentId) {
    const now = this.#now();
    const cutoff = now - PERMISSION_RATE_WINDOW_MS;
    const history = (this.#attemptTimestampsByAgent.get(agentId) ?? []).filter(
      ts => ts > cutoff
    );
    if (history.length >= MAX_PERMISSION_REQUESTS_PER_WINDOW) {
      this.#attemptTimestampsByAgent.set(agentId, history);
      return false;
    }
    history.push(now);
    this.#attemptTimestampsByAgent.set(agentId, history);
    return true;
  }

  createPendingRequest({
    agentId,
    claimedLabel,
    windowId,
    requestedCapabilities,
    requestedDurationMs = undefined,
    connectionId,
  }) {
    const capCheck = validateRequestedMetadataCapabilities(requestedCapabilities);
    if (!capCheck.ok) {
      return capCheck;
    }

    if (!this.#recordAndCheckRateLimit(agentId)) {
      return {
        ok: false,
        code: "BUSY",
        message: "Too many metadata permission requests. Please try again later.",
      };
    }

    if (this.#pendingRequests.size >= MAX_PENDING_PERMISSION_REQUESTS) {
      return {
        ok: false,
        code: "BUSY",
        message:
          "Another metadata permission prompt is already awaiting user confirmation.",
      };
    }

    const requestId = `mperm-${randomHex(8)}`;
    const now = this.#now();
    const expiresAt = now + this.#promptTtlMs;
    const durationMs = this.#clampTtl(requestedDurationMs);

    let resolveDecision;
    const decisionPromise = new Promise(resolve => {
      resolveDecision = resolve;
    });

    const timer = setTimeout(() => {
      this.#settlePending(requestId, {
        ok: false,
        code: "APPROVAL_EXPIRED",
        message: "Metadata permission request expired before user confirmation.",
      });
    }, this.#promptTtlMs);

    const request = Object.freeze({
      requestId,
      agentId,
      claimedLabel,
      windowId,
      requestedCapabilities: capCheck.capabilities,
      requestedDurationMs: durationMs,
      connectionId,
      createdAt: now,
      expiresAt,
    });

    this.#pendingRequests.set(requestId, {
      request,
      windowId,
      agentId,
      connectionId,
      timer,
      resolveDecision,
      settled: false,
    });
    this.#emitChange();

    return { ok: true, request, decisionPromise };
  }

  #settlePending(requestId, outcome) {
    const rec = this.#pendingRequests.get(requestId);
    if (!rec || rec.settled) {
      return false;
    }
    rec.settled = true;
    this.#pendingRequests.delete(requestId);
    clearTimeout(rec.timer);
    rec.resolveDecision(outcome);
    this.#emitChange();
    return true;
  }

  approvePending(requestId, approvalPayload) {
    const rec = this.#pendingRequests.get(requestId);
    if (!rec || rec.settled) {
      return {
        ok: false,
        code: "APPROVAL_EXPIRED",
        message: "Permission request is no longer pending.",
      };
    }
    if (this.#now() >= rec.request.expiresAt) {
      this.#settlePending(requestId, {
        ok: false,
        code: "APPROVAL_EXPIRED",
        message: "Permission request expired.",
      });
      return {
        ok: false,
        code: "APPROVAL_EXPIRED",
        message: "Permission request expired.",
      };
    }

    const issued = this.issueGrant({
      agentId: rec.request.agentId,
      claimedLabel: rec.request.claimedLabel,
      windowId: rec.request.windowId,
      capabilities: approvalPayload.capabilities,
      workspaceIds: approvalPayload.workspaceIds,
      folderIds: approvalPayload.folderIds,
      authorizedTabs: approvalPayload.authorizedTabs,
      allowedLocalOrigins: approvalPayload.allowedLocalOrigins,
      ttlMs: approvalPayload.ttlMs ?? rec.request.requestedDurationMs,
    });

    if (!issued.ok) {
      this.#settlePending(requestId, issued);
      return issued;
    }

    const outcome = { ok: true, grant: issued.grant };
    this.#settlePending(requestId, outcome);
    return outcome;
  }

  denyPending(
    requestId,
    code = "USER_DENIED",
    message = "User denied browser metadata access."
  ) {
    const settled = this.#settlePending(requestId, { ok: false, code, message });
    return { ok: settled, code };
  }

  cancelPendingForConnection(connectionId) {
    for (const [reqId, rec] of [...this.#pendingRequests.entries()]) {
      if (rec.connectionId === connectionId) {
        this.#settlePending(reqId, {
          ok: false,
          code: "CANCELLED",
          message: "Client disconnected before metadata permission confirmation completed.",
        });
      }
    }
  }

  cancelPendingForAgent(agentId, code = "CANCELLED", message = "Permission request cancelled.") {
    for (const [reqId, rec] of [...this.#pendingRequests.entries()]) {
      if (rec.agentId === agentId) {
        this.#settlePending(reqId, { ok: false, code, message });
      }
    }
  }

  cancelAllPending(code = "CANCELLED", message = "All pending permission requests cancelled.") {
    for (const reqId of [...this.#pendingRequests.keys()]) {
      this.#settlePending(reqId, { ok: false, code, message });
    }
  }

  listPending() {
    return Object.freeze(
      [...this.#pendingRequests.values()].map(rec => rec.request)
    );
  }
}
