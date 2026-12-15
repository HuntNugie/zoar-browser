/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

const { createInboxGraph } = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/workspaces/WorkspaceGraph.sys.mjs"
);
const { applyGraphCommand, parseWorkspaceCommand } = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/commands/WorkspaceCommands.sys.mjs"
);
const {
  clampSpatialPosition,
  isExplicitSpatialPosition,
  resolveSpatialLayout,
  slotFromPoint,
  stepSpatialPosition,
} = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/ui/tab-atlas/TabAtlasSpatial.sys.mjs"
);

function uuid() {
  return Services.uuid.generateUUID().toString().slice(1, -1);
}

add_task(function test_folder_spatial_and_reorder_commands() {
  const inbox = uuid();
  let graph = createInboxGraph(inbox);
  const f1 = uuid();
  const f2 = uuid();
  const f3 = uuid();
  const child = uuid();
  graph.folders.push(
    {
      id: f1,
      workspaceId: inbox,
      parentId: null,
      name: "Backend",
      position: { x: 0, y: 0 },
      order: 0,
    },
    {
      id: f2,
      workspaceId: inbox,
      parentId: null,
      name: "Frontend",
      position: { x: 0, y: 0 },
      order: 1,
    },
    {
      id: f3,
      workspaceId: inbox,
      parentId: null,
      name: "Database",
      position: { x: 0, y: 0 },
      order: 2,
    },
    {
      id: child,
      workspaceId: inbox,
      parentId: f1,
      name: "Laravel",
      position: { x: 0, y: 0 },
      order: 0,
    }
  );

  const setPos = parseWorkspaceCommand({
    type: "folder.setPosition",
    expectedRevision: 1,
    folderId: f1.toUpperCase(),
    position: { x: 3, y: 2 },
  });
  Assert.deepEqual(setPos, {
    type: "folder.setPosition",
    expectedRevision: 1,
    folderId: f1,
    position: { x: 3, y: 2 },
  });

  const moved = applyGraphCommand(graph, setPos, uuid);
  const updatedF1 = moved.graph.folders.find(row => row.id === f1);
  Assert.deepEqual(updatedF1.position, { x: 3, y: 2 });
  Assert.equal(updatedF1.parentId, null, "Spatial move preserves parentId");
  Assert.equal(updatedF1.workspaceId, inbox, "Spatial move preserves workspaceId");
  Assert.equal(updatedF1.order, 0, "Spatial move preserves order");

  // Re-applying identical position is a graph no-op.
  const same = applyGraphCommand(moved.graph, setPos, uuid);
  Assert.equal(same.graph, moved.graph, "Identical position returns same graph");

  // Invalid coordinates rejected.
  for (const bad of [
    { x: Number.NaN, y: 1 },
    { x: 1, y: Number.POSITIVE_INFINITY },
    { x: Number.NEGATIVE_INFINITY, y: 1 },
    { x: 1_000_001, y: 1 },
    { x: "2", y: 1 },
    { x: 1, y: 1, z: 1 },
    null,
  ]) {
    Assert.throws(
      () =>
        parseWorkspaceCommand({
          type: "folder.setPosition",
          expectedRevision: 1,
          folderId: f1,
          position: bad,
        }),
      /invalid-(position|fields)/
    );
    Assert.throws(
      () =>
        parseWorkspaceCommand({
          type: "tab.setPosition",
          expectedRevision: 1,
          tabId: f1,
          position: bad,
        }),
      /invalid-(position|fields)/
    );
  }

  // Unknown folder rejected.
  Assert.throws(
    () =>
      applyGraphCommand(
        moved.graph,
        parseWorkspaceCommand({
          type: "folder.setPosition",
          expectedRevision: 1,
          folderId: uuid(),
          position: { x: 2, y: 1 },
        }),
        uuid
      ),
    /invalid-target/
  );

  // Relative folder.reorder within same parent.
  const reorderBefore = parseWorkspaceCommand({
    type: "folder.reorder",
    expectedRevision: 1,
    folderId: f3,
    anchorId: f1,
    before: true,
  });
  const reordered = applyGraphCommand(moved.graph, reorderBefore, uuid);
  const byId = new Map(reordered.graph.folders.map(row => [row.id, row]));
  Assert.less(byId.get(f3).order, byId.get(f1).order);
  Assert.deepEqual(
    byId.get(f1).position,
    { x: 3, y: 2 },
    "Folder reorder preserves spatial position"
  );

  // Reject cross-parent folder.reorder.
  Assert.throws(
    () =>
      applyGraphCommand(
        reordered.graph,
        parseWorkspaceCommand({
          type: "folder.reorder",
          expectedRevision: 1,
          folderId: child,
          anchorId: f1,
          before: true,
        }),
        uuid
      ),
    /invalid-reorder-target/
  );
});

