/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

const { ZoarWindow } = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/ZoarWindow.sys.mjs"
);
const { FirefoxSessionAdapter } = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/adapters/firefox/FirefoxSessionAdapter.sys.mjs"
);
const { HttpServer } = ChromeUtils.importESModule(
  "resource://testing-common/httpd.sys.mjs"
);
const { sinon } = ChromeUtils.importESModule(
  "resource://testing-common/Sinon.sys.mjs"
);

let address;
let documents = 0;
add_setup(function () {
  const server = new HttpServer();
  server.registerPathHandler("/editor", (_, response) => {
    documents++;
    response.setHeader("Content-Type", "text/html");
    response.write("<!doctype html><title>Editor fixture</title>");
  });
  server.start(-1);
  // eslint-disable-next-line sdl/no-insecure-url
  address = "http://localhost:" + server.identity.primaryPort + "/editor";
  registerCleanupFunction(() => new Promise(resolve => server.stop(resolve)));
});

async function openEditorWindow() {
  const win = await BrowserTestUtils.openNewBrowserWindow();
  registerCleanupFunction(async () => {
    if (!win.closed) {
      await BrowserTestUtils.closeWindow(win);
    }
  });
  const button = await TestUtils.waitForCondition(() =>
    win.document.getElementById("zoar-atlas-button")
  );
  await SimpleTest.promiseFocus(win);
  button.doCommand();
  const panel = win.document.getElementById("zoar-tab-atlas");
  Assert.ok(panel);
  await Promise.all(panel.getAnimations().map(animation => animation.finished));
  return { win, panel, commands: ZoarWindow.getCommands(win) };
}

function editor(ctx) {
  return ctx.panel.querySelector(".zoar-atlas-editor");
}

function change(ctx, node, value) {
  node.value = value;
  node.dispatchEvent(new ctx.win.Event("change", { bubbles: true }));
}

function operation(ctx, type) {
  ctx.panel.querySelector(`button[data-atlas-operation="${type}"]`).click();
}

function submit(ctx) {
  editor(ctx).requestSubmit();
}

function confirmDelete(ctx) {
  editor(ctx).querySelector("[data-atlas-apply]").click();
}

function live(ctx, name) {
  return TestUtils.waitForCondition(
    () =>
      ctx.panel
        .querySelector('[role="status"]')
        .getAttribute("data-l10n-id") ===
      "zoar-atlas-feedback-" + name,
    "Atlas feedback " + name
  );
}

function card(ctx, data, id) {
  return ctx.panel.querySelector(
    ".zoar-atlas-card[data-atlas-" + data + '="' + id + '"]'
  );
}

function action(ctx, kind, id) {
  const selector =
    '[data-atlas-edit="' +
    kind +
    '"]' +
    (id ? '[data-atlas-edit-id="' + id + '"]' : "");
  const actionButton = ctx.panel.querySelector(selector);
  actionButton.click();
  return actionButton;
}

function graphRecord(ctx, group, name) {
  return TestUtils.waitForCondition(() =>
    ctx.commands.getSnapshot().graph[group].find(row => row.name === name)
  );
}

function command(ctx, type, fields) {
  return ctx.commands.execute({
    type,
    expectedRevision: ctx.commands.getSnapshot().graphRevision,
    ...fields,
  });
}

function selectWorkspace(ctx, id) {
  ctx.panel.querySelector(".zoar-atlas-workspace").click();
  ctx.panel.querySelector(`[data-atlas-workspace-choice="${id}"]`).click();
  return TestUtils.waitForCondition(
    () => ctx.commands.getSnapshot().selectedWorkspaceId === id
  );
}

async function folderByEditor(ctx, name, keyboard = false) {
  action(ctx, "new-folder");
  const input = editor(ctx).elements.name;
  Assert.equal(ctx.win.document.activeElement, input);
  if (keyboard) {
    EventUtils.sendString(name, ctx.win);
    EventUtils.synthesizeKey("KEY_Enter", {}, ctx.win);
  } else {
    input.value = name;
    submit(ctx);
  }
  await live(ctx, "saved");
  return graphRecord(ctx, "folders", name);
}

function row(ctx, id) {
  return ctx.commands.getSnapshot().tabs.find(tab => tab.persistentId === id);
}

async function lazy(ctx, index) {
  const url = address + "?" + index;
  const tab = ctx.win.gBrowser.addWebTab(url, {
    createLazyBrowser: true,
    lazyTabTitle: "Lazy " + index,
  });
  const id = await TestUtils.waitForCondition(
    () =>
      ctx.commands
        .getSnapshot()
        .tabs.find(item => item.url === url && item.membership)?.persistentId
  );
  await TestUtils.waitForCondition(() => card(ctx, "tab", id));
  return { tab, id };
}

