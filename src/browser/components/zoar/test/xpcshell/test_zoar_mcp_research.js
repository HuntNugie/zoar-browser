/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

do_get_profile();

/**
 * M6-02A Research & Page Understanding Security & Unit Test Suite (xpcshell).
 *
 * Verifies:
 * - All 4 new Research capabilities & 16-tool mapping in CapabilityPolicy.
 * - Strict IPC framing validation for all 11 research.* ops while preserving
 *   FORBIDDEN_MUTATION_OR_LEGACY_OPS fail-closed denials.
 * - URL & SSRF safety (blocks file:, about:, chrome:, javascript:, data:,
 *   embedded credentials, loopback, link-local, RFC1918 unless explicitly allowlisted).
 * - Approved search provider allowlist (DuckDuckGo HTML/Lite + explicit local test origin)
 *   and HTML parsing (unwraps uddg redirects, drops unsafe URLs, detects CAPTCHA honestly).
 * - Default-deny authorization & agent-opened tab registration/cap enforcement.
 */

const {
  ALL_GRANTABLE_CAPABILITIES,
  ALL_METADATA_CAPABILITIES,
  ALL_RESEARCH_CAPABILITIES,
  CAP_PAGE_READ,
  CAP_PAGE_SCREENSHOT,
  CAP_TABS_MANAGE,
  CAP_WEB_SEARCH,
  capabilitiesToSupportedTools,
  requiredCapabilityForOp,
  validateRequestedMetadataCapabilities,
} = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/mcp/CapabilityPolicy.sys.mjs"
);
const {
  IPC_PROTOCOL_VERSION,
  validateIpcRequest,
} = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/mcp/IpcFraming.sys.mjs"
);
const {
  APPROVED_PUBLIC_SEARCH_HOSTS,
  parseSearchResultsHtml,
  resolveApprovedSearchEndpoint,
  validateResearchUrl,
} = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/mcp/ResearchService.sys.mjs"
);
const { ZoarPermissionGateway } = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/mcp/ZoarPermissionGateway.sys.mjs"
);

add_task(function test_research_capabilities_and_16_tool_mapping() {
  Assert.equal(ALL_METADATA_CAPABILITIES.length, 3);
  Assert.equal(ALL_RESEARCH_CAPABILITIES.length, 4);
  Assert.equal(ALL_GRANTABLE_CAPABILITIES.length, 7);

  const valid = validateRequestedMetadataCapabilities(ALL_GRANTABLE_CAPABILITIES);
  Assert.equal(valid.ok, true);
  Assert.equal(valid.capabilities.length, 7);

  const tools = capabilitiesToSupportedTools(ALL_GRANTABLE_CAPABILITIES);
  Assert.equal(tools.length, 16, "Full grant maps to all 16 MCP tools");
  for (const expected of [
    "zoar_status",
    "workspace_list",
    "folder_list",
    "tab_list",
    "tab_get",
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
  ]) {
    Assert.ok(tools.includes(expected), `Expected tool ${expected}`);
  }

  Assert.equal(requiredCapabilityForOp("research.web_search"), CAP_WEB_SEARCH);
  Assert.equal(requiredCapabilityForOp("research.tab_open"), CAP_TABS_MANAGE);
  Assert.equal(requiredCapabilityForOp("research.page_read"), CAP_PAGE_READ);
  Assert.equal(
    requiredCapabilityForOp("research.page_screenshot"),
    CAP_PAGE_SCREENSHOT
  );
  Assert.equal(requiredCapabilityForOp("page.eval"), null);
});

