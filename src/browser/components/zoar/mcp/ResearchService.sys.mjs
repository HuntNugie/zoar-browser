/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Parent-process Zoar MCP Research & Page Understanding Engine (M6-02A).
 *
 * Implements real browser operations for the 11 M6-02A tools:
 * - Research & navigation: web_search, tab_open, tab_switch, tab_close
 * - Page understanding:    page_read, page_search, page_links, page_screenshot, page_extract
 * - Dynamic content:       page_scroll, page_wait
 *
 * Security & privacy invariants:
 * - Default-deny: every operation requires an active, non-expired grant with the
 *   specific M6-02A capability verified in ZoarPermissionGateway.
 * - Strict Private Browsing exclusion: private windows and private tabs are
 *   never queried, opened, switched, closed, or captured.
 * - Strict URL & scheme protection: ONLY http: and https: URLs without embedded
 *   credentials are permitted. Internal chrome/about/resource/file/data/javascript
 *   schemes and loopback/private-network hosts are blocked unless explicitly
 *   allowlisted in the grant's controlled allowedLocalOrigins.
 * - Dedicated ZoarMcpPage JSWindowActor (matches http/https top-level frames only,
 *   allFrames: false): zero eval(), zero arbitrary JS execution, zero DOM mutation,
 *   zero cookie/storage access, and sensitive form/hidden-content redaction.
 * - Lazy-loading preservation: NEVER silently wakes unloaded/pending tabs when
 *   reading content; returns TARGET_STALE unless the tab is already loaded.
 * - Bounded outputs suitable for AI context windows and strict 64 KiB IPC frames.
 */

import { setTimeout, clearTimeout } from "resource://gre/modules/Timer.sys.mjs";
import {
  isLocalOrPrivateHost,
  sanitizeMetadataText,
  sanitizeMetadataUrl,
} from "moz-src:///browser/components/zoar/mcp/MetadataProjection.sys.mjs";
import {
  TAB_METADATA_KEY,
  parseTabMetadata,
} from "moz-src:///browser/components/zoar/session/TabMetadata.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
  SessionStore: "resource:///modules/sessionstore/SessionStore.sys.mjs",
  ZoarWindow: "moz-src:///browser/components/zoar/ZoarWindow.sys.mjs",
});

export const SEARCH_ENDPOINT_PREF = "zoar.mcp.search.endpoint";
export const DEFAULT_SEARCH_ENDPOINT = "https://html.duckduckgo.com/html/";
export const APPROVED_PUBLIC_SEARCH_HOSTS = Object.freeze(
  new Set(["html.duckduckgo.com", "lite.duckduckgo.com"])
);
export const MAX_AGENT_OPENED_TABS = 10;

const MAX_SEARCH_HTML_BYTES = 512 * 1024;
const MAX_SCREENSHOT_BASE64_LEN = 54_000; // Fits cleanly under 64 KiB IPC frame cap with JSON envelope.
const UNIFORM_TAB_NOT_FOUND_MSG =
  "Requested tab is not available within the authorized scope.";

let pageActorRegistered = false;

export function ensureZoarMcpPageActorRegistered() {
  if (pageActorRegistered) {
    return true;
  }
  try {
    ChromeUtils.registerWindowActor("ZoarMcpPageActor", {
      parent: {
        esModuleURI:
          "moz-src:///browser/components/zoar/mcp/ZoarMcpPageActorParent.sys.mjs",
      },
      child: {
        esModuleURI:
          "moz-src:///browser/components/zoar/mcp/ZoarMcpPageActorChild.sys.mjs",
      },
      allFrames: false,
      matches: ["http://*/*", "https://*/*"],
    });
    pageActorRegistered = true;
    return true;
  } catch (err) {
    // Already registered in this process is safe.
    if (String(err?.message || err).includes("already registered")) {
      pageActorRegistered = true;
      return true;
    }
    return false;
  }
}

/**
 * Validates an HTTP(S) URL for research navigation, search, or page access.
 * Strips hash fragments and rejects embedded credentials, internal schemes,
 * and private/local hosts unless explicitly in allowedLocalOrigins.
 */
