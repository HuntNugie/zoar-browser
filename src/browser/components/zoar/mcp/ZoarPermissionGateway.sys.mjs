/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Parent-process Zoar Permission Gateway (M5-03).
 *
 * Orchestrates explicit user-controlled metadata permission grants and
 * read-only scoped metadata tool execution over existing Zoar domain services.
 *
 * Security invariants:
 * - Default-deny: an authenticated agent gets PERMISSION_DENIED on all metadata
 *   operations until the user explicitly approves a scoped session grant.
 * - Binds every grant strictly to one normal non-private browser window ID.
 * - Never falls back to Private Browsing or unauthorized windows.
 * - Revalidates grant validity & native window state immediately BEFORE releasing
 *   any metadata payload over IPC.
 */

import { MAX_IPC_FRAME_BYTES } from "moz-src:///browser/components/zoar/mcp/IpcFraming.sys.mjs";
import {
  capabilitiesToSupportedTools,
  hasResearchCapabilities,
  requiredCapabilityForOp,
} from "moz-src:///browser/components/zoar/mcp/CapabilityPolicy.sys.mjs";
import { MetadataGrantService } from "moz-src:///browser/components/zoar/mcp/MetadataGrantService.sys.mjs";
import {
  executePageExtract,
  executePageLinks,
  executePageRead,
  executePageScreenshot,
  executePageScroll,
  executePageSearch,
  executePageWait,
  executeTabClose,
  executeTabOpen,
  executeTabSwitch,
  executeWebSearch,
} from "moz-src:///browser/components/zoar/mcp/ResearchService.sys.mjs";
import {
  ScopedCursorRegistry,
  captureGrantScopeFromSnapshot,
  projectFolderList,
  projectTabGet,
  projectTabList,
  projectWorkspaceList,
  sanitizeMetadataText,
  sanitizeMetadataUrl,
} from "moz-src:///browser/components/zoar/mcp/MetadataProjection.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
  ZoarWindow: "moz-src:///browser/components/zoar/ZoarWindow.sys.mjs",
});

const utf8Encoder = new TextEncoder();
const MAX_METADATA_RESPONSE_BYTES = MAX_IPC_FRAME_BYTES - 1024;

export function getWindowOuterId(win) {
  try {
    return win?.docShell?.outerWindowID ?? win?.windowGlobalChild?.outerWindowId ?? null;
  } catch {
    return null;
  }
}

export function findNormalBrowserWindowById(windowId) {
  if (!windowId) {
    return null;
  }
  try {
    for (const win of Services.wm.getEnumerator("navigator:browser")) {
      if (win.closed || lazy.PrivateBrowsingUtils.isWindowPrivate(win)) {
        continue;
      }
      if (getWindowOuterId(win) === windowId) {
        return win;
      }
    }
  } catch {
    // Ignore in xpcshell.
  }
  return null;
}

export function defaultSnapshotResolver(windowId) {
  const win = findNormalBrowserWindowById(windowId);
  if (!win || win.closed || lazy.PrivateBrowsingUtils.isWindowPrivate(win)) {
    return null;
  }
  const commands = lazy.ZoarWindow.getCommands(win);
  if (!commands) {
    return null;
  }
  const snapshot = commands.getSnapshot();
  if (
    !snapshot ||
    !snapshot.graph ||
    (snapshot.health !== "ready" && snapshot.health !== "recovered")
  ) {
    return null;
  }
  return {
    window: win,
    snapshot,
    tabActivity: commands.getTabActivity(),
  };
}

export class ZoarPermissionGateway {
  #grantService;
  #cursorRegistry;
  #snapshotResolver;

