/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Parent-process Scoped Read-Only Metadata Projection & Privacy Sanitization (M5-03).
 *
 * Security & lazy-loading invariants:
 * - Operates strictly on read-only snapshots from existing Zoar domain services
 *   (ZoarCommands.getSnapshot(), TabRegistry.getTabActivity(), WorkspaceGraph).
 * - NEVER touches tab.linkedBrowser, NEVER inserts lazy browsers, NEVER triggers
 *   network requests, NEVER reads DOM/page content/cookies/history/private windows.
 * - Permission filtering ALWAYS runs BEFORE counts, aggregation, pagination, or
 *   serialization (zero metadata count or breadcrumb leakage).
 * - Conservative origin-only URL projection by default: strips userinfo, query,
 *   fragment, AND URL path. Redacts internal/unsupported schemes and private/local
 *   network hosts unless explicitly authorized as a controlled test fixture origin.
 * - Explicit scope enforcement: tabs created after grant approval, tabs moved in
 *   from another workspace, tabs moved out to another workspace, and tabs whose
 *   origin changed after approval are automatically excluded.
 * - Opaque server-side cursors bound to agentId + grantId + revocationEpoch +
 *   operation + filter scopeKey + snapshotRevision (bounded LRU, 60s TTL).
 */

import { randomHex } from "moz-src:///browser/components/zoar/mcp/CredentialService.sys.mjs";
import {
  CAP_FOLDERS_READ,
  CAP_TABS_READ,
  grantHasCapability,
} from "moz-src:///browser/components/zoar/mcp/CapabilityPolicy.sys.mjs";

export const DEFAULT_WORKSPACE_LIMIT = 20;
export const MAX_WORKSPACE_LIMIT = 50;
export const DEFAULT_FOLDER_LIMIT = 50;
export const MAX_FOLDER_LIMIT = 100;
export const DEFAULT_TAB_LIMIT = 20;
export const MAX_TAB_LIMIT = 50;

const MAX_URL_LENGTH = 2048;
const MAX_TITLE_LENGTH = 160;
const MAX_NAME_LENGTH = 80;
const MAX_CURSOR_ENTRIES = 128;
const CURSOR_TTL_MS = 60 * 1000;

const INTERNAL_SCHEMES = new Set([
  "about:",
  "chrome:",
  "resource:",
  "moz-extension:",
  "view-source:",
]);

const UNIFORM_TAB_NOT_FOUND_MSG =
  "Requested tab is not available within the authorized scope.";
const UNIFORM_WORKSPACE_DENIED_MSG =
  "Requested workspace is not within the authorized scope.";
const UNIFORM_FOLDER_DENIED_MSG =
  "Requested folder is not within the authorized scope.";

/**
 * Strips C0/C1 control characters and Unicode bidi override controls from
 * untrusted titles/names and enforces strict length limits.
 */
export function sanitizeMetadataText(raw, maxLen = MAX_TITLE_LENGTH) {
  if (typeof raw !== "string") {
    return "";
  }
  return raw
    .replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLen)
    .trim();
}

/**
 * Detects loopback, link-local, RFC1918, and private/local IPv4/IPv6/mDNS hosts.
 */
export function isLocalOrPrivateHost(hostname) {
  if (typeof hostname !== "string" || hostname.length === 0) {
    return true;
  }
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (
    h === "localhost" ||
    h.endsWith(".localhost") ||
    h.endsWith(".local") ||
    h === "0.0.0.0" ||
    h === "::" ||
    h === "::1"
  ) {
    return true;
  }
  // IPv6 unique local (fc00::/7), link-local (fe80::/10), IPv4-mapped loopback/private
  if (
    h.startsWith("fc") ||
    h.startsWith("fd") ||
    h.startsWith("fe8") ||
    h.startsWith("fe9") ||
    h.startsWith("fea") ||
    h.startsWith("feb") ||
    h.startsWith("::ffff:127.") ||
    h.startsWith("::ffff:10.") ||
    h.startsWith("::ffff:192.168.") ||
    h.startsWith("::ffff:169.254.") ||
    /^::ffff:172\.(?:1[6-9]|2\d|3[0-1])\./.test(h) ||
    /^::ffff:7f[0-9a-f]{2}:/.test(h)
  ) {
    return true;
  }
  // Dotted IPv4 check
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (ipv4) {
    const a = Number(ipv4[1]);
    const b = Number(ipv4[2]);
    if (a === 0 || a === 10 || a === 127) {
      return true;
    }
    if (a === 169 && b === 254) {
      return true;
    }
    if (a === 172 && b >= 16 && b <= 31) {
      return true;
    }
    if (a === 192 && b === 168) {
      return true;
    }
    if (a === 100 && b >= 64 && b <= 127) {
      return true;
    }
  }
  return false;
}

