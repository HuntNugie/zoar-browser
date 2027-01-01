/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

const { ZoarWindow } = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/ZoarWindow.sys.mjs"
);
const { SessionStore } = ChromeUtils.importESModule(
  "resource:///modules/sessionstore/SessionStore.sys.mjs"
);
const { HttpServer } = ChromeUtils.importESModule(
  "resource://testing-common/httpd.sys.mjs"
);

const TAB_KEY = "zoar.tab.v1";
let address;
let documents = 0;

add_setup(function () {
  const server = new HttpServer();
  server.registerPathHandler("/spatial", (_, response) => {
    documents++;
    response.setHeader("Content-Type", "text/html");
    response.write("<!doctype html><title>Spatial fixture</title>");
  });
  server.start(-1);
  // eslint-disable-next-line sdl/no-insecure-url
  address = "http://localhost:" + server.identity.primaryPort + "/spatial";
  registerCleanupFunction(() => new Promise(resolve => server.stop(resolve)));
});

async function openAtlasWindow(width = 1100, height = 760) {
  const win = await BrowserTestUtils.openNewBrowserWindow();
  registerCleanupFunction(async () => {
    if (!win.closed) {
      await BrowserTestUtils.closeWindow(win);
    }
  });
  win.resizeTo(width, height);
  await TestUtils.waitForCondition(() => win.innerWidth >= 800);
  const toggle = await TestUtils.waitForCondition(() =>
    win.document.getElementById("zoar-atlas-button")
  );
  await SimpleTest.promiseFocus(win);
  toggle.doCommand();
  const panel = win.document.getElementById("zoar-tab-atlas");
  Assert.ok(panel, "Tab Atlas panel opened");
  await Promise.all(panel.getAnimations().map(animation => animation.finished));
  return { win, panel, toggle, commands: ZoarWindow.getCommands(win) };
}

function run(ctx, type, fields) {
  return ctx.commands.execute({
    type,
    expectedRevision: ctx.commands.getSnapshot().graphRevision,
    ...fields,
  });
}

function itemFor(ctx, kind, id) {
  const attr = kind === "folder" ? "data-atlas-folder" : "data-atlas-tab";
  return ctx.panel
    .querySelector(`.zoar-atlas-card[${attr}="${id}"]`)
    ?.closest(".zoar-atlas-item");
}

function gripFor(ctx, kind, id) {
  return ctx.panel.querySelector(
    `.zoar-atlas-card-grip[data-atlas-grip="${kind}"][data-atlas-grip-id="${id}"]`
  );
}

function waitFeedback(ctx, name) {
  return TestUtils.waitForCondition(
    () =>
      ctx.panel
        .querySelector('[role="status"]')
        ?.getAttribute("data-l10n-id") ===
      "zoar-atlas-feedback-" + name,
    "Wait for Atlas feedback " + name
  );
}

function pointerDragGrip(ctx, grip, targetX, targetY, cancel = false) {
  const rect = grip.getBoundingClientRect();
  const startX = rect.left + rect.width / 2;
  const startY = rect.top + rect.height / 2;
  const init = {
    bubbles: true,
    cancelable: true,
    button: 0,
    pointerId: 7,
    isPrimary: true,
  };
  grip.dispatchEvent(
    new ctx.win.PointerEvent("pointerdown", {
      ...init,
      clientX: startX,
      clientY: startY,
    })
  );
  ctx.win.dispatchEvent(
    new ctx.win.PointerEvent("pointermove", {
      ...init,
      clientX: startX + 12,
      clientY: startY + 8,
    })
  );
  ctx.win.dispatchEvent(
    new ctx.win.PointerEvent("pointermove", {
      ...init,
      clientX: targetX,
      clientY: targetY,
    })
  );
  if (cancel) {
    EventUtils.synthesizeKey("KEY_Escape", {}, ctx.win);
  } else {
    ctx.win.dispatchEvent(
      new ctx.win.PointerEvent("pointerup", {
        ...init,
        clientX: targetX,
        clientY: targetY,
      })
    );
  }
}

async function addLazy(ctx, index, workspaceId = null) {
  const url = `${address}?idx=${index}`;
  const tab = ctx.win.gBrowser.addWebTab(url, {
    createLazyBrowser: true,
    lazyTabTitle: `Spatial Tab ${index}`,
  });
  const id = await TestUtils.waitForCondition(
    () =>
      ctx.commands
        .getSnapshot()
        .tabs.find(row => row.url === url && row.membership)?.persistentId
  );
  if (workspaceId) {
    await run(ctx, "tab.move", { tabId: id, workspaceId, folderId: null });
  }
  await TestUtils.waitForCondition(() => itemFor(ctx, "tab", id));
  return { tab, id };
}

