/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

const { HttpServer } = ChromeUtils.importESModule(
  "resource://testing-common/httpd.sys.mjs"
);
const { SessionStore } = ChromeUtils.importESModule(
  "resource:///modules/sessionstore/SessionStore.sys.mjs"
);
const { sinon } = ChromeUtils.importESModule(
  "resource://testing-common/Sinon.sys.mjs"
);
const { ZoarWindow } = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/ZoarWindow.sys.mjs"
);
const { FirefoxSessionAdapter } = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/adapters/firefox/FirefoxSessionAdapter.sys.mjs"
);
const { WorkspaceRepository } = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/workspaces/WorkspaceRepository.sys.mjs"
);

const TAB_KEY = "zoar.tab.v1";
const WINDOW_KEY = "zoar.window.v1";
let fixture;
let lazyRequests = 0;

add_setup(function startFixture() {
  const server = new HttpServer();
  for (const path of ["/lazy", "/normal"]) {
    server.registerPathHandler(path, (_request, response) => {
      if (path === "/lazy") {
        lazyRequests++;
      }
      response.setHeader("Content-Type", "text/html; charset=utf-8", false);
      response.setHeader("Cache-Control", "no-store", false);
      response.write(
        "<!doctype html><title>Zoar domain fixture</title><p>Local fixture</p>"
      );
    });
  }
  server.start(-1);
  // eslint-disable-next-line sdl/no-insecure-url
  fixture = "http://localhost:" + server.identity.primaryPort;
  registerCleanupFunction(() => new Promise(resolve => server.stop(resolve)));
});

async function openDomainWindow(options) {
  const win = await BrowserTestUtils.openNewBrowserWindow(options);
  registerCleanupFunction(() => closeDomainWindow(win));
  await TestUtils.waitForCondition(() => ZoarWindow.getPhase(win) === "ready");
  return win;
}

async function closeDomainWindow(win) {
  if (!win.closed) {
    const closed = BrowserTestUtils.domWindowClosed(win);
    win.close();
    await closed;
  }
}

async function readyFacade(win) {
  const facade = ZoarWindow.getCommands(win);
  await TestUtils.waitForCondition(
    () => facade?.getSnapshot()?.health === "ready"
  );
  return facade;
}

function metadata(tab) {
  return JSON.parse(SessionStore.getCustomTabValue(tab, TAB_KEY) || "null");
}

async function waitForMembership(tab, predicate = value => value?.workspaceId) {
  await TestUtils.waitForCondition(
    () => predicate(metadata(tab)),
    "The native metadata matches"
  );
  return metadata(tab);
}

function run(facade, type, args = {}) {
  return facade.execute({
    type,
    expectedRevision: facade.getSnapshot().graphRevision,
    ...args,
  });
}

async function createWorkspace(facade, name) {
  const result = await run(facade, "workspace.create", {
    name,
    color: "#BFA7F7",
    order: 1,
  });
  Assert.equal(result.status, "committed");
  return result.id;
}

async function createFolder(facade, workspaceId, parentId, name) {
  const result = await run(facade, "folder.create", {
    workspaceId,
    parentId,
    name,
    order: 2,
    position: { x: 15, y: 25 },
  });
  Assert.equal(result.status, "committed");
  return result.id;
}