/**
 * Parent-process conservative origin-only URL sanitization.
 * - Drops embedded credentials, query strings, fragments, AND sensitive paths.
 * - Redacts internal schemes (about:, chrome:, resource:, moz-extension:, view-source:).
 * - Redacts unsupported schemes (file:, data:, javascript:, blob:, ftp:, etc.).
 * - Redacts loopback & private-network origins UNLESS explicitly allowed by
 *   verified controlled isolated-test-profile fixture origins.
 */
export function sanitizeMetadataUrl(rawUrl, allowedLocalOrigins = null) {
  if (typeof rawUrl !== "string" || rawUrl.trim().length === 0) {
    return Object.freeze({
      sanitizedUrl: "redacted:empty",
      origin: "redacted:empty",
      redacted: true,
      allowed: false,
    });
  }
  if (rawUrl.length > MAX_URL_LENGTH) {
    return Object.freeze({
      sanitizedUrl: "redacted:oversized",
      origin: "redacted:oversized",
      redacted: true,
      allowed: false,
    });
  }

  let parsed;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return Object.freeze({
      sanitizedUrl: "redacted:invalid",
      origin: "redacted:invalid",
      redacted: true,
      allowed: false,
    });
  }

  const protocol = parsed.protocol.toLowerCase();
  if (INTERNAL_SCHEMES.has(protocol)) {
    return Object.freeze({
      sanitizedUrl: "redacted:internal",
      origin: "redacted:internal",
      redacted: true,
      allowed: false,
    });
  }

  if (protocol !== "http:" && protocol !== "https:") {
    return Object.freeze({
      sanitizedUrl: "redacted:unsupported",
      origin: "redacted:unsupported",
      redacted: true,
      allowed: false,
    });
  }

  const origin = parsed.origin;
  if (!origin || origin === "null") {
    return Object.freeze({
      sanitizedUrl: "redacted:invalid",
      origin: "redacted:invalid",
      redacted: true,
      allowed: false,
    });
  }

  if (isLocalOrPrivateHost(parsed.hostname)) {
    const explicitlyAllowed = Boolean(
      allowedLocalOrigins &&
        typeof allowedLocalOrigins.has === "function" &&
        allowedLocalOrigins.has(origin)
    );
    if (!explicitlyAllowed) {
      return Object.freeze({
        sanitizedUrl: "redacted:local-network",
        origin: "redacted:local-network",
        redacted: true,
        allowed: false,
      });
    }
  }

  // Conservative origin-only default: NEVER expose URL path, query, fragment, or userinfo.
  const hadSensitiveParts =
    parsed.username.length > 0 ||
    parsed.password.length > 0 ||
    parsed.search.length > 0 ||
    parsed.hash.length > 0 ||
    (parsed.pathname.length > 0 && parsed.pathname !== "/");

  return Object.freeze({
    sanitizedUrl: origin,
    origin,
    redacted: hadSensitiveParts,
    allowed: true,
  });
}

/**
 * Maps native tab snapshot fields strictly to M5-01/M5-03 DTO residency enum
 * without touching linkedBrowser (zero passive wakeups).
 */
export function mapNativeTabResidency(tab) {
  if (tab.selected) {
    return "active";
  }
  if (tab.residency === "inserted" && !tab.pending) {
    return "loaded";
  }
  return "unloaded";
}

function formatLastAccessedIso(rawMs) {
  if (
    typeof rawMs === "number" &&
    Number.isFinite(rawMs) &&
    rawMs > 0 &&
    rawMs < Number.MAX_SAFE_INTEGER
  ) {
    try {
      return new Date(rawMs).toISOString();
    } catch {
      // Fallback below.
    }
  }
  return new Date(0).toISOString();
}