add_task(async function test_spatial_folder_tab_drag_keyboard_and_separation() {
  const ctx = await openAtlasWindow();
  const ws = (
    await run(ctx, "workspace.create", {
      name: "Spatial Workspace",
      color: "#BFA7F7",
      order: 10,
    })
  ).id;
  await run(ctx, "workspace.select", { workspaceId: ws });

  const fA = (
    await run(ctx, "folder.create", {
      workspaceId: ws,
      parentId: null,
      name: "Backend",
      position: { x: 0, y: 0 },
      order: 0,
    })
  ).id;
  const fB = (
    await run(ctx, "folder.create", {
      workspaceId: ws,
      parentId: null,
      name: "Frontend",
      position: { x: 0, y: 0 },
      order: 1,
    })
  ).id;
  const nested = (
    await run(ctx, "folder.create", {
      workspaceId: ws,
      parentId: fA,
      name: "Laravel",
      position: { x: 0, y: 0 },
      order: 0,
    })
  ).id;
  const tab1 = await addLazy(ctx, 1, ws);
  const tab2 = await addLazy(ctx, 2, ws);

  let insertions = 0;
  const docsBefore = documents;
  for (const { tab } of [tab1, tab2]) {
    tab.addEventListener("TabBrowserInserted", () => insertions++);
  }

  await TestUtils.waitForCondition(
    () => itemFor(ctx, "folder", fA) && itemFor(ctx, "tab", tab1.id)
  );
  Assert.ok(
    !ctx.panel.hasAttribute("data-atlas-narrow"),
    "Wide viewport enables bounded spatial layout"
  );

  // 1. Pointer drag on folder grip -> spatial move to column 4, row 2 (no reparenting).
  const folderGrid = ctx.panel.querySelector(
    '.zoar-atlas-grid[data-atlas-spatial="folder"]'
  );
  const fRect = folderGrid.getBoundingClientRect();
  const gripA = gripFor(ctx, "folder", fA);
  pointerDragGrip(
    ctx,
    gripA,
    fRect.left + fRect.width * 0.9,
    fRect.top + fRect.height * 1.35
  );
  await waitFeedback(ctx, "saved");
  const movedA = ctx.commands
    .getSnapshot()
    .graph.folders.find(row => row.id === fA);
  Assert.deepEqual(
    movedA.position,
    { x: 4, y: 2 },
    "Folder spatial drag persists bounded coordinates"
  );
  Assert.equal(movedA.parentId, null, "Spatial drag never reparents folder");
  Assert.equal(movedA.workspaceId, ws, "Spatial drag preserves workspace");
  await TestUtils.waitForCondition(
    () =>
      itemFor(ctx, "folder", fA)?.dataset.spatialCol === "4" &&
      itemFor(ctx, "folder", fA)?.dataset.spatialRow === "2"
  );

  // 2. Escape cancels pointer drag cleanly with zero mutation.
  pointerDragGrip(
    ctx,
    gripFor(ctx, "folder", fB),
    fRect.left + fRect.width * 0.85,
    fRect.top + fRect.height * 0.2,
    true
  );
  await waitFeedback(ctx, "cancelled");
  Assert.deepEqual(
    ctx.commands.getSnapshot().graph.folders.find(row => row.id === fB).position,
    { x: 0, y: 0 },
    "Escaped spatial drag does not persist"
  );
  Assert.ok(
    !ctx.panel.querySelector(".zoar-atlas-spatial-guide"),
    "Guide removed on cancel"
  );

  // 3. Out-of-bounds pointer drop is rejected safely.
  pointerDragGrip(ctx, gripFor(ctx, "folder", fB), fRect.left - 80, fRect.top - 80);
  await waitFeedback(ctx, "bounds");
  Assert.deepEqual(
    ctx.commands.getSnapshot().graph.folders.find(row => row.id === fB).position,
    { x: 0, y: 0 },
    "Out-of-bounds spatial drop does not mutate position"
  );

  // 4. Pointer drag on pending tab grip -> spatial move without waking tab.
  const tabGrid = ctx.panel.querySelector(
    '.zoar-atlas-grid[data-atlas-spatial="tab"]'
  );
  const tRect = tabGrid.getBoundingClientRect();
  pointerDragGrip(
    ctx,
    gripFor(ctx, "tab", tab1.id),
    tRect.left + tRect.width * 0.85,
    tRect.top + tRect.height * 1.4
  );
  await waitFeedback(ctx, "native-save");
  const movedTab1 = ctx.commands
    .getSnapshot()
    .tabs.find(row => row.persistentId === tab1.id);
  Assert.deepEqual(movedTab1.membership.position, { x: 3, y: 2 });
  Assert.ok(!tab1.tab.linkedPanel, "Spatial move did not insert pending browser");

  // 5. Keyboard spatial arrange mode: Arrow keys + Escape cancel + Arrow keys + Enter commit.
  const gripTab2 = gripFor(ctx, "tab", tab2.id);
  gripTab2.focus();
  gripTab2.click();
  Assert.equal(gripTab2.getAttribute("aria-pressed"), "true");
  await waitFeedback(ctx, "arrange");
  EventUtils.synthesizeKey("KEY_ArrowRight", {}, ctx.win);
  EventUtils.synthesizeKey("KEY_ArrowDown", {}, ctx.win);
  EventUtils.synthesizeKey("KEY_Escape", {}, ctx.win);
  await waitFeedback(ctx, "cancelled");
  Assert.ok(
    ctx.panel.isConnected,
    "Escape cancels keyboard arrange without closing Tab Atlas"
  );
  Assert.deepEqual(
    ctx.commands
      .getSnapshot()
      .tabs.find(row => row.persistentId === tab2.id).membership.position,
    { x: 0, y: 0 },
    "Cancelled keyboard arrange does not save"
  );

  gripTab2.click();
  EventUtils.synthesizeKey("KEY_ArrowRight", {}, ctx.win);
  EventUtils.synthesizeKey("KEY_ArrowDown", {}, ctx.win);
  EventUtils.synthesizeKey("KEY_Enter", {}, ctx.win);
  await waitFeedback(ctx, "native-save");
  Assert.deepEqual(
    ctx.commands
      .getSnapshot()
      .tabs.find(row => row.persistentId === tab2.id).membership.position,
    { x: 2, y: 2 },
    "Keyboard arrange commits bounded position"
  );

  // 6. Card menu Arrange position form for nested folder.
  itemFor(ctx, "folder", fA).querySelector(".zoar-atlas-card").click();
  await TestUtils.waitForCondition(() => itemFor(ctx, "folder", nested));
  itemFor(ctx, "folder", nested)
    .querySelector('[data-atlas-edit="folder"]')
    .click();
  ctx.panel.querySelector('[data-atlas-operation="folder.setPosition"]').click();
  const form = ctx.panel.querySelector(".zoar-atlas-editor");
  form.elements.column.value = "3";
  form.elements.row.value = "2";
  form.requestSubmit();
  await waitFeedback(ctx, "saved");
  Assert.deepEqual(
    ctx.commands.getSnapshot().graph.folders.find(row => row.id === nested)
      .position,
    { x: 3, y: 2 }
  );

  // Return to root and verify collision resolution + resize preservation.
  ctx.panel.querySelector('.zoar-atlas-crumb[data-atlas-folder=""]').click();
  await TestUtils.waitForCondition(() => itemFor(ctx, "folder", fA));
  // Deliberately give fB the same slot (4, 2) as fA to verify deterministic collision handling.
  await run(ctx, "folder.setPosition", {
    folderId: fB,
    position: { x: 4, y: 2 },
  });
  await TestUtils.waitForCondition(() => {
    const aEl = itemFor(ctx, "folder", fA);
    const bEl = itemFor(ctx, "folder", fB);
    return (
      aEl &&
      bEl &&
      (aEl.dataset.spatialCol !== bEl.dataset.spatialCol ||
        aEl.dataset.spatialRow !== bEl.dataset.spatialRow)
    );
  }, "Colliding folders resolve to distinct slots");

  // 6b. HTML5 drag onto empty board space performs spatial move, while drop onto
  // another folder card performs membership move (no cross-section drop allowed).
  const fC = (
    await run(ctx, "folder.create", {
      workspaceId: ws,
      parentId: null,
      name: "Database",
      position: { x: 0, y: 0 },
      order: 2,
    })
  ).id;
  await TestUtils.waitForCondition(() => itemFor(ctx, "folder", fC));
  const fGrid2 = ctx.panel.querySelector(
    '.zoar-atlas-grid[data-atlas-spatial="folder"]'
  );
  const fGridRect = fGrid2.getBoundingClientRect();
  const cardC = itemFor(ctx, "folder", fC).querySelector(".zoar-atlas-card");
  const boardDt = new ctx.win.DataTransfer();
  cardC.dispatchEvent(
    new ctx.win.DragEvent("dragstart", {
      bubbles: true,
      cancelable: true,
      dataTransfer: boardDt,
    })
  );
  // Drop onto empty space in column 3, row 1 of the folder board -> spatial move.
  fGrid2.dispatchEvent(
    new ctx.win.DragEvent("drop", {
      bubbles: true,
      cancelable: true,
      dataTransfer: boardDt,
      clientX: fGridRect.left + fGridRect.width * 0.62,
      clientY: fGridRect.top + 20,
    })
  );
  await waitFeedback(ctx, "saved");
  const movedC = ctx.commands
    .getSnapshot()
    .graph.folders.find(row => row.id === fC);
  Assert.deepEqual(
    movedC.position,
    { x: 3, y: 1 },
    "HTML5 drop on empty folder board space performs spatial move"
  );
  Assert.equal(movedC.parentId, null, "Board drop never reparents folder");

  // Cross-section drop (folder dragged onto tabs board) is rejected safely.
  const wrongDt = new ctx.win.DataTransfer();
  cardC.dispatchEvent(
    new ctx.win.DragEvent("dragstart", {
      bubbles: true,
      cancelable: true,
      dataTransfer: wrongDt,
    })
  );
  const tGrid2 = ctx.panel.querySelector(
    '.zoar-atlas-grid[data-atlas-spatial="tab"]'
  );
  tGrid2.dispatchEvent(
    new ctx.win.DragEvent("drop", {
      bubbles: true,
      cancelable: true,
      dataTransfer: wrongDt,
      clientX: tGrid2.getBoundingClientRect().left + 10,
      clientY: tGrid2.getBoundingClientRect().top + 10,
    })
  );
  await waitFeedback(ctx, "drop");

  // Card action folder.reorder works via keyboard/form.
  itemFor(ctx, "folder", fC)
    .querySelector('[data-atlas-edit="folder"]')
    .click();
  ctx.panel.querySelector('[data-atlas-operation="folder.reorder"]').click();
  const reorderForm = ctx.panel.querySelector(".zoar-atlas-editor");
  reorderForm.elements.direction.value = "before";
  reorderForm.elements.anchor.value = fA;
  reorderForm.requestSubmit();
  await waitFeedback(ctx, "saved");
  Assert.less(
    ctx.commands.getSnapshot().graph.folders.find(row => row.id === fC).order,
    ctx.commands.getSnapshot().graph.folders.find(row => row.id === fA).order,
    "Folder reorder form persists sibling order"
  );

  // 7. Narrow resize engages fallback grid WITHOUT deleting saved positions, wide restores.
  ctx.win.resizeTo(500, 720);
  await TestUtils.waitForCondition(() =>
    ctx.panel.hasAttribute("data-atlas-narrow")
  );
  Assert.deepEqual(
    ctx.commands.getSnapshot().graph.folders.find(row => row.id === fA).position,
    { x: 4, y: 2 },
    "Narrow resize never destroys saved folder position"
  );
  Assert.deepEqual(
    ctx.commands
      .getSnapshot()
      .tabs.find(row => row.persistentId === tab1.id).membership.position,
    { x: 3, y: 2 },
    "Narrow resize never destroys saved tab position"
  );
  ctx.win.resizeTo(1100, 760);
  await TestUtils.waitForCondition(
    () => !ctx.panel.hasAttribute("data-atlas-narrow")
  );
  Assert.equal(itemFor(ctx, "folder", fA).dataset.spatialCol, "4");
  Assert.equal(itemFor(ctx, "folder", fA).dataset.spatialRow, "2");

  // 8. Close and reopen Atlas preserves exact spatial positions.
  ctx.toggle.doCommand();
  await TestUtils.waitForCondition(
    () => !ctx.win.document.getElementById("zoar-tab-atlas")
  );
  ctx.toggle.doCommand();
  ctx.panel = ctx.win.document.getElementById("zoar-tab-atlas");
  // An ordinary open reveals the active tab's workspace. Navigate to the
  // fixture workspace explicitly to check its saved arrangement.
  ctx.panel.querySelector(".zoar-atlas-workspace").click();
  ctx.panel.querySelector(`[data-atlas-workspace-choice="${ws}"]`).click();
  await TestUtils.waitForCondition(
    () => itemFor(ctx, "folder", fA)?.dataset.spatialCol === "4",
    "The selected workspace retains its folder positions on reopen"
  );
  Assert.equal(itemFor(ctx, "tab", tab1.id).dataset.spatialCol, "3");
  Assert.equal(itemFor(ctx, "tab", tab1.id).dataset.spatialRow, "2");

  // 9. Pinned tab has no spatial grip and stays in Pinned section.
  ctx.win.gBrowser.pinTab(tab2.tab);
  await TestUtils.waitForCondition(
    () =>
      ctx.panel
        .querySelector('[data-atlas-group="zoar-atlas-pinned"]')
        ?.querySelector(`[data-atlas-tab="${tab2.id}"]`)
  );
  Assert.ok(
    gripFor(ctx, "tab", tab2.id).hidden,
    "Pinned tab hides spatial grip handle"
  );

  // 10. Zero passive pending-tab activation throughout all spatial operations.
  Assert.equal(insertions, 0, "Zero passive browser insertions");
  Assert.equal(documents, docsBefore, "Zero passive document requests");

  await BrowserTestUtils.closeWindow(ctx.win);
});

