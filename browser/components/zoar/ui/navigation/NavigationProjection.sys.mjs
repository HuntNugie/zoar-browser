/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

export const DEFAULT_DOCK_LIMITS = Object.freeze({
  maxPinned: 4,
  maxFavorites: 4,
  maxTabs: 10,
  maxFolders: 4,
});

export const DEFAULT_RADIAL_RING_LIMIT = 8;

function displayDomain(url) {
  try {
    const parsed = new URL(url);
    return parsed.host || (parsed.protocol === "about:" ? parsed.href : "");
  } catch {
    return "";
  }
}

function safeIcon(icon) {
  return typeof icon === "string" &&
    (icon.startsWith("data:image/") || icon.startsWith("chrome://"))
    ? icon
    : "";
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
  for (const row of snapshot.tabs) {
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

export function projectDockCandidates(
  snapshot,
  activityMap = new Map(),
  limits = DEFAULT_DOCK_LIMITS
) {
  const maxPinned = limits.maxPinned ?? DEFAULT_DOCK_LIMITS.maxPinned;
  const maxFavorites = limits.maxFavorites ?? DEFAULT_DOCK_LIMITS.maxFavorites;
  const maxTabs = limits.maxTabs ?? DEFAULT_DOCK_LIMITS.maxTabs;
  const maxFolders = limits.maxFolders ?? DEFAULT_DOCK_LIMITS.maxFolders;

  const openTabs = projectOpenTabs(snapshot, activityMap);
  const seen = new Set();
  const tabs = [];

  const pinned = openTabs
    .filter(tab => tab.pinned)
    .sort((a, b) => a.order - b.order || compareMru(a, b));
  for (const tab of pinned.slice(0, maxPinned)) {
    if (tabs.length < maxTabs && !seen.has(tab.id)) {
      seen.add(tab.id);
      tabs.push(Object.freeze({ ...tab, dockGroup: "pinned" }));
    }
  }

  const favorites = openTabs
    .filter(tab => tab.favorite && !seen.has(tab.id))
    .sort(compareMru);
  for (const tab of favorites.slice(0, maxFavorites)) {
    if (tabs.length < maxTabs && !seen.has(tab.id)) {
      seen.add(tab.id);
      tabs.push(Object.freeze({ ...tab, dockGroup: "favorite" }));
    }
  }

  const recent = openTabs.filter(tab => !seen.has(tab.id)).sort(compareMru);
  for (const tab of recent) {
    if (tabs.length >= maxTabs) {
      break;
    }
    seen.add(tab.id);
    tabs.push(Object.freeze({ ...tab, dockGroup: "recent" }));
  }

  // Folder shortcuts for the currently selected workspace (non-pinned tab counts).
  const workspaceId = snapshot?.selectedWorkspaceId ?? null;
  const workspaceFolders = (snapshot?.graph?.folders ?? []).filter(
    folder => folder.workspaceId === workspaceId
  );
  const children = new Map();
  for (const folder of workspaceFolders) {
    const siblings = children.get(folder.parentId) ?? [];
    siblings.push(folder);
    children.set(folder.parentId, siblings);
  }
  const directCounts = new Map();
  for (const tab of openTabs) {
    if (!tab.pinned && tab.workspaceId === workspaceId && tab.folderId) {
      directCounts.set(
        tab.folderId,
        (directCounts.get(tab.folderId) ?? 0) + 1
      );
    }
  }
  const rootFolders = (children.get(null) ?? []).sort(
    (a, b) => a.order - b.order || compareId(a.id, b.id)
  );
  const folderItems = rootFolders.map(folder => {
    let tabCount = 0;
    const subfolderCount = (children.get(folder.id) ?? []).length;
    const stack = [folder];
    while (stack.length) {
      const current = stack.pop();
      tabCount += directCounts.get(current.id) ?? 0;
      stack.push(...(children.get(current.id) ?? []));
    }
    return Object.freeze({
      id: folder.id,
      kind: "folder",
      title: folder.name,
      workspaceId: folder.workspaceId,
      parentId: folder.parentId,
      tabCount,
      subfolderCount,
      hasSubfolders: subfolderCount > 0,
      dockGroup: "folder",
    });
  });

  const visibleFolders = folderItems.slice(0, maxFolders);
  return Object.freeze({
    tabs: Object.freeze(tabs),
    folders: Object.freeze(visibleFolders),
    overflowTabCount: Math.max(0, openTabs.length - tabs.length),
    overflowFolderCount: Math.max(0, folderItems.length - visibleFolders.length),
    totalOpenTabs: openTabs.length,
    totalRootFolders: folderItems.length,
  });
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