/**
 * Captures the explicit pinned scope manifest at user approval time from an
 * authoritative normal-window Zoar snapshot.
 */
export function captureGrantScopeFromSnapshot(
  snapshot,
  {
    selectedWorkspaceIds = [],
    selectedTabIds = null,
    allowedLocalOrigins = null,
  } = {}
) {
  const graph = snapshot?.graph;
  if (!graph || !Array.isArray(graph.workspaces)) {
    return {
      ok: false,
      code: "INTERNAL_ERROR",
      message: "Authoritative workspace snapshot is unavailable.",
    };
  }

  const realWorkspaceIds = new Set(graph.workspaces.map(w => w.id));
  const workspaceIds = new Set();
  for (const id of selectedWorkspaceIds) {
    if (realWorkspaceIds.has(id)) {
      workspaceIds.add(id);
    }
  }

  // If caller explicitly selected specific tab IDs, infer their containing workspaces
  // ONLY if workspaces were not explicitly listed, or intersect with selected tabs.
  const explicitTabFilter = Array.isArray(selectedTabIds)
    ? new Set(selectedTabIds)
    : null;

  const authorizedTabs = new Map();
  for (const tab of snapshot.tabs ?? []) {
    if (!tab.persistentId || !tab.membership?.workspaceId) {
      continue;
    }
    const wsId = tab.membership.workspaceId;
    if (explicitTabFilter) {
      if (!explicitTabFilter.has(tab.persistentId)) {
        continue;
      }
      // If user explicitly chose specific tabs, ensure their workspace is recorded
      // only if already selected OR if no workspace filter was provided.
      if (workspaceIds.size > 0 && !workspaceIds.has(wsId)) {
        continue;
      }
      if (workspaceIds.size === 0 && realWorkspaceIds.has(wsId)) {
        workspaceIds.add(wsId);
      }
    } else if (!workspaceIds.has(wsId)) {
      continue;
    }

    const sanitized = sanitizeMetadataUrl(tab.url, allowedLocalOrigins);
    authorizedTabs.set(
      tab.persistentId,
      Object.freeze({
        workspaceId: wsId,
        origin: sanitized.origin,
      })
    );
  }

  // Snapshot existing folder IDs strictly inside the selected workspaces at grant time.
  const folderIds = new Set();
  for (const folder of graph.folders ?? []) {
    if (workspaceIds.has(folder.workspaceId)) {
      folderIds.add(folder.id);
    }
  }

  if (workspaceIds.size === 0 && authorizedTabs.size === 0) {
    return {
      ok: false,
      code: "INVALID_INPUT",
      message: "No valid workspaces or tabs were selected for access.",
    };
  }

  return {
    ok: true,
    workspaceIds,
    folderIds,
    authorizedTabs,
  };
}

/**
 * Computes a deterministic snapshot revision token from graph + tab state.
 */
export function computeSnapshotRevision(snapshot) {
  const gRev = snapshot?.graphRevision ?? 0;
  const wRev = snapshot?.revision ?? 0;
  return `${gRev}:${wRev}`;
}

/**
 * Bounded opaque server-side pagination cursor registry bound to:
 *   agentId + grantId + revocationEpoch + op + scopeKey + snapshotRevision.
 */
export class ScopedCursorRegistry {
  #entries = new Map(); // token -> record
  #now;
  #ttlMs;
  #maxEntries;

  constructor({
    now = () => Date.now(),
    ttlMs = CURSOR_TTL_MS,
    maxEntries = MAX_CURSOR_ENTRIES,
  } = {}) {
    this.#now = now;
    this.#ttlMs = ttlMs;
    this.#maxEntries = maxEntries;
  }

