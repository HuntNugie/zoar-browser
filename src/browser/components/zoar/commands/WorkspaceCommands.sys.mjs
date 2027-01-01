/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { WorkspaceGraphError } from "moz-src:///browser/components/zoar/workspaces/WorkspaceGraph.sys.mjs";
import {
  readFolderIcon,
  readId,
  readName,
  readOrder,
  readPosition,
} from "moz-src:///browser/components/zoar/workspaces/WorkspaceSchema.sys.mjs";

function readBoolean(value) {
  if (typeof value !== "boolean") {
    throw new WorkspaceGraphError("invalid-boolean");
  }
  return value;
}

function readColor(color) {
  if (typeof color !== "string" || !/^#[\da-f]{6}$/i.test(color)) {
    throw new WorkspaceGraphError("invalid-color");
  }
  return color;
}

function readParent(id) {
  return id === null ? null : readId(id);
}

function readPolicy(expected) {
  return value => {
    if (value !== expected) {
      throw new WorkspaceGraphError("invalid-rehome-policy");
    }
    return value;
  };
}

const COMMAND_FIELDS = {
  "workspace.create": { name: readName, color: readColor, order: readOrder },
  "workspace.rename": { workspaceId: readId, name: readName },
  "workspace.select": { workspaceId: readId },
  "workspace.delete": {
    workspaceId: readId,
    confirmed: readBoolean,
    rehome: readPolicy("inbox"),
  },
  "folder.create": {
    workspaceId: readId,
    parentId: readParent,
    name: readName,
    position: readPosition,
    order: readOrder,
  },
  "folder.rename": { folderId: readId, name: readName },
  "folder.setIcon": { folderId: readId, icon: readFolderIcon },
  "folder.move": {
    folderId: readId,
    workspaceId: readId,
    parentId: readParent,
  },
  "folder.reorder": { folderId: readId, order: readOrder },
  "folder.setPosition": { folderId: readId, position: readPosition },
  "folder.delete": {
    folderId: readId,
    confirmed: readBoolean,
    rehome: readPolicy("parent"),
  },
  "tab.select": { tabId: readId },
  "tab.selectLive": { tabId: readId },
  "tab.close": { tabId: readId },
  "tab.pin": { tabId: readId, pinned: readBoolean },
  "tab.move": { tabId: readId, workspaceId: readId, folderId: readParent },
  "tab.reorder": { tabId: readId, order: readOrder },
  "tab.setPosition": { tabId: readId, position: readPosition },
  "tab.setFavorite": { tabId: readId, favorite: readBoolean },
  "tab.unload": { tabId: readId },
};

const RELATIVE_TAB_ORDER = {
  tabId: readId,
  anchorId: readId,
  before: readBoolean,
};

const RELATIVE_FOLDER_ORDER = {
  folderId: readId,
  anchorId: readId,
  before: readBoolean,
};

export function parseWorkspaceCommand(input) {
  if (
    !input ||
    typeof input.type !== "string" ||
    !Object.hasOwn(COMMAND_FIELDS, input.type)
  ) {
    throw new WorkspaceGraphError("unknown-command");
  }
  const fields = Object.entries(
    input.type === "tab.reorder" && Object.hasOwn(input, "anchorId")
      ? RELATIVE_TAB_ORDER
      : input.type === "folder.reorder" && Object.hasOwn(input, "anchorId")
        ? RELATIVE_FOLDER_ORDER
        : COMMAND_FIELDS[input.type]
  );
  if (
    Object.keys(input).length !== fields.length + 2 ||
    !Object.hasOwn(input, "type") ||
    !Object.hasOwn(input, "expectedRevision") ||
    !fields.every(([name]) => Object.hasOwn(input, name))
  ) {
    throw new WorkspaceGraphError("invalid-fields");
  }
  return {
    type: input.type,
    expectedRevision: readOrder(input.expectedRevision),
    ...Object.fromEntries(
      fields.map(([name, validate]) => [name, validate(input[name])])
    ),
  };
}

export function indexGraph(graph) {
  return {
    defaultWorkspaceId: graph.defaultWorkspaceId,
    workspaces: new Map(
      graph.workspaces.map(workspace => [workspace.id, workspace])
    ),
    folders: new Map(graph.folders.map(folder => [folder.id, folder])),
  };
}

function target(records, id) {
  const record = records.get(id);
  if (!record) {
    throw new WorkspaceGraphError("invalid-target");
  }
  return record;
}

export function checkDestination(index, workspaceId, folderId) {
  target(index.workspaces, workspaceId);
  if (
    folderId !== null &&
    target(index.folders, folderId).workspaceId !== workspaceId
  ) {
    throw new WorkspaceGraphError("cross-workspace-parent");
  }
}

function confirmDeletion(command) {
  if (!command.confirmed) {
    throw new WorkspaceGraphError("confirmation-required");
  }
}