add_task(function test_spatial_layout_bounds_collisions_and_stepping() {
  Assert.ok(!isExplicitSpatialPosition({ x: 0, y: 0 }));
  Assert.ok(!isExplicitSpatialPosition({ x: -10, y: 2 }));
  Assert.ok(!isExplicitSpatialPosition({ x: Number.NaN, y: 1 }));
  Assert.ok(isExplicitSpatialPosition({ x: 2, y: 3 }));

  Assert.equal(clampSpatialPosition({ x: 0, y: 1 }, "folder"), null);
  Assert.equal(clampSpatialPosition({ x: Number.NaN, y: 1 }, "tab"), null);
  Assert.deepEqual(clampSpatialPosition({ x: 99, y: 500 }, "folder", 10), {
    x: 4,
    y: 10,
  });
  Assert.deepEqual(clampSpatialPosition({ x: 99, y: 5 }, "tab", 10), {
    x: 3,
    y: 5,
  });

  // Collision resolution + unplaced auto-fill + corrupt position fallback.
  const items = [
    { id: "a", position: { x: 2, y: 1 } },
    { id: "b", position: { x: 2, y: 1 } }, // Collides with a
    { id: "c", position: { x: 0, y: 0 } }, // Unplaced
    { id: "d", position: { x: Number.NaN, y: -5 } }, // Corrupt -> auto-placed
  ];
  const layout = resolveSpatialLayout(
    items,
    "folder",
    item => item.id,
    item => item.position
  );
  Assert.equal(layout.cols, 4);
  Assert.equal(layout.hasExplicit, true);
  Assert.deepEqual(
    { x: layout.positions.get("a").x, y: layout.positions.get("a").y },
    { x: 2, y: 1 }
  );
  Assert.equal(layout.positions.get("b").collided, true);
  Assert.deepEqual(
    { x: layout.positions.get("b").x, y: layout.positions.get("b").y },
    { x: 3, y: 1 }
  );
  Assert.deepEqual(
    { x: layout.positions.get("c").x, y: layout.positions.get("c").y },
    { x: 1, y: 1 }
  );
  Assert.deepEqual(
    { x: layout.positions.get("d").x, y: layout.positions.get("d").y },
    { x: 4, y: 1 }
  );
  Assert.deepEqual(
    layout.orderedItems.map(item => item.id),
    ["c", "a", "b", "d"],
    "Ordered items follow spatial reading order"
  );

  // Large 260-tab O(N) layout has zero duplicate slots.
  const many = Array.from({ length: 260 }, (_, idx) => ({
    id: "t-" + idx,
    position: idx === 10 ? { x: 3, y: 2 } : { x: 0, y: 0 },
  }));
  const manyLayout = resolveSpatialLayout(
    many,
    "tab",
    item => item.id,
    item => item.position
  );
  const uniqueSlots = new Set(
    [...manyLayout.positions.values()].map(s => `${s.x}:${s.y}`)
  );
  Assert.equal(uniqueSlots.size, 260, "All 260 items occupy unique slots");
  Assert.deepEqual(
    { x: manyLayout.positions.get("t-10").x, y: manyLayout.positions.get("t-10").y },
    { x: 3, y: 2 }
  );

  // Point-to-slot mapping (LTR, RTL, and out-of-bounds rejection).
  const rect = { left: 100, top: 200, right: 500, bottom: 400, width: 400, height: 200 };
  Assert.deepEqual(slotFromPoint(rect, 110, 210, 4, 2, false), { x: 1, y: 1 });
  Assert.deepEqual(slotFromPoint(rect, 490, 390, 4, 2, false), { x: 4, y: 2 });
  Assert.deepEqual(slotFromPoint(rect, 110, 210, 4, 2, true), { x: 4, y: 1 });
  Assert.equal(slotFromPoint(rect, 50, 210, 4, 2, false), null);
  Assert.equal(slotFromPoint(rect, 250, 500, 4, 2, false), null);

  // Keyboard stepping clamped to bounds.
  Assert.deepEqual(stepSpatialPosition({ x: 1, y: 1 }, "ArrowLeft", "folder", 3), {
    x: 1,
    y: 1,
  });
  Assert.deepEqual(stepSpatialPosition({ x: 1, y: 1 }, "ArrowRight", "folder", 3), {
    x: 2,
    y: 1,
  });
  Assert.deepEqual(stepSpatialPosition({ x: 4, y: 3 }, "ArrowDown", "folder", 3), {
    x: 4,
    y: 3,
  });
  Assert.deepEqual(stepSpatialPosition({ x: 2, y: 2 }, "End", "tab", 4), {
    x: 3,
    y: 2,
  });
  Assert.deepEqual(stepSpatialPosition({ x: 2, y: 2 }, "Home", "tab", 4), {
    x: 1,
    y: 2,
  });
});

