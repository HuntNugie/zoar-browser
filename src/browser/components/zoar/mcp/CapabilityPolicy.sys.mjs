/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Parent-process capability policy for Zoar Browser M5-03 P0 read-only metadata.
 *
 * Security invariants:
 * - Default-deny: authentication (`connection`) NEVER grants metadata access.
 * - Strictly P0 read-only metadata capabilities only — zero page-content, DOM,
 *   cookies, history, bookmarks, private browsing, or mutation capabilities.
 * - Unknown capabilities and unknown operations always fail closed.
 */

export const CAP_CONNECTION = "connection";
export const CAP_WORKSPACES_READ = "metadata.workspaces.read";
export const CAP_FOLDERS_READ = "metadata.folders.read";
export const CAP_TABS_READ = "metadata.tabs.read";

export const ALL_METADATA_CAPABILITIES = Object.freeze([
  CAP_WORKSPACES_READ,
  CAP_FOLDERS_READ,
  CAP_TABS_READ,
]);

export const METADATA_CAPABILITY_SET = Object.freeze(
  new Set(ALL_METADATA_CAPABILITIES)
);

export const METADATA_OP_TO_CAPABILITY = Object.freeze({
  "metadata.workspace_list": CAP_WORKSPACES_READ,
  "metadata.folder_list": CAP_FOLDERS_READ,
  "metadata.tab_list": CAP_TABS_READ,
  "metadata.tab_get": CAP_TABS_READ,
});

export const METADATA_IPC_OPS = Object.freeze(
  new Set(Object.keys(METADATA_OP_TO_CAPABILITY))
);

/**
 * Validates a list of requested metadata capabilities against the strict P0 allowlist.
 * Fails closed on empty, oversized, duplicate-only-unknown, or unrecognized capabilities.
 */
export function validateRequestedMetadataCapabilities(rawCaps) {
  if (!Array.isArray(rawCaps) || rawCaps.length === 0 || rawCaps.length > 3) {
    return {
      ok: false,
      code: "INVALID_INPUT",
      message: "Metadata permission request requires 1..3 valid read-only capabilities.",
    };
  }
  const seen = new Set();
  const normalized = [];
  for (const cap of rawCaps) {
    if (typeof cap !== "string" || !METADATA_CAPABILITY_SET.has(cap)) {
      return {
        ok: false,
        code: "PERMISSION_DENIED",
        message: "Requested capability is not permitted in P0 read-only metadata scope.",
      };
    }
    if (!seen.has(cap)) {
      seen.add(cap);
      normalized.push(cap);
    }
  }
  return {
    ok: true,
    capabilities: Object.freeze(normalized),
  };
}

/**
 * Resolves the required capability for a metadata IPC operation (fail closed -> null).
 */
export function requiredCapabilityForOp(op) {
  if (typeof op !== "string" || !Object.hasOwn(METADATA_OP_TO_CAPABILITY, op)) {
    return null;
  }
  return METADATA_OP_TO_CAPABILITY[op];
}

/**
 * Checks whether a grant includes a specific metadata capability.
 */
export function grantHasCapability(grant, capability) {
  if (!grant || !Array.isArray(grant.capabilities)) {
    return false;
  }
  return (
    METADATA_CAPABILITY_SET.has(capability) &&
    grant.capabilities.includes(capability)
  );
}

/**
 * Maps active metadata capabilities to the exact P0 MCP tool names authorized.
 */
export function capabilitiesToSupportedTools(capabilities = []) {
  const tools = ["zoar_status"];
  if (!Array.isArray(capabilities)) {
    return Object.freeze(tools);
  }
  if (capabilities.includes(CAP_WORKSPACES_READ)) {
    tools.push("workspace_list");
  }
  if (capabilities.includes(CAP_FOLDERS_READ)) {
    tools.push("folder_list");
  }
  if (capabilities.includes(CAP_TABS_READ)) {
    tools.push("tab_list", "tab_get");
  }
  return Object.freeze(tools);
}
