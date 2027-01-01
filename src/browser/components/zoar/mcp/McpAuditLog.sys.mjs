/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Bounded, redacted, session-only local MCP Activity & Audit Log (M5-04).
 *
 * Security & privacy invariants:
 * - Strictly in-memory ring buffer (default 100 entries, hard cap 200).
 *   NEVER persisted to disk, preferences, SessionStore, or profile SQLite.
 * - Allowlist-only schema: rejects/drops arbitrary keys so raw tool arguments,
 *   raw tool results, credentials, tokens, URLs, tab titles, workspace names,
 *   folder names, file paths, or page content can NEVER be stored.
 * - Explicitly distinguishes outcomes: allowed | denied | expired | revoked | stopped.
 */

export const DEFAULT_AUDIT_MAX_ENTRIES = 100;
export const HARD_AUDIT_MAX_ENTRIES = 200;

export const AUDIT_OUTCOMES = Object.freeze(
  new Set(["allowed", "denied", "expired", "revoked", "stopped"])
);

export const AUDIT_ACTIONS = Object.freeze(
  new Set([
    "bridge.enabled",
    "bridge.disabled",
    "bridge.emergency_stop",
    "pairing.window_opened",
    "pairing.window_closed",
    "pairing.approved",
    "pairing.denied",
    "pairing.expired",
    "pairing.stopped",
    "permission.granted",
    "permission.denied",
    "permission.expired",
    "permission.revoked",
    "agent.disconnected",
    "agent.revoked_all",
    "tool.zoar_status",
    "tool.workspace_list",
    "tool.folder_list",
    "tool.tab_list",
    "tool.tab_get",
    "tool.web_search",
    "tool.tab_open",
    "tool.tab_switch",
    "tool.tab_close",
    "tool.page_read",
    "tool.page_search",
    "tool.page_links",
    "tool.page_screenshot",
    "tool.page_extract",
    "tool.page_scroll",
    "tool.page_wait",
    "ipc.rejected",
  ])
);

const ALLOWED_COUNT_KEYS = Object.freeze(
  new Set([
    "workspaceCount",
    "tabCount",
    "affectedAgents",
    "revokedMetadataGrants",
    "cancelledConnections",
    "cancelledPendingRequests",
  ])
);

// Patterns that must NEVER appear inside sanitized claimed labels or reason codes.
const URL_LIKE_RE = /\b(?:https?|file|about|chrome|moz-[a-z-]+|data|javascript):\/\/\S*|\b(?:about|data|javascript):[^\s]+/gi;
const PATH_LIKE_RE = /(?:^|\s)(?:\/[A-Za-z0-9._-]+){2,}|[A-Za-z]:\\[^\s]+/g;
const SECRET_LIKE_RE = /\b(?:[0-9a-f]{16,}|[A-Za-z0-9_-]{28,}|bearer\s+\S+|token[=:]\S+|secret[=:]\S+|cred[=:]\S+)\b/gi;
// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\u0000-\u001F\u007F-\u009F]/g;

export function sanitizeAuditLabel(raw, fallback = "System") {
  if (typeof raw !== "string") {
    return fallback;
  }
  let s = raw
    .replace(CONTROL_RE, " ")
    .replace(URL_LIKE_RE, "[redacted]")
    .replace(PATH_LIKE_RE, " [redacted]")
    .replace(SECRET_LIKE_RE, "[redacted]")
    .replace(/\s+/g, " ")
    .trim();
  if (!s) {
    return fallback;
  }
  if (s.length > 48) {
    s = s.slice(0, 48).trim();
  }
  return s;
}

export function sanitizeAuditAgentId(raw) {
  if (typeof raw !== "string") {
    return null;
  }
  const trimmed = raw.trim();
  // Opaque Zoar agent IDs follow agent-<hex> (never accept arbitrary URLs or tokens).
  if (/^agent-[0-9a-f]{6,32}$/i.test(trimmed)) {
    return trimmed;
  }
  return null;
}

export function sanitizeReasonCode(raw, fallback = "OK") {
  if (typeof raw !== "string") {
    return fallback;
  }
  const clean = raw
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_]/g, "_")
    .slice(0, 40);
  return clean || fallback;
}

function sanitizeCounts(rawCounts) {
  if (!rawCounts || typeof rawCounts !== "object") {
    return null;
  }
  const out = {};
  let hasAny = false;
  for (const key of ALLOWED_COUNT_KEYS) {
    if (Object.hasOwn(rawCounts, key)) {
      const val = rawCounts[key];
      if (typeof val === "number" && Number.isFinite(val) && val >= 0) {
        out[key] = Math.floor(val);
        hasAny = true;
      }
    }
  }
  return hasAny ? Object.freeze(out) : null;
}

export class McpAuditLog {
  #maxEntries;
  #now;
  #seq = 0;
  #entries = [];

  constructor({
    maxEntries = DEFAULT_AUDIT_MAX_ENTRIES,
    now = () => Date.now(),
  } = {}) {
    const clamped =
      typeof maxEntries === "number" && Number.isFinite(maxEntries)
        ? Math.min(HARD_AUDIT_MAX_ENTRIES, Math.max(1, Math.floor(maxEntries)))
        : DEFAULT_AUDIT_MAX_ENTRIES;
    this.#maxEntries = clamped;
    this.#now = now;
  }

  get maxEntries() {
    return this.#maxEntries;
  }

  get count() {
    return this.#entries.length;
  }

  /**
   * Records a strictly redacted, allowlist-validated local activity entry.
   */
  record({
    action,
    outcome,
    reasonCode = "OK",
    agentId = null,
    claimedLabel = null,
    counts = null,
  }) {
    const safeAction = AUDIT_ACTIONS.has(action) ? action : "ipc.rejected";
    const safeOutcome = AUDIT_OUTCOMES.has(outcome) ? outcome : "denied";
    const safeAgentId = sanitizeAuditAgentId(agentId);
    const safeLabel = sanitizeAuditLabel(
      claimedLabel,
      safeAgentId ? "Local Agent" : "System"
    );
    const safeReason = sanitizeReasonCode(
      reasonCode,
      safeOutcome === "allowed" ? "OK" : "DENIED"
    );
    const safeCounts = sanitizeCounts(counts);

    this.#seq += 1;
    const entry = Object.freeze({
      seq: this.#seq,
      timestamp: this.#now(),
      action: safeAction,
      outcome: safeOutcome,
      reasonCode: safeReason,
      agentId: safeAgentId,
      claimedLabel: safeLabel,
      counts: safeCounts,
    });

    this.#entries.push(entry);
    if (this.#entries.length > this.#maxEntries) {
      this.#entries.splice(0, this.#entries.length - this.#maxEntries);
    }
    return entry;
  }

  /**
   * Returns frozen redacted activity entries, newest first.
   */
  list({ limit = 50, agentId = null, outcome = null } = {}) {
    const safeLimit =
      typeof limit === "number" && Number.isFinite(limit)
        ? Math.min(this.#maxEntries, Math.max(1, Math.floor(limit)))
        : 50;
    const out = [];
    for (let i = this.#entries.length - 1; i >= 0 && out.length < safeLimit; i--) {
      const e = this.#entries[i];
      if (agentId && e.agentId !== agentId) {
        continue;
      }
      if (outcome && e.outcome !== outcome) {
        continue;
      }
      out.push(e);
    }
    return Object.freeze(out);
  }

  clear() {
    const cleared = this.#entries.length;
    this.#entries.length = 0;
    return cleared;
  }
}