export function validateResearchUrl(rawUrl, allowedLocalOrigins = null) {
  if (typeof rawUrl !== "string" || rawUrl.trim().length === 0) {
    return { ok: false, code: "INVALID_INPUT", message: "URL must not be empty." };
  }
  const trimmed = rawUrl.trim();
  if (trimmed.length > 2048) {
    return {
      ok: false,
      code: "INVALID_INPUT",
      message: "URL exceeds maximum allowed length.",
    };
  }
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, code: "INVALID_INPUT", message: "Malformed URL." };
  }
  const proto = parsed.protocol.toLowerCase();
  if (proto !== "http:" && proto !== "https:") {
    return {
      ok: false,
      code: "PERMISSION_DENIED",
      message: "Only http and https URLs are permitted for research operations.",
    };
  }
  if (parsed.username || parsed.password) {
    return {
      ok: false,
      code: "PERMISSION_DENIED",
      message: "URLs containing embedded credentials are not permitted.",
    };
  }
  const origin = parsed.origin;
  if (!origin || origin === "null") {
    return { ok: false, code: "INVALID_INPUT", message: "URL has no valid origin." };
  }
  if (isLocalOrPrivateHost(parsed.hostname)) {
    const allowed = Boolean(
      allowedLocalOrigins &&
        typeof allowedLocalOrigins.has === "function" &&
        allowedLocalOrigins.has(origin)
    );
    if (!allowed) {
      return {
        ok: false,
        code: "PERMISSION_DENIED",
        message: "Local and private-network URLs are blocked by Zoar MCP security policy.",
      };
    }
  }

  parsed.hash = "";
  return {
    ok: true,
    url: parsed.href,
    origin,
    hostname: parsed.hostname.toLowerCase(),
  };
}

/**
 * Resolves and validates the configured search provider endpoint.
 * Only approved public HTTPS search hosts OR origins explicitly in
 * grant.allowedLocalOrigins are permitted (fail closed otherwise).
 */
export function resolveApprovedSearchEndpoint(allowedLocalOrigins = null, prefs = Services.prefs) {
  let raw = DEFAULT_SEARCH_ENDPOINT;
  try {
    const configured = prefs.getStringPref(SEARCH_ENDPOINT_PREF, "").trim();
    if (configured) {
      raw = configured;
    }
  } catch {
    raw = DEFAULT_SEARCH_ENDPOINT;
  }

  const check = validateResearchUrl(raw, allowedLocalOrigins);
  if (!check.ok) {
    return {
      ok: false,
      code: "PERMISSION_DENIED",
      message: "Configured search provider endpoint is not permitted.",
    };
  }
  const isApprovedPublic =
    check.url.startsWith("https://") &&
    APPROVED_PUBLIC_SEARCH_HOSTS.has(check.hostname);
  const isAllowedLocal = Boolean(
    allowedLocalOrigins &&
      typeof allowedLocalOrigins.has === "function" &&
      allowedLocalOrigins.has(check.origin)
  );
  if (!isApprovedPublic && !isAllowedLocal) {
    return {
      ok: false,
      code: "PERMISSION_DENIED",
      message: "Search endpoint host is not an approved Zoar search provider.",
    };
  }
  return {
    ok: true,
    endpointUrl: check.url,
    provider: isApprovedPublic ? "duckduckgo-html" : "local-test-search",
  };
}

function unwrapSearchResultHref(rawHref, baseUrl) {
  if (typeof rawHref !== "string" || !rawHref.trim()) {
    return null;
  }
  let resolved;
  try {
    resolved = new URL(rawHref.trim(), baseUrl);
  } catch {
    return null;
  }
  // Unwrap DuckDuckGo redirect links (/l/?uddg=https%3A%2F%2F...) cleanly.
  const uddg = resolved.searchParams.get("uddg");
  if (uddg) {
    return uddg;
  }
  return resolved.href;
}

/**
 * Parses real HTML search results cleanly using inert DOMParser (zero script execution).
 */
export function parseSearchResultsHtml(html, { baseUrl, limit = 8, allowedLocalOrigins = null } = {}) {
  const safeLimit = Math.min(10, Math.max(1, Number(limit) || 8));
  const lowered = html.toLowerCase();
  // Detect anti-bot / CAPTCHA pages honestly without ever attempting bypass.
  if (
    lowered.includes("anomaly-modal") ||
    lowered.includes("g-recaptcha") ||
    lowered.includes("hcaptcha") ||
    lowered.includes("cf-turnstile") ||
    (lowered.includes("captcha") && !lowered.includes("result__a") && !lowered.includes("data-result"))
  ) {
    return {
      ok: false,
      code: "BUSY",
      message:
        "Search provider returned an anti-bot verification challenge. Zoar MCP does not bypass CAPTCHAs.",
    };
  }

  const parser = new DOMParser();
  const doc = parser.parseFromString(html, "text/html");
  const results = [];
  const seenUrls = new Set();

  // 1. DuckDuckGo HTML structure (.result) or structured local fixture (<article data-result>)
  const containers = [
    ...doc.querySelectorAll("article[data-result], .result, .results_links"),
  ];
  for (const node of containers) {
    if (results.length >= safeLimit) {
      break;
    }
    if (node.classList?.contains("result--ad")) {
      continue;
    }
    const linkEl =
      node.querySelector("a.result__a, a[data-result-url], h2 a[href], h3 a[href], a[href]");
    if (!linkEl) {
      continue;
    }
    const candidateHref = unwrapSearchResultHref(linkEl.getAttribute("href"), baseUrl);
    const valid = validateResearchUrl(candidateHref, allowedLocalOrigins);
    if (!valid.ok || seenUrls.has(valid.url)) {
      continue;
    }
    const title = sanitizeMetadataText(linkEl.textContent || "", 180);
    if (!title) {
      continue;
    }
    const snippetEl = node.querySelector(
      ".result__snippet, [data-result-snippet], p"
    );
    const snippet = sanitizeMetadataText(snippetEl?.textContent || "", 320);
    seenUrls.add(valid.url);
    results.push({
      rank: results.length + 1,
      title,
      url: valid.url,
      origin: valid.origin,
      snippet,
    });
  }

  // 2. DuckDuckGo Lite table fallback (.result-link)
  if (results.length === 0) {
    const liteLinks = [...doc.querySelectorAll("a.result-link")];
    for (const linkEl of liteLinks) {
      if (results.length >= safeLimit) {
        break;
      }
      const candidateHref = unwrapSearchResultHref(linkEl.getAttribute("href"), baseUrl);
      const valid = validateResearchUrl(candidateHref, allowedLocalOrigins);
      if (!valid.ok || seenUrls.has(valid.url)) {
        continue;
      }
      const title = sanitizeMetadataText(linkEl.textContent || "", 180);
      if (!title) {
        continue;
      }
      seenUrls.add(valid.url);
      results.push({
        rank: results.length + 1,
        title,
        url: valid.url,
        origin: valid.origin,
        snippet: "",
      });
    }
  }

  return { ok: true, results };
}