  #pruneExpired() {
    const now = this.#now();
    for (const [token, rec] of this.#entries.entries()) {
      if (now >= rec.expiresAt) {
        this.#entries.delete(token);
      }
    }
  }

  issue({
    agentId,
    grantId,
    revocationEpoch,
    op,
    scopeKey,
    snapshotRevision,
    offset,
  }) {
    this.#pruneExpired();
    if (this.#entries.size >= this.#maxEntries) {
      const oldestKey = this.#entries.keys().next().value;
      if (oldestKey !== undefined) {
        this.#entries.delete(oldestKey);
      }
    }
    const token = `cur_${randomHex(12)}`; // 28 chars, strictly ^[A-Za-z0-9_-]+$
    this.#entries.set(token, {
      agentId,
      grantId,
      revocationEpoch,
      op,
      scopeKey,
      snapshotRevision,
      offset,
      expiresAt: this.#now() + this.#ttlMs,
    });
    return token;
  }

  resolve(
    token,
    { agentId, grantId, revocationEpoch, op, scopeKey, snapshotRevision }
  ) {
    if (token === undefined || token === null) {
      return { ok: true, offset: 0 };
    }
    if (typeof token !== "string" || token.length === 0 || token.length > 64) {
      return {
        ok: false,
        code: "INVALID_INPUT",
        message: "Malformed pagination cursor.",
      };
    }
    this.#pruneExpired();
    const rec = this.#entries.get(token);
    if (!rec) {
      return {
        ok: false,
        code: "INVALID_INPUT",
        message: "Pagination cursor is invalid or expired.",
      };
    }
    if (
      rec.agentId !== agentId ||
      rec.grantId !== grantId ||
      rec.revocationEpoch !== revocationEpoch
    ) {
      return {
        ok: false,
        code: "PERMISSION_DENIED",
        message: "Pagination cursor is not authorized for this agent or grant.",
      };
    }
    if (rec.op !== op || rec.scopeKey !== scopeKey) {
      return {
        ok: false,
        code: "PERMISSION_DENIED",
        message: "Pagination cursor does not match the requested scope.",
      };
    }
    if (rec.snapshotRevision !== snapshotRevision) {
      return {
        ok: false,
        code: "INVALID_INPUT",
        message:
          "Pagination cursor is stale because browser state changed; restart pagination.",
      };
    }
    return { ok: true, offset: rec.offset };
  }

  clearForAgent(agentId) {
    for (const [token, rec] of this.#entries.entries()) {
      if (rec.agentId === agentId) {
        this.#entries.delete(token);
      }
    }
  }

  clearAll() {
    this.#entries.clear();
  }
}

/**
 * Computes the strictly authorized, membership-verified, origin-verified live tabs
 * for a given snapshot and grant. Used as the single source of truth across ALL
 * projections (counts AND listings) so zero unauthorized tabs ever leak.
 */
function getAuthorizedLiveTabs(snapshot, grant) {
  const out = [];
  for (const tab of snapshot.tabs ?? []) {
    if (!tab.persistentId || !tab.membership?.workspaceId) {
      continue;
    }
    const pinned = grant.authorizedTabs.get(tab.persistentId);
    if (!pinned) {
      // Tab created after grant OR moved in from an unauthorized workspace -> EXCLUDED.
      continue;
    }
    const currentWsId = tab.membership.workspaceId;
    if (
      currentWsId !== pinned.workspaceId ||
      !grant.workspaceIds.has(currentWsId)
    ) {
      // Tab moved out of its granted workspace -> EXCLUDED.
      continue;
    }
    const sanitized = sanitizeMetadataUrl(tab.url, grant.allowedLocalOrigins);
    if (sanitized.origin !== pinned.origin) {
      // Tab navigated to a different origin after grant -> EXCLUDED (prevents origin drift leak).
      continue;
    }
    // Only expose folderId if the folder itself is explicitly within grant.folderIds.
    const rawFolderId = tab.membership.folderId ?? null;
    const safeFolderId =
      rawFolderId && grant.folderIds.has(rawFolderId) ? rawFolderId : null;

    out.push({
      tab,
      workspaceId: currentWsId,
      folderId: safeFolderId,
      sanitized,
    });
  }
  return out;
}

function buildTabDto(entry, tabActivity) {
  const { tab, workspaceId, folderId, sanitized } = entry;
  const activity = tabActivity?.get(tab.id);
  const rawTitle =
    sanitized.allowed || sanitized.origin === "redacted:empty"
      ? sanitizeMetadataText(tab.title || sanitized.origin, MAX_TITLE_LENGTH)
      : "Redacted Page";
  return {
    tabId: tab.persistentId,
    workspaceId,
    folderId,
    title: rawTitle || sanitized.origin,
    sanitizedUrl: sanitized.sanitizedUrl,
    origin: sanitized.origin,
    selected: Boolean(tab.selected),
    pinned: Boolean(tab.pinned),
    residency: mapNativeTabResidency(tab),
    lastAccessedAt: formatLastAccessedIso(activity?.lastAccessed),
    synthetic: false,
  };
}