add_task(function test_spatial_board_capacity_overflow_fallback() {
  // Exceed 4x256=1024 folder board capacity with explicit + colliding + unplaced items.
  const folders = Array.from({ length: 1050 }, (_, idx) => ({
    id: `f-${idx}`,
    position:
      idx === 0
        ? { x: 4, y: 2 }
        : idx === 1 || idx === 2
          ? { x: 4, y: 2 } // explicit collisions
          : { x: 0, y: 0 },
  }));
  const folderLayout = resolveSpatialLayout(
    folders,
    "folder",
    item => item.id,
    item => item.position
  );
  Assert.equal(folderLayout.orderedItems.length, 1050);
  Assert.equal(folderLayout.overflowCount, 26, "26 overflow folders spilled deterministically");
  Assert.equal(folderLayout.dropRows, 256, "Explicit drop boundary remains bounded at 256 rows");
  Assert.deepEqual(
    { x: folderLayout.positions.get("f-0").x, y: folderLayout.positions.get("f-0").y },
    { x: 4, y: 2 },
    "Existing explicit position preserved under overflow"
  );
  const folderSlots = new Set(
    [...folderLayout.positions.values()].map(s => `${s.x}:${s.y}`)
  );
  Assert.equal(
    folderSlots.size,
    1050,
    "Every single folder beyond 1024 capacity receives a unique non-overlapping slot"
  );

  // Exceed 3x256=768 non-pinned tab board capacity.
  const tabs = Array.from({ length: 800 }, (_, idx) => ({
    id: `t-${idx}`,
    position: idx === 5 ? { x: 3, y: 10 } : { x: 0, y: 0 },
  }));
  const tabLayout = resolveSpatialLayout(
    tabs,
    "tab",
    item => item.id,
    item => item.position
  );
  Assert.equal(tabLayout.orderedItems.length, 800);
  Assert.equal(tabLayout.overflowCount, 32, "32 overflow tabs spilled deterministically");
  Assert.deepEqual(
    { x: tabLayout.positions.get("t-5").x, y: tabLayout.positions.get("t-5").y },
    { x: 3, y: 10 },
    "Existing tab spatial position preserved under overflow"
  );
  const tabSlots = new Set(
    [...tabLayout.positions.values()].map(s => `${s.x}:${s.y}`)
  );
  Assert.equal(
    tabSlots.size,
    800,
    "Every single tab beyond 768 capacity receives a unique non-overlapping slot"
  );
});