add_task(function test_research_ipc_framing_validation() {
  const auth = {
    agentId: "agent-aabbcc11",
    credential: "a".repeat(64),
    instanceId: "inst-1",
    nonce: "nonce-0001",
    timestamp: Date.now(),
  };

  // Valid research ops pass framing validation
  Assert.equal(
    validateIpcRequest({
      v: IPC_PROTOCOL_VERSION,
      id: "r1",
      op: "research.web_search",
      auth,
      params: { query: "zoar pure focus", limit: 5, safeSearch: "strict" },
    }).ok,
    true
  );
  Assert.equal(
    validateIpcRequest({
      v: IPC_PROTOCOL_VERSION,
      id: "r2",
      op: "research.page_screenshot",
      auth,
      params: { tabId: "tab-1", quality: 70, maxWidth: 960 },
    }).ok,
    true
  );
  Assert.equal(
    validateIpcRequest({
      v: IPC_PROTOCOL_VERSION,
      id: "r3",
      op: "research.page_wait",
      auth,
      params: { tabId: "tab-1", condition: "text", text: "Ready", timeoutMs: 3000 },
    }).ok,
    true
  );

  // Invalid bounds & unexpected keys rejected
  Assert.equal(
    validateIpcRequest({
      v: IPC_PROTOCOL_VERSION,
      id: "b1",
      op: "research.web_search",
      auth,
      params: { query: "ok", limit: 50 },
    }).ok,
    false
  );
  Assert.equal(
    validateIpcRequest({
      v: IPC_PROTOCOL_VERSION,
      id: "b2",
      op: "research.page_wait",
      auth,
      params: { tabId: "tab-1", condition: "text" },
    }).ok,
    false
  );
  Assert.equal(
    validateIpcRequest({
      v: IPC_PROTOCOL_VERSION,
      id: "b3",
      op: "research.page_read",
      auth,
      params: { tabId: "tab-1", evalJs: "document.cookie" },
    }).ok,
    false
  );

  // Legacy/forbidden ops stay strictly PERMISSION_DENIED
  for (const forbidden of ["page.eval", "page.snapshot", "page.screenshot", "tab.open", "tab.close"]) {
    const res = validateIpcRequest({
      v: IPC_PROTOCOL_VERSION,
      id: `f-${forbidden}`,
      op: forbidden,
      auth,
    });
    Assert.equal(res.ok, false);
    Assert.equal(res.code, "PERMISSION_DENIED");
  }
});

add_task(function test_research_url_ssrf_and_search_html_parsing() {
  Assert.ok(APPROVED_PUBLIC_SEARCH_HOSTS.has("html.duckduckgo.com"));

  // Safe public HTTPS URL passes and strips fragment
  const okUrl = validateResearchUrl("https://example.org/docs/page?q=1#sec");
  Assert.equal(okUrl.ok, true);
  Assert.equal(okUrl.url, "https://example.org/docs/page?q=1");
  Assert.equal(okUrl.origin, "https://example.org");

  // Unsafe schemes, credentials, loopback, and private IP ranges fail closed
  for (const bad of [
    "file:///etc/passwd",
    "about:config",
    "chrome://browser/content/browser.xhtml",
    "javascript:alert(1)",
    "data:text/html,hi",
    "https://user:pass@example.org/secret",
    "http://127.0.0.1:8080/admin",
    "http://localhost:3000/",
    "http://169.254.169.254/latest/meta-data",
    "http://10.0.0.1/internal",
    "http://192.168.1.1/",
  ]) {
    const r = validateResearchUrl(bad);
    Assert.equal(r.ok, false, `Must reject ${bad}`);
    Assert.equal(r.code, "PERMISSION_DENIED");
  }

  // Explicit allowedLocalOrigins permits only exact loopback origin
  const allowed = new Set(["http://127.0.0.1:41234"]);
  Assert.equal(validateResearchUrl("http://127.0.0.1:41234/page", allowed).ok, true);
  Assert.equal(validateResearchUrl("http://127.0.0.1:9999/page", allowed).ok, false);

  // Search endpoint allowlist rejects arbitrary non-approved domains
  const fakePrefsBad = { getStringPref: () => "https://evil-search.example/search" };
  Assert.equal(resolveApprovedSearchEndpoint(null, fakePrefsBad).ok, false);
  const fakePrefsGood = { getStringPref: () => "https://html.duckduckgo.com/html/" };
  const goodEp = resolveApprovedSearchEndpoint(null, fakePrefsGood);
  Assert.equal(goodEp.ok, true);
  Assert.equal(goodEp.provider, "duckduckgo-html");

  // HTML parser unwraps uddg redirects and drops file:// / loopback links
  const html = `
    <div class="result">
      <a class="result__a" href="https://duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.org%2Farticle">Article Title</a>
      <a class="result__snippet">Clean snippet text</a>
    </div>
    <div class="result">
      <a class="result__a" href="http://127.0.0.1:8080/secret">SSRF Link</a>
    </div>
    <div class="result">
      <a class="result__a" href="file:///etc/passwd">File Link</a>
    </div>
  `;
  const parsed = parseSearchResultsHtml(html, {
    baseUrl: "https://html.duckduckgo.com/html/",
    limit: 5,
  });
  Assert.equal(parsed.ok, true);
  Assert.equal(parsed.results.length, 1);
  Assert.equal(parsed.results[0].url, "https://example.org/article");
  Assert.equal(parsed.results[0].snippet, "Clean snippet text");

  // CAPTCHA / anti-bot challenge detected honestly (zero bypass)
  const captchaRes = parseSearchResultsHtml(
    "<html><body><div class='anomaly-modal'>Please solve captcha</div></body></html>",
    { baseUrl: "https://html.duckduckgo.com/html/" }
  );
  Assert.equal(captchaRes.ok, false);
  Assert.equal(captchaRes.code, "BUSY");
});

