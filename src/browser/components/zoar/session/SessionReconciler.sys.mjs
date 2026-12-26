/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import {
  readId,
  readOrder,
  readPosition,
} from "moz-src:///browser/components/zoar/workspaces/WorkspaceSchema.sys.mjs";

function readOrDefault(read, value, fallback) {
  try {
    return read(value);
  } catch {
    return fallback;
  }
}

export function reconcileMembership(value, index, rehome) {
  let workspaceId = readOrDefault(readId, value.workspaceId, null);
  let folderId = readOrDefault(readId, value.folderId, null);
  const wasRehomed =
    rehome && folderId === rehome.id && !index.folders.has(folderId);
  if (wasRehomed) {
    workspaceId = rehome.workspaceId;
    folderId = rehome.parentId;
  }
  const folder = index.folders.get(folderId);
  if (folder) {
    workspaceId = folder.workspaceId;
  } else if (folderId || (value.folderId != null && !wasRehomed)) {
    workspaceId = null;
    folderId = null;
  }
  if (!index.workspaces.has(workspaceId)) {
    workspaceId = index.defaultWorkspaceId;
    folderId = null;
  }
  const position = readOrDefault(readPosition, value.position, { x: 0, y: 0 });
  return {
    workspaceId,
    folderId,
    position,
    order: readOrDefault(readOrder, value.order, 0),
    favorite: value.favorite === true,
  };
}

export function membershipMatches(value, membership) {
  return (
    value.workspaceId === membership.workspaceId &&
    value.folderId === membership.folderId &&
    value.position?.x === membership.position.x &&
    value.position?.y === membership.position.y &&
    value.order === membership.order &&
    value.favorite === membership.favorite
  );
}

export function readWorkspaceSelection(raw, index) {
  let value;
  try {
    value = raw && JSON.parse(raw);
  } catch {
    value = null;
  }
  const unsupported =
    Number.isInteger(value?.schemaVersion) && value.schemaVersion > 1;
  const selected =
    value?.schemaVersion === 1 &&
    readOrDefault(readId, value.selectedWorkspaceId, null);
  const selectedWorkspaceId = index.workspaces.has(selected)
    ? selected
    : index.defaultWorkspaceId;
  return {
    value,
    selectedWorkspaceId,
    unsupported,
    needsRepair: Boolean(
      raw &&
      !unsupported &&
      (value?.schemaVersion !== 1 ||
        value.selectedWorkspaceId !== selectedWorkspaceId)
    ),
  };
}

export function serializeWorkspaceSelection(value, selectedWorkspaceId) {
  return JSON.stringify({
    ...(value && typeof value === "object" && !Array.isArray(value)
      ? value
      : {}),
    schemaVersion: 1,
    selectedWorkspaceId,
  });
}
