/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Tracks active local IPC client connections and enforces concurrency,
 * pending-request, and idle-timeout bounds.
 */

import { setTimeout, clearTimeout } from "resource://gre/modules/Timer.sys.mjs";

export const MAX_CONCURRENT_CONNECTIONS = 8;
export const MAX_PENDING_PER_CONNECTION = 4;
export const MAX_TOTAL_PENDING_REQUESTS = 16;
export const DEFAULT_IDLE_TIMEOUT_MS = 120_000;

export class ConnectionRegistry {
  #maxConnections;
  #maxPendingPerConnection;
  #maxTotalPending;
  #idleTimeoutMs;
  #connections = new Map();
  #totalPending = 0;

  constructor({
    maxConnections = MAX_CONCURRENT_CONNECTIONS,
    maxPendingPerConnection = MAX_PENDING_PER_CONNECTION,
    maxTotalPending = MAX_TOTAL_PENDING_REQUESTS,
    idleTimeoutMs = DEFAULT_IDLE_TIMEOUT_MS,
  } = {}) {
    this.#maxConnections = maxConnections;
    this.#maxPendingPerConnection = maxPendingPerConnection;
    this.#maxTotalPending = maxTotalPending;
    this.#idleTimeoutMs = idleTimeoutMs;
  }

  get activeCount() {
    return this.#connections.size;
  }

  get totalPending() {
    return this.#totalPending;
  }

  register(connectionId, closeFn) {
    if (this.#connections.size >= this.#maxConnections) {
      return false;
    }
    const entry = {
      connectionId,
      closeFn,
      agentIds: new Set(),
      pendingControllers: new Set(),
      idleTimer: null,
      awaitingPairingDecision: false,
      closed: false,
    };
    this.#connections.set(connectionId, entry);
    this.#refreshIdleTimer(entry);
    return true;
  }

  #refreshIdleTimer(entry) {
    if (entry.idleTimer !== null) {
      clearTimeout(entry.idleTimer);
      entry.idleTimer = null;
    }
    if (entry.closed ||
      entry.awaitingPairingDecision ||
      entry.agentIds.size ||
      this.#idleTimeoutMs <= 0) {
      return;
    }
    entry.idleTimer = setTimeout(() => {
      this.closeConnection(entry.connectionId, "idle_timeout");
    }, this.#idleTimeoutMs);
  }

  touch(connectionId) {
    const entry = this.#connections.get(connectionId);
    if (entry && !entry.closed) {
      this.#refreshIdleTimer(entry);
    }
  }

  // Called only for the single pending trusted-chrome pairing prompt.
  setAwaitingPairingDecision(connectionId, awaiting) {
    const entry = this.#connections.get(connectionId);
    if (entry && !entry.closed) {
      entry.awaitingPairingDecision = awaiting;
      this.#refreshIdleTimer(entry);
    }
  }

  bindAgent(connectionId, agentId) {
    const entry = this.#connections.get(connectionId);
    if (entry && !entry.closed) {
      entry.agentIds.add(agentId);
      this.#refreshIdleTimer(entry);
    }
  }

  /**
   * Acquires a bounded in-flight request slot and returns a cooperative
   * AbortController, or null if concurrency limits are exceeded.
   */
  beginRequest(connectionId) {
    const entry = this.#connections.get(connectionId);
    if (!entry || entry.closed) {
      return null;
    }
    if (
      entry.pendingControllers.size >= this.#maxPendingPerConnection ||
      this.#totalPending >= this.#maxTotalPending
    ) {
      return null;
    }
    const controller = new AbortController();
    entry.pendingControllers.add(controller);
    this.#totalPending += 1;
    this.#refreshIdleTimer(entry);
    return controller;
  }

  endRequest(connectionId, controller) {
    const entry = this.#connections.get(connectionId);
    if (entry && entry.pendingControllers.delete(controller)) {
      this.#totalPending = Math.max(0, this.#totalPending - 1);
      if (!entry.closed) {
        this.#refreshIdleTimer(entry);
      }
    }
  }

  closeConnection(connectionId, reason = "closed") {
    const entry = this.#connections.get(connectionId);
    if (!entry || entry.closed) {
      return;
    }
    entry.closed = true;
    if (entry.idleTimer !== null) {
      clearTimeout(entry.idleTimer);
      entry.idleTimer = null;
    }
    for (const controller of entry.pendingControllers) {
      try {
        controller.abort(reason);
      } catch {
        // Ignore abort listener failures.
      }
    }
    this.#totalPending = Math.max(
      0,
      this.#totalPending - entry.pendingControllers.size
    );
    entry.pendingControllers.clear();
    this.#connections.delete(connectionId);
    try {
      entry.closeFn();
    } catch {
      // Ignore already-closed transport errors.
    }
  }

  closeForAgent(agentId, reason = "revoked") {
    for (const entry of [...this.#connections.values()]) {
      if (entry.agentIds.has(agentId)) {
        this.closeConnection(entry.connectionId, reason);
      }
    }
  }

  closeAll(reason = "shutdown") {
    for (const connectionId of [...this.#connections.keys()]) {
      this.closeConnection(connectionId, reason);
    }
  }
}
