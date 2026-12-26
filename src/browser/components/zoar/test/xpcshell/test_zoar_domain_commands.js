/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

const { WorkspaceRepository } = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/workspaces/WorkspaceRepository.sys.mjs"
);
const { createInboxGraph } = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/workspaces/WorkspaceGraph.sys.mjs"
);
const { indexGraph, parseWorkspaceCommand } = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/commands/WorkspaceCommands.sys.mjs"
);
const { membershipMatches, reconcileMembership, readWorkspaceSelection } =
  ChromeUtils.importESModule(
    "moz-src:///browser/components/zoar/session/SessionReconciler.sys.mjs"
  );

do_get_profile();

function uuid() {
  return Services.uuid.generateUUID().toString().slice(1, -1);
}

add_task(function test_command_validation_and_reconciliation() {
  const inbox = uuid();
  Assert.deepEqual(
    parseWorkspaceCommand({
      type: "tab.setPosition",
      expectedRevision: 1,
      tabId: inbox.toUpperCase(),
      position: { x: -0, y: -50 },
    }),
    {
      type: "tab.setPosition",
      expectedRevision: 1,
      tabId: inbox,
      position: { x: 0, y: -50 },
    }
  );
  Assert.throws(
    () => parseWorkspaceCommand({ type: "constructor" }),
    /unknown-command/
  );
  Assert.throws(
    () =>
      parseWorkspaceCommand({
        type: "workspace.select",
        expectedRevision: 1,
        workspaceId: inbox,
        tabId: inbox,
      }),
    /invalid-fields/
  );
  Assert.throws(
    () =>
      parseWorkspaceCommand({
        type: "tab.setFavorite",
        expectedRevision: 1,
        tabId: inbox,
        favorite: 1,
      }),
    /invalid-boolean/
  );
  Assert.throws(
    () =>
      parseWorkspaceCommand({
        type: "folder.delete",
        expectedRevision: 1,
        folderId: inbox,
        confirmed: true,
        rehome: "close",
      }),
    /invalid-rehome-policy/
  );

  const graph = createInboxGraph(inbox);
  const second = uuid();
  const folder = uuid();
  graph.workspaces.push({ id: second });
  graph.folders.push({ id: folder, workspaceId: second });
  const index = indexGraph(graph);
  const orphan = reconcileMembership(
    { workspaceId: second, folderId: uuid(), order: 7, favorite: true },
    index
  );
  Assert.deepEqual(orphan, {
    workspaceId: inbox,
    folderId: null,
    position: { x: 0, y: 0 },
    order: 7,
    favorite: true,
  });
  Assert.ok(membershipMatches(orphan, reconcileMembership(orphan, index)));
  const moved = reconcileMembership(
    { workspaceId: inbox, folderId: folder },
    index
  );
  Assert.equal(moved.workspaceId, second);
  const planned = reconcileMembership(
    { workspaceId: second, folderId: uuid() },
    index,
    { id: inbox, workspaceId: second, parentId: null }
  );
  Assert.equal(
    planned.workspaceId,
    inbox,
    "Unrelated orphan does not inherit a deletion plan"
  );
  const deleted = uuid();
  const plannedRoot = reconcileMembership(
    { workspaceId: second, folderId: deleted.toUpperCase() },
    index,
    { id: deleted, workspaceId: second, parentId: null }
  );
  Assert.equal(plannedRoot.workspaceId, second);
  Assert.equal(plannedRoot.folderId, null);
  Assert.equal(
    readWorkspaceSelection('{"schemaVersion":2}', index).unsupported,
    true
  );
  Assert.equal(
    readWorkspaceSelection(
      JSON.stringify({ selectedWorkspaceId: inbox }),
      index
    ).needsRepair,
    true
  );
});

add_task(
  async function test_repository_revisions_noop_health_and_subscriptions() {
    const directory = PathUtils.join(
      PathUtils.profileDir,
      "domain-command-" + uuid()
    );
    await IOUtils.makeDirectory(directory);
    const file = PathUtils.join(directory, "zoar-workspaces.json");
    const snapshots = [];
    let writes = 0;
    let fail = false;
    const repository = new WorkspaceRepository({
      directory,
      io: {
        read: (...args) => IOUtils.read(...args),
        remove: (...args) => IOUtils.remove(...args),
        writeJSON(path, graph, options) {
          writes++;
          if (fail && path === file) {
            throw new Error("Injected primary write failure");
          }
          return IOUtils.writeJSON(path, graph, options);
        },
      },
    });
    registerCleanupFunction(() => repository.shutdown());
    const initial = await repository.ready;
    repository.subscribe(() => {
      throw new Error("Expected listener failure");
    });
    const unsubscribe = repository.subscribe(snapshot =>
      snapshots.push(snapshot)
    );
    Assert.equal(
      repository.view.update,
      undefined,
      "The query view cannot mutate the graph"
    );
    const startWrites = writes;
    Assert.equal(
      (
        await repository.update(graph => ({ ...graph }), {
          expectedRevision: initial.revision,
        })
      ).status,
      "unchanged"
    );
    Assert.equal(writes, startWrites, "No-op did not write or rotate backup");
    Assert.equal(snapshots.length, 0);
    const rename = name => graph => ({
      ...graph,
      workspaces: [{ ...graph.workspaces[0], name }],
    });

    fail = true;
    Assert.equal(
      (
        await repository.update(rename("First"), {
          expectedRevision: initial.revision,
        })
      ).status,
      "write-failed"
    );
    Assert.equal(snapshots[0].health, "write-failed");
    Assert.equal(
      snapshots[0].revision,
      initial.revision,
      "Health can change without a graph revision"
    );
    fail = false;
    const [first, stale] = await Promise.all([
      repository.update(rename("First"), {
        expectedRevision: initial.revision,
      }),
      repository.update(rename("Stale"), {
        expectedRevision: initial.revision,
      }),
    ]);
    Assert.equal(first.status, "committed");
    Assert.equal(stale.status, "stale-revision");
    Assert.equal(snapshots.length, 2, "Only health changes and commits notify");
    Assert.equal((await IOUtils.readJSON(file)).workspaces[0].name, "First");
    unsubscribe();
    unsubscribe();
    await repository.update(rename("Later"));
    Assert.equal(snapshots.length, 2);
  }
);
