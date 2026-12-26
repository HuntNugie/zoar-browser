/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

export const DEFAULT_RADIAL_RING_LIMIT = 8;

function displayDomain(url) {
  try {
    const parsed = new URL(url);
    return parsed.host || (parsed.protocol === "about:" ? parsed.href : "");
  } catch {
    return "";
  }
}

const MAX_SAFE_ICON_LENGTH = 262144;
const SAFE_RASTER_DATA_RE =
  /^data:image\/(?:png|jpeg|gif|webp|x-icon|vnd\.microsoft\.icon|bmp|avif);base64,[A-Za-z0-9+/]+=*$/;
const SAFE_SVG_DATA_RE =
  /^data:image\/svg\+xml;base64,[A-Za-z0-9+/]+=*$/;
const SAFE_CHROME_EXT_RE = /\.(?:svg|png|ico|webp|gif|jpe?g)$/i;
const ALLOWED_REMOTE_IMAGE_PARAMS = new Set([
  "url",
  "width",
  "height",
  "size",
  "colorScheme",
  "contentParentId",
]);

function isSafeRemoteImageWrapper(icon) {
  const prefix = "moz-remote-image://?";
  if (
    !icon.startsWith(prefix) ||
    icon.includes("#") ||
    icon.includes("\\")
  ) {
    return false;
  }
  const query = icon.slice(prefix.length);
  if (!query) {
    return false;
  }
  let params;
  try {
    params = new URLSearchParams(query);
  } catch {
    return false;
  }
  const urls = params.getAll("url");
  if (urls.length !== 1) {
    return false;
  }
  for (const [key, value] of params.entries()) {
    if (!ALLOWED_REMOTE_IMAGE_PARAMS.has(key)) {
      return false;
    }
    if (key === "url") {
      // Only cached SVG or raster data: URIs are permitted — never remote or nested URLs.
      if (!SAFE_SVG_DATA_RE.test(value) && !SAFE_RASTER_DATA_RE.test(value)) {
        return false;
      }
    } else if (key === "colorScheme") {
      if (value !== "light" && value !== "dark") {
        return false;
      }
    } else if (key === "contentParentId") {
      if (!/^\d+$/.test(value)) {
        return false;
      }
    } else {
      // width / height / size
      if (!/^\d+$/.test(value)) {
        return false;
      }
      const num = Number(value);
      if (!Number.isSafeInteger(num) || num < 1 || num > 512) {
        return false;
      }
    }
  }
  return true;
}

function isSafeChromeIcon(icon) {
  if (
    !icon.startsWith("chrome://") ||
    icon.includes("?") ||
    icon.includes("#") ||
    icon.includes("..") ||
    icon.includes("\\") ||
    /%2e/i.test(icon) ||
    /%2f/i.test(icon)
  ) {
    return false;
  }
  try {
    const parsed = new URL(icon);
    if (parsed.protocol !== "chrome:" || !parsed.hostname) {
      return false;
    }
    if (!parsed.pathname.startsWith("/")) {
      return false;
    }
    return SAFE_CHROME_EXT_RE.test(parsed.pathname);
  } catch {
    return false;
  }
}

export function safeIcon(icon) {
  if (
    typeof icon !== "string" ||
    !icon ||
    icon.length > MAX_SAFE_ICON_LENGTH ||
    /[\u0000-\u001F\u007F]/.test(icon) ||
    icon !== icon.trim()
  ) {
    return "";
  }
  // Direct raster data:image/* only (raw unsandboxed data:image/svg+xml is rejected).
  if (SAFE_RASTER_DATA_RE.test(icon)) {
    return icon;
  }
  // Trusted chrome:// local static icon assets.
  if (isSafeChromeIcon(icon)) {
    return icon;
  }
  // Firefox FaviconUtils sandboxed moz-remote-image:// wrapper around cached data: URI.
  if (isSafeRemoteImageWrapper(icon)) {
    return icon;
  }
  return "";
}

function compareId(a, b) {
  return a < b ? -1 : a !== b ? 1 : 0;
}

export function compareMru(a, b) {
  return (
    Number(Boolean(b.selected)) - Number(Boolean(a.selected)) ||
    (b.accessSeq ?? 0) - (a.accessSeq ?? 0) ||
    (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0) ||
    compareId(a.id, b.id)
  );
}

function lifecycleState(row) {
  if (row.busy) {
    return "loading";
  }
  if (row.selected) {
    return "active";
  }
  if (row.residency === "unloaded" || row.pending) {
    return "unloaded";
  }
  return "loaded";
}