function sendDrag(ctx, type, target, dataTransfer, clientX = 0) {
  return target.dispatchEvent(
    new ctx.win.DragEvent(type, {
      bubbles: true,
      cancelable: true,
      dataTransfer,
      clientX,
    })
  );
}

add_task(async function test_folder_and_workspace_forms() {
  const ctx = await openEditorWindow();
  const inbox = ctx.commands.getSnapshot().graph.defaultWorkspaceId;
  action(ctx, "workspace");
  Assert.ok(
    !ctx.panel.querySelector('[data-atlas-operation="workspace.delete"]'),
    "Inbox deletion is unavailable"
  );
  operation(ctx, "workspace.create");
  editor(ctx).elements.name.value = "Edit project";
  submit(ctx);
  await live(ctx, "saved");
  const workspace = await graphRecord(ctx, "workspaces", "Edit project");
  await selectWorkspace(ctx, workspace.id);

  action(ctx, "workspace");
  operation(ctx, "workspace.rename");
  editor(ctx).elements.name.value = "Renamed project";
  submit(ctx);
  await live(ctx, "saved");
  Assert.equal(
    (await graphRecord(ctx, "workspaces", "Renamed project")).id,
    workspace.id
  );

  const root = await folderByEditor(ctx, "Parent", true);
  const sibling = await folderByEditor(ctx, "Sibling");
  card(ctx, "folder", root.id).click();
  const child = await folderByEditor(ctx, "Empty child");
  Assert.equal(child.parentId, root.id);
  action(ctx, "folder", child.id);
  operation(ctx, "folder.rename");
  Assert.equal(editor(ctx).elements.name.selectionEnd, "Empty child".length);
  editor(ctx).elements.name.value = "Renamed child";
  submit(ctx);
  await live(ctx, "saved");
  const renamed = await graphRecord(ctx, "folders", "Renamed child");
  Assert.equal(renamed.id, child.id);
  Assert.equal(renamed.parentId, root.id);

  action(ctx, "folder", child.id);
  Assert.ok(!editor(ctx), "Opening folder actions does not open a form");
  EventUtils.synthesizeKey("KEY_ArrowDown", {}, ctx.win);
  Assert.equal(
    ctx.win.document.activeElement.dataset.atlasOperation,
    "folder.move"
  );
  EventUtils.synthesizeKey("KEY_Enter", {}, ctx.win);
  await TestUtils.waitForCondition(
    () => editor(ctx)?.dataset.atlasOperation === "folder.move",
    "The context menu supports keyboard navigation and activation"
  );
  editor(ctx).elements.destination.value = sibling.id;
  submit(ctx);
  await live(ctx, "saved");
  Assert.equal(
    (await graphRecord(ctx, "folders", "Renamed child")).parentId,
    sibling.id
  );
  Assert.ok(ctx.panel.querySelector(".zoar-atlas-empty:not([hidden])"));
  Assert.equal(
    (
      await command(ctx, "folder.move", {
        folderId: sibling.id,
        workspaceId: workspace.id,
        parentId: child.id,
      })
    ).reason,
    "folder-cycle"
  );
  Assert.equal(
    (
      await command(ctx, "folder.move", {
        folderId: child.id,
        workspaceId: inbox,
        parentId: null,
      })
    ).reason,
    "cross-workspace-folder-move"
  );

  ctx.panel.querySelector('.zoar-atlas-crumb[data-atlas-folder=""]').click();
  const opener = action(ctx, "folder", sibling.id);
  operation(ctx, "folder.delete");
  Assert.ok(editor(ctx).querySelector(".zoar-atlas-confirmation"));
  EventUtils.synthesizeKey("KEY_Escape", {}, ctx.win);
  await live(ctx, "cancelled");
  Assert.ok(!editor(ctx));
  Assert.equal(ctx.win.document.activeElement, opener);
  Assert.ok(
    ctx.commands
      .getSnapshot()
      .graph.folders.some(folder => folder.id === sibling.id)
  );

  action(ctx, "folder", sibling.id);
  operation(ctx, "folder.rename");
  editor(ctx).elements.name.value = "Stale rename";
  Assert.equal(
    (
      await command(ctx, "workspace.create", {
        name: "Concurrent graph change",
        order: 8,
        color: "#bfa7f7",
      })
    ).status,
    "committed"
  );
  submit(ctx);
  await live(ctx, "stale");
  Assert.ok(
    ctx.commands
      .getSnapshot()
      .graph.folders.some(folder => folder.name === "Sibling")
  );

  Assert.equal(
    EventUtils.synthesizeDrop(
      card(ctx, "folder", root.id),
      card(ctx, "folder", sibling.id),
      null,
      "move",
      ctx.win
    ),
    "move"
  );
  await TestUtils.waitForCondition(
    () =>
      ctx.commands.getSnapshot().graph.folders.find(item => item.id === root.id)
        ?.parentId === sibling.id
  );

  action(ctx, "folder", sibling.id);
  operation(ctx, "folder.delete");
  submit(ctx);
  Assert.ok(editor(ctx), "A form submission cannot confirm deletion");
  Assert.ok(
    ctx.commands
      .getSnapshot()
      .graph.folders.some(item => item.id === sibling.id),
    "The folder still exists before explicit confirmation"
  );
  confirmDelete(ctx);
  await live(ctx, "saved");
  Assert.equal(
    (await graphRecord(ctx, "folders", "Renamed child")).parentId,
    null
  );
  action(ctx, "workspace");
  operation(ctx, "workspace.delete");
  confirmDelete(ctx);
  await TestUtils.waitForCondition(
    () => ctx.commands.getSnapshot().selectedWorkspaceId === inbox
  );
  Assert.equal(
    (await graphRecord(ctx, "folders", "Renamed child")).workspaceId,
    inbox
  );
  await BrowserTestUtils.closeWindow(ctx.win);
});