/**
 * Executes a real web search through the approved search provider using
 * credential-free parent-process fetch (zero cookies, zero user tracking).
 */
export async function executeWebSearch({
  query,
  limit = 5,
  safeSearch = "moderate",
  grant,
  signal = null,
  prefs = Services.prefs,
}) {
  const endpoint = resolveApprovedSearchEndpoint(grant.allowedLocalOrigins, prefs);
  if (!endpoint.ok) {
    return endpoint;
  }

  const reqUrl = new URL(endpoint.endpointUrl);
  reqUrl.searchParams.set("q", query);
  if (endpoint.provider === "duckduckgo-html") {
    // DuckDuckGo safe search parameter: kp=1 (strict), kp=-1 (moderate)
    reqUrl.searchParams.set("kp", safeSearch === "strict" ? "1" : "-1");
  } else {
    reqUrl.searchParams.set("safeSearch", safeSearch);
  }

  let resp;
  try {
    resp = await fetch(reqUrl.href, {
      method: "GET",
      credentials: "omit",
      referrerPolicy: "no-referrer",
      redirect: "follow",
      headers: {
        Accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.1",
      },
      ...(signal ? { signal } : {}),
    });
  } catch (err) {
    if (signal?.aborted || err?.name === "AbortError") {
      return {
        ok: false,
        code: "CANCELLED",
        message: "Web search cancelled.",
      };
    }
    return {
      ok: false,
      code: "INTERNAL_ERROR",
      message: "Web search request failed to reach the approved search provider.",
    };
  }

  if (resp.status === 202 || resp.status === 403 || resp.status === 429) {
    return {
      ok: false,
      code: "BUSY",
      message:
        "Search provider rate-limited or challenged the request. Try again later.",
    };
  }
  if (!resp.ok) {
    return {
      ok: false,
      code: "INTERNAL_ERROR",
      message: `Search provider returned HTTP ${resp.status}.`,
    };
  }

  let html;
  try {
    const buf = await resp.arrayBuffer();
    if (buf.byteLength > MAX_SEARCH_HTML_BYTES) {
      html = new TextDecoder("utf-8").decode(
        new Uint8Array(buf, 0, MAX_SEARCH_HTML_BYTES)
      );
    } else {
      html = new TextDecoder("utf-8").decode(buf);
    }
  } catch {
    return {
      ok: false,
      code: "INTERNAL_ERROR",
      message: "Failed to read search provider response.",
    };
  }

  const parsed = parseSearchResultsHtml(html, {
    baseUrl: resp.url || reqUrl.href,
    limit,
    allowedLocalOrigins: grant.allowedLocalOrigins,
  });
  if (!parsed.ok) {
    return parsed;
  }

  return {
    ok: true,
    result: {
      mode: "ipc",
      provider: endpoint.provider,
      query,
      results: parsed.results,
      total: parsed.results.length,
      fetchedAt: new Date().toISOString(),
      untrustedContent: true,
    },
  };
}

function readPersistentTabId(tab) {
  try {
    const raw = lazy.SessionStore.getCustomTabValue(tab, TAB_METADATA_KEY);
    const parsed = parseTabMetadata(raw);
    return parsed.status === "valid" ? parsed.id : null;
  } catch {
    return null;
  }
}

/**
 * Finds the native MozTabbrowserTab corresponding to a snapshot tab entry.
 */
function findNativeTabByPersistentId(win, persistentId) {
  if (!win || win.closed || !win.gBrowser?.tabs) {
    return null;
  }
  for (const tab of win.gBrowser.tabs) {
    if (readPersistentTabId(tab) === persistentId) {
      return tab;
    }
  }
  return null;
}