add_task(
  async function test_commands_rehome_lazy_membership_and_window_selection() {
    const win = await openDomainWindow();
    const other = await openDomainWindow();
    const a = await readyFacade(win);
    const b = await readyFacade(other);
    const inbox = a.getSnapshot().graph.defaultWorkspaceId;
    const notifications = [];
    const unsubscribe = b.subscribe(snapshot => notifications.push(snapshot));
    const lazyBefore = lazyRequests;
    const tab = win.gBrowser.addWebTab(fixture + "/lazy", {
      createLazyBrowser: true,
      lazyTabTitle: "Unloaded domain fixture",
    });
    let insertions = 0;
    tab.addEventListener("TabBrowserInserted", () => insertions++);
    const before = await waitForMembership(tab);
    const selected = win.gBrowser.selectedTab;
    const nativeTabCount = win.gBrowser.openTabs.length;
    Assert.equal(before.workspaceId, inbox);
    Assert.equal(before.folderId, null);
    Assert.equal(ZoarWindow.getWorkspaceRepository(win).update, undefined);
    Assert.ok(!tab.linkedPanel);

    const workspaceId = await createWorkspace(a, "Research");
    Assert.equal(
      (await run(a, "workspace.rename", { workspaceId, name: "Projects" }))
        .status,
      "committed"
    );
    Assert.equal(
      (await run(a, "workspace.select", { workspaceId })).status,
      "applied"
    );
    Assert.equal(a.getSnapshot().selectedWorkspaceId, workspaceId);
    Assert.equal(
      b.getSnapshot().selectedWorkspaceId,
      inbox,
      "Selection is local to its normal window"
    );
    Assert.equal(
      JSON.parse(SessionStore.getCustomWindowValue(win, WINDOW_KEY))
        .selectedWorkspaceId,
      workspaceId
    );

    const root = await createFolder(a, workspaceId, null, "Root");
    const child = await createFolder(a, workspaceId, root, "Child");
    const grandchild = await createFolder(a, workspaceId, child, "Grandchild");
    Assert.equal(
      (await run(a, "folder.rename", { folderId: child, name: "Renamed" }))
        .status,
      "committed"
    );
    Assert.equal(
      (
        await run(a, "folder.move", {
          folderId: child,
          workspaceId,
          parentId: null,
        })
      ).status,
      "committed"
    );
    Assert.equal(
      (
        await run(a, "folder.move", {
          folderId: child,
          workspaceId,
          parentId: root,
        })
      ).status,
      "committed"
    );
    Assert.equal(
      (
        await run(a, "folder.move", {
          folderId: root,
          workspaceId,
          parentId: grandchild,
        })
      ).reason,
      "folder-cycle"
    );
    Assert.equal(
      (
        await run(a, "folder.move", {
          folderId: root,
          workspaceId: inbox,
          parentId: null,
        })
      ).reason,
      "cross-workspace-folder-move"
    );
    Assert.equal(
      (
        await run(a, "folder.delete", {
          folderId: child,
          confirmed: false,
          rehome: "parent",
        })
      ).reason,
      "confirmation-required"
    );

    const tabId = before.id;
    const moved = await run(a, "tab.move", {
      tabId,
      workspaceId,
      folderId: child,
    });
    Assert.equal(moved.status, "applied");
    Assert.equal(moved.metadataDurability, "pending-native-save");
    Assert.equal(
      (await run(a, "tab.reorder", { tabId, order: 19 })).status,
      "applied"
    );
    Assert.equal(
      (await run(a, "tab.setPosition", { tabId, position: { x: -100, y: 25 } }))
        .status,
      "applied"
    );
    Assert.equal(
      (await run(a, "tab.setFavorite", { tabId, favorite: true })).status,
      "applied"
    );
    Assert.deepEqual(metadata(tab), {
      schemaVersion: 1,
      id: tabId,
      workspaceId,
      folderId: child,
      position: { x: -100, y: 25 },
      order: 19,
      favorite: true,
    });
    Assert.ok(!tab.pinned, "Favorite remains independent of native pinning");
    Assert.equal(
      (await run(b, "tab.setFavorite", { tabId, favorite: false })).reason,
      "tab-unavailable"
    );
    Assert.equal(
      (
        await run(a, "tab.move", {
          tabId,
          workspaceId,
          folderId: Services.uuid.generateUUID().toString().slice(1, -1),
        })
      ).reason,
      "invalid-target"
    );

    const removedFolder = await run(a, "folder.delete", {
      folderId: child,
      confirmed: true,
      rehome: "parent",
    });
    Assert.equal(removedFolder.status, "committed");
    Assert.equal(metadata(tab).folderId, root);
    Assert.equal(
      a.getSnapshot().graph.folders.find(folder => folder.id === grandchild)
        .parentId,
      root
    );

    const empty = await createFolder(a, workspaceId, null, "Empty");
    Assert.equal(
      (
        await run(a, "folder.delete", {
          folderId: empty,
          confirmed: true,
          rehome: "parent",
        })
      ).status,
      "committed"
    );
    Assert.equal(
      (
        await run(a, "workspace.delete", {
          workspaceId: inbox,
          confirmed: true,
          rehome: "inbox",
        })
      ).reason,
      "protected-inbox"
    );
    Assert.equal(
      (
        await run(a, "workspace.delete", {
          workspaceId,
          confirmed: true,
          rehome: "inbox",
        })
      ).status,
      "committed"
    );
    Assert.equal(metadata(tab).workspaceId, inbox);
    Assert.equal(metadata(tab).folderId, root);
    Assert.equal(a.getSnapshot().selectedWorkspaceId, inbox);
    Assert.equal(
      a.getSnapshot().graph.folders.find(folder => folder.id === root)
        .workspaceId,
      inbox
    );
    Assert.equal(metadata(tab).id, tabId);
    Assert.ok(notifications.length > 0);
    Assert.ok(
      Object.isFrozen(
        a.getSnapshot().tabs.find(row => row.persistentId === tabId).membership
          .position
      )
    );

    Assert.equal(win.gBrowser.selectedTab, selected);
    Assert.equal(win.gBrowser.openTabs.length, nativeTabCount);
    Assert.ok(!tab.linkedPanel);
    Assert.equal(insertions, 0);
    Assert.equal(lazyRequests, lazyBefore);
    info(
      `Domain commands produced ${insertions} insertions and ${lazyRequests - lazyBefore} HTTP document requests for the unloaded fixture`
    );

    unsubscribe();
    unsubscribe();
    await closeDomainWindow(win);
    await closeDomainWindow(other);
  }
);