add_task(
  async function test_spatial_persistence_lifecycle_and_private_window() {
    const ctx = await openAtlasWindow();
    const ws = ctx.commands.getSnapshot().selectedWorkspaceId;
    const tab = await addLazy(ctx, 10);
    await run(ctx, "tab.setPosition", {
      tabId: tab.id,
      position: { x: 2, y: 3 },
    });

    // Duplicate tab receives distinct persistentId and valid layout.
    const dup = ctx.win.gBrowser.duplicateTab(tab.tab);
    const dupId = await TestUtils.waitForCondition(
      () =>
        ctx.commands
          .getSnapshot()
          .tabs.find(
            row =>
              row.persistentId &&
              row.persistentId !== tab.id &&
              row.url.includes("idx=10")
          )?.persistentId
    );
    Assert.notEqual(dupId, tab.id, "Duplicated tab gets a distinct UUID");

    // Corrupt position metadata recovers gracefully without breaking Atlas.
    const raw = JSON.parse(SessionStore.getCustomTabValue(dup, TAB_KEY));
    raw.position = { x: "corrupt", y: null };
    SessionStore.setCustomTabValue(dup, TAB_KEY, JSON.stringify(raw));
    await ctx.commands.reconcile();
    const healed = ctx.commands
      .getSnapshot()
      .tabs.find(row => row.persistentId === dupId);
    Assert.deepEqual(
      healed.membership.position,
      { x: 0, y: 0 },
      "Corrupt position metadata safely falls back to {0, 0}"
    );

    // Close & undoCloseTab preserves persisted spatial position.
    ctx.win.gBrowser.removeTab(tab.tab, { animate: false });
    const restored = SessionStore.undoCloseTab(ctx.win, 0);
    await TestUtils.waitForCondition(() =>
      ctx.commands
        .getSnapshot()
        .tabs.find(
          row =>
            row.persistentId === tab.id &&
            row.membership?.position.x === 2 &&
            row.membership?.position.y === 3
        )
    );
    Assert.ok(restored, "Undo close restored tab spatial position");

    // Multiwindow adoption preserves spatial position.
    const other = await BrowserTestUtils.openNewBrowserWindow();
    registerCleanupFunction(async () => {
      if (!other.closed) {
        await BrowserTestUtils.closeWindow(other);
      }
    });
    await TestUtils.waitForCondition(
      () => ZoarWindow.getCommands(other)?.getSnapshot()?.graph
    );
    const adopted = other.gBrowser.adoptTab(restored, 1, false);
    await TestUtils.waitForCondition(() =>
      ZoarWindow.getCommands(other)
        .getSnapshot()
        .tabs.find(
          row =>
            row.persistentId === tab.id &&
            row.membership?.position.x === 2 &&
            row.membership?.position.y === 3
        )
    );
    Assert.ok(adopted, "Adopted tab retained spatial coordinates");

    // Private browsing window does not attach permanent Zoar workspace persistence.
    const priv = await BrowserTestUtils.openNewBrowserWindow({ private: true });
    registerCleanupFunction(async () => {
      if (!priv.closed) {
        await BrowserTestUtils.closeWindow(priv);
      }
    });
    Assert.equal(
      ZoarWindow.getCommands(priv),
      null,
      "Private browsing window does not expose permanent workspace commands"
    );
    Assert.ok(
      priv.document.getElementById("zoar-atlas-button"),
      "Private tab navigation remains usable without permanent spatial state"
    );
    Assert.equal(ZoarWindow.getWorkspaceRepository(priv), null);

    await BrowserTestUtils.closeWindow(priv);
    await BrowserTestUtils.closeWindow(other);
    await BrowserTestUtils.closeWindow(ctx.win);
  }
);