/**
 * Verifies a tabId strictly against grant scope, workspace membership, origin
 * pinning, non-private window state, and resolves its live native tab.
 * Uses uniform NOT_FOUND on out-of-scope or nonexistent tabs (zero oracle).
 */
function resolveAuthorizedLiveTab({ win, snapshot, grant, tabId }) {
  if (!win || win.closed || lazy.PrivateBrowsingUtils.isWindowPrivate(win)) {
    return {
      ok: false,
      code: "PERMISSION_DENIED",
      message: "Authorized normal browser window is unavailable.",
    };
  }

  const pinned = grant.authorizedTabs.get(tabId);
  if (!pinned) {
    return {
      ok: false,
      code: "NOT_FOUND",
      message: UNIFORM_TAB_NOT_FOUND_MSG,
    };
  }

  const snapTab = (snapshot?.tabs ?? []).find(t => t.persistentId === tabId);
  if (!snapTab || !snapTab.membership?.workspaceId) {
    return {
      ok: false,
      code: "NOT_FOUND",
      message: UNIFORM_TAB_NOT_FOUND_MSG,
    };
  }

  const currentWsId = snapTab.membership.workspaceId;
  if (currentWsId !== pinned.workspaceId || !grant.workspaceIds.has(currentWsId)) {
    return {
      ok: false,
      code: "NOT_FOUND",
      message: UNIFORM_TAB_NOT_FOUND_MSG,
    };
  }

  const sanitized = sanitizeMetadataUrl(snapTab.url, grant.allowedLocalOrigins);
  if (sanitized.origin !== pinned.origin) {
    return {
      ok: false,
      code: "NOT_FOUND",
      message: UNIFORM_TAB_NOT_FOUND_MSG,
    };
  }

  const nativeTab = findNativeTabByPersistentId(win, tabId);
  if (!nativeTab || nativeTab.closing) {
    return {
      ok: false,
      code: "NOT_FOUND",
      message: UNIFORM_TAB_NOT_FOUND_MSG,
    };
  }

  return {
    ok: true,
    nativeTab,
    snapTab,
    workspaceId: currentWsId,
    pinned,
    sanitized,
  };
}

function isTabUnloadedOrPending(nativeTab) {
  return Boolean(
    !nativeTab ||
      nativeTab.hasAttribute("pending") ||
      !nativeTab.linkedPanel ||
      !nativeTab.linkedBrowser
  );
}

async function waitForBrowserInitialLoad(browser, { timeoutMs = 10_000, signal = null } = {}) {
  if (!browser) {
    return;
  }
  const currentSpec = browser.currentURI?.spec || "";
  if (
    currentSpec &&
    currentSpec !== "about:blank" &&
    !browser.webProgress?.isLoadingDocument
  ) {
    return;
  }

  await new Promise(resolve => {
    let settled = false;
    let timer = null;
    const finish = () => {
      if (settled) {
        return;
      }
      settled = true;
      if (timer !== null) {
        clearTimeout(timer);
      }
      try {
        browser.webProgress?.removeProgressListener(listener);
      } catch {
        // Ignore if browser already torn down.
      }
      signal?.removeEventListener("abort", finish);
      resolve();
    };

    const listener = {
      QueryInterface: ChromeUtils.generateQI([
        "nsIWebProgressListener",
        "nsISupportsWeakReference",
      ]),
      onStateChange(webProgress, _request, stateFlags) {
        if (!webProgress.isTopLevel) {
          return;
        }
        const isStop = Boolean(
          stateFlags & Ci.nsIWebProgressListener.STATE_STOP
        );
        const isDoc = Boolean(
          stateFlags & Ci.nsIWebProgressListener.STATE_IS_DOCUMENT
        );
        const spec = browser.currentURI?.spec || "";
        if (isStop && isDoc && spec && spec !== "about:blank") {
          finish();
        }
      },
    };

    try {
      browser.webProgress?.addProgressListener(
        listener,
        Ci.nsIWebProgress.NOTIFY_STATE_DOCUMENT
      );
    } catch {
      finish();
      return;
    }

    signal?.addEventListener("abort", finish, { once: true });
    timer = setTimeout(finish, timeoutMs);
  });
}

async function waitForPersistentTabId(win, nativeTab, commands, { timeoutMs = 3_000, signal = null } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (signal?.aborted || win.closed || nativeTab.closing) {
      return null;
    }
    try {
      await commands.reconcile();
      const id = readPersistentTabId(nativeTab);
      if (id) {
        const snap = commands.getSnapshot();
        if (snap?.tabs?.some(t => t.persistentId === id)) {
          return id;
        }
      }
    } catch {
      // Wait for TabIdentityManager reconciliation.
    }
    await new Promise(r => setTimeout(r, 40));
  }
  return null;
}