add_task(
  async function test_drag_keyboard_reorder_and_rehome_do_not_start_tabs() {
    const ctx = await openEditorWindow();
    const selected = ctx.win.gBrowser.selectedTab;
    const workspaceId = ctx.commands.getSnapshot().selectedWorkspaceId;
    const folder = await folderByEditor(ctx, "Drop folder");
    const first = await lazy(ctx, 1);
    const second = await lazy(ctx, 2);
    const before = documents;
    let insertions = 0;
    for (const { tab } of [first, second]) {
      tab.addEventListener("TabBrowserInserted", () => insertions++);
    }

    action(ctx, "tab", second.id);
    operation(ctx, "tab.reorder");
    editor(ctx).elements.anchor.value = first.id;
    EventUtils.synthesizeKey("KEY_Enter", {}, ctx.win);
    if (editor(ctx)) {
      editor(ctx).querySelector("[data-atlas-apply]").focus();
      EventUtils.synthesizeKey("KEY_Enter", {}, ctx.win);
    }
    await live(ctx, "native-save");
    Assert.less(
      row(ctx, second.id).membership.order,
      row(ctx, first.id).membership.order
    );

    const source = card(ctx, "tab", first.id);
    const anchor = card(ctx, "tab", second.id);
    Assert.equal(
      EventUtils.synthesizeDrop(
        source,
        anchor,
        null,
        "move",
        ctx.win,
        ctx.win,
        {
          clientX: anchor.getBoundingClientRect().left + 2,
        }
      ),
      "move"
    );
    await TestUtils.waitForCondition(
      () =>
        row(ctx, first.id).membership.order <
        row(ctx, second.id).membership.order
    );
    const dest = card(ctx, "folder", folder.id);
    const staleDrag = new ctx.win.DataTransfer();
    sendDrag(ctx, "dragstart", source, staleDrag);
    Assert.ok(staleDrag.getData("application/x-zoar-atlas"));
    Assert.equal(
      (
        await command(ctx, "workspace.create", {
          name: "Changed during drag",
          color: "#BFA7F7",
          order: 25,
        })
      ).status,
      "committed"
    );
    sendDrag(ctx, "drop", dest, staleDrag);
    await live(ctx, "stale");
    Assert.equal(row(ctx, first.id).membership.folderId, null);
    Assert.equal(
      EventUtils.synthesizeDrop(source, dest, null, "move", ctx.win),
      "move"
    );
    await TestUtils.waitForCondition(
      () => row(ctx, first.id).membership.folderId === folder.id
    );
    Assert.ok(!first.tab.linkedPanel && !second.tab.linkedPanel);
    const droppedFolder = card(ctx, "folder", folder.id);
    const external = new ctx.win.DataTransfer();
    external.setData("text/uri-list", address + "?untrusted");
    Assert.equal(
      sendDrag(ctx, "drop", droppedFolder, external),
      false,
      "The Atlas prevents external default navigation"
    );
    await live(ctx, "drop");

    const other = await BrowserTestUtils.openNewBrowserWindow();
    registerCleanupFunction(() =>
      other.closed ? undefined : BrowserTestUtils.closeWindow(other)
    );
    await TestUtils.waitForCondition(
      () => ZoarWindow.getCommands(other)?.getSnapshot()?.graph
    );
    const otherCommands = ZoarWindow.getCommands(other);
    Assert.equal(
      (
        await otherCommands.execute({
          type: "tab.move",
          tabId: first.id,
          workspaceId,
          folderId: null,
          expectedRevision: otherCommands.getSnapshot().graphRevision,
        })
      ).reason,
      "tab-unavailable"
    );
    await BrowserTestUtils.closeWindow(other);
    await SimpleTest.promiseFocus(ctx.win);
    if (!ctx.panel.isConnected) {
      ctx.win.document.getElementById("zoar-atlas-button").doCommand();
      ctx.panel = ctx.win.document.getElementById("zoar-tab-atlas");
    }
    const write = FirefoxSessionAdapter.prototype.write;
    const failure = sinon
      .stub(FirefoxSessionAdapter.prototype, "write")
      .callsFake(function (tab, raw) {
        if (tab === first.tab) {
          throw new Error("Injected session write failure");
        }
        return write.call(this, tab, raw);
      });
    try {
      action(ctx, "folder", folder.id);
      operation(ctx, "folder.delete");
      confirmDelete(ctx);
      await live(ctx, "graph-partial");
      Assert.ok(
        !ctx.commands
          .getSnapshot()
          .graph.folders.some(item => item.id === folder.id)
      );
      Assert.ok(first.tab.isConnected);
    } finally {
      failure.restore();
    }
    await ctx.commands.reconcile();
    Assert.equal(row(ctx, first.id).membership.folderId, null);

    action(ctx, "workspace");
    operation(ctx, "workspace.create");
    editor(ctx).elements.name.value = "Tab destination";
    submit(ctx);
    const otherWorkspace = await graphRecord(
      ctx,
      "workspaces",
      "Tab destination"
    );
    action(ctx, "tab", first.id);
    operation(ctx, "tab.move");
    change(ctx, editor(ctx).elements.workspace, otherWorkspace.id);
    submit(ctx);
    await live(ctx, "native-save");
    Assert.equal(row(ctx, first.id).membership.workspaceId, otherWorkspace.id);
    Assert.equal(ctx.win.gBrowser.selectedTab, selected);
    Assert.ok(first.tab.isConnected && second.tab.isConnected);
    Assert.ok(!first.tab.linkedPanel && !second.tab.linkedPanel);

    action(ctx, "tab", second.id);
    operation(ctx, "tab.move");
    change(ctx, editor(ctx).elements.workspace, otherWorkspace.id);
    ctx.win.gBrowser.removeTab(second.tab, { animate: false });
    await TestUtils.waitForCondition(
      () => !row(ctx, second.id) && !card(ctx, "tab", second.id)
    );
    submit(ctx);
    await live(ctx, "target");
    Assert.ok(!row(ctx, second.id), "The stale draft did not revive the tab");
    Assert.equal(
      ctx.win.document.activeElement,
      ctx.panel.querySelector(".zoar-atlas-workspace"),
      "Focus returns to the workspace picker when the original card is gone"
    );
    Assert.equal(ctx.win.gBrowser.selectedTab, selected);
    Assert.equal(insertions, 0);
    Assert.equal(documents, before);
    await BrowserTestUtils.closeWindow(ctx.win);
  }
);