add_task(async function test_serialization_and_cross_store_failures() {
  const win = await openDomainWindow();
  const a = await readyFacade(win);
  const revision = a.getSnapshot().graphRevision;
  const [first, stale] = await Promise.all([
    run(a, "workspace.create", {
      expectedRevision: revision,
      name: "First",
      color: "#BFA7F7",
      order: 1,
    }),
    run(a, "workspace.create", {
      expectedRevision: revision,
      name: "Stale",
      color: "#BFA7F7",
      order: 1,
    }),
  ]);
  Assert.equal(first.status, "committed");
  Assert.equal(stale.status, "stale-revision");
  const second = await createWorkspace(a, "Retried");
  Assert.ok(
    a
      .getSnapshot()
      .graph.workspaces.some(workspace => workspace.id === first.id)
  );
  Assert.ok(
    a.getSnapshot().graph.workspaces.some(workspace => workspace.id === second)
  );

  const tab = await BrowserTestUtils.openNewForegroundTab(
    win.gBrowser,
    fixture + "/normal"
  );
  const original = await waitForMembership(tab);
  const root = await createFolder(a, first.id, null, "Rehome target");
  const child = await createFolder(a, first.id, root, "Delete");
  Assert.equal(
    (
      await run(a, "tab.move", {
        tabId: original.id,
        workspaceId: first.id,
        folderId: child,
      })
    ).status,
    "applied"
  );
  const deleteCommand = { folderId: child, confirmed: true, rehome: "parent" };

  const graphFile = PathUtils.join(
    PathUtils.profileDir,
    "zoar-workspaces.json"
  );
  const previousGraph = await IOUtils.readUTF8(graphFile);
  const repositoryIO = Cu.getGlobalForObject(WorkspaceRepository).IOUtils;
  const nativeWriteJSON = repositoryIO.writeJSON;
  const graphWrite = sinon
    .stub(repositoryIO, "writeJSON")
    .callsFake((path, data, options) => {
      if (path === graphFile) {
        throw new Error("Injected graph write error");
      }
      return nativeWriteJSON.call(repositoryIO, path, data, options);
    });
  try {
    const failed = await run(a, "folder.delete", deleteCommand);
    Assert.equal(failed.status, "write-failed");
    Assert.equal(
      metadata(tab).folderId,
      child,
      "Failed graph write did not change membership"
    );
    Assert.equal(await IOUtils.readUTF8(graphFile), previousGraph);
  } finally {
    graphWrite.restore();
  }

  const nativeWrite = FirefoxSessionAdapter.prototype.write;
  const metadataWrite = sinon
    .stub(FirefoxSessionAdapter.prototype, "write")
    .callsFake(function (candidate, raw) {
      if (candidate === tab) {
        throw new Error("Injected native metadata write error");
      }
      return nativeWrite.call(this, candidate, raw);
    });
  try {
    const partial = await run(a, "folder.delete", deleteCommand);
    Assert.equal(partial.status, "partial");
    Assert.equal(partial.graphCommitted, true);
    Assert.equal(partial.failedMetadata, 1);
    Assert.equal(
      metadata(tab).folderId,
      child,
      "Native state remained observable after setter rejection"
    );
    Assert.ok(
      !a.getSnapshot().graph.folders.some(folder => folder.id === child)
    );
  } finally {
    metadataWrite.restore();
  }
  await a.reconcile();
  Assert.equal(
    metadata(tab).folderId,
    root,
    "Reconciliation retried the original rehome policy"
  );
  SessionStore.setCustomTabValue(
    tab,
    TAB_KEY,
    JSON.stringify({ ...metadata(tab), folderId: child })
  );
  await a.reconcile();
  Assert.equal(
    metadata(tab).workspaceId,
    a.getSnapshot().graph.defaultWorkspaceId
  );
  Assert.equal(metadata(tab).folderId, null);
  const repaired = SessionStore.getCustomTabValue(tab, TAB_KEY);
  await a.reconcile();
  Assert.equal(
    SessionStore.getCustomTabValue(tab, TAB_KEY),
    repaired,
    "Orphan repair is idempotent"
  );

  SessionStore.setCustomTabValue(
    tab,
    TAB_KEY,
    JSON.stringify({ ...metadata(tab), schemaVersion: 2 })
  );
  const future = SessionStore.getCustomTabValue(tab, TAB_KEY);
  await a.reconcile();
  Assert.equal(
    SessionStore.getCustomTabValue(tab, TAB_KEY),
    future,
    "Unknown newer tab schema is left intact"
  );
  await closeDomainWindow(win);
});