function buildFolderPaths(folders) {
  const byId = new Map(folders.map(folder => [folder.id, folder]));
  const cache = new Map();
  return folderId => {
    if (!folderId) {
      return [];
    }
    if (cache.has(folderId)) {
      return cache.get(folderId);
    }
    const trail = [];
    const seen = new Set();
    for (
      let node = byId.get(folderId);
      node && !seen.has(node.id);
      node = byId.get(node.parentId)
    ) {
      seen.add(node.id);
      trail.push(node.name);
    }
    const resolved = trail.reverse();
    cache.set(folderId, resolved);
    return resolved;
  };
}

export function projectOpenTabs(snapshot, activityMap = new Map()) {
  if (!snapshot?.graph || !Array.isArray(snapshot.tabs)) {
    return [];
  }
  const workspaces = new Map(
    snapshot.graph.workspaces.map(ws => [ws.id, ws])
  );
  const pathFor = buildFolderPaths(snapshot.graph.folders);
  const items = [];
  let nativeIndex = 0;
  for (const row of snapshot.tabs) {
    const currentIndex = nativeIndex++;
    if (!row.persistentId || !row.membership || row.hidden) {
      continue;
    }
    const activity = activityMap?.get?.(row.id);
    const domain = displayDomain(row.url);
    const title = row.title === row.url ? domain : row.title || domain;
    const workspace = workspaces.get(row.membership.workspaceId);
    items.push(
      Object.freeze({
        id: row.persistentId,
        runtimeId: row.id,
        kind: "tab",
        nativeIndex: currentIndex,
        title,
        domain,
        icon: safeIcon(activity?.icon),
        selected: Boolean(row.selected),
        pinned: Boolean(row.pinned),
        favorite: Boolean(row.membership.favorite),
        pending: Boolean(row.pending),
        busy: Boolean(row.busy),
        residency: row.residency === "unloaded" ? "unloaded" : "inserted",
        state: lifecycleState(row),
        lastAccessed: Number.isFinite(activity?.lastAccessed)
          ? activity.lastAccessed
          : 0,
        accessSeq: Number.isFinite(activity?.accessSeq)
          ? activity.accessSeq
          : 0,
        workspaceId: row.membership.workspaceId,
        workspaceName: workspace?.name ?? "",
        workspaceColor: workspace?.color ?? "#bfa7f7",
        folderId: row.membership.folderId ?? null,
        folderPath: Object.freeze(pathFor(row.membership.folderId)),
        order: row.membership.order ?? 0,
      })
    );
  }
  return items;
}

/**
 * Dynamic Dock candidate policy (M4-03-R1):
 * Actual native pinned tabs ONLY in the current native window and matching
 * privacy context, deduplicated by persistent UUID, ordered by native pin order.
 * No unpinned favorites, no recent-only tabs, no folder shortcuts.
 */
export function projectDockCandidates(snapshot, activityMap = new Map()) {
  const openTabs = projectOpenTabs(snapshot, activityMap);
  const seen = new Set();
  const pinned = [];
  for (const tab of openTabs) {
    if (!tab.pinned || seen.has(tab.id)) {
      continue;
    }
    seen.add(tab.id);
    pinned.push(tab);
  }
  pinned.sort(
    (a, b) => a.nativeIndex - b.nativeIndex || compareId(a.id, b.id)
  );
  return Object.freeze({
    tabs: Object.freeze(pinned),
    totalPinned: pinned.length,
    totalOpenTabs: openTabs.length,
  });
}

/**
 * Manage Pinned Tabs projection (M4-03-R1):
 * Actual open native tabs in the current window and matching privacy context,
 * filtered locally by metadata-only title/domain search.
 * Pinned tabs appear first in native pin order, followed by unpinned open tabs
 * in MRU order for quick pinning.
 */
