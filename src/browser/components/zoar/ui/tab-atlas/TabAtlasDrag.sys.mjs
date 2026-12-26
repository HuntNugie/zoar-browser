/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { sameGroup } from "moz-src:///browser/components/zoar/ui/tab-atlas/TabAtlasEditing.sys.mjs";
import { slotFromPoint } from "moz-src:///browser/components/zoar/ui/tab-atlas/TabAtlasSpatial.sys.mjs";

const TYPE = "application/x-zoar-atlas";
const TARGET = ".zoar-atlas-card, .zoar-atlas-crumb";
const DRAG_THRESHOLD_PX = 4;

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

function spatialDropForGrid(panel, snapshot, source, grid, clientX, clientY) {
  if (!grid || panel.hasAttribute("data-atlas-narrow")) {
    return null;
  }
  const kind = grid.dataset.atlasSpatial;
  if (
    (source.folder && kind !== "folder") ||
    (!source.folder && (source.pinned || kind !== "tab"))
  ) {
    return null;
  }
  const cols = Number(grid.dataset.atlasCols);
  const rows = Number(grid.dataset.atlasDropRows || grid.dataset.atlasRows);
  if (!cols || !rows) {
    return null;
  }
  const rtl =
    grid.ownerDocument.defaultView.getComputedStyle(grid).direction === "rtl";
  const slot = slotFromPoint(
    grid.getBoundingClientRect(),
    clientX,
    clientY,
    cols,
    rows,
    rtl
  );
  if (!slot) {
    return { grid, cols, rows, slot: null, command: null };
  }
  if (source.folder) {
    const folder = snapshot.graph.folders.find(row => row.id === source.id);
    if (!folder || folder.workspaceId !== snapshot.selectedWorkspaceId) {
      return null;
    }
    return {
      grid,
      cols,
      rows,
      slot,
      command: {
        type: "folder.setPosition",
        folderId: source.id,
        position: slot,
      },
    };
  }
  const tab = ownedTab(snapshot, source.id);
  if (!tab || tab.pinned) {
    return null;
  }
  return {
    grid,
    cols,
    rows,
    slot,
    command: {
      type: "tab.setPosition",
      tabId: source.id,
      position: slot,
    },
  };
}

