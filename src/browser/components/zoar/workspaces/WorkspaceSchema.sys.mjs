/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import {
  WorkspaceGraphError,
  buildWorkspaceGraph,
} from "moz-src:///browser/components/zoar/workspaces/WorkspaceGraph.sys.mjs";

const VERSION = 1;
const UUID =
  /^[\da-f]{8}-[\da-f]{4}-[1-8][\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i;
const MAX_WORKSPACES = 64;
const MAX_FOLDERS = 4096;
const MAX_NAME_LENGTH = 100;
const MAX_COORDINATE = 1_000_000;
const MAX_FOLDER_ICON_STORAGE = 1024 * 1024;
export const FOLDER_ICON_SIZE = 24;
const PIXEL_ICON_LENGTH = (FOLDER_ICON_SIZE ** 2 * 4 * 4) / 3;
const EMOJI_ICON = /^(?:\p{Regional_Indicator}{2}|[0-9#*]\uFE0F?\u20E3|\p{Extended_Pictographic}\uFE0F?\p{Emoji_Modifier}?(?:\u200D\p{Extended_Pictographic}\uFE0F?\p{Emoji_Modifier}?)*)$/u;

export function readFolderIcon(icon) {
  if (icon === null) {
    return null;
  }
  if (typeof icon === "string") {
    if (icon.startsWith("emoji:") && icon.length <= 54 && icon.trim() === icon && EMOJI_ICON.test(icon.slice(6))) {
      return icon;
    }
    if (icon.length === PIXEL_ICON_LENGTH + 5 && icon.startsWith("rgba:") && !/[^A-Za-z0-9+/]/.test(icon.slice(5))) {
      return icon;
    }
  }
  throw new WorkspaceGraphError("invalid-folder-icon");
}

function requireFields(record, fields) {
  if (
    !record ||
    typeof record !== "object" ||
    Array.isArray(record) ||
    Object.keys(record).length !== fields.length ||
    !fields.every(field => Object.hasOwn(record, field))
  ) {
    throw new WorkspaceGraphError("invalid-fields");
  }
}

export function readId(id) {
  if (typeof id !== "string" || !UUID.test(id)) {
    throw new WorkspaceGraphError("invalid-id");
  }
  return id.toLowerCase();
}

export function readName(name) {
  if (
    typeof name !== "string" ||
    !name.trim() ||
    name.length > MAX_NAME_LENGTH ||
    Array.from(name).some(char => {
      const code = char.codePointAt(0);
      return code < 32 || code === 127;
    })
  ) {
    throw new WorkspaceGraphError("invalid-name");
  }
  return name;
}

export function readOrder(order) {
  if (!Number.isSafeInteger(order) || order < 0) {
    throw new WorkspaceGraphError("invalid-order");
  }
  return order || 0;
}

export function readPosition(position) {
  requireFields(position, ["x", "y"]);
  const { x, y } = position;
  if (
    ![x, y].every(
      value => Number.isFinite(value) && Math.abs(value) <= MAX_COORDINATE
    )
  ) {
    throw new WorkspaceGraphError("invalid-position");
  }
  return { x: x || 0, y: y || 0 };
}

function readWorkspace(workspace) {
  requireFields(workspace, ["id", "name", "color", "order"]);
  if (
    typeof workspace.color !== "string" ||
    !/^#[\da-f]{6}$/i.test(workspace.color)
  ) {
    throw new WorkspaceGraphError("invalid-color");
  }
  return {
    id: readId(workspace.id),
    name: readName(workspace.name),
    color: workspace.color,
    order: readOrder(workspace.order),
  };
}

function readFolder(folder) {
  const hasIcon = Boolean(folder && Object.hasOwn(folder, "icon"));
  requireFields(folder, [
    "id",
    "workspaceId",
    "parentId",
    "name",
    "position",
    "order",
    ...(hasIcon ? ["icon"] : []),
  ]);
  const icon = hasIcon ? readFolderIcon(folder.icon) : null;
  return {
    id: readId(folder.id),
    workspaceId: readId(folder.workspaceId),
    parentId: folder.parentId === null ? null : readId(folder.parentId),
    name: readName(folder.name),
    position: readPosition(folder.position),
    order: readOrder(folder.order),
    ...(icon ? { icon } : {}),
  };
}

export function validateWorkspaceSchema(value) {
  const version = value?.schemaVersion;
  if (Number.isInteger(version) && version > VERSION) {
    throw new WorkspaceGraphError("unsupported-schema");
  }
  if (version !== VERSION) {
    throw new WorkspaceGraphError("invalid-schema");
  }
  requireFields(value, [
    "schemaVersion",
    "defaultWorkspaceId",
    "workspaces",
    "folders",
  ]);
  if (
    !Array.isArray(value.workspaces) ||
    !value.workspaces.length ||
    value.workspaces.length > MAX_WORKSPACES ||
    !Array.isArray(value.folders) ||
    value.folders.length > MAX_FOLDERS
  ) {
    throw new WorkspaceGraphError("invalid-graph-size");
  }

  const folders = Array.from(value.folders, readFolder);
  if (folders.reduce((total, folder) => total + (folder.icon?.length ?? 0), 0) > MAX_FOLDER_ICON_STORAGE) {
    throw new WorkspaceGraphError("folder-icon-storage-limit");
  }
  return buildWorkspaceGraph(
    VERSION,
    readId(value.defaultWorkspaceId),
    Array.from(value.workspaces, readWorkspace),
    folders
  );
}