  constructor({
    instanceId,
    profileHash,
    profileDir = "",
    defaultTtlMs = undefined,
    minTtlMs = undefined,
    maxTtlMs = undefined,
    promptTtlMs = undefined,
    now = undefined,
    onStateChange = null,
    snapshotResolver = defaultSnapshotResolver,
  }) {
    this.#grantService = new MetadataGrantService({
      instanceId,
      profileHash,
      profileDir,
      defaultTtlMs,
      minTtlMs,
      maxTtlMs,
      promptTtlMs,
      now,
      onStateChange,
    });
    this.#cursorRegistry = new ScopedCursorRegistry({ now });
    this.#snapshotResolver = snapshotResolver;
  }

  get grantService() {
    return this.#grantService;
  }

  get cursorRegistry() {
    return this.#cursorRegistry;
  }

  /**
   * Builds real, selectable workspace & tab options from an active normal window
   * to display in the native "Allow browser context" confirmation dialog.
   */
  getSelectableContextForWindow(windowId, allowedLocalOrigins = null) {
    const resolved = this.#snapshotResolver(windowId);
    if (!resolved) {
      return null;
    }
    const { snapshot } = resolved;
    const workspaces = (snapshot.graph.workspaces ?? [])
      .slice()
      .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
      .map(ws => {
        const wsTabs = (snapshot.tabs ?? []).filter(
          t => t.persistentId && t.membership?.workspaceId === ws.id
        );
        const wsFolders = (snapshot.graph.folders ?? []).filter(
          f => f.workspaceId === ws.id
        );
        return Object.freeze({
          workspaceId: ws.id,
          name: sanitizeMetadataText(ws.name, 80) || "Workspace",
          folderCount: wsFolders.length,
          tabCount: wsTabs.length,
          isDefault: ws.id === snapshot.graph.defaultWorkspaceId,
        });
      });

    const tabs = (snapshot.tabs ?? [])
      .filter(t => t.persistentId && t.membership?.workspaceId)
      .map(t => {
        const san = sanitizeMetadataUrl(t.url, allowedLocalOrigins);
        return Object.freeze({
          tabId: t.persistentId,
          workspaceId: t.membership.workspaceId,
          title:
            sanitizeMetadataText(t.title || san.origin, 100) || san.origin,
          origin: san.origin,
          pinned: Boolean(t.pinned),
          selected: Boolean(t.selected),
        });
      });

    return Object.freeze({
      windowId,
      workspaces: Object.freeze(workspaces),
      tabs: Object.freeze(tabs),
    });
  }

  /**
   * Issues an explicit metadata grant directly from trusted chrome UI (e.g.
   * Settings "Allow context" or native dialog approval), capturing the exact
   * real-object scope from the active normal window snapshot.
   */
  grantFromUserSelection({
    agentId,
    claimedLabel,
    windowId,
    capabilities,
    selectedWorkspaceIds,
    selectedTabIds = null,
    allowedLocalOrigins = [],
  }) {
    const resolved = this.#snapshotResolver(windowId);
    if (!resolved) {
      return {
        ok: false,
        code: "PERMISSION_DENIED",
        message: "Active normal Zoar browser window snapshot is unavailable.",
      };
    }

    const originSet = new Set(allowedLocalOrigins);
    const scope = captureGrantScopeFromSnapshot(resolved.snapshot, {
      selectedWorkspaceIds,
      selectedTabIds,
      allowedLocalOrigins: originSet,
    });
    if (!scope.ok) {
      return scope;
    }

    this.#cursorRegistry.clearForAgent(agentId);
    return this.#grantService.issueGrant({
      agentId,
      claimedLabel,
      windowId,
      capabilities,
      workspaceIds: scope.workspaceIds,
      folderIds: scope.folderIds,
      authorizedTabs: scope.authorizedTabs,
      allowedLocalOrigins: originSet,
    });
  }

  /**
   * Approves a pending agent-initiated metadata permission request after explicit
   * user selection in the "Allow browser context" dialog.
   */
  approvePendingRequest(
    requestId,
    {
      windowId,
      capabilities,
      selectedWorkspaceIds,
      selectedTabIds = null,
      allowedLocalOrigins = [],
    }
  ) {
    const pending = this.#grantService.getPendingRequest(requestId);
    if (!pending || pending.windowId !== windowId) {
      return {
        ok: false,
        code: "PERMISSION_DENIED",
        message: "This permission request does not belong to the approving window.",
      };
    }
    const resolved = this.#snapshotResolver(windowId);
    if (!resolved) {
      this.#grantService.denyPending(
        requestId,
        "PERMISSION_DENIED",
        "Originating non-private window is no longer available."
      );
      return {
        ok: false,
        code: "PERMISSION_DENIED",
        message: "Originating non-private window is no longer available.",
      };
    }

    if (pending.extendGrantId) {
      return this.#grantService.approvePending(requestId, { capabilities });
    }

    const originSet = new Set(allowedLocalOrigins);
    const scope = captureGrantScopeFromSnapshot(resolved.snapshot, {
      selectedWorkspaceIds,
      selectedTabIds,
      allowedLocalOrigins: originSet,
    });
    if (!scope.ok) {
      this.#grantService.denyPending(requestId, scope.code, scope.message);
      return scope;
    }

    return this.#grantService.approvePending(requestId, {
      capabilities,
      workspaceIds: scope.workspaceIds,
      folderIds: scope.folderIds,
      authorizedTabs: scope.authorizedTabs,
      allowedLocalOrigins: originSet,
    });
  }

  /**
   * Returns safe capability status for zoar_status (never leaks counts or scopes).
   */
  getStatusSummaryForAgent(agentId) {
    const summary = this.#grantService.getSummaryForAgent(agentId);
    if (!summary) {
      return Object.freeze({
        metadataToolsEnabled: false,
        researchToolsEnabled: false,
        accessLevel: "connection-only",
        authorizedCapabilities: Object.freeze([]),
        supportedCapabilities: capabilitiesToSupportedTools([]),
      });
    }
    const researchActive = hasResearchCapabilities(summary.capabilities);
    return Object.freeze({
      metadataToolsEnabled: true,
      researchToolsEnabled: researchActive,
      accessLevel: researchActive ? "research" : "read-only-metadata",
      authorizedCapabilities: summary.capabilities,
      supportedCapabilities: capabilitiesToSupportedTools(summary.capabilities),
    });
  }

  revokeAgent(agentId) {
    this.#cursorRegistry.clearForAgent(agentId);
    return this.#grantService.revokeAgent(agentId);
  }

  revokeWindow(windowId) {
    const count = this.#grantService.revokeWindow(windowId);
    if (count > 0) {
      this.#cursorRegistry.clearAll();
    }
    return count;
  }

  revokeAll() {
    this.#cursorRegistry.clearAll();
    return this.#grantService.revokeAll();
  }

  /**
   * Dispatches an authenticated read-only metadata IPC operation with strict
   * pre-execution AND pre-release authorization + native state revalidation.
   */
  executeMetadataOp({
    op,
    params = {},
    agentId,
    browserInstanceId,
    profileHash,
    signal = null,
    preReleaseCheck = null,
  }) {
    const requiredCapability = requiredCapabilityForOp(op);
    if (!requiredCapability) {
      return {
        ok: false,
        code: "INVALID_INPUT",
        message: `Unsupported metadata operation: ${op}`,
      };
    }

    if (signal?.aborted) {
      return {
        ok: false,
        code: "CANCELLED",
        message: "Request cancelled before metadata authorization.",
      };
    }

    const authz = this.#grantService.authorize({
      agentId,
      browserInstanceId,
      profileHash,
      requiredCapability,
    });
    if (!authz.ok) {
      return authz;
    }
    const grant = authz.grant;

    const resolved = this.#snapshotResolver(grant.windowId);
    if (!resolved) {
      this.revokeWindow(grant.windowId);
      return {
        ok: false,
        code: "PERMISSION_DENIED",
        message:
          "Authorized normal browser window is no longer available; metadata grant revoked.",
      };
    }

    let proj;
    if (op === "metadata.workspace_list") {
      proj = projectWorkspaceList({
        snapshot: resolved.snapshot,
        grant,
        limit: params.limit,
        cursor: params.cursor,
        cursorRegistry: this.#cursorRegistry,
      });
    } else if (op === "metadata.folder_list") {
      proj = projectFolderList({
        snapshot: resolved.snapshot,
        grant,
        workspaceId: params.workspaceId,
        parentFolderId: params.parentFolderId,
        includeEmpty: params.includeEmpty ?? true,
        limit: params.limit,
        cursor: params.cursor,
        cursorRegistry: this.#cursorRegistry,
      });
    } else if (op === "metadata.tab_list") {
      proj = projectTabList({
        snapshot: resolved.snapshot,
        tabActivity: resolved.tabActivity,
        grant,
        workspaceId: params.workspaceId,
        folderId: params.folderId,
        pinned: params.pinned,
        residency: params.residency,
        limit: params.limit,
        cursor: params.cursor,
        cursorRegistry: this.#cursorRegistry,
      });
    } else if (op === "metadata.tab_get") {
      proj = projectTabGet({
        snapshot: resolved.snapshot,
        tabActivity: resolved.tabActivity,
        grant,
        tabId: params.tabId,
      });
    } else {
      return {
        ok: false,
        code: "INVALID_INPUT",
        message: `Unsupported metadata operation: ${op}`,
      };
    }

    if (!proj.ok) {
      return proj;
    }

    // Revalidate grant, abort state, and optional gateway check IMMEDIATELY before release.
    if (
      signal?.aborted ||
      !this.#grantService.isGrantCurrentlyValid(
        grant.agentId,
        grant.grantId,
        grant.revocationEpoch
      ) ||
      (typeof preReleaseCheck === "function" && !preReleaseCheck())
    ) {
      return {
        ok: false,
        code: "PERMISSION_DENIED",
        message:
          "Metadata authorization ended before response delivery.",
      };
    }

    // Enforce strict serialized result size bound before handing back to IPC framing.
    const serializedBytes = utf8Encoder.encode(JSON.stringify(proj.result)).byteLength;
    if (serializedBytes > MAX_METADATA_RESPONSE_BYTES) {
      return {
        ok: false,
        code: "INVALID_INPUT",
        message:
          "Metadata response exceeds safe IPC frame size limit. Use a smaller page limit.",
      };
    }

    return proj;
  }

  /**
   * Dispatches an authenticated M6-02A Research & Page Understanding IPC
   * operation with strict pre-execution AND pre-release authorization,
   * Private Browsing exclusion, and Emergency Stop cancellation.
   */
  async executeResearchOp({
    op,
    params = {},
    agentId,
    browserInstanceId,
    profileHash,
    signal = null,
    preReleaseCheck = null,
    prefs = Services.prefs,
  }) {
    const requiredCapability = requiredCapabilityForOp(op);
    if (!requiredCapability) {
      return {
        ok: false,
        code: "INVALID_INPUT",
        message: `Unsupported research operation: ${op}`,
      };
    }

    if (signal?.aborted) {
      return {
        ok: false,
        code: "CANCELLED",
        message: "Request cancelled before research authorization.",
      };
    }

    const authz = this.#grantService.authorize({
      agentId,
      browserInstanceId,
      profileHash,
      requiredCapability,
    });
    if (!authz.ok) {
      return authz;
    }
    const grant = authz.grant;

    const resolved = this.#snapshotResolver(grant.windowId);
    if (!resolved) {
      this.revokeWindow(grant.windowId);
      return {
        ok: false,
        code: "PERMISSION_DENIED",
        message:
          "Authorized normal browser window is no longer available; grant revoked.",
      };
    }

    let out;
    switch (op) {
      case "research.web_search":
        out = await executeWebSearch({
          query: params.query,
          limit: params.limit,
          safeSearch: params.safeSearch,
          grant,
          signal,
          prefs,
        });
        break;
      case "research.tab_open":
        out = await executeTabOpen({
          url: params.url,
          workspaceId: params.workspaceId,
          active: params.active,
          waitForLoad: params.waitForLoad,
          win: resolved.window,
          snapshot: resolved.snapshot,
          grant,
          grantService: this.#grantService,
          signal,
        });
        break;
      case "research.tab_switch":
        out = await executeTabSwitch({
          tabId: params.tabId,
          win: resolved.window,
          snapshot: resolved.snapshot,
          grant,
        });
        break;
      case "research.tab_close":
        out = await executeTabClose({
          tabId: params.tabId,
          win: resolved.window,
          snapshot: resolved.snapshot,
          grant,
          grantService: this.#grantService,
        });
        break;
      case "research.page_read":
        out = await executePageRead({
          tabId: params.tabId,
          maxChars: params.maxChars,
          includeHeadings: params.includeHeadings,
          win: resolved.window,
          snapshot: resolved.snapshot,
          grant,
        });
        break;
      case "research.page_search":
        out = await executePageSearch({
          tabId: params.tabId,
          query: params.query,
          caseSensitive: params.caseSensitive,
          maxMatches: params.maxMatches,
          win: resolved.window,
          snapshot: resolved.snapshot,
          grant,
        });
        break;
      case "research.page_links":
        out = await executePageLinks({
          tabId: params.tabId,
          filter: params.filter,
          sameOriginOnly: params.sameOriginOnly,
          limit: params.limit,
          win: resolved.window,
          snapshot: resolved.snapshot,
          grant,
        });
        break;
      case "research.page_screenshot":
        out = await executePageScreenshot({
          tabId: params.tabId,
          quality: params.quality,
          maxWidth: params.maxWidth,
          win: resolved.window,
          snapshot: resolved.snapshot,
          grant,
        });
        break;
      case "research.page_extract":
        out = await executePageExtract({
          tabId: params.tabId,
          mode: params.mode,
          maxItems: params.maxItems,
          win: resolved.window,
          snapshot: resolved.snapshot,
          grant,
        });
        break;
      case "research.page_scroll":
        out = await executePageScroll({
          tabId: params.tabId,
          direction: params.direction,
          amountPx: params.amountPx,
          win: resolved.window,
          snapshot: resolved.snapshot,
          grant,
        });
        break;
      case "research.page_wait":
        out = await executePageWait({
          tabId: params.tabId,
          condition: params.condition,
          text: params.text,
          timeoutMs: params.timeoutMs,
          win: resolved.window,
          snapshot: resolved.snapshot,
          grant,
        });
        break;
      default:
        return {
          ok: false,
          code: "INVALID_INPUT",
          message: `Unsupported research operation: ${op}`,
        };
    }

    if (!out.ok) {
      return out;
    }

    // Revalidate grant, abort state, and gateway state IMMEDIATELY before release.
    if (
      signal?.aborted ||
      !this.#grantService.isGrantCurrentlyValid(
        grant.agentId,
        grant.grantId,
        grant.revocationEpoch
      ) ||
      (typeof preReleaseCheck === "function" && !preReleaseCheck())
    ) {
      return {
        ok: false,
        code: "PERMISSION_DENIED",
        message:
          "Research authorization ended before response delivery.",
      };
    }

    const serializedBytes = utf8Encoder.encode(JSON.stringify(out.result)).byteLength;
    if (serializedBytes > MAX_METADATA_RESPONSE_BYTES) {
      return {
        ok: false,
        code: "INVALID_INPUT",
        message:
          "Research response exceeds safe IPC frame size limit. Request a smaller maxChars/limit.",
      };
    }

    return out;
  }
}
