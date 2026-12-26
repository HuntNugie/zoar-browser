/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

const { ZoarProfileLifecycle } = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/ZoarStartup.sys.mjs"
);
const { ZoarWindow, ZoarWindowLifecycle } = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/ZoarWindow.sys.mjs"
);
const { WorkspaceRepository } = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/workspaces/WorkspaceRepository.sys.mjs"
);

async function openWorkspaceWindow(options) {
  const win = await BrowserTestUtils.openNewBrowserWindow(options);
  registerCleanupFunction(async () => {
    if (!win.closed) {
      await BrowserTestUtils.closeWindow(win);
    }
  });
  await TestUtils.waitForCondition(() => ZoarWindow.getPhase(win) === "ready");
  return win;
}

add_task(
  async function test_normal_windows_share_profile_workspace_repository() {
    const first = await openWorkspaceWindow();
    const second = await openWorkspaceWindow();
    const privateWin = await openWorkspaceWindow({ private: true });
    const repo = ZoarWindow.getWorkspaceRepository(first);
    const sameRepository = ZoarWindow.getWorkspaceRepository(second);
    Assert.ok(repo);
    Assert.strictEqual(
      repo,
      sameRepository,
      "Both normal windows share the profile repository"
    );
    Assert.equal(
      ZoarWindow.getWorkspaceRepository(privateWin),
      null,
      "Private windows cannot access the repository"
    );
    Assert.equal(ZoarWindow.getTabRegistry(privateWin), null);
    await BrowserTestUtils.closeWindow(privateWin);

    await repo.ready;
    const initial = repo.getSnapshot();
    const graph = initial.graph;
    Assert.equal(
      graph.workspaces.find(
        workspace => workspace.id === graph.defaultWorkspaceId
      ).name,
      "Inbox"
    );
    const result = await ZoarWindow.getCommands(first).execute({
      type: "folder.create",
      expectedRevision: initial.revision,
      workspaceId: graph.defaultWorkspaceId,
      parentId: null,
      name: "Shared empty folder",
      position: { x: 0, y: 0 },
      order: 0,
    });
    Assert.equal(result.status, "committed");
    Assert.equal(sameRepository.getSnapshot().revision, initial.revision + 1);
    Assert.equal(
      sameRepository.getSnapshot().graph.folders.at(-1).id,
      result.id
    );

    await BrowserTestUtils.closeWindow(first);
    Assert.equal(ZoarWindow.getWorkspaceRepository(first), null);
    Assert.strictEqual(ZoarWindow.getWorkspaceRepository(second), repo);
    Assert.equal(
      (
        await ZoarWindow.getCommands(second).execute({
          type: "folder.rename",
          expectedRevision: result.revision,
          folderId: result.id,
          name: "Shared empty folder",
        })
      ).status,
      "unchanged",
      "Closing a window does not shut down the profile repository"
    );
    await BrowserTestUtils.closeWindow(second);
  }
);

add_task(
  async function test_corrupt_workspace_file_does_not_block_native_browsing() {
    const win = await openWorkspaceWindow();
    const directory = PathUtils.join(
      PathUtils.profileDir,
      "zoar-corrupt-" + Services.uuid.generateUUID().toString().slice(1, -1)
    );
    await IOUtils.makeDirectory(directory);
    const path = PathUtils.join(directory, "zoar-workspaces.json");
    const corrupt = "{invalid graph";
    await IOUtils.writeUTF8(path, corrupt);
    const repo = new WorkspaceRepository({ directory });
    // Use an isolated workspace directory while exercising the real window lifecycle.
    const profile = new ZoarProfileLifecycle(
      { addObserver() {}, removeObserver() {} },
      undefined,
      () => repo
    );
    const lifecycle = new ZoarWindowLifecycle(profile);
    try {
      lifecycle.init(win);
      await lifecycle.onDelayedStartup(win);
      Assert.equal(lifecycle.getPhase(win), "ready");
      Assert.strictEqual(lifecycle.getWorkspaceRepository(win), repo.view);
      Assert.equal((await repo.ready).health, "read-only");

      const registry = lifecycle.getTabRegistry(win);
      const url = "data:text/plain,Native%20browsing%20still%20works";
      await BrowserTestUtils.withNewTab(
        { gBrowser: win.gBrowser, url },
        async browser => {
          Assert.equal(browser.currentURI.spec, url);
          await TestUtils.waitForCondition(
            () =>
              registry
                .getSnapshot()
                .tabs.some(tab => tab.url === url && tab.selected),
            "The tab registry remains live alongside a corrupt workspace file"
          );
        }
      );
      Assert.equal(await IOUtils.readUTF8(path), corrupt);
    } finally {
      lifecycle.uninit(win);
      profile.shutdown();
      await repo.shutdown();
      await BrowserTestUtils.closeWindow(win);
    }
  }
);