add_task(
  async function test_failed_tab_write_across_adoption_and_owner_conflicts() {
    const first = await openDomainWindow();
    const second = await openDomainWindow();
    const source = await readyFacade(first);
    const destination = await readyFacade(second);
    const tab = await BrowserTestUtils.openNewForegroundTab(
      first.gBrowser,
      fixture + "/normal"
    );
    const { id } = await waitForMembership(tab);
    const nativeWrite = FirefoxSessionAdapter.prototype.write;
    const nativeRead = FirefoxSessionAdapter.prototype.read;
    let moved;
    let fail = true;
    let hideOwner = true;
    let writes = 0;
    const read = sinon
      .stub(FirefoxSessionAdapter.prototype, "read")
      .callsFake(function (candidate) {
        if (
          hideOwner &&
          candidate.documentGlobal === second &&
          metadata(candidate)?.id === id
        ) {
          return null;
        }
        return nativeRead.call(this, candidate);
      });
    const write = sinon
      .stub(FirefoxSessionAdapter.prototype, "write")
      .callsFake(function (candidate, raw) {
        if (JSON.parse(raw).id === id) {
          writes++;
          if (fail) {
            throw new Error("Injected SessionStore setter failure");
          }
        }
        return nativeWrite.call(this, candidate, raw);
      });
    const setFavorite = (facade, favorite) =>
      run(facade, "tab.setFavorite", { tabId: id, favorite });
    try {
      Assert.equal((await setFavorite(source, true)).status, "partial");
      moved = second.gBrowser.adoptTab(tab, { tabIndex: 1 });
      Assert.ok(moved);
      await TestUtils.waitForCondition(
        () =>
          [source, destination].every(
            facade =>
              !facade.getSnapshot().tabs.some(row => row.persistentId === id)
          ),
        "Neither window projects the owner during native metadata readiness gap"
      );
      await destination.reconcile();
      fail = false;
      hideOwner = false;
      second.dispatchEvent(new second.Event("SSWindowStateReady"));
      await waitForMembership(moved, value => value?.favorite);
      Assert.equal(metadata(moved).id, id);
      Assert.equal(
        writes,
        2,
        "One initial attempt and one current-owner retry"
      );

      fail = true;
      Assert.equal((await setFavorite(destination, false)).status, "partial");
      const later = { ...metadata(moved), order: 41 };
      SessionStore.setCustomTabValue(moved, TAB_KEY, JSON.stringify(later));
      await destination.reconcile();
      Assert.deepEqual(metadata(moved), later, "Newer native metadata wins");

      const start = writes;
      Assert.equal((await setFavorite(destination, false)).status, "partial");
      for (let attempt = 0; attempt < 5; attempt++) {
        await destination.reconcile();
      }
      Assert.equal(
        writes - start,
        3,
        "The retry budget includes the first failure"
      );
      Assert.equal((await setFavorite(destination, false)).status, "partial");
      fail = false;
      second.gBrowser.removeTab(moved);
      await destination.reconcile();
      const reopened = SessionStore.undoCloseTab(second, 0);
      Assert.ok(reopened, "The native closed tab remains available for undo");
      await waitForMembership(reopened, value => value?.id === id);
      Assert.equal(
        metadata(reopened).favorite,
        true,
        "Undo never replays the closed tab's intent"
      );
    } finally {
      read.restore();
      write.restore();
      await closeDomainWindow(second);
      await closeDomainWindow(first);
    }
  }
);