/**
 * Opens a real research tab inside an authorized workspace and registers it
 * into the agent's active grant scope (capped at MAX_AGENT_OPENED_TABS).
 */
export async function executeTabOpen({
  url,
  workspaceId,
  active = false,
  waitForLoad = true,
  win,
  snapshot,
  grant,
  grantService,
  signal = null,
}) {
  if (!win || win.closed || lazy.PrivateBrowsingUtils.isWindowPrivate(win)) {
    return {
      ok: false,
      code: "PERMISSION_DENIED",
      message: "Authorized normal browser window is unavailable.",
    };
  }

  const safe = validateResearchUrl(url, grant.allowedLocalOrigins);
  if (!safe.ok) {
    return safe;
  }

  const commands = lazy.ZoarWindow.getCommands(win);
  if (!commands) {
    return {
      ok: false,
      code: "INTERNAL_ERROR",
      message: "Zoar workspace commands unavailable for this window.",
    };
  }

  let targetWsId = workspaceId;
  if (targetWsId) {
    if (!grant.workspaceIds.has(targetWsId)) {
      return {
        ok: false,
        code: "PERMISSION_DENIED",
        message: "Requested workspace is not within the authorized scope.",
      };
    }
  } else if (
    snapshot?.selectedWorkspaceId &&
    grant.workspaceIds.has(snapshot.selectedWorkspaceId)
  ) {
    targetWsId = snapshot.selectedWorkspaceId;
  } else {
    targetWsId = grant.workspaceIds.values().next().value ?? null;
  }
  if (!targetWsId) {
    return {
      ok: false,
      code: "PERMISSION_DENIED",
      message: "No authorized workspace is available to open a research tab.",
    };
  }

  if (grantService.countAgentOpenedTabs(grant.agentId) >= MAX_AGENT_OPENED_TABS) {
    return {
      ok: false,
      code: "BUSY",
      message: `Maximum agent-opened research tabs (${MAX_AGENT_OPENED_TABS}) reached for this grant. Close an existing research tab first.`,
    };
  }

  let nativeTab;
  try {
    nativeTab = win.gBrowser.addTab(safe.url, {
      triggeringPrincipal: Services.scriptSecurityManager.createNullPrincipal({}),
      inBackground: !active,
      skipAnimation: true,
    });
  } catch {
    return {
      ok: false,
      code: "INTERNAL_ERROR",
      message: "Failed to open browser tab.",
    };
  }

  const persistentId = await waitForPersistentTabId(win, nativeTab, commands, {
    timeoutMs: 3_000,
    signal,
  });
  if (!persistentId || signal?.aborted) {
    try {
      win.gBrowser.removeTab(nativeTab);
    } catch {
      // Ignore cleanup errors.
    }
    return {
      ok: false,
      code: signal?.aborted ? "CANCELLED" : "INTERNAL_ERROR",
      message: signal?.aborted
        ? "Tab creation cancelled."
        : "Unable to bind persistent tab identity.",
    };
  }

  // Ensure tab belongs to targetWsId in the Zoar workspace graph.
  const latestSnap = commands.getSnapshot();
  const curTab = latestSnap?.tabs?.find(t => t.persistentId === persistentId);
  if (curTab && curTab.membership?.workspaceId !== targetWsId) {
    await commands.execute({
      type: "tab.move",
      tabId: persistentId,
      workspaceId: targetWsId,
      folderId: null,
      expectedRevision: latestSnap.graphRevision,
    });
    await commands.reconcile();
  }

  if (active) {
    const snapBeforeSel = commands.getSnapshot();
    if (snapBeforeSel?.selectedWorkspaceId !== targetWsId) {
      await commands.execute({
        type: "workspace.select",
        workspaceId: targetWsId,
        expectedRevision: snapBeforeSel.graphRevision,
      });
    }
    win.gBrowser.selectedTab = nativeTab;
  }

  if (waitForLoad !== false) {
    await waitForBrowserInitialLoad(nativeTab.linkedBrowser, {
      timeoutMs: 10_000,
      signal,
    });
    await commands.reconcile();
  }

  if (signal?.aborted || nativeTab.closing) {
    try {
      if (!nativeTab.closing) {
        win.gBrowser.removeTab(nativeTab);
      }
    } catch {
      // Ignore.
    }
    return {
      ok: false,
      code: "CANCELLED",
      message: "Tab open cancelled before completion.",
    };
  }

  // Re-validate final URL after any HTTP redirect (defends against redirect to local/internal!).
  const finalSpec = nativeTab.linkedBrowser?.currentURI?.spec || safe.url;
  const finalSafe =
    finalSpec === "about:blank"
      ? safe
      : validateResearchUrl(finalSpec, grant.allowedLocalOrigins);
  if (!finalSafe.ok) {
    try {
      win.gBrowser.removeTab(nativeTab);
    } catch {
      // Ignore.
    }
    return {
      ok: false,
      code: "PERMISSION_DENIED",
      message:
        "Opened tab redirected to a disallowed or local-network URL and was closed.",
    };
  }

  const registered = grantService.registerAgentOpenedTab(
    grant.agentId,
    grant.grantId,
    persistentId,
    {
      workspaceId: targetWsId,
      origin: finalSafe.origin,
    }
  );
  if (!registered.ok) {
    try {
      win.gBrowser.removeTab(nativeTab);
    } catch {
      // Ignore.
    }
    return registered;
  }

  return {
    ok: true,
    result: {
      mode: "ipc",
      tabId: persistentId,
      workspaceId: targetWsId,
      url: finalSafe.url,
      origin: finalSafe.origin,
      title:
        sanitizeMetadataText(
          nativeTab.label || nativeTab.linkedBrowser?.contentTitle || finalSafe.origin,
          160
        ) || finalSafe.origin,
      active: Boolean(nativeTab.selected),
      agentOpened: true,
    },
  };
}