add_task(async function test_workspace_input_stability_and_overlay_isolation() {
  const ctx = await openEditorWindow();
  const { win } = ctx;
  const doc = win.document;

  // Add a second tab so Ctrl+Tab Radial Switcher would otherwise be eligible.
  const secondTab = win.gBrowser.addWebTab(address + "?second", {
    createLazyBrowser: true,
    lazyTabTitle: "Second Tab",
  });

  // 1. Open Create Workspace form via workspace menu button.
  action(ctx, "workspace");
  operation(ctx, "workspace.create");
  const form = editor(ctx);
  Assert.ok(form, "Create workspace form is open");
  const input = form.elements.name;
  Assert.equal(input.type, "text", "Workspace name input uses text type");
  Assert.equal(
    input.getAttribute("aria-required"),
    "true",
    "Workspace name input exposes aria-required for accessibility"
  );
  Assert.equal(
    doc.activeElement,
    input,
    "Workspace name input receives initial focus"
  );

  // 2. Click inside the input, type, edit, select, delete, and verify Atlas stays open.
  EventUtils.synthesizeMouseAtCenter(input, {}, win);
  Assert.ok(
    doc.getElementById("zoar-tab-atlas"),
    "Clicking inside workspace input keeps Tab Atlas open"
  );
  Assert.equal(doc.activeElement, input, "Input retains focus after click");

  EventUtils.sendString("Research Notes", win);
  Assert.ok(
    doc.getElementById("zoar-tab-atlas"),
    "Typing workspace name keeps Tab Atlas open"
  );
  Assert.equal(input.value, "Research Notes", "Typed characters enter input");

  // Delete last characters using Backspace + Shift+ArrowLeft selection + re-type.
  EventUtils.synthesizeKey("KEY_Backspace", {}, win);
  EventUtils.synthesizeKey("KEY_ArrowLeft", { shiftKey: true }, win);
  EventUtils.synthesizeKey("KEY_ArrowLeft", { shiftKey: true }, win);
  EventUtils.synthesizeKey("KEY_Delete", {}, win);
  EventUtils.sendString("tes 2", win);
  Assert.equal(
    input.value,
    "Research Notes 2",
    "Backspace, selection, Delete, and editing work reliably"
  );
  Assert.ok(
    doc.getElementById("zoar-tab-atlas"),
    "Editing workspace name keeps Tab Atlas open"
  );

  // 3. Global Zoar shortcuts & Ctrl+Tab must NOT close Tab Atlas while typing.
  EventUtils.synthesizeKey("A", { altKey: true, shiftKey: true }, win);
  EventUtils.synthesizeKey("D", { altKey: true, shiftKey: true }, win);
  EventUtils.synthesizeKey("R", { altKey: true, shiftKey: true }, win);
  EventUtils.synthesizeKey(" ", { accelKey: true, shiftKey: true }, win);
  EventUtils.synthesizeKey("KEY_Tab", { ctrlKey: true }, win);
  Assert.ok(
    doc.getElementById("zoar-tab-atlas"),
    "Global Zoar shortcuts and Ctrl+Tab do not close Tab Atlas during text entry"
  );
  Assert.ok(
    !doc.getElementById("zoar-radial-switcher") &&
      !doc.getElementById("zoar-dynamic-dock") &&
      !doc.getElementById("zoar-command-center"),
    "Peer Zoar overlays do not hijack active workspace input"
  );
  Assert.equal(
    input.value,
    "Research Notes 2",
    "Unsaved workspace name is preserved after blocked global shortcuts"
  );

  // 4. Tab / Shift+Tab stays contained inside the active editor popover.
  input.focus();
  EventUtils.synthesizeKey("KEY_Tab", {}, win);
  EventUtils.synthesizeKey("KEY_Tab", {}, win);
  EventUtils.synthesizeKey("KEY_Tab", {}, win);
  Assert.ok(
    doc.getElementById("zoar-tab-atlas"),
    "Tab cycling inside editor popover does not close Tab Atlas"
  );
  Assert.equal(
    doc.activeElement,
    input,
    "Tab wraps cleanly back to the workspace name input"
  );
  EventUtils.synthesizeKey("KEY_Tab", { shiftKey: true }, win);
  Assert.ok(
    ctx.panel.contains(doc.activeElement),
    "Shift+Tab stays contained inside the editor popover"
  );
  input.focus();

  // 5. Transient focusin on document.body or detached node must NOT close Tab Atlas.
  doc.body.dispatchEvent(new win.FocusEvent("focusin", { bubbles: true }));
  Assert.ok(
    doc.getElementById("zoar-tab-atlas"),
    "Transient focusin on document.body does not close Tab Atlas"
  );

  // 6. Owned native text-editing context menu (textbox-contextmenu) keeps Atlas open.
  const ownedMenu = doc.createXULElement("menupopup");
  ownedMenu.id = "textbox-contextmenu";
  ownedMenu.triggerNode = input;
  doc.documentElement.append(ownedMenu);
  try {
    ownedMenu.dispatchEvent(
      new win.Event("popupshowing", { bubbles: true, cancelable: true })
    );
    Assert.ok(
      doc.getElementById("zoar-tab-atlas"),
      "Owned textbox-contextmenu popupshowing keeps Tab Atlas open"
    );
    Assert.equal(
      input.value,
      "Research Notes 2",
      "Input text survives owned context menu popup"
    );
    ownedMenu.dispatchEvent(
      new win.Event("popuphidden", { bubbles: true, cancelable: true })
    );
  } finally {
    ownedMenu.remove();
  }

  // 7. Empty/whitespace validation stays inline without closing editor or Atlas.
  const savedDraft = input.value;
  input.value = "   ";
  submit(ctx);
  await live(ctx, "name");
  Assert.ok(
    doc.getElementById("zoar-tab-atlas") && editor(ctx),
    "Whitespace-only submission keeps editor open with inline validation error"
  );
  Assert.equal(doc.activeElement, input, "Invalid name keeps focus in input");

  // 8. Valid workspace creation, rename, and deletion all work end-to-end.
  input.value = savedDraft;
  EventUtils.synthesizeKey("KEY_Enter", {}, win);
  await live(ctx, "saved");
  const created = await graphRecord(ctx, "workspaces", "Research Notes 2");
  await selectWorkspace(ctx, created.id);

  action(ctx, "workspace");
  operation(ctx, "workspace.rename");
  const renameInput = editor(ctx).elements.name;
  Assert.equal(doc.activeElement, renameInput);
  EventUtils.sendString("Research Renamed", win);
  EventUtils.synthesizeKey("KEY_Enter", {}, win);
  await live(ctx, "saved");
  Assert.equal(
    (await graphRecord(ctx, "workspaces", "Research Renamed")).id,
    created.id,
    "Typed rename updates workspace name"
  );

  // 9. Escape cancels active editor first, then second Escape closes Tab Atlas.
  action(ctx, "workspace");
  operation(ctx, "workspace.rename");
  Assert.ok(editor(ctx), "Rename editor reopened");
  EventUtils.synthesizeKey("KEY_Escape", {}, win);
  await live(ctx, "cancelled");
  Assert.ok(
    doc.getElementById("zoar-tab-atlas") && !editor(ctx),
    "First Escape cancels editor while keeping Tab Atlas open"
  );
  EventUtils.synthesizeKey("KEY_Escape", {}, win);
  await TestUtils.waitForCondition(
    () => !doc.getElementById("zoar-tab-atlas"),
    "Second Escape intentionally closes Tab Atlas"
  );

  // 10. Intentional outside click closes Tab Atlas, AND external security popups
  //     (and unrelated menupopups / select popups) ALWAYS dismiss Tab Atlas.
  const atlasBtn = doc.getElementById("zoar-atlas-button");
  atlasBtn.click();
  await TestUtils.waitForCondition(() => doc.getElementById("zoar-tab-atlas"));
  ctx.panel = doc.getElementById("zoar-tab-atlas");
  action(ctx, "workspace");
  operation(ctx, "workspace.create");
  const permPopup = doc.getElementById("notification-popup");
  Assert.ok(permPopup, "Native notification-popup exists");
  permPopup.dispatchEvent(
    new win.Event("popupshowing", { bubbles: true, cancelable: true })
  );
  await TestUtils.waitForCondition(
    () => !doc.getElementById("zoar-tab-atlas"),
    "Native security notification-popup immediately dismisses Tab Atlas even during editing"
  );

  // Unrelated menupopup with external triggerNode must also dismiss Tab Atlas.
  atlasBtn.click();
  await TestUtils.waitForCondition(() => doc.getElementById("zoar-tab-atlas"));
  ctx.panel = doc.getElementById("zoar-tab-atlas");
  action(ctx, "workspace");
  operation(ctx, "workspace.create");
  const foreignMenu = doc.createXULElement("menupopup");
  foreignMenu.id = "zoar-test-foreign-menu";
  foreignMenu.triggerNode = doc.getElementById("nav-bar");
  doc.documentElement.append(foreignMenu);
  try {
    foreignMenu.dispatchEvent(
      new win.Event("popupshowing", { bubbles: true, cancelable: true })
    );
    await TestUtils.waitForCondition(
      () => !doc.getElementById("zoar-tab-atlas"),
      "Unrelated external menupopup immediately dismisses Tab Atlas"
    );
  } finally {
    foreignMenu.remove();
  }

  // Reopen and delete the test workspace cleanly, then verify outside pointerdown closes Atlas.
  atlasBtn.click();
  await TestUtils.waitForCondition(() => doc.getElementById("zoar-tab-atlas"));
  ctx.panel = doc.getElementById("zoar-tab-atlas");
  await selectWorkspace(ctx, created.id);
  action(ctx, "workspace");
  operation(ctx, "workspace.delete");
  confirmDelete(ctx);
  await TestUtils.waitForCondition(
    () =>
      !ctx.commands
        .getSnapshot()
        .graph.workspaces.some(item => item.id === created.id),
    "Created workspace deleted cleanly"
  );
  doc.getElementById("nav-bar").dispatchEvent(
    new win.PointerEvent("pointerdown", { bubbles: true, cancelable: true })
  );
  await TestUtils.waitForCondition(
    () => !doc.getElementById("zoar-tab-atlas"),
    "Intentional outside pointerdown dismisses Tab Atlas"
  );

  if (secondTab.isConnected) {
    win.gBrowser.removeTab(secondTab, { animate: false });
  }
  await BrowserTestUtils.closeWindow(win);
});