add_task(
  async function test_native_duplicate_adoption_undo_preserve_membership_rules() {
    const win = await openDomainWindow();
    const other = await openDomainWindow();
    const privateWin = await openDomainWindow({ private: true });
    const a = await readyFacade(win);
    await readyFacade(other);
    Assert.equal(ZoarWindow.getCommands(privateWin), null);
    Assert.equal(SessionStore.getCustomWindowValue(privateWin, WINDOW_KEY), "");
    Assert.equal(
      SessionStore.getCustomTabValue(privateWin.gBrowser.selectedTab, TAB_KEY),
      ""
    );
    await closeDomainWindow(privateWin);

    const workspaceId = await createWorkspace(a, "Transfer");
    const folderId = await createFolder(a, workspaceId, null, "Preserved");
    const tab = await BrowserTestUtils.openNewForegroundTab(
      win.gBrowser,
      fixture + "/normal"
    );
    const original = await waitForMembership(tab);
    Assert.equal(
      (await run(a, "tab.move", { tabId: original.id, workspaceId, folderId }))
        .status,
      "applied"
    );
    const duplicate = SessionStore.duplicateTab(win, tab, 0, false);
    const copy = await waitForMembership(
      duplicate,
      value => value && value.id !== original.id && value.folderId === folderId
    );
    Assert.equal(copy.workspaceId, workspaceId);

    const adopted = other.gBrowser.adoptTab(tab, {
      tabIndex: 1,
      selectTab: true,
    });
    Assert.ok(adopted);
    const moved = await waitForMembership(
      adopted,
      value => value?.id === original.id
    );
    Assert.equal(moved.folderId, folderId);
    await other.gBrowser.prepareDiscardBrowser(adopted);
    other.gBrowser.removeTab(adopted);
    const reopened = SessionStore.undoCloseTab(other, 0, other);
    const undo = await waitForMembership(
      reopened,
      value => value?.id === original.id && value.folderId === folderId
    );
    Assert.equal(undo.workspaceId, workspaceId);
    await closeDomainWindow(win);
    await closeDomainWindow(other);
  }
);