export function applyGraphCommand(graph, command, generateId) {
  const index = indexGraph(graph);
  const { workspaceId, folderId, parentId, name, position, color, order } =
    command;
  switch (command.type) {
    case "workspace.create": {
      const id = generateId();
      return {
        id,
        graph: {
          ...graph,
          workspaces: [...graph.workspaces, { id, name, color, order }],
        },
      };
    }
    case "workspace.rename":
      target(index.workspaces, workspaceId);
      return {
        id: workspaceId,
        graph: {
          ...graph,
          workspaces: graph.workspaces.map(workspace =>
            workspace.id === workspaceId ? { ...workspace, name } : workspace
          ),
        },
      };
    case "workspace.delete":
      confirmDeletion(command);
      target(index.workspaces, workspaceId);
      if (workspaceId === graph.defaultWorkspaceId) {
        throw new WorkspaceGraphError("protected-inbox");
      }
      return {
        id: workspaceId,
        graph: {
          ...graph,
          workspaces: graph.workspaces.filter(
            workspace => workspace.id !== workspaceId
          ),
          folders: graph.folders.map(folder =>
            folder.workspaceId === workspaceId
              ? { ...folder, workspaceId: graph.defaultWorkspaceId }
              : folder
          ),
        },
      };
    case "folder.create": {
      checkDestination(index, workspaceId, parentId);
      const id = generateId();
      return {
        id,
        graph: {
          ...graph,
          folders: [
            ...graph.folders,
            { id, workspaceId, parentId, name, position, order },
          ],
        },
      };
    }
    case "folder.rename":
      target(index.folders, folderId);
      return {
        id: folderId,
        graph: {
          ...graph,
          folders: graph.folders.map(folder =>
            folder.id === folderId ? { ...folder, name } : folder
          ),
        },
      };
    case "folder.setIcon": {
      const folder = target(index.folders, folderId);
      const { icon } = command;
      if ((folder.icon ?? null) === icon) {
        return { id: folderId, graph };
      }
      return {
        id: folderId,
        graph: {
          ...graph,
          folders: graph.folders.map(entry =>
            entry === folder ? { ...folder, icon } : entry
          ),
        },
      };
    }
    case "folder.move": {
      const folder = target(index.folders, folderId);
      if (folder.workspaceId !== workspaceId) {
        throw new WorkspaceGraphError("cross-workspace-folder-move");
      }
      checkDestination(index, workspaceId, parentId);
      return {
        id: folderId,
        graph: {
          ...graph,
          folders: graph.folders.map(entry =>
            entry.id === folderId ? { ...entry, parentId } : entry
          ),
        },
      };
    }
    case "folder.setPosition": {
      const folder = target(index.folders, folderId);
      if (
        folder.position.x === position.x &&
        folder.position.y === position.y
      ) {
        return { id: folderId, graph };
      }
      return {
        id: folderId,
        graph: {
          ...graph,
          folders: graph.folders.map(entry =>
            entry.id === folderId ? { ...entry, position } : entry
          ),
        },
      };
    }
    case "folder.reorder": {
      const folder = target(index.folders, folderId);
      if (!Object.hasOwn(command, "anchorId")) {
        if (folder.order === order) {
          return { id: folderId, graph };
        }
        return {
          id: folderId,
          graph: {
            ...graph,
            folders: graph.folders.map(entry =>
              entry.id === folderId ? { ...entry, order } : entry
            ),
          },
        };
      }
      const anchor = target(index.folders, command.anchorId);
      if (
        folder === anchor ||
        folder.workspaceId !== anchor.workspaceId ||
        folder.parentId !== anchor.parentId
      ) {
        throw new WorkspaceGraphError("invalid-reorder-target");
      }
      const group = graph.folders
        .filter(
          entry =>
            entry.workspaceId === folder.workspaceId &&
            entry.parentId === folder.parentId
        )
        .sort(
          (a, b) => a.order - b.order || (a.id < b.id ? -1 : a.id !== b.id ? 1 : 0)
        );
      const original = group.indexOf(folder);
      group.splice(original, 1);
      const insertion = group.indexOf(anchor) + Number(!command.before);
      if (original === insertion) {
        return { id: folderId, graph };
      }
      const lower = group[insertion - 1]?.order ?? -1;
      const upper = group[insertion]?.order ?? Number.MAX_SAFE_INTEGER;
      group.splice(insertion, 0, folder);
      const updates = new Map(
        upper - lower > 1
          ? [[folder.id, lower + 1]]
          : group.map((entry, nextOrder) => [entry.id, nextOrder])
      );
      return {
        id: folderId,
        graph: {
          ...graph,
          folders: graph.folders.map(entry =>
            updates.has(entry.id)
              ? { ...entry, order: updates.get(entry.id) }
              : entry
          ),
        },
      };
    }
    case "folder.delete": {
      confirmDeletion(command);
      const folder = target(index.folders, folderId);
      return {
        id: folderId,
        rehome: folder,
        graph: {
          ...graph,
          folders: graph.folders
            .filter(entry => entry.id !== folderId)
            .map(entry =>
              entry.parentId === folderId
                ? { ...entry, parentId: folder.parentId }
                : entry
            ),
        },
      };
    }
    default:
      throw new WorkspaceGraphError("unknown-command");
  }
}