/**
 * Projects authorized workspaces only.
 * Counts are strictly computed AFTER scope + capability filtering.
 */
export function projectWorkspaceList({
  snapshot,
  grant,
  limit = DEFAULT_WORKSPACE_LIMIT,
  cursor = undefined,
  cursorRegistry,
}) {
  const safeLimit = Math.min(
    MAX_WORKSPACE_LIMIT,
    Math.max(1, Number.isInteger(limit) ? limit : DEFAULT_WORKSPACE_LIMIT)
  );
  const snapshotRevision = computeSnapshotRevision(snapshot);
  const scopeKey = `ws:${[...grant.workspaceIds].sort().join(",")}`;

  const curRes = cursorRegistry.resolve(cursor, {
    agentId: grant.agentId,
    grantId: grant.grantId,
    revocationEpoch: grant.revocationEpoch,
    op: "metadata.workspace_list",
    scopeKey,
    snapshotRevision,
  });
  if (!curRes.ok) {
    return curRes;
  }

  const graph = snapshot.graph;
  const canReadFolders = grantHasCapability(grant, CAP_FOLDERS_READ);
  const canReadTabs = grantHasCapability(grant, CAP_TABS_READ);

  // Filter strictly BEFORE aggregation!
  const folderCounts = new Map();
  if (canReadFolders) {
    for (const folder of graph.folders ?? []) {
      if (
        grant.workspaceIds.has(folder.workspaceId) &&
        grant.folderIds.has(folder.id)
      ) {
        folderCounts.set(
          folder.workspaceId,
          (folderCounts.get(folder.workspaceId) ?? 0) + 1
        );
      }
    }
  }

  const tabCounts = new Map();
  if (canReadTabs) {
    for (const entry of getAuthorizedLiveTabs(snapshot, grant)) {
      tabCounts.set(
        entry.workspaceId,
        (tabCounts.get(entry.workspaceId) ?? 0) + 1
      );
    }
  }

  const authorizedWorkspaces = (graph.workspaces ?? [])
    .filter(ws => grant.workspaceIds.has(ws.id))
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
    .map(ws => ({
      workspaceId: ws.id,
      name: sanitizeMetadataText(ws.name, MAX_NAME_LENGTH) || "Workspace",
      color: typeof ws.color === "string" ? ws.color.slice(0, 24) : "#BFA7F7",
      order: Number.isInteger(ws.order) && ws.order >= 0 ? ws.order : 0,
      folderCount: folderCounts.get(ws.id) ?? 0,
      tabCount: tabCounts.get(ws.id) ?? 0,
      isDefault: ws.id === graph.defaultWorkspaceId,
      synthetic: false,
    }));

  const page = authorizedWorkspaces.slice(
    curRes.offset,
    curRes.offset + safeLimit
  );
  const nextOffset = curRes.offset + page.length;
  const nextCursor =
    nextOffset < authorizedWorkspaces.length
      ? cursorRegistry.issue({
          agentId: grant.agentId,
          grantId: grant.grantId,
          revocationEpoch: grant.revocationEpoch,
          op: "metadata.workspace_list",
          scopeKey,
          snapshotRevision,
          offset: nextOffset,
        })
      : null;

  return {
    ok: true,
    result: {
      mode: "ipc",
      browserConnected: true,
      workspaces: page,
      total: authorizedWorkspaces.length,
      nextCursor,
    },
  };
}

/**
 * Projects authorized folders within a single authorized workspace.
 * Uniform denial on unauthorized or nonexistent workspaceId/parentFolderId (zero oracle).
 */