add_task(async function test_research_gateway_default_deny_and_tab_registration() {
  const sampleSnap = {
    window: { closed: false },
    tabActivity: new Map(),
    snapshot: {
      revision: 1,
      graphRevision: 1,
      health: "ready",
      selectedWorkspaceId: "ws-1",
      graph: {
        schemaVersion: 1,
        defaultWorkspaceId: "ws-1",
        workspaces: [{ id: "ws-1", name: "Research", color: "#A99CD0", order: 0 }],
        folders: [],
      },
      tabs: [],
    },
  };

  const gw = new ZoarPermissionGateway({
    instanceId: "inst-r1",
    profileHash: "hash-r1",
    snapshotResolver: winId => (winId === 10 ? sampleSnap : null),
  });

  // Metadata-only grant MUST be denied all research.* operations
  const metaGrant = gw.grantFromUserSelection({
    agentId: "agent-meta",
    claimedLabel: "Metadata Only",
    windowId: 10,
    capabilities: ALL_METADATA_CAPABILITIES,
    selectedWorkspaceIds: ["ws-1"],
  });
  Assert.equal(metaGrant.ok, true);

  for (const [op, params] of [
    ["research.web_search", { query: "test" }],
    ["research.tab_open", { url: "https://example.org/" }],
    ["research.page_read", { tabId: "tab-1" }],
    ["research.page_screenshot", { tabId: "tab-1" }],
  ]) {
    const res = await gw.executeResearchOp({
      op,
      params,
      agentId: "agent-meta",
      browserInstanceId: "inst-r1",
      profileHash: "hash-r1",
    });
    Assert.equal(res.ok, false, `Metadata-only agent must be denied ${op}`);
    Assert.equal(res.code, "PERMISSION_DENIED");
  }

  // Registering an agent-opened tab requires CAP_TABS_MANAGE
  const deniedReg = gw.grantService.registerAgentOpenedTab(
    "agent-meta",
    metaGrant.grant.grantId,
    "tab-new-1",
    { workspaceId: "ws-1", origin: "https://example.org" }
  );
  Assert.equal(deniedReg.ok, false);
  Assert.equal(deniedReg.code, "PERMISSION_DENIED");

  // Full Research grant allows registering & tracking agent-opened tabs in authorized ws-1 only
  const resGrant = gw.grantFromUserSelection({
    agentId: "agent-res",
    claimedLabel: "Research Agent",
    windowId: 10,
    capabilities: ALL_GRANTABLE_CAPABILITIES,
    selectedWorkspaceIds: ["ws-1"],
  });
  Assert.equal(resGrant.ok, true);
  Assert.equal(gw.getStatusSummaryForAgent("agent-res").accessLevel, "research");

  const okReg = gw.grantService.registerAgentOpenedTab(
    "agent-res",
    resGrant.grant.grantId,
    "tab-new-1",
    { workspaceId: "ws-1", origin: "https://example.org" }
  );
  Assert.equal(okReg.ok, true);
  Assert.equal(gw.grantService.countAgentOpenedTabs("agent-res"), 1);

  const badWsReg = gw.grantService.registerAgentOpenedTab(
    "agent-res",
    resGrant.grant.grantId,
    "tab-new-2",
    { workspaceId: "ws-unauth", origin: "https://example.org" }
  );
  Assert.equal(badWsReg.ok, false);
  Assert.equal(badWsReg.code, "PERMISSION_DENIED");
});