/**
 * Switches focus to an authorized tab in its authorized workspace.
 */
export async function executeTabSwitch({ tabId, win, snapshot, grant }) {
  const resolved = resolveAuthorizedLiveTab({ win, snapshot, grant, tabId });
  if (!resolved.ok) {
    return resolved;
  }
  const commands = lazy.ZoarWindow.getCommands(win);
  if (commands && snapshot?.selectedWorkspaceId !== resolved.workspaceId) {
    await commands.execute({
      type: "workspace.select",
      workspaceId: resolved.workspaceId,
      expectedRevision: snapshot.graphRevision,
    });
  }
  win.gBrowser.selectedTab = resolved.nativeTab;
  await commands?.reconcile();

  return {
    ok: true,
    result: {
      mode: "ipc",
      tabId,
      workspaceId: resolved.workspaceId,
      title:
        sanitizeMetadataText(
          resolved.nativeTab.label || resolved.snapTab.title || resolved.sanitized.origin,
          160
        ) || resolved.sanitized.origin,
      origin: resolved.sanitized.origin,
      selected: true,
    },
  };
}

/**
 * Closes an authorized non-pinned tab (never closes the last browser tab).
 */
export async function executeTabClose({
  tabId,
  win,
  snapshot,
  grant,
  grantService,
}) {
  const resolved = resolveAuthorizedLiveTab({ win, snapshot, grant, tabId });
  if (!resolved.ok) {
    return resolved;
  }
  if (resolved.nativeTab.pinned) {
    return {
      ok: false,
      code: "PERMISSION_DENIED",
      message: "Pinned tabs cannot be closed by MCP agents.",
    };
  }
  const liveTabs = [...win.gBrowser.tabs].filter(t => !t.closing);
  if (liveTabs.length <= 1) {
    return {
      ok: false,
      code: "PERMISSION_DENIED",
      message: "Cannot close the last remaining browser tab.",
    };
  }

  win.gBrowser.removeTab(resolved.nativeTab);
  grantService.unregisterAgentOpenedTab(grant.agentId, grant.grantId, tabId);
  const commands = lazy.ZoarWindow.getCommands(win);
  await commands?.reconcile();

  return {
    ok: true,
    result: {
      mode: "ipc",
      tabId,
      closed: true,
    },
  };
}

/**
 * Executes a privileged ZoarMcpPage JSWindowActor query on an authorized loaded tab.
 */
async function queryAuthorizedPageActor({
  tabId,
  actorMessage,
  actorData,
  win,
  snapshot,
  grant,
}) {
  const resolved = resolveAuthorizedLiveTab({ win, snapshot, grant, tabId });
  if (!resolved.ok) {
    return resolved;
  }

  if (isTabUnloadedOrPending(resolved.nativeTab)) {
    return {
      ok: false,
      code: "TARGET_STALE",
      message:
        "Authorized tab is currently unloaded. Switch to the tab first before reading its content.",
    };
  }

  const browser = resolved.nativeTab.linkedBrowser;
  const liveSpec = browser?.currentURI?.spec || "";
  const safeUrl = validateResearchUrl(liveSpec, grant.allowedLocalOrigins);
  if (!safeUrl.ok) {
    return {
      ok: false,
      code: "PERMISSION_DENIED",
      message: "This page scheme or origin is protected from MCP content reading.",
    };
  }
  if (safeUrl.origin !== resolved.pinned.origin) {
    return {
      ok: false,
      code: "NOT_FOUND",
      message: UNIFORM_TAB_NOT_FOUND_MSG,
    };
  }

  if (!ensureZoarMcpPageActorRegistered()) {
    return {
      ok: false,
      code: "INTERNAL_ERROR",
      message: "Zoar MCP page reader actor is unavailable.",
    };
  }

  const windowGlobal = browser.browsingContext?.currentWindowGlobal;
  if (!windowGlobal) {
    return {
      ok: false,
      code: "TARGET_STALE",
      message: "Page content context is not ready yet.",
    };
  }

  let actorResp;
  try {
    const actor = windowGlobal.getActor("ZoarMcpPageActor");
    actorResp = await actor.sendQuery(actorMessage, actorData);
  } catch {
    return {
      ok: false,
      code: "TARGET_STALE",
      message: "Page content could not be read (document navigated or unavailable).",
    };
  }

  if (!actorResp || actorResp.ok !== true) {
    return {
      ok: false,
      code: actorResp?.code || "INTERNAL_ERROR",
      message: actorResp?.message || "Page operation failed.",
    };
  }

  return {
    ok: true,
    safeUrl,
    data: actorResp.data,
    resolved,
  };
}