export function projectFolderList({
  snapshot,
  grant,
  workspaceId,
  parentFolderId = undefined,
  includeEmpty = true,
  limit = DEFAULT_FOLDER_LIMIT,
  cursor = undefined,
  cursorRegistry,
}) {
  if (!grant.workspaceIds.has(workspaceId)) {
    return {
      ok: false,
      code: "PERMISSION_DENIED",
      message: UNIFORM_WORKSPACE_DENIED_MSG,
    };
  }

  const graph = snapshot.graph;
  const wsExists = (graph.workspaces ?? []).some(w => w.id === workspaceId);
  if (!wsExists) {
    return {
      ok: false,
      code: "PERMISSION_DENIED",
      message: UNIFORM_WORKSPACE_DENIED_MSG,
    };
  }

  // Filter folders strictly to authorized folders in this workspace BEFORE any traversal.
  const authorizedFolders = (graph.folders ?? []).filter(
    f => f.workspaceId === workspaceId && grant.folderIds.has(f.id)
  );
  const byId = new Map(authorizedFolders.map(f => [f.id, f]));

  if (
    parentFolderId !== undefined &&
    parentFolderId !== null &&
    !byId.has(parentFolderId)
  ) {
    return {
      ok: false,
      code: "PERMISSION_DENIED",
      message: UNIFORM_FOLDER_DENIED_MSG,
    };
  }

  const safeLimit = Math.min(
    MAX_FOLDER_LIMIT,
    Math.max(1, Number.isInteger(limit) ? limit : DEFAULT_FOLDER_LIMIT)
  );
  const snapshotRevision = computeSnapshotRevision(snapshot);
  const scopeKey = `fl:${workspaceId}:${parentFolderId ?? "*"}:${includeEmpty ? 1 : 0}`;

  const curRes = cursorRegistry.resolve(cursor, {
    agentId: grant.agentId,
    grantId: grant.grantId,
    revocationEpoch: grant.revocationEpoch,
    op: "metadata.folder_list",
    scopeKey,
    snapshotRevision,
  });
  if (!curRes.ok) {
    return curRes;
  }

  // Compute authorized child counts and authorized tab counts ONLY from filtered sets.
  const childCounts = new Map();
  for (const f of authorizedFolders) {
    const safeParent = f.parentId && byId.has(f.parentId) ? f.parentId : null;
    if (safeParent) {
      childCounts.set(safeParent, (childCounts.get(safeParent) ?? 0) + 1);
    }
  }

  const tabCounts = new Map();
  if (grantHasCapability(grant, CAP_TABS_READ)) {
    for (const entry of getAuthorizedLiveTabs(snapshot, grant)) {
      if (entry.workspaceId === workspaceId && entry.folderId && byId.has(entry.folderId)) {
        tabCounts.set(entry.folderId, (tabCounts.get(entry.folderId) ?? 0) + 1);
      }
    }
  }

  const computeDepth = folder => {
    let depth = 0;
    let cur = folder;
    const seen = new Set();
    while (cur && cur.parentId && byId.has(cur.parentId) && !seen.has(cur.id)) {
      seen.add(cur.id);
      depth += 1;
      cur = byId.get(cur.parentId);
    }
    return depth;
  };

  let matching = authorizedFolders
    .map(f => {
      const safeParent = f.parentId && byId.has(f.parentId) ? f.parentId : null;
      const childFolderCount = childCounts.get(f.id) ?? 0;
      const tabCount = tabCounts.get(f.id) ?? 0;
      return {
        folderId: f.id,
        workspaceId: f.workspaceId,
        parentFolderId: safeParent,
        name: sanitizeMetadataText(f.name, MAX_NAME_LENGTH) || "Folder",
        depth: computeDepth(f),
        order: Number.isInteger(f.order) && f.order >= 0 ? f.order : 0,
        childFolderCount,
        tabCount,
        isEmpty: childFolderCount === 0 && tabCount === 0,
        synthetic: false,
      };
    })
    .filter(f => {
      if (parentFolderId !== undefined) {
        if (f.parentFolderId !== parentFolderId) {
          return false;
        }
      }
      if (!includeEmpty && f.isEmpty) {
        return false;
      }
      return true;
    })
    .sort((a, b) => a.depth - b.depth || a.order - b.order);

  const page = matching.slice(curRes.offset, curRes.offset + safeLimit);
  const nextOffset = curRes.offset + page.length;
  const nextCursor =
    nextOffset < matching.length
      ? cursorRegistry.issue({
          agentId: grant.agentId,
          grantId: grant.grantId,
          revocationEpoch: grant.revocationEpoch,
          op: "metadata.folder_list",
          scopeKey,
          snapshotRevision,
          offset: nextOffset,
        })
      : null;

  return {
    ok: true,
    result: {
      mode: "ipc",
      browserConnected: true,
      workspaceId,
      parentFolderId: parentFolderId ?? null,
      folders: page,
      total: matching.length,
      nextCursor,
    },
  };
}

