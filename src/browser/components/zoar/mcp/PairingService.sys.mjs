/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Explicit user-initiated bounded pairing state machine for Zoar MCP (SEC-B2 / SEC-B5).
 *
 * Security invariants:
 * - Pairing window is CLOSED by default even when local IPC is enabled.
 * - Only an explicit trusted user action (`openPairingWindow`) opens a bounded
 *   60-second window with a monotonic `generation` bound to the originating
 *   non-private browser window.
 * - Unsolicited `pair.request` calls while window is closed fail closed silently
 *   with PERMISSION_DENIED and ZERO modal popups.
 * - Strict `MAX_PENDING_PAIRINGS = 1`: a 2nd concurrent request is rejected with
 *   BUSY without replacing or disturbing the active confirmation dialog.
 * - Every pending pairing settles EXACTLY ONCE, and settling (Connect, Cancel,
 *   timeout, window close, private foreground, disconnect, or disable) immediately
 *   closes the pairing window and advances `generation` so late approvals fail closed.
 * - Sliding rate limit (10 attempts / 60s) and settled-ID replay set remain enforced.
 */

import { setTimeout, clearTimeout } from "resource://gre/modules/Timer.sys.mjs";
import { randomHex } from "moz-src:///browser/components/zoar/mcp/CredentialService.sys.mjs";

export const DEFAULT_PAIRING_TTL_MS = 60_000;
export const DEFAULT_PAIRING_WINDOW_TTL_MS = 60_000;
export const MAX_PENDING_PAIRINGS = 1;
export const MAX_PAIRING_ATTEMPTS_PER_WINDOW = 10;
export const PAIRING_RATE_WINDOW_MS = 60_000;
const MAX_SETTLED_REPLAY_IDS = 256;

export class PairingService {
  #credentialService;
  #ttlMs;
  #windowTtlMs;
  #maxPending;
  #maxAttemptsPerWindow;
  #rateWindowMs;
  #now;
  #scheduleTimer;
  #cancelTimer;
  #pending = new Map();
  #settledIds = new Set();
  #settledQueue = [];
  #attemptTimestamps = [];
  #onStateChange;

  // Bounded user-initiated pairing window state (default CLOSED).
  #windowOpen = false;
  #windowGeneration = 0;
  #windowExpiresAt = 0;
  #windowTimerId = null;
  #windowContextId = null;

  constructor({
    credentialService,
    ttlMs = DEFAULT_PAIRING_TTL_MS,
    windowTtlMs = DEFAULT_PAIRING_WINDOW_TTL_MS,
    maxPending = MAX_PENDING_PAIRINGS,
    maxAttemptsPerWindow = MAX_PAIRING_ATTEMPTS_PER_WINDOW,
    rateWindowMs = PAIRING_RATE_WINDOW_MS,
    now = () => Date.now(),
    scheduleTimer = (fn, ms) => setTimeout(fn, ms),
    cancelTimer = id => clearTimeout(id),
    onStateChange = () => {},
  }) {
    this.#credentialService = credentialService;
    this.#ttlMs = ttlMs;
    this.#windowTtlMs = windowTtlMs;
    this.#maxPending = Math.min(1, Math.max(1, maxPending));
    this.#maxAttemptsPerWindow = maxAttemptsPerWindow;
    this.#rateWindowMs = rateWindowMs;
    this.#now = now;
    this.#scheduleTimer = scheduleTimer;
    this.#cancelTimer = cancelTimer;
    this.#onStateChange = onStateChange;
  }

  get windowGeneration() {
    return this.#windowGeneration;
  }

  getWindowState() {
    const now = this.#now();
    const isOpen = this.#windowOpen && now < this.#windowExpiresAt;
    return Object.freeze({
      open: isOpen,
      generation: this.#windowGeneration,
      expiresAt: isOpen ? this.#windowExpiresAt : 0,
      remainingMs: isOpen ? Math.max(0, this.#windowExpiresAt - now) : 0,
      contextId: isOpen ? this.#windowContextId : null,
    });
  }

  /**
   * Opens a bounded user-initiated pairing window (default 60s).
   * Cancels any stale previous window/pending pairing cleanly before opening.
   */
  openPairingWindow({ durationMs = this.#windowTtlMs, contextId = null } = {}) {
    if (this.#windowOpen || this.#pending.size > 0) {
      this.closePairingWindow(
        "CANCELLED",
        "Previous pairing window was replaced."
      );
    }
    const clampedMs = Math.max(
      1,
      Math.min(DEFAULT_PAIRING_WINDOW_TTL_MS, Number(durationMs) || this.#windowTtlMs)
    );
    const now = this.#now();
    this.#windowGeneration += 1;
    this.#windowOpen = true;
    this.#windowExpiresAt = now + clampedMs;
    this.#windowContextId = contextId;
    const myGen = this.#windowGeneration;
    this.#windowTimerId = this.#scheduleTimer(() => {
      if (this.#windowOpen && this.#windowGeneration === myGen) {
        this.closePairingWindow(
          "APPROVAL_EXPIRED",
          "Pairing window timed out."
        );
      }
    }, clampedMs);
    this.#onStateChange();
    return Object.freeze({
      ok: true,
      generation: this.#windowGeneration,
      expiresAt: this.#windowExpiresAt,
      contextId: this.#windowContextId,
    });
  }

  #clearWindowState({ bumpGeneration = true } = {}) {
    if (this.#windowTimerId !== null) {
      this.#cancelTimer(this.#windowTimerId);
      this.#windowTimerId = null;
    }
    const wasOpen = this.#windowOpen;
    this.#windowOpen = false;
    this.#windowExpiresAt = 0;
    this.#windowContextId = null;
    if (bumpGeneration) {
      this.#windowGeneration += 1;
    }
    return wasOpen;
  }

