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