/**
 * Projects authorized native tabs with bounded pagination & scoped cursors.
 */
export function projectTabList({
  snapshot,
  tabActivity,
  grant,
  workspaceId = undefined,
  folderId = undefined,
  pinned = undefined,
  residency = undefined,
  limit = DEFAULT_TAB_LIMIT,
  cursor = undefined,
  cursorRegistry,
}) {
  if (workspaceId !== undefined && !grant.workspaceIds.has(workspaceId)) {
    return {
      ok: false,
      code: "PERMISSION_DENIED",
      message: UNIFORM_WORKSPACE_DENIED_MSG,
    };
  }
  if (
    folderId !== undefined &&
    folderId !== null &&
    !grant.folderIds.has(folderId)
  ) {
    return {
      ok: false,
      code: "PERMISSION_DENIED",
      message: UNIFORM_FOLDER_DENIED_MSG,
    };
  }

  const safeLimit = Math.min(
    MAX_TAB_LIMIT,
    Math.max(1, Number.isInteger(limit) ? limit : DEFAULT_TAB_LIMIT)
  );
  const snapshotRevision = computeSnapshotRevision(snapshot);
  const scopeKey = `tl:${workspaceId ?? "*"}:${folderId === undefined ? "*" : folderId === null ? "null" : folderId}:${pinned === undefined ? "*" : pinned ? 1 : 0}:${residency ?? "*"}`;

  const curRes = cursorRegistry.resolve(cursor, {
    agentId: grant.agentId,
    grantId: grant.grantId,
    revocationEpoch: grant.revocationEpoch,
    op: "metadata.tab_list",
    scopeKey,
    snapshotRevision,
  });
  if (!curRes.ok) {
    return curRes;
  }

  let dtos = getAuthorizedLiveTabs(snapshot, grant).map(entry =>
    buildTabDto(entry, tabActivity)
  );

  if (workspaceId !== undefined) {
    dtos = dtos.filter(t => t.workspaceId === workspaceId);
  }
  if (folderId !== undefined) {
    dtos = dtos.filter(t => t.folderId === folderId);
  }
  if (pinned !== undefined) {
    dtos = dtos.filter(t => t.pinned === pinned);
  }
  if (residency !== undefined) {
    dtos = dtos.filter(t => t.residency === residency);
  }

  const page = dtos.slice(curRes.offset, curRes.offset + safeLimit);
  const nextOffset = curRes.offset + page.length;
  const nextCursor =
    nextOffset < dtos.length
      ? cursorRegistry.issue({
          agentId: grant.agentId,
          grantId: grant.grantId,
          revocationEpoch: grant.revocationEpoch,
          op: "metadata.tab_list",
          scopeKey,
          snapshotRevision,
          offset: nextOffset,
        })
      : null;

  return {
    ok: true,
    result: {
      mode: "ipc",
      browserConnected: true,
      tabs: page,
      total: dtos.length,
      nextCursor,
    },
  };
}

/**
 * Projects a single authorized tab by stable persistentId.
 * Returns identical NOT_FOUND for unknown, stale, closed, unauthorized, moved,
 * origin-drifted, or private tab IDs to prevent existence oracle leaks.
 */
export function projectTabGet({ snapshot, tabActivity, grant, tabId }) {
  const authorized = getAuthorizedLiveTabs(snapshot, grant);
  const found = authorized.find(entry => entry.tab.persistentId === tabId);
  if (!found) {
    return {
      ok: false,
      code: "NOT_FOUND",
      message: UNIFORM_TAB_NOT_FOUND_MSG,
    };
  }
  return {
    ok: true,
    result: {
      mode: "ipc",
      browserConnected: true,
      tab: buildTabDto(found, tabActivity),
    },
  };
}
