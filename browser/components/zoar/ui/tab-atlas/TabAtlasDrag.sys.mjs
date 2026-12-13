/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { sameGroup } from "moz-src:///browser/components/zoar/ui/tab-atlas/TabAtlasEditing.sys.mjs";

const TYPE = "application/x-zoar-atlas";
const TARGET = ".zoar-atlas-card, .zoar-atlas-crumb";

function ownedTab(snapshot, id) {
  return snapshot.tabs.find(row => row.persistentId === id && row.membership);
}

function folderDrop(snapshot, source, destination, folders) {
  const { selectedWorkspaceId: workspaceId } = snapshot;
  if (folders.get(source.id)?.workspaceId !== workspaceId) {
    return null;
  }
  for (let id = destination; id; id = folders.get(id)?.parentId) {
    if (id === source.id) {
      return null;
    }
  }
  return {
    type: "folder.move",
    folderId: source.id,
    workspaceId,
    parentId: destination,
  };
}

function dropCommand(snapshot, source, target, x) {
  const { selectedWorkspaceId: workspaceId } = snapshot;
  if (Object.hasOwn(target.dataset, "atlasFolder")) {
    const folderId = target.dataset.atlasFolder || null;
    const folders = new Map(
      snapshot.graph.folders.map(folder => [folder.id, folder])
    );
    if (folderId && folders.get(folderId)?.workspaceId !== workspaceId) {
      return null;
    }
    if (source.folder) {
      return folderDrop(snapshot, source, folderId, folders);
    }
    return ownedTab(snapshot, source.id)
      ? { type: "tab.move", tabId: source.id, workspaceId, folderId }
      : null;
  }
  const tab = !source.folder && ownedTab(snapshot, source.id);
  const anchor = ownedTab(snapshot, target.dataset.atlasTab);
  if (
    !tab ||
    !anchor ||
    tab === anchor ||
    tab.pinned !== anchor.pinned ||
    !sameGroup(tab.membership, anchor.membership)
  ) {
    return null;
  }
  const { left, width } = target.getBoundingClientRect();
  const rtl =
    target.ownerDocument.defaultView.getComputedStyle(target).direction ===
    "rtl";
  return {
    type: "tab.reorder",
    tabId: source.id,
    anchorId: anchor.persistentId,
    before: x < left + width / 2 !== rtl,
  };
}

export function listenForAtlasDrag(
  panel,
  signal,
  getSnapshot,
  execute,
  feedback
) {
  let source;
  let highlighted;
  const listen = { signal };
  const highlight = (target, value) => {
    if (highlighted !== target) {
      highlighted?.removeAttribute("data-atlas-drop");
    }
    highlighted = target;
    highlighted?.setAttribute("data-atlas-drop", value);
  };
  const clear = () => {
    source = null;
    highlight(null);
  };
  const targetOf = event => event.target.closest?.(TARGET);
  const isInternal = event =>
    source &&
    event.dataTransfer?.types.length === 1 &&
    event.dataTransfer.types[0] === TYPE;

  panel.addEventListener(
    "dragstart",
    event => {
      const card = targetOf(event);
      if (
        !event.dataTransfer ||
        !card?.draggable ||
        !card.matches(".zoar-atlas-card")
      ) {
        event.preventDefault();
        return;
      }
      const snapshot = getSnapshot();
      if (!snapshot?.graph) {
        event.preventDefault();
        return;
      }
      source = {
        id: card.dataset.atlasFolder || card.dataset.atlasTab,
        folder: Boolean(card.dataset.atlasFolder),
        token: Services.uuid.generateUUID().toString(),
        revision: snapshot.graphRevision,
      };
      event.dataTransfer.clearData();
      event.dataTransfer.setData(TYPE, source.token);
      event.dataTransfer.effectAllowed = "move";
    },
    listen
  );
  panel.addEventListener(
    "dragover",
    event => {
      event.preventDefault();
      const target = targetOf(event);
      const snapshot = getSnapshot();
      const command =
        isInternal(event) &&
        target &&
        snapshot?.graph &&
        dropCommand(snapshot, source, target, event.clientX);
      event.dataTransfer.dropEffect = command ? "move" : "none";
      highlight(
        command ? target : null,
        command?.type === "tab.reorder"
          ? command.before
            ? "before"
            : "after"
          : "move"
      );
    },
    listen
  );
  panel.addEventListener(
    "dragleave",
    event => {
      if (!highlighted?.contains(event.relatedTarget)) {
        highlight(null);
      }
    },
    listen
  );
  panel.addEventListener(
    "drop",
    event => {
      event.preventDefault();
      event.stopPropagation();
      const target = targetOf(event);
      const snapshot = getSnapshot();
      const internal =
        isInternal(event) && event.dataTransfer.getData(TYPE) === source.token;
      const revision = source?.revision;
      const command =
        internal &&
        target &&
        snapshot?.graph &&
        dropCommand(snapshot, source, target, event.clientX);
      clear();
      if (internal && snapshot && snapshot.graphRevision !== revision) {
        feedback("zoar-atlas-feedback-stale", true);
      } else if (command) {
        execute(command, revision);
      } else {
        feedback("zoar-atlas-feedback-drop", true);
      }
    },
    listen
  );
  panel.addEventListener(
    "dragend",
    () => {
      if (source) {
        clear();
        feedback("zoar-atlas-feedback-cancelled");
      }
    },
    listen
  );
  signal.addEventListener("abort", clear, { once: true });
}
