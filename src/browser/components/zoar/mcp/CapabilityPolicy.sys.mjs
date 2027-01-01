/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Parent-process capability policy for Zoar Browser MCP (M5-03 + M6-02A).
 *
 * Security invariants:
 * - Default-deny: authentication (`connection`) NEVER grants metadata or research access.
 * - Strictly allowlisted read-only metadata and bounded Research & Page Understanding
 *   capabilities — zero arbitrary JS eval, cookie extraction, filesystem access,
 *   private browsing access, or uncontrolled browser automation.
 * - Unknown capabilities and unknown operations always fail closed.
 */

export const CAP_CONNECTION = "connection";

// P0 Read-Only Metadata Capabilities (M5-03)
export const CAP_WORKSPACES_READ = "metadata.workspaces.read";
export const CAP_FOLDERS_READ = "metadata.folders.read";
export const CAP_TABS_READ = "metadata.tabs.read";

// M6-02A Research & Page Understanding Capabilities
export const CAP_WEB_SEARCH = "research.web_search";
export const CAP_TABS_MANAGE = "research.tabs.manage";
export const CAP_PAGE_READ = "research.page.read";
export const CAP_PAGE_SCREENSHOT = "research.page.screenshot";

export const ALL_METADATA_CAPABILITIES = Object.freeze([
  CAP_WORKSPACES_READ,
  CAP_FOLDERS_READ,
  CAP_TABS_READ,
]);

export const ALL_RESEARCH_CAPABILITIES = Object.freeze([
  CAP_WEB_SEARCH,
  CAP_TABS_MANAGE,
  CAP_PAGE_READ,
  CAP_PAGE_SCREENSHOT,
]);

export const ALL_GRANTABLE_CAPABILITIES = Object.freeze([
  ...ALL_METADATA_CAPABILITIES,
  ...ALL_RESEARCH_CAPABILITIES,
]);

export const RESEARCH_BUNDLE_CAPABILITIES = ALL_GRANTABLE_CAPABILITIES;

export const METADATA_CAPABILITY_SET = Object.freeze(
  new Set(ALL_METADATA_CAPABILITIES)
);

export const RESEARCH_CAPABILITY_SET = Object.freeze(
  new Set(ALL_RESEARCH_CAPABILITIES)
);

export const GRANTABLE_CAPABILITY_SET = Object.freeze(
  new Set(ALL_GRANTABLE_CAPABILITIES)
);

export const METADATA_OP_TO_CAPABILITY = Object.freeze({
  "metadata.workspace_list": CAP_WORKSPACES_READ,
  "metadata.folder_list": CAP_FOLDERS_READ,
  "metadata.tab_list": CAP_TABS_READ,
  "metadata.tab_get": CAP_TABS_READ,
});

export const RESEARCH_OP_TO_CAPABILITY = Object.freeze({
  "research.web_search": CAP_WEB_SEARCH,
  "research.tab_open": CAP_TABS_MANAGE,
  "research.tab_switch": CAP_TABS_MANAGE,
  "research.tab_close": CAP_TABS_MANAGE,
  "research.page_read": CAP_PAGE_READ,
  "research.page_search": CAP_PAGE_READ,
  "research.page_links": CAP_PAGE_READ,
  "research.page_extract": CAP_PAGE_READ,
  "research.page_scroll": CAP_PAGE_READ,
  "research.page_wait": CAP_PAGE_READ,
  "research.page_screenshot": CAP_PAGE_SCREENSHOT,
});

export const ALL_OP_TO_CAPABILITY = Object.freeze({
  ...METADATA_OP_TO_CAPABILITY,
  ...RESEARCH_OP_TO_CAPABILITY,
});

export const METADATA_IPC_OPS = Object.freeze(
  new Set(Object.keys(METADATA_OP_TO_CAPABILITY))
);

export const RESEARCH_IPC_OPS = Object.freeze(
  new Set(Object.keys(RESEARCH_OP_TO_CAPABILITY))
);

/**
 * Validates a list of requested capabilities against the strict allowlist.
 * Fails closed on empty, oversized, or unrecognized capabilities.
 */
export function validateRequestedMetadataCapabilities(rawCaps) {
  if (
    !Array.isArray(rawCaps) ||
    rawCaps.length === 0 ||
    rawCaps.length > ALL_GRANTABLE_CAPABILITIES.length
  ) {
    return {
      ok: false,
      code: "INVALID_INPUT",
      message: `Permission request requires 1..${ALL_GRANTABLE_CAPABILITIES.length} valid capabilities.`,
    };
  }
  const seen = new Set();
  const normalized = [];
  for (const cap of rawCaps) {
    if (typeof cap !== "string" || !GRANTABLE_CAPABILITY_SET.has(cap)) {
      return {
        ok: false,
        code: "PERMISSION_DENIED",
        message: "Requested capability is not permitted by Zoar MCP security policy.",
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
 * Resolves the required capability for a metadata or research IPC operation (fail closed -> null).
 */
export function requiredCapabilityForOp(op) {
  if (typeof op !== "string" || !Object.hasOwn(ALL_OP_TO_CAPABILITY, op)) {
    return null;
  }
  return ALL_OP_TO_CAPABILITY[op];
}

/**
 * Checks whether a grant includes a specific capability.
 */
export function grantHasCapability(grant, capability) {
  if (!grant || !Array.isArray(grant.capabilities)) {
    return false;
  }
  return (
    GRANTABLE_CAPABILITY_SET.has(capability) &&
    grant.capabilities.includes(capability)
  );
}

/**
 * Checks whether a grant includes any Research & Page Understanding capability.
 */
export function hasResearchCapabilities(capabilities = []) {
  if (!Array.isArray(capabilities)) {
    return false;
  }
  return capabilities.some(cap => RESEARCH_CAPABILITY_SET.has(cap));
}

/**
 * Maps active capabilities to the exact MCP tool names authorized.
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
  if (capabilities.includes(CAP_WEB_SEARCH)) {
    tools.push("web_search");
  }
  if (capabilities.includes(CAP_TABS_MANAGE)) {
    tools.push("tab_open", "tab_switch", "tab_close");
  }
  if (capabilities.includes(CAP_PAGE_READ)) {
    tools.push(
      "page_read",
      "page_search",
      "page_links",
      "page_extract",
      "page_scroll",
      "page_wait"
    );
  }
  if (capabilities.includes(CAP_PAGE_SCREENSHOT)) {
    tools.push("page_screenshot");
  }
  return Object.freeze(tools);
}
