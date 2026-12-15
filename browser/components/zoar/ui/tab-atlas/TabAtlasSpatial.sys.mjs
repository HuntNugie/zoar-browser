/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

export const SPATIAL_NARROW_BREAKPOINT = 560;

const SPATIAL_CONFIG = Object.freeze({
  folder: Object.freeze({ cols: 4, maxRows: 256 }),
  tab: Object.freeze({ cols: 3, maxRows: 256 }),
});

const EDGE_TOLERANCE_PX = 8;

export function getSpatialConfig(kind) {
  return SPATIAL_CONFIG[kind] ?? SPATIAL_CONFIG.tab;
}

export function isExplicitSpatialPosition(position) {
  return Boolean(
    position &&
      typeof position === "object" &&
      !Array.isArray(position) &&
      Number.isFinite(position.x) &&
      Number.isFinite(position.y) &&
      position.x >= 1 &&
      position.y >= 1
  );
}

export function clampSpatialPosition(
  position,
  kind,
  maxRow = getSpatialConfig(kind).maxRows
) {
  if (!isExplicitSpatialPosition(position)) {
    return null;
  }
  const { cols, maxRows } = getSpatialConfig(kind);
  const rowLimit = Math.max(1, Math.min(maxRows, Math.floor(maxRow)));
  return {
    x: Math.min(cols, Math.max(1, Math.round(position.x))),
    y: Math.min(rowLimit, Math.max(1, Math.round(position.y))),
  };
}

function indexToSlot(index, cols) {
  return {
    x: (index % cols) + 1,
    y: Math.floor(index / cols) + 1,
  };
}

function slotToIndex(slot, cols) {
  return (slot.y - 1) * cols + (slot.x - 1);
}

function nextFreeIndex(occupied, start, limit, overflowCursorRef) {
  if (occupied.size < limit) {
    for (let index = start; index < limit; index++) {
      if (!occupied.has(index)) {
        return index;
      }
    }
    for (let index = 0; index < start; index++) {
      if (!occupied.has(index)) {
        return index;
      }
    }
  }
  while (occupied.has(overflowCursorRef.value)) {
    overflowCursorRef.value++;
  }
  return overflowCursorRef.value++;
}

export function resolveSpatialLayout(items, kind, getId, getPosition) {
  const { cols, maxRows } = getSpatialConfig(kind);
  const capacity = cols * maxRows;
  const occupied = new Set();
  const positions = new Map();
  const colliding = [];
  const unplaced = [];
  const overflowCursor = { value: capacity };
  let hasExplicit = false;

  for (const item of items) {
    const id = getId(item);
    const raw = getPosition(item);
    const clamped = clampSpatialPosition(raw, kind, maxRows);
    if (clamped) {
      hasExplicit = true;
      const index = slotToIndex(clamped, cols);
      if (!occupied.has(index)) {
        occupied.add(index);
        positions.set(id, {
          x: clamped.x,
          y: clamped.y,
          explicit: true,
          collided: false,
          overflow: false,
        });
      } else {
        colliding.push({ id, index });
      }
    } else {
      unplaced.push(id);
    }
  }

  for (const entry of colliding) {
    const index = nextFreeIndex(
      occupied,
      (entry.index + 1) % capacity,
      capacity,
      overflowCursor
    );
    occupied.add(index);
    const slot = indexToSlot(index, cols);
    positions.set(entry.id, {
      x: slot.x,
      y: slot.y,
      explicit: true,
      collided: true,
      overflow: index >= capacity,
    });
  }

  let freeCursor = 0;
  for (const id of unplaced) {
    while (occupied.has(freeCursor)) {
      freeCursor++;
    }
    occupied.add(freeCursor);
    const slot = indexToSlot(freeCursor, cols);
    positions.set(id, {
      x: slot.x,
      y: slot.y,
      explicit: false,
      collided: false,
      overflow: freeCursor >= capacity,
    });
    freeCursor++;
  }

  let maxRow = 1;
  let overflowCount = 0;
  for (const slot of positions.values()) {
    if (slot.y > maxRow) {
      maxRow = slot.y;
    }
    if (slot.overflow) {
      overflowCount++;
    }
  }

  const orderedItems = [...items].sort((a, b) => {
    const first = positions.get(getId(a));
    const second = positions.get(getId(b));
    return first.y - second.y || first.x - second.x;
  });

  const dropRows = Math.min(maxRows, Math.max(2, Math.min(maxRow, maxRows) + 1));
  return {
    cols,
    maxRow,
    dropRows,
    hasExplicit,
    overflowCount,
    orderedItems,
    positions,
  };
}

export function slotFromPoint(
  rect,
  clientX,
  clientY,
  cols,
  rows,
  rtl = false
) {
  if (
    !rect ||
    rect.width <= 0 ||
    rect.height <= 0 ||
    !Number.isFinite(clientX) ||
    !Number.isFinite(clientY)
  ) {
    return null;
  }
  if (
    clientX < rect.left - EDGE_TOLERANCE_PX ||
    clientX > rect.right + EDGE_TOLERANCE_PX ||
    clientY < rect.top - EDGE_TOLERANCE_PX ||
    clientY > rect.bottom + EDGE_TOLERANCE_PX
  ) {
    return null;
  }
  const relX = Math.max(0, Math.min(rect.width - 0.01, clientX - rect.left));
  const relY = Math.max(0, Math.min(rect.height - 0.01, clientY - rect.top));
  const rawCol = Math.min(cols, Math.floor((relX / rect.width) * cols) + 1);
  const x = rtl ? cols - rawCol + 1 : rawCol;
  const y = Math.min(rows, Math.floor((relY / rect.height) * rows) + 1);
  return { x, y };
}

export function stepSpatialPosition(current, key, kind, maxRow, rtl = false) {
  const { cols, maxRows } = getSpatialConfig(kind);
  const rowLimit = Math.max(1, Math.min(maxRows, Math.floor(maxRow)));
  const start = clampSpatialPosition(current, kind, rowLimit) ?? {
    x: 1,
    y: 1,
  };
  const stepX = rtl ? -1 : 1;
  switch (key) {
    case "ArrowLeft":
      return { x: Math.max(1, Math.min(cols, start.x - stepX)), y: start.y };
    case "ArrowRight":
      return { x: Math.max(1, Math.min(cols, start.x + stepX)), y: start.y };
    case "ArrowUp":
      return { x: start.x, y: Math.max(1, start.y - 1) };
    case "ArrowDown":
      return { x: start.x, y: Math.min(rowLimit, start.y + 1) };
    case "Home":
      return { x: 1, y: start.y };
    case "End":
      return { x: cols, y: start.y };
    default:
      return null;
  }
}