export function listenForAtlasDrag(
  view,
  signal,
  getSnapshot,
  execute,
  feedback,
  onSpatialDragStart
) {
  const { panel } = view;
  const win = panel.ownerDocument.defaultView;
  let source;
  let highlighted;
  let pointerSession = null;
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
    view.clearSpatialSlots();
  };
  const targetOf = event => event.target.closest?.(TARGET);
  const gridOf = event =>
    event.target.closest?.(".zoar-atlas-grid[data-atlas-spatial]");
  const isInternal = event =>
    source &&
    event.dataTransfer?.types.length === 1 &&
    event.dataTransfer.types[0] === TYPE;

  const endPointerSession = (cancelFeedback = false) => {
    const active = pointerSession;
    if (!active) {
      return;
    }
    pointerSession = null;
    active.abort.abort();
    if (active.captured) {
      try {
        active.grip.releasePointerCapture(active.pointerId);
      } catch {
        // Synthetic or already-released pointer capture.
      }
    }
    delete active.item.dataset.atlasDragging;
    active.item.style.removeProperty("transform");
    view.clearSpatialSlots();
    if (cancelFeedback) {
      feedback("zoar-atlas-feedback-cancelled");
    }
  };

  panel.addEventListener(
    "pointerdown",
    event => {
      if (event.button !== 0 || pointerSession) {
        return;
      }
      const grip = event.target.closest?.(".zoar-atlas-card-grip");
      if (!grip || grip.hidden || panel.hasAttribute("data-atlas-narrow")) {
        return;
      }
      const item = grip.closest(".zoar-atlas-item");
      const grid = grip.closest(".zoar-atlas-grid[data-atlas-spatial]");
      const snapshot = getSnapshot();
      if (!item || !grid || !snapshot?.graph) {
        return;
      }
      const kind = grip.dataset.atlasGrip;
      const id = grip.dataset.atlasGripId;
      const cols = Number(grid.dataset.atlasCols);
      const dropRows = Number(
        grid.dataset.atlasDropRows || grid.dataset.atlasRows
      );
      if (!kind || !id || !cols || !dropRows) {
        return;
      }
      const originSlot = {
        x: Number(item.dataset.spatialCol) || 1,
        y: Number(item.dataset.spatialRow) || 1,
      };
      const rtl = win.getComputedStyle(grid).direction === "rtl";
      const abort = new win.AbortController();
      const dragListen = { signal: abort.signal };
      const session = (pointerSession = {
        pointerId: event.pointerId,
        grip,
        item,
        grid,
        kind,
        id,
        cols,
        dropRows,
        rtl,
        originSlot,
        startX: event.clientX,
        startY: event.clientY,
        revision: snapshot.graphRevision,
        dragging: false,
        captured: false,
        targetSlot: originSlot,
        abort,
      });

      win.addEventListener(
        "pointermove",
        moveEvent => {
          if (
            pointerSession !== session ||
            moveEvent.pointerId !== session.pointerId
          ) {
            return;
          }
          const dx = moveEvent.clientX - session.startX;
          const dy = moveEvent.clientY - session.startY;
          if (!session.dragging) {
            if (Math.hypot(dx, dy) < DRAG_THRESHOLD_PX) {
              return;
            }
            session.dragging = true;
            onSpatialDragStart?.();
            try {
              session.grip.setPointerCapture(session.pointerId);
              session.captured = true;
            } catch {
              // Allow synthetic pointer events in tests without active capture.
            }
            session.item.dataset.atlasDragging = "spatial";
            view.showSpatialSlots(
              session.grid,
              session.cols,
              session.dropRows,
              session.originSlot,
              false
            );
          }
          moveEvent.preventDefault();
          session.item.style.transform = `translate3d(${dx}px, ${dy}px, 0)`;
          const slot = slotFromPoint(
            session.grid.getBoundingClientRect(),
            moveEvent.clientX,
            moveEvent.clientY,
            session.cols,
            session.dropRows,
            session.rtl
          );
          session.targetSlot = slot;
          view.showSpatialSlots(
            session.grid,
            session.cols,
            session.dropRows,
            slot,
            !slot
          );
        },
        dragListen
      );

      win.addEventListener(
        "pointerup",
        upEvent => {
          if (
            pointerSession !== session ||
            upEvent.pointerId !== session.pointerId
          ) {
            return;
          }
          const { dragging, targetSlot, originSlot: origin, revision } =
            session;
          endPointerSession(false);
          if (!dragging) {
            return;
          }
          session.grip.dataset.atlasSuppressClick = "true";
          win.queueMicrotask(() => {
            delete session.grip.dataset.atlasSuppressClick;
          });
          const current = getSnapshot();
          if (current && current.graphRevision !== revision) {
            feedback("zoar-atlas-feedback-stale", true);
          } else if (!targetSlot) {
            feedback("zoar-atlas-feedback-bounds", true);
          } else if (
            targetSlot.x === origin.x &&
            targetSlot.y === origin.y
          ) {
            feedback("zoar-atlas-feedback-unchanged");
          } else {
            execute(
              session.kind === "folder"
                ? {
                    type: "folder.setPosition",
                    folderId: session.id,
                    position: targetSlot,
                  }
                : {
                    type: "tab.setPosition",
                    tabId: session.id,
                    position: targetSlot,
                  },
              revision
            );
          }
        },
        dragListen
      );

      win.addEventListener(
        "pointercancel",
        cancelEvent => {
          if (
            pointerSession === session &&
            cancelEvent.pointerId === session.pointerId
          ) {
            endPointerSession(session.dragging);
          }
        },
        dragListen
      );

      win.addEventListener(
        "keydown",
        keyEvent => {
          if (
            pointerSession === session &&
            session.dragging &&
            keyEvent.key === "Escape" &&
            !keyEvent.isComposing
          ) {
            keyEvent.preventDefault();
            keyEvent.stopPropagation();
            endPointerSession(true);
          }
        },
        { signal: abort.signal, capture: true }
      );

      win.addEventListener(
        "resize",
        () => {
          if (pointerSession === session) {
            endPointerSession(false);
          }
        },
        dragListen
      );
    },
    listen
  );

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
      const id = card.dataset.atlasFolder || card.dataset.atlasTab;
      const folder = Boolean(card.dataset.atlasFolder);
      const tab = !folder ? ownedTab(snapshot, id) : null;
      onSpatialDragStart?.();
      source = {
        id,
        folder,
        pinned: Boolean(tab?.pinned),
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
      if (!isInternal(event) || !snapshot?.graph) {
        event.dataTransfer.dropEffect = "none";
        highlight(null);
        view.clearSpatialSlots();
        return;
      }
      if (target) {
        view.clearSpatialSlots();
        const command = dropCommand(snapshot, source, target, event.clientX);
        event.dataTransfer.dropEffect = command ? "move" : "none";
        highlight(
          command ? target : null,
          command?.type === "tab.reorder"
            ? command.before
              ? "before"
              : "after"
            : "move"
        );
        return;
      }
      highlight(null);
      const grid = gridOf(event);
      const spatial = spatialDropForGrid(
        panel,
        snapshot,
        source,
        grid,
        event.clientX,
        event.clientY
      );
      if (spatial) {
        view.showSpatialSlots(
          spatial.grid,
          spatial.cols,
          spatial.rows,
          spatial.slot,
          !spatial.slot
        );
        event.dataTransfer.dropEffect = spatial.command ? "move" : "none";
      } else {
        view.clearSpatialSlots();
        event.dataTransfer.dropEffect = "none";
      }
    },
    listen
  );
  panel.addEventListener(
    "dragleave",
    event => {
      if (!highlighted?.contains(event.relatedTarget)) {
        highlight(null);
      }
      if (!panel.contains(event.relatedTarget)) {
        view.clearSpatialSlots();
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
      const grid = !target ? gridOf(event) : null;
      const snapshot = getSnapshot();
      const internal =
        isInternal(event) && event.dataTransfer.getData(TYPE) === source.token;
      const revision = source?.revision;
      const command =
        internal && snapshot?.graph
          ? target
            ? dropCommand(snapshot, source, target, event.clientX)
            : spatialDropForGrid(
                panel,
                snapshot,
                source,
                grid,
                event.clientX,
                event.clientY
              )?.command
          : null;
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
  signal.addEventListener(
    "abort",
    () => {
      endPointerSession(false);
      clear();
    },
    { once: true }
  );
}