add_task(
  async function test_atlas_idle_stability_passive_panels_and_background_updates() {
    const ctx = await openEditorWindow();
    const { win } = ctx;
    const doc = win.document;
    const atlasBtn = doc.getElementById("zoar-atlas-button");

    try {
      // 1. Passive non-security Firefox panels (confirmation-hint, tab-preview-panel,
      //    feature-callout, and role="tooltip" panels) must NEVER dismiss Tab Atlas.
      const passiveIds = [
        "confirmation-hint",
        "tab-preview-panel",
        "feature-callout",
      ];
      for (const id of passiveIds) {
        let node = doc.getElementById(id);
        let synthetic = false;
        if (!node) {
          node = doc.createXULElement("panel");
          node.id = id;
          doc.documentElement.append(node);
          synthetic = true;
        }
        try {
          node.dispatchEvent(
            new win.Event("popupshowing", { bubbles: true, cancelable: true })
          );
          Assert.ok(
            Boolean(doc.getElementById("zoar-tab-atlas")),
            `Passive non-security panel #${id} keeps Tab Atlas open`
          );
        } finally {
          if (synthetic) {
            node.remove();
          }
        }
      }

      const roleTooltipPanel = doc.createXULElement("panel");
      roleTooltipPanel.id = "zoar-test-tooltip-role-panel";
      roleTooltipPanel.setAttribute("role", "tooltip");
      doc.documentElement.append(roleTooltipPanel);
      try {
        roleTooltipPanel.dispatchEvent(
          new win.Event("popupshowing", { bubbles: true, cancelable: true })
        );
        Assert.ok(
          Boolean(doc.getElementById("zoar-tab-atlas")),
          'Passive role="tooltip" panel keeps Tab Atlas open'
        );
      } finally {
        roleTooltipPanel.remove();
      }

      // 2. Background tab updates, DOM reconciliation, and workspace editing
      //    while idle keep Tab Atlas & active editor open without keyset thrash.
      const initialKeyset = doc.getElementById("zoar-keyset");
      action(ctx, "workspace");
      operation(ctx, "workspace.create");
      const nameInput = editor(ctx).elements.name;
      Assert.equal(doc.activeElement, nameInput, "Workspace editor input focused");
      EventUtils.sendString("Idle Draft", win);

      const bgTab = BrowserTestUtils.addTab(
        win.gBrowser,
        "data:text/html,<title>Background Idle 1</title>"
      );
      await TestUtils.waitForCondition(
        () =>
          ctx.commands
            .getSnapshot()
            .tabs.some(row => row.title === "Background Idle 1")
      );
      bgTab.setAttribute("label", "Background Idle 2");
      await new Promise(r =>
        win.requestAnimationFrame(() => win.requestAnimationFrame(r))
      );
      Assert.ok(
        Boolean(doc.getElementById("zoar-tab-atlas")),
        "Tab Atlas stays open across background tab creation and title updates"
      );
      Assert.equal(
        doc.activeElement,
        nameInput,
        "Workspace editor input retains focus during background tab reconciliation"
      );
      Assert.equal(
        nameInput.value,
        "Idle Draft",
        "Unsaved workspace name draft survives background tab updates"
      );
      Assert.equal(
        doc.getElementById("zoar-keyset"),
        initialKeyset,
        "Background tab updates do not thrash or recreate #zoar-keyset"
      );
      BrowserTestUtils.removeTab(bgTab);
      await new Promise(r =>
        win.requestAnimationFrame(() => win.requestAnimationFrame(r))
      );
      Assert.ok(
        Boolean(doc.getElementById("zoar-tab-atlas")),
        "Tab Atlas stays open when a background tab closes"
      );
      EventUtils.synthesizeKey("KEY_Escape", {}, win);
      await live(ctx, "cancelled");

      // 3. Unknown / security / permission panels STILL fail closed and dismiss Tab Atlas.
      const unknownPanel = doc.createXULElement("panel");
      unknownPanel.id = "zoar-test-unknown-panel";
      doc.documentElement.append(unknownPanel);
      try {
        unknownPanel.dispatchEvent(
          new win.Event("popupshowing", { bubbles: true, cancelable: true })
        );
        await TestUtils.waitForCondition(
          () => !doc.getElementById("zoar-tab-atlas"),
          "Unknown non-allowlisted panel fails closed and dismisses Tab Atlas"
        );
      } finally {
        unknownPanel.remove();
      }

      // 4. Legitimate security/permission/identity popup still dismisses immediately.
      atlasBtn.click();
      await TestUtils.waitForCondition(() => doc.getElementById("zoar-tab-atlas"));
      const identityPopup =
        doc.getElementById("identity-popup") ||
        doc.getElementById("notification-popup");
      Assert.ok(identityPopup, "Native security/identity popup exists");
      identityPopup.dispatchEvent(
        new win.Event("popupshowing", { bubbles: true, cancelable: true })
      );
      await TestUtils.waitForCondition(
        () => !doc.getElementById("zoar-tab-atlas"),
        "Native security/identity popup immediately dismisses Tab Atlas"
      );
    } finally {
      await BrowserTestUtils.closeWindow(win);
    }
  }
);