export async function executePageRead({
  tabId,
  maxChars,
  includeHeadings,
  win,
  snapshot,
  grant,
}) {
  const res = await queryAuthorizedPageActor({
    tabId,
    actorMessage: "ZoarMcpPage:Read",
    actorData: { maxChars, includeHeadings },
    win,
    snapshot,
    grant,
  });
  if (!res.ok) {
    return res;
  }
  return {
    ok: true,
    result: {
      mode: "ipc",
      tabId,
      url: res.safeUrl.url,
      origin: res.safeUrl.origin,
      ...res.data,
      capturedAt: new Date().toISOString(),
      untrustedContent: true,
    },
  };
}

export async function executePageSearch({
  tabId,
  query,
  caseSensitive,
  maxMatches,
  win,
  snapshot,
  grant,
}) {
  const res = await queryAuthorizedPageActor({
    tabId,
    actorMessage: "ZoarMcpPage:Search",
    actorData: { query, caseSensitive, maxMatches },
    win,
    snapshot,
    grant,
  });
  if (!res.ok) {
    return res;
  }
  return {
    ok: true,
    result: {
      mode: "ipc",
      tabId,
      url: res.safeUrl.url,
      origin: res.safeUrl.origin,
      query,
      ...res.data,
      untrustedContent: true,
    },
  };
}

export async function executePageLinks({
  tabId,
  filter,
  sameOriginOnly,
  limit,
  win,
  snapshot,
  grant,
}) {
  const res = await queryAuthorizedPageActor({
    tabId,
    actorMessage: "ZoarMcpPage:Links",
    actorData: { filter, sameOriginOnly, limit },
    win,
    snapshot,
    grant,
  });
  if (!res.ok) {
    return res;
  }
  // Parent-process defense-in-depth: filter out any links pointing to disallowed private/local origins.
  const safeLinks = [];
  for (const link of res.data.links ?? []) {
    const check = validateResearchUrl(link.url, grant.allowedLocalOrigins);
    if (check.ok) {
      safeLinks.push({
        text: sanitizeMetadataText(link.text || check.origin, 140) || check.origin,
        url: check.url,
        origin: check.origin,
        isExternal: Boolean(link.isExternal),
      });
    }
  }
  return {
    ok: true,
    result: {
      mode: "ipc",
      tabId,
      url: res.safeUrl.url,
      origin: res.safeUrl.origin,
      links: safeLinks,
      total: safeLinks.length,
      truncated: Boolean(res.data.truncated),
      untrustedContent: true,
    },
  };
}

export async function executePageExtract({
  tabId,
  mode,
  maxItems,
  win,
  snapshot,
  grant,
}) {
  const res = await queryAuthorizedPageActor({
    tabId,
    actorMessage: "ZoarMcpPage:Extract",
    actorData: { mode, maxItems },
    win,
    snapshot,
    grant,
  });
  if (!res.ok) {
    return res;
  }
  return {
    ok: true,
    result: {
      mode: "ipc",
      tabId,
      url: res.safeUrl.url,
      origin: res.safeUrl.origin,
      ...res.data,
      capturedAt: new Date().toISOString(),
      untrustedContent: true,
    },
  };
}

export async function executePageScroll({
  tabId,
  direction,
  amountPx,
  win,
  snapshot,
  grant,
}) {
  const res = await queryAuthorizedPageActor({
    tabId,
    actorMessage: "ZoarMcpPage:Scroll",
    actorData: { direction, amountPx },
    win,
    snapshot,
    grant,
  });
  if (!res.ok) {
    return res;
  }
  return {
    ok: true,
    result: {
      mode: "ipc",
      tabId,
      ...res.data,
    },
  };
}

export async function executePageWait({
  tabId,
  condition,
  text,
  timeoutMs,
  win,
  snapshot,
  grant,
}) {
  const res = await queryAuthorizedPageActor({
    tabId,
    actorMessage: "ZoarMcpPage:Wait",
    actorData: { condition, text, timeoutMs },
    win,
    snapshot,
    grant,
  });
  if (!res.ok) {
    return res;
  }
  return {
    ok: true,
    result: {
      mode: "ipc",
      tabId,
      url: res.safeUrl.url,
      origin: res.safeUrl.origin,
      ...res.data,
    },
  };
}