  /**
   * Closes the active pairing window and denies any pending pairing request.
   */
  closePairingWindow(
    code = "USER_DENIED",
    message = "Pairing window was closed."
  ) {
    const hadPending = this.#pending.size > 0;
    const wasOpen = this.#clearWindowState({ bumpGeneration: true });
    if (hadPending) {
      for (const pairingId of [...this.#pending.keys()]) {
        this.#settleDeny(pairingId, code, message, { closeWindow: false });
      }
    }
    if (wasOpen || hadPending) {
      this.#onStateChange();
    }
  }

  #recordSettled(pairingId) {
    if (!this.#settledIds.has(pairingId)) {
      this.#settledIds.add(pairingId);
      this.#settledQueue.push(pairingId);
      if (this.#settledQueue.length > MAX_SETTLED_REPLAY_IDS) {
        const oldest = this.#settledQueue.shift();
        this.#settledIds.delete(oldest);
      }
    }
  }

  #pruneAttempts(now) {
    const cutoff = now - this.#rateWindowMs;
    while (
      this.#attemptTimestamps.length &&
      this.#attemptTimestamps[0] < cutoff
    ) {
      this.#attemptTimestamps.shift();
    }
  }

  /**
   * Begins a bounded single-use pairing request awaiting explicit user decision.
   * Requires an open user-initiated pairing window (`MAX_PENDING_PAIRINGS = 1`).
   */
  createPairingRequest({
    clientLabel,
    clientVersion = "unknown",
    requestedCapabilities = ["connection"],
    requestedInstanceId = null,
    connectionId,
    isPrivateContext = false,
  }) {
    if (isPrivateContext) {
      return {
        ok: false,
        code: "PERMISSION_DENIED",
        message: "Private browsing windows cannot be used as a pairing context.",
      };
    }

    if (
      requestedInstanceId !== null &&
      requestedInstanceId !== this.#credentialService.instanceId
    ) {
      return {
        ok: false,
        code: "PERMISSION_DENIED",
        message: "Pairing request targets a different browser instance.",
      };
    }

    if (
      !Array.isArray(requestedCapabilities) ||
      requestedCapabilities.length !== 1 ||
      requestedCapabilities[0] !== "connection"
    ) {
      return {
        ok: false,
        code: "PERMISSION_DENIED",
        message:
          "Only 'connection' capability is permitted during M5-02 pairing.",
      };
    }

    const now = this.#now();
    this.#pruneAttempts(now);
    if (this.#attemptTimestamps.length >= this.#maxAttemptsPerWindow) {
      return {
        ok: false,
        code: "BUSY",
        message: "Too many pairing attempts; try again later.",
      };
    }
    this.#attemptTimestamps.push(now);

    // SEC-B2: Pairing window MUST be explicitly opened by the user first!
    if (!this.#windowOpen || now >= this.#windowExpiresAt) {
      if (this.#windowOpen) {
        this.closePairingWindow(
          "APPROVAL_EXPIRED",
          "Pairing window timed out."
        );
      }
      return {
        ok: false,
        code: "PERMISSION_DENIED",
        message:
          "Pairing window is closed. Click 'Pair an agent' in Zoar Settings to allow pairing.",
      };
    }

    // Strict single pending request (MAX_PENDING_PAIRINGS = 1); never overwrite 1st dialog!
    if (this.#pending.size >= this.#maxPending) {
      return {
        ok: false,
        code: "BUSY",
        message: "A pairing confirmation is already in progress.",
      };
    }

    const pairingId = `pair-${randomHex(12)}`;
    const remainingWindowMs = Math.max(1, this.#windowExpiresAt - now);
    const effectiveTtlMs = Math.min(this.#ttlMs, remainingWindowMs);
    const expiresAt = now + effectiveTtlMs;
    const generation = this.#windowGeneration;
    const contextId = this.#windowContextId;

    let resolveDecision;
    const decisionPromise = new Promise(resolve => {
      resolveDecision = resolve;
    });

    const timerId = this.#scheduleTimer(() => {
      this.deny(pairingId, "APPROVAL_EXPIRED", "Pairing confirmation timed out.");
    }, effectiveTtlMs);

    const session = {
      pairingId,
      generation,
      contextId,
      claimedLabel: clientLabel,
      clientVersion,
      requestedCapabilities: Object.freeze([...requestedCapabilities]),
      connectionId,
      createdAt: now,
      expiresAt,
      settled: false,
      timerId,
      resolveDecision,
    };

    this.#pending.set(pairingId, session);
    this.#onStateChange();

    return {
      ok: true,
      pairing: Object.freeze({
        pairingId,
        generation,
        contextId,
        claimedLabel: clientLabel,
        clientVersion,
        requestedCapabilities: session.requestedCapabilities,
        createdAt: now,
        expiresAt,
      }),
      decisionPromise,
    };
  }

  listPending() {
    const out = [];
    for (const session of this.#pending.values()) {
      if (!session.settled) {
        out.push(
          Object.freeze({
            pairingId: session.pairingId,
            generation: session.generation,
            claimedLabel: session.claimedLabel,
            clientVersion: session.clientVersion,
            createdAt: session.createdAt,
            expiresAt: session.expiresAt,
          })
        );
      }
    }
    return Object.freeze(out);
  }

  /**
   * Explicitly approves a pending single-use pairing request from trusted chrome.
   * Validates pairing generation & window state, settles exactly once, and closes window.
   */
  approve(pairingId, { credentialTtlMs = undefined, expectedGeneration = undefined } = {}) {
    if (this.#settledIds.has(pairingId)) {
      return {
        ok: false,
        code: "TARGET_STALE",
        message: "Pairing request has already been settled.",
      };
    }
    const session = this.#pending.get(pairingId);
    if (!session || session.settled) {
      return {
        ok: false,
        code: "TARGET_STALE",
        message: "Pairing request was not found or already closed.",
      };
    }

    // Verify generation & active window (rejects late approvals after window close/replacement).
    if (
      !this.#windowOpen ||
      session.generation !== this.#windowGeneration ||
      (expectedGeneration !== undefined && expectedGeneration !== session.generation)
    ) {
      this.#settleDeny(
        pairingId,
        "TARGET_STALE",
        "Pairing window generation is no longer active.",
        { closeWindow: true }
      );
      return {
        ok: false,
        code: "TARGET_STALE",
        message: "Pairing window is no longer active.",
      };
    }

    const now = this.#now();
    if (now >= session.expiresAt || now >= this.#windowExpiresAt) {
      this.deny(pairingId, "APPROVAL_EXPIRED", "Pairing confirmation timed out.");
      return {
        ok: false,
        code: "APPROVAL_EXPIRED",
        message: "Pairing confirmation has expired.",
      };
    }

    session.settled = true;
    this.#cancelTimer(session.timerId);
    this.#pending.delete(pairingId);
    this.#recordSettled(pairingId);
    // Single-use window closes immediately upon settlement!
    this.#clearWindowState({ bumpGeneration: true });

    const { grant, credential } = this.#credentialService.issueGrant({
      claimedLabel: session.claimedLabel,
      capabilities: ["connection"],
      ttlMs: credentialTtlMs,
    });

    session.resolveDecision({
      ok: true,
      grant,
      credential,
    });
    this.#onStateChange();

    return { ok: true, grant };
  }

  #settleDeny(
    pairingId,
    code = "USER_DENIED",
    message = "Agent pairing was denied.",
    { closeWindow = true } = {}
  ) {
    if (this.#settledIds.has(pairingId)) {
      return {
        ok: false,
        code: "TARGET_STALE",
        message: "Pairing request has already been settled.",
      };
    }
    const session = this.#pending.get(pairingId);
    if (!session || session.settled) {
      return {
        ok: false,
        code: "TARGET_STALE",
        message: "Pairing request was not found or already closed.",
      };
    }

    session.settled = true;
    this.#cancelTimer(session.timerId);
    this.#pending.delete(pairingId);
    this.#recordSettled(pairingId);
    if (closeWindow) {
      this.#clearWindowState({ bumpGeneration: true });
    }

    session.resolveDecision({
      ok: false,
      code,
      message,
    });
    return { ok: true };
  }

  /**
   * Denies/cancels a pending single-use pairing request (fail closed) and closes window.
   */
  deny(pairingId, code = "USER_DENIED", message = "Agent pairing was denied.") {
    const res = this.#settleDeny(pairingId, code, message, { closeWindow: true });
    if (res.ok) {
      this.#onStateChange();
    }
    return res;
  }

  cancelForConnection(connectionId) {
    let changed = false;
    for (const [pairingId, session] of [...this.#pending.entries()]) {
      if (session.connectionId === connectionId) {
        this.#settleDeny(
          pairingId,
          "CANCELLED",
          "Client disconnected before pairing completed.",
          { closeWindow: true }
        );
        changed = true;
      }
    }
    if (changed) {
      this.#onStateChange();
    }
  }

  cancelAll(code = "CANCELLED", message = "Pairing cancelled.") {
    this.closePairingWindow(code, message);
  }
}
