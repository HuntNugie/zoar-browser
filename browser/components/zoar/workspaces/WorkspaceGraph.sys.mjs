/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

export class WorkspaceGraphError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

export function createInboxGraph(id) {
  return {
    schemaVersion: 1,
    defaultWorkspaceId: id,
    workspaces: [{ id, name: "Inbox", color: "#BFA7F7", order: 0 }],
    folders: [],
  };
}

export function buildWorkspaceGraph(
  schemaVersion,
  defaultWorkspaceId,
  workspaces,
  folders
) {
  const workspaceIds = new Set();
  const foldersById = new Map();
  for (const workspace of workspaces) {
    if (workspaceIds.has(workspace.id)) {
      throw new WorkspaceGraphError("duplicate-id");
    }
    workspaceIds.add(workspace.id);
    Object.freeze(workspace);
  }
  if (!workspaceIds.has(defaultWorkspaceId)) {
    throw new WorkspaceGraphError("missing-default-workspace");
  }
  for (const folder of folders) {
    if (workspaceIds.has(folder.id) || foldersById.has(folder.id)) {
      throw new WorkspaceGraphError("duplicate-id");
    }
    if (!workspaceIds.has(folder.workspaceId)) {
      throw new WorkspaceGraphError("missing-workspace");
    }
    foldersById.set(folder.id, folder);
    Object.freeze(folder.position);
    Object.freeze(folder);
  }
  for (const folder of folders) {
    if (folder.parentId === null) {
      continue;
    }
    const parent = foldersById.get(folder.parentId);
    if (!parent) {
      throw new WorkspaceGraphError("missing-parent");
    }
    if (parent.workspaceId !== folder.workspaceId) {
      throw new WorkspaceGraphError("cross-workspace-parent");
    }
  }

  // Validate each chain iteratively, reusing ancestors already visited.
  const visited = new Set();
  for (const folder of folders) {
    const chain = new Set();
    let ancestor = folder;
    while (ancestor && !visited.has(ancestor.id)) {
      if (chain.has(ancestor.id)) {
        throw new WorkspaceGraphError("folder-cycle");
      }
      chain.add(ancestor.id);
      ancestor = foldersById.get(ancestor.parentId);
    }
    for (const id of chain) {
      visited.add(id);
    }
  }

  return Object.freeze({
    schemaVersion,
    defaultWorkspaceId,
    workspaces: Object.freeze(workspaces),
    folders: Object.freeze(folders),
  });
}