/**
 * Captures a real compositor viewport screenshot of an authorized loaded tab
 * via Gecko's WindowGlobalParent.drawSnapshot() — never captures browser chrome,
 * private windows, or other applications, and fits strictly within the 64 KiB
 * local IPC frame boundary via adaptive JPEG compression.
 */
export async function executePageScreenshot({
  tabId,
  quality = 72,
  maxWidth = 960,
  win,
  snapshot,
  grant,
}) {
  const resolved = resolveAuthorizedLiveTab({ win, snapshot, grant, tabId });
  if (!resolved.ok) {
    return resolved;
  }
  if (isTabUnloadedOrPending(resolved.nativeTab)) {
    return {
      ok: false,
      code: "TARGET_STALE",
      message:
        "Authorized tab is currently unloaded. Switch to the tab first before capturing a screenshot.",
    };
  }

  const browser = resolved.nativeTab.linkedBrowser;
  const liveSpec = browser?.currentURI?.spec || "";
  const safeUrl = validateResearchUrl(liveSpec, grant.allowedLocalOrigins);
  if (!safeUrl.ok) {
    return {
      ok: false,
      code: "PERMISSION_DENIED",
      message: "This page scheme or origin cannot be captured by MCP tools.",
    };
  }
  if (safeUrl.origin !== resolved.pinned.origin) {
    return {
      ok: false,
      code: "NOT_FOUND",
      message: UNIFORM_TAB_NOT_FOUND_MSG,
    };
  }

  const windowGlobal = browser.browsingContext?.currentWindowGlobal;
  if (!windowGlobal || typeof windowGlobal.drawSnapshot !== "function") {
    return {
      ok: false,
      code: "TARGET_STALE",
      message: "Page compositor snapshot is not available for this tab.",
    };
  }

  const rect = browser.getBoundingClientRect();
  const cssW = Math.max(320, Math.round(rect.width || 1024));
  const cssH = Math.max(240, Math.round(rect.height || 720));
  const targetMaxW = Math.min(1280, Math.max(320, Number(maxWidth) || 960));
  const baseScale = Math.min(1, targetMaxW / cssW);

  let bitmap;
  try {
    bitmap = await windowGlobal.drawSnapshot(
      new win.DOMRect(0, 0, cssW, cssH),
      baseScale,
      "rgb(255, 255, 255)"
    );
  } catch {
    return {
      ok: false,
      code: "INTERNAL_ERROR",
      message: "Failed to capture compositor snapshot for authorized page.",
    };
  }

  try {
    const canvas = win.document.createElementNS(
      "http://www.w3.org/1999/xhtml",
      "canvas"
    );
    let drawW = Math.max(1, bitmap.width || Math.round(cssW * baseScale));
    let drawH = Math.max(1, bitmap.height || Math.round(cssH * baseScale));
    let q = Math.min(0.85, Math.max(0.3, (Number(quality) || 72) / 100));
    let dataBase64 = "";

    // Adaptive compression loop guarantees payload stays under MAX_IPC_FRAME_BYTES.
    for (let attempt = 0; attempt < 6; attempt++) {
      canvas.width = drawW;
      canvas.height = drawH;
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, drawW, drawH);
      ctx.drawImage(bitmap, 0, 0, drawW, drawH);
      const dataUrl = canvas.toDataURL("image/jpeg", q);
      const prefix = "data:image/jpeg;base64,";
      if (!dataUrl.startsWith(prefix)) {
        return {
          ok: false,
          code: "INTERNAL_ERROR",
          message: "Failed to encode JPEG screenshot.",
        };
      }
      dataBase64 = dataUrl.slice(prefix.length);
      if (dataBase64.length <= MAX_SCREENSHOT_BASE64_LEN) {
        break;
      }
      if (q > 0.4) {
        q = Math.max(0.32, q - 0.14);
      } else {
        drawW = Math.max(320, Math.round(drawW * 0.78));
        drawH = Math.max(180, Math.round(drawH * 0.78));
      }
    }

    if (!dataBase64 || dataBase64.length > MAX_SCREENSHOT_BASE64_LEN) {
      return {
        ok: false,
        code: "INVALID_INPUT",
        message: "Captured screenshot exceeds safe IPC frame size bound.",
      };
    }

    const approxBytes = Math.floor((dataBase64.length * 3) / 4);
    return {
      ok: true,
      result: {
        mode: "ipc",
        tabId,
        url: safeUrl.url,
        origin: safeUrl.origin,
        title:
          sanitizeMetadataText(
            resolved.nativeTab.label || resolved.snapTab.title || safeUrl.origin,
            160
          ) || safeUrl.origin,
        mimeType: "image/jpeg",
        width: drawW,
        height: drawH,
        byteLength: approxBytes,
        dataBase64,
        capturedAt: new Date().toISOString(),
        untrustedContent: true,
      },
    };
  } finally {
    try {
      bitmap?.close();
    } catch {
      // Ignore close error.
    }
  }
}
