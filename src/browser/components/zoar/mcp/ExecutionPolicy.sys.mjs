/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Reusable MCP execution policy boundary (M6-02 / M6-02A).
 *
 * Centralizes transport-agnostic policy enforcement for tool/operation
 * execution so future authenticated transports share the exact same
 * fail-closed guarantees as V1 local IPC:
 * - Strictly allowlisted connection lifecycle, P0 read-only metadata, and
 *   bounded M6-02A Research & Page Understanding operations.
 * - Zero arbitrary JS execution, cookie extraction, DOM mutation, form filling,
 *   private browsing access, or unrestricted browser automation.
 * - Remote/public transports (e.g. streamable-http) remain disabled in V1.
 */

import { TRANSPORT_KINDS } from "moz-src:///browser/components/zoar/mcp/TransportAdapter.sys.mjs";

export const P0_TOOL_NAMES = Object.freeze([
  "zoar_status",
  "workspace_list",
  "folder_list",
  "tab_list",
  "tab_get",
]);

export const RESEARCH_TOOL_NAMES = Object.freeze([
  "web_search",
  "tab_open",
  "tab_switch",
  "tab_close",
  "page_read",
  "page_search",
  "page_links",
  "page_screenshot",
  "page_extract",
  "page_scroll",
  "page_wait",
]);

export const ALL_MCP_TOOL_NAMES = Object.freeze([
  ...P0_TOOL_NAMES,
  ...RESEARCH_TOOL_NAMES,
]);

export const P0_IPC_OPERATIONS = Object.freeze(
  new Set([
    "pair.request",
    "connection.status",
    "connection.ping",
    "connection.rotateCredential",
    "connection.disconnect",
    "permission.request",
    "metadata.workspace_list",
    "metadata.folder_list",
    "metadata.tab_list",
    "metadata.tab_get",
    "research.web_search",
    "research.tab_open",
    "research.tab_switch",
    "research.tab_close",
    "research.page_read",
    "research.page_search",
    "research.page_links",
    "research.page_screenshot",
    "research.page_extract",
    "research.page_scroll",
    "research.page_wait",
  ])
);

export const TRANSPORT_EXECUTION_POLICY = Object.freeze({
  [TRANSPORT_KINDS.UNIX]: Object.freeze({
    allowed: true,
    localOnly: true,
    requiresInteractiveConsent: true,
  }),
  [TRANSPORT_KINDS.WIN32_NAMED_PIPE]: Object.freeze({
    allowed: true,
    localOnly: true,
    requiresInteractiveConsent: true,
  }),
  [TRANSPORT_KINDS.STREAMABLE_HTTP]: Object.freeze({
    allowed: false,
    localOnly: false,
    requiresInteractiveConsent: true,
    disabledReason: "Remote Streamable HTTP transport is disabled in V1.",
  }),
});

/**
 * Evaluates whether an incoming operation is permitted under the active
 * execution policy. Always fails closed on any unmet invariant.
 */
export function evaluateExecutionPolicy({
  op,
  transportKind = TRANSPORT_KINDS.UNIX,
  enabled = false,
  shuttingDown = false,
  eligibility = null,
} = {}) {
  if (shuttingDown || !enabled) {
    return Object.freeze({
      allowed: false,
      code: "BRIDGE_DISABLED",
      message: "Local MCP bridge is disabled.",
    });
  }

  const transportPolicy = TRANSPORT_EXECUTION_POLICY[transportKind];
  if (!transportPolicy || !transportPolicy.allowed) {
    return Object.freeze({
      allowed: false,
      code: "PERMISSION_DENIED",
      message:
        transportPolicy?.disabledReason ||
        "MCP transport is not permitted by execution policy.",
    });
  }

  if (!eligibility || eligibility.eligible !== true) {
    return Object.freeze({
      allowed: false,
      code: eligibility?.code || "PERMISSION_DENIED",
      message:
        eligibility?.message ||
        "Current Zoar Browser profile is not eligible for MCP execution.",
    });
  }

  if (typeof op !== "string" || !P0_IPC_OPERATIONS.has(op)) {
    return Object.freeze({
      allowed: false,
      code: "PERMISSION_DENIED",
      message: "Operation is outside Zoar Browser V1 MCP execution policy.",
    });
  }

  return Object.freeze({
    allowed: true,
    code: null,
    message: null,
  });
}