add_task(
  async function test_tab_atlas_mouse_movement_and_nac_tooltip_stability() {
    const { resolvePopupTarget, isPassiveNonSecurityPopup } =
      ChromeUtils.importESModule(
        "moz-src:///browser/components/zoar/ui/chrome/NativeOverlay.sys.mjs"
      );
    const ctx = await openEditorWindow();
    const { win } = ctx;
    const doc = win.document;
    try {
      const panel = await TestUtils.waitForCondition(() =>
        doc.getElementById("zoar-tab-atlas")
      );

      // 1. Unit-verify resolvePopupTarget prefers originalTarget for NAC tooltips
      //    retargeted to <html id="main-window">, while preserving fail-closed
      //    for security panels.
      const fakeNacTooltip = doc.createXULElement("tooltip");
      const retargetedEvent = {
        target: doc.documentElement,
        originalTarget: fakeNacTooltip,
      };
      Assert.equal(
        resolvePopupTarget(retargetedEvent),
        fakeNacTooltip,
        "resolvePopupTarget resolves native-anonymous tooltip via originalTarget"
      );
      Assert.ok(
        isPassiveNonSecurityPopup(resolvePopupTarget(retargetedEvent)),
        "Retargeted NAC tooltip is classified as passive non-security popup"
      );
      const secPanel = doc.getElementById("notification-popup");
      Assert.ok(
        !isPassiveNonSecurityPopup(
          resolvePopupTarget({ target: secPanel, originalTarget: secPanel })
        ),
        "Security panel remains fail-closed in resolvePopupTarget"
      );

      // 2. Dispatch retargeted popupshowing on documentElement (simulating Gecko's
      //    default chrome NAC tooltip fired on mouse movement over Tab Atlas).
      const nacEvent = new win.Event("popupshowing", {
        bubbles: true,
        cancelable: true,
      });
      Object.defineProperty(nacEvent, "originalTarget", {
        value: fakeNacTooltip,
        configurable: true,
      });
      doc.documentElement.dispatchEvent(nacEvent);
      await new Promise(r => win.requestAnimationFrame(r));
      Assert.ok(
        Boolean(doc.getElementById("zoar-tab-atlas")),
        "Retargeted NAC tooltip popupshowing does not close Tab Atlas"
      );

      // 3. Continuous pointer/mouse movement across Tab Atlas, Flex Island,
      //    toolbar, and content area must NEVER close Tab Atlas.
      const targets = [
        panel,
        panel.querySelector(".zoar-atlas-card") || panel,
        doc.getElementById("urlbar"),
        doc.getElementById("unified-extensions-button"),
        doc.getElementById("zoar-clock-button"),
        doc.getElementById("nav-bar"),
        win.gBrowser.selectedBrowser,
      ].filter(Boolean);

      for (const el of targets) {
        const r = el.getBoundingClientRect();
        const cx = Math.round(r.left + Math.max(2, r.width / 2));
        const cy = Math.round(r.top + Math.max(2, r.height / 2));
        for (const type of [
          "pointerover",
          "mouseover",
          "pointermove",
          "mousemove",
          "pointerout",
          "mouseout",
        ]) {
          el.dispatchEvent(
            new win.MouseEvent(type, {
              bubbles: true,
              cancelable: true,
              clientX: cx,
              clientY: cy,
            })
          );
        }
      }
      await new Promise(r =>
        win.requestAnimationFrame(() => win.requestAnimationFrame(r))
      );
      Assert.ok(
        Boolean(doc.getElementById("zoar-tab-atlas")),
        "Continuous mouse/pointer movement across Atlas, Flex Island, and content keeps Tab Atlas open"
      );

      // 4. Repeat while editing a new workspace name — draft and focus must survive.
      const wsTrigger = panel.querySelector(
        ".zoar-atlas-workspace-menu, [data-atlas-edit='workspace']"
      );
      if (wsTrigger) {
        wsTrigger.click();
        const createBtn = panel.querySelector(
          "[data-atlas-action='create-workspace'], [data-atlas-edit='workspace-create']"
        );
        if (createBtn) {
          createBtn.click();
          const input = await TestUtils.waitForCondition(() =>
            panel.querySelector("input")
          );
          input.value = "Pointer Safe Draft";
          input.dispatchEvent(new win.Event("input", { bubbles: true }));
          doc.documentElement.dispatchEvent(nacEvent);
          win.gBrowser.selectedBrowser.dispatchEvent(
            new win.MouseEvent("mousemove", { bubbles: true, clientX: 50, clientY: 400 })
          );
          await new Promise(r => win.requestAnimationFrame(r));
          Assert.ok(
            Boolean(doc.getElementById("zoar-tab-atlas")),
            "Tab Atlas stays open during mouse movement while creating a workspace"
          );
          Assert.equal(
            input.value,
            "Pointer Safe Draft",
            "Workspace draft text preserved across mouse movement and NAC tooltip events"
          );
        }
      }

      // 5. Intentional Escape still closes Tab Atlas cleanly.
      EventUtils.synthesizeKey("KEY_Escape", {}, win);
      if (doc.getElementById("zoar-tab-atlas")) {
        EventUtils.synthesizeKey("KEY_Escape", {}, win);
      }
      await TestUtils.waitForCondition(
        () => !doc.getElementById("zoar-tab-atlas"),
        "Intentional Escape closes Tab Atlas after mouse movement checks"
      );
    } finally {
      await BrowserTestUtils.closeWindow(win);
    }
  }
);