export function projectManagePinnedTabs(
  snapshot,
  activityMap = new Map(),
  rawQuery = ""
) {
  const openTabs = projectOpenTabs(snapshot, activityMap);
  const seen = new Set();
  const unique = [];
  for (const tab of openTabs) {
    if (!seen.has(tab.id)) {
      seen.add(tab.id);
      unique.push(tab);
    }
  }
  const query = typeof rawQuery === "string" ? rawQuery.trim() : "";
  const needle = query.toLowerCase();
  const filtered = needle
    ? unique.filter(
        tab =>
          tab.title.toLowerCase().includes(needle) ||
          tab.domain.toLowerCase().includes(needle)
      )
    : unique;

  filtered.sort((a, b) => {
    const pinDiff = Number(b.pinned) - Number(a.pinned);
    if (pinDiff !== 0) {
      return pinDiff;
    }
    if (a.pinned && b.pinned) {
      return a.nativeIndex - b.nativeIndex || compareId(a.id, b.id);
    }
    return compareMru(a, b);
  });

  const pinnedCount = unique.reduce(
    (count, tab) => count + (tab.pinned ? 1 : 0),
    0
  );
  return Object.freeze({
    items: Object.freeze(filtered),
    totalOpenTabs: unique.length,
    pinnedCount,
    query,
  });
}

export function resolvePinCommand(snapshot, tabId, nextPinned) {
  if (
    !snapshot ||
    !tabId ||
    typeof nextPinned !== "boolean" ||
    !["ready", "recovered"].includes(snapshot.health)
  ) {
    return null;
  }
  const row = snapshot.tabs?.find(tab => tab.persistentId === tabId);
  if (!row || row.hidden || !row.membership) {
    return null;
  }
  return {
    tabId: row.persistentId,
    unchanged: Boolean(row.pinned) === nextPinned,
    command: {
      type: "tab.pin",
      tabId: row.persistentId,
      pinned: nextPinned,
      expectedRevision: snapshot.graphRevision,
    },
  };
}

export function projectRadialSession(
  snapshot,
  activityMap = new Map(),
  ringLimit = DEFAULT_RADIAL_RING_LIMIT
) {
  const candidates = projectOpenTabs(snapshot, activityMap).sort(compareMru);
  const clampedLimit = Math.max(1, Math.min(8, Math.floor(ringLimit)));
  const activeId = candidates.find(item => item.selected)?.id ?? null;
  const initialHighlightIndex = candidates.length >= 2 ? 1 : 0;
  return {
    candidates,
    ringLimit: clampedLimit,
    ring: candidates.slice(0, clampedLimit),
    overflow: candidates.slice(clampedLimit),
    activeId,
    highlightIndex: candidates.length ? initialHighlightIndex : -1,
  };
}

export function pruneRadialSession(session, snapshot, activityMap = new Map()) {
  if (!session) {
    return null;
  }
  const liveById = new Map(
    projectOpenTabs(snapshot, activityMap).map(item => [item.id, item])
  );
  const prevHighlightedId = session.candidates[session.highlightIndex]?.id;
  // Preserve frozen session order; drop only closed/moved tabs and refresh metadata.
  const remaining = [];
  for (const candidate of session.candidates) {
    const live = liveById.get(candidate.id);
    if (live) {
      remaining.push(live);
    }
  }
  let nextHighlight = -1;
  if (remaining.length) {
    const keptIndex = prevHighlightedId
      ? remaining.findIndex(item => item.id === prevHighlightedId)
      : -1;
    nextHighlight =
      keptIndex !== -1
        ? keptIndex
        : Math.min(Math.max(0, session.highlightIndex), remaining.length - 1);
  }
  return {
    candidates: remaining,
    ringLimit: session.ringLimit,
    ring: remaining.slice(0, session.ringLimit),
    overflow: remaining.slice(session.ringLimit),
    activeId: remaining.find(item => item.selected)?.id ?? null,
    highlightIndex: nextHighlight,
  };
}

export function resolveNavigationTarget(snapshot, item) {
  if (!snapshot || !item || !["ready", "recovered"].includes(snapshot.health)) {
    return null;
  }
  const { graph, graphRevision } = snapshot;
  if (item.kind === "tab") {
    const row = snapshot.tabs?.find(tab => tab.persistentId === item.id);
    if (!row || row.hidden || !row.membership) {
      return null;
    }
    return {
      kind: "tab",
      command: {
        type: "tab.select",
        tabId: row.persistentId,
        expectedRevision: graphRevision,
      },
      alreadySelected: Boolean(row.selected),
    };
  }
  if (item.kind === "folder") {
    const folder = graph?.folders?.find(entry => entry.id === item.id);
    if (!folder || folder.workspaceId !== item.workspaceId) {
      return null;
    }
    return {
      kind: "folder",
      folderId: folder.id,
      workspaceId: folder.workspaceId,
      command: {
        type: "workspace.select",
        workspaceId: folder.workspaceId,
        expectedRevision: graphRevision,
      },
    };
  }
  return null;
}
