/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

const { AsyncShutdown } = ChromeUtils.importESModule(
  "resource://gre/modules/AsyncShutdown.sys.mjs"
);
const { createInboxGraph } = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/workspaces/WorkspaceGraph.sys.mjs"
);
const { WorkspaceRepository } = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/workspaces/WorkspaceRepository.sys.mjs"
);
const { validateWorkspaceSchema } = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/workspaces/WorkspaceSchema.sys.mjs"
);

do_get_profile();

function uuid() {
  return Services.uuid.generateUUID().toString().slice(1, -1);
}

async function fixture() {
  const directory = PathUtils.join(
    PathUtils.profileDir,
    "workspace-test-" + uuid()
  );
  await IOUtils.makeDirectory(directory);
  const file = PathUtils.join(directory, "zoar-workspaces.json");
  return { directory, file, backup: file + ".bak" };
}

function openRepository(directory, options = {}) {
  const repository = new WorkspaceRepository({ directory, ...options });
  registerCleanupFunction(() => repository.shutdown());
  return repository;
}

function workspace(id, name = "Development") {
  return { id, name, color: "#8baaff", order: 1 };
}

function folder(id, workspaceId, parentId = null, name = "Empty") {
  return {
    id,
    workspaceId,
    parentId,
    name,
    position: { x: -100, y: 50 },
    order: 1,
  };
}

function graphFixture() {
  const graph = createInboxGraph(uuid());
  const second = uuid();
  const root = uuid();
  graph.workspaces.push(workspace(second));
  graph.folders.push(
    folder(root, second, null, "Root"),
    folder(uuid(), second, root)
  );
  return graph;
}

add_task(async function test_folder_icons_survive_reopen_and_keep_legacy_folders() {
  const { directory, file } = await fixture();
  const seed = graphFixture();
  const parent = seed.folders[0];
  const child = seed.folders[1];
  await IOUtils.writeJSON(file, seed);
  const repository = openRepository(directory);
  await repository.ready;
  Assert.ok(!Object.hasOwn(repository.getSnapshot().graph.folders[1], "icon"));
  const normalized = "rgba:" + "A".repeat((24 * 24 * 4 * 4) / 3);
  const written = await repository.update(graph => ({
    ...graph,
    folders: graph.folders.map(folder => ({
      ...folder,
      icon: folder.id === parent.id ? "emoji:🌿" : normalized,
    })),
  }));
  Assert.equal(written.status, "committed");
  await repository.shutdown();

  const reopened = openRepository(directory);
  await reopened.ready;
  const [reopenedParent, reopenedChild] = reopened.getSnapshot().graph.folders;
  Assert.deepEqual(reopenedParent, { ...parent, icon: "emoji:🌿" });
  const { icon, ...childFields } = reopenedChild;
  Assert.deepEqual(childFields, child);
  Assert.ok(icon === normalized, "Normalized pixels survive reopening the repository");
  for (const value of ["emoji:word", "emoji:🌿\n", "https://example.invalid/icon.png", "rgba:short", "rgba:" + "A".repeat(3071) + "\n"]) {
    const candidate = graphFixture();
    candidate.folders[0].icon = value;
    Assert.throws(() => validateWorkspaceSchema(candidate), /invalid-folder-icon/);
  }
});

add_task(function test_schema_graph_invariants() {
  const candidate = graphFixture();
  const graph = validateWorkspaceSchema(candidate);
  Assert.equal(graph.workspaces.length, 2);
  Assert.equal(graph.folders[0].parentId, null);
  Assert.equal(graph.folders[1].parentId, graph.folders[0].id);
  for (const item of [
    graph,
    graph.workspaces,
    graph.folders,
    graph.workspaces[0],
    graph.folders[0],
    graph.folders[0].position,
  ]) {
    Assert.ok(
      Object.isFrozen(item),
      "The graph and each nested object are immutable"
    );
  }
  candidate.folders[0].position.x = 999;
  Assert.equal(
    graph.folders[0].position.x,
    -100,
    "Input remains independent of the snapshot"
  );

  const invalid = [
    [
      "duplicate-id",
      value => {
        value.folders[0].id = value.workspaces[0].id.toUpperCase();
      },
    ],
    [
      "duplicate-id",
      value => {
        value.folders[1].id = value.folders[0].id;
      },
    ],
    [
      "missing-default-workspace",
      value => {
        value.defaultWorkspaceId = uuid();
      },
    ],
    [
      "missing-workspace",
      value => {
        value.folders[0].workspaceId = uuid();
      },
    ],
    [
      "missing-parent",
      value => {
        value.folders[1].parentId = uuid();
      },
    ],
    [
      "cross-workspace-parent",
      value => {
        value.folders[1].workspaceId = value.defaultWorkspaceId;
      },
    ],
    [
      "folder-cycle",
      value => {
        value.folders[0].parentId = value.folders[1].id;
      },
    ],
    [
      "folder-cycle",
      value => {
        value.folders[0].parentId = value.folders[0].id;
      },
    ],
    [
      "invalid-name",
      value => {
        value.workspaces[0].name = " ";
      },
    ],
    [
      "invalid-name",
      value => {
        value.workspaces[0].name = "a".repeat(101);
      },
    ],
    [
      "invalid-id",
      value => {
        value.folders[0].id = "not-a-uuid";
      },
    ],
    [
      "invalid-color",
      value => {
        value.workspaces[0].color = "red";
      },
    ],
    [
      "invalid-order",
      value => {
        value.folders[0].order = 1.2;
      },
    ],
    [
      "invalid-position",
      value => {
        value.folders[0].position.x = Infinity;
      },
    ],
    [
      "invalid-position",
      value => {
        value.folders[0].position.y = 1_000_001;
      },
    ],
    [
      "invalid-fields",
      value => {
        value.folders[0].url = "not part of this graph";
      },
    ],
    [
      "invalid-graph-size",
      value => {
        value.folders = new Array(4097);
      },
    ],
    [
      "invalid-graph-size",
      value => {
        value.workspaces = [];
      },
    ],
    [
      "unsupported-schema",
      value => {
        value.schemaVersion = 2;
      },
    ],
  ];
  for (const [code, change] of invalid) {
    const value = graphFixture();
    change(value);
    Assert.throws(() => validateWorkspaceSchema(value), new RegExp(code));
  }
});

add_task(async function test_native_writes_and_backup_recovery() {
  const { directory, file, backup } = await fixture();
  const repo = openRepository(directory);
  const initial = await repo.ready;
  Assert.equal(initial.health, "ready");
  Assert.equal(initial.graph.workspaces[0].name, "Inbox");
  Assert.equal(
    initial.graph.workspaces[0].id,
    initial.graph.defaultWorkspaceId
  );
  Assert.deepEqual(await IOUtils.readJSON(file), initial.graph);
  Assert.ok(!(await IOUtils.exists(backup)));

  const candidate = graphFixture();
  const next = {
    ...candidate,
    defaultWorkspaceId: initial.graph.defaultWorkspaceId,
  };
  next.workspaces[0].id = initial.graph.defaultWorkspaceId;
  const first = await repo.update(() => next);
  Assert.equal(first.status, "committed");
  Assert.equal(first.snapshot.revision, initial.revision + 1);
  Assert.deepEqual(await IOUtils.readJSON(backup), initial.graph);
  Assert.deepEqual(await IOUtils.readJSON(file), first.snapshot.graph);

  const second = await repo.update(graph => ({
    ...graph,
    folders: [...graph.folders, folder(uuid(), graph.defaultWorkspaceId)],
  }));
  Assert.equal(second.status, "committed");
  Assert.deepEqual(
    await IOUtils.readJSON(backup),
    first.snapshot.graph,
    "Backup is the previous committed graph"
  );
  Assert.ok(
    !(await IOUtils.getChildren(directory)).some(path =>
      PathUtils.filename(path).includes(".tmp-")
    )
  );
  await repo.shutdown();

  const reopened = openRepository(directory);
  Assert.deepEqual(
    (await reopened.ready).graph,
    second.snapshot.graph,
    "Reopening reads the same UUID and empty folders"
  );
  await reopened.shutdown();

  const corrupt = "broken JSON {";
  await IOUtils.writeUTF8(file, corrupt);
  const restored = openRepository(directory);
  const recovered = await restored.ready;
  Assert.equal(recovered.health, "recovered");
  Assert.equal(recovered.reason, "invalid-json");
  Assert.deepEqual(recovered.graph, first.snapshot.graph);
  Assert.deepEqual(await IOUtils.readJSON(file), first.snapshot.graph);
  Assert.deepEqual(
    await IOUtils.readJSON(backup),
    first.snapshot.graph,
    "Recovery does not rotate the validated backup"
  );
  const archive = (await IOUtils.getChildren(directory)).find(path =>
    PathUtils.filename(path).startsWith("zoar-workspaces.json.corrupt")
  );
  Assert.ok(archive);
  Assert.equal(
    await IOUtils.readUTF8(archive),
    corrupt,
    "The original bytes are preserved"
  );
  await restored.shutdown();

  await IOUtils.remove(file);
  const restoredFromMissing = openRepository(directory);
  Assert.equal((await restoredFromMissing.ready).health, "recovered");
  Assert.deepEqual(
    await IOUtils.readJSON(file),
    first.snapshot.graph,
    "Missing primary recovers the same Inbox from backup"
  );
});

add_task(async function test_read_only_recovery_paths_preserve_files() {
  const cases = [
    ["{", "invalid-json"],
    [
      JSON.stringify({ ...graphFixture(), workspaces: [] }),
      "invalid-graph-size",
    ],
    [
      JSON.stringify({ schemaVersion: 9, futureGraph: true }),
      "unsupported-schema",
    ],
  ];
  for (const [raw, reason] of cases) {
    const { directory, file, backup } = await fixture();
    await IOUtils.writeUTF8(file, raw);
    if (reason === "unsupported-schema") {
      // A supported backup must never cause a downgrade.
      await IOUtils.writeJSON(backup, graphFixture());
    } else {
      await IOUtils.writeUTF8(backup, "invalid backup");
    }
    const repo = openRepository(directory);
    const loaded = await repo.ready;
    Assert.equal(loaded.health, "read-only");
    Assert.equal(loaded.reason, reason);
    Assert.equal((await repo.update(() => graphFixture())).status, "read-only");
    Assert.equal(
      await IOUtils.readUTF8(file),
      raw,
      "Original bytes are untouched"
    );
    await repo.shutdown();
  }

  const { directory, file, backup } = await fixture();
  await IOUtils.writeJSON(backup, graphFixture());
  const io = {
    read(path, options) {
      if (path === file) {
        throw new DOMException("Injected permission denial", "NotAllowedError");
      }
      return IOUtils.read(path, options);
    },
  };
  const inaccessible = openRepository(directory, { io });
  Assert.equal((await inaccessible.ready).reason, "read-failed");
  Assert.ok(
    !(await IOUtils.exists(file)),
    "Permission error does not initialize or replace the primary"
  );
});

add_task(async function test_native_temporary_write_failure_and_retry() {
  const { directory, file, backup } = await fixture();
  const blocked = PathUtils.join(directory, "blocked-destination");
  await IOUtils.makeDirectory(blocked);
  let failPrimary = false;
  const io = {
    read: (...args) => IOUtils.read(...args),
    remove: (...args) => IOUtils.remove(...args),
    writeJSON(path, data, options) {
      Assert.ok(
        options.tmpPath.startsWith(path + ".tmp-"),
        "Temporary file is adjacent to its destination"
      );
      Assert.equal(options.flush, true);
      return IOUtils.writeJSON(
        path,
        data,
        failPrimary && path === file
          ? { ...options, tmpPath: blocked }
          : options
      );
    },
  };
  const repo = openRepository(directory, { io });
  const initial = await repo.ready;
  const change = graph => ({
    ...graph,
    workspaces: [...graph.workspaces, workspace(uuid())],
  });
  failPrimary = true;
  const failed = await repo.update(change);
  Assert.equal(failed.status, "write-failed");
  Assert.equal(failed.snapshot.health, "write-failed");
  Assert.equal(failed.snapshot.revision, initial.revision);
  Assert.equal(failed.snapshot.graph, initial.graph);
  Assert.deepEqual(
    await IOUtils.readJSON(file),
    initial.graph,
    "The native failed temporary write did not replace the primary"
  );
  Assert.deepEqual(await IOUtils.readJSON(backup), initial.graph);

  failPrimary = false;
  const retried = await repo.update(change);
  Assert.equal(retried.status, "committed");
  Assert.equal(retried.snapshot.revision, initial.revision + 1);
  Assert.deepEqual(await IOUtils.readJSON(file), retried.snapshot.graph);
});

add_task(
  async function test_concurrent_transactions_drain_via_async_shutdown() {
    const { directory, file, backup } = await fixture();
    const barrier = new AsyncShutdown.Barrier("Zoar workspace test barrier");
    const allowFirstWrite = Promise.withResolvers();
    const blockedWriteStarted = Promise.withResolvers();
    let pausePrimary = false;
    const io = {
      read: (...args) => IOUtils.read(...args),
      remove: (...args) => IOUtils.remove(...args),
      async writeJSON(path, value, options) {
        if (pausePrimary && path === file) {
          pausePrimary = false;
          blockedWriteStarted.resolve();
          await allowFirstWrite.promise;
        }
        return IOUtils.writeJSON(path, value, options);
      },
    };
    const repo = openRepository(directory, {
      io,
      shutdownClient: barrier.client,
    });
    const initial = await repo.ready;
    const secondWorkspaceId = uuid();
    const nested = folder(uuid(), secondWorkspaceId);

    pausePrimary = true;
    const first = repo.update(graph => ({
      ...graph,
      workspaces: [...graph.workspaces, workspace(secondWorkspaceId)],
    }));
    await blockedWriteStarted.promise;
    Assert.equal(
      repo.getSnapshot(),
      initial,
      "A queued or blocked write cannot publish success"
    );
    const second = repo.update(graph => ({
      ...graph,
      folders: [...graph.folders, nested],
    }));
    let drained = false;
    const shutdown = barrier.wait().then(() => {
      drained = true;
    });
    try {
      await Promise.resolve();
      Assert.ok(
        !drained,
        "The async shutdown barrier waits for accepted writes"
      );
      Assert.equal((await repo.update(() => null)).status, "closed");
    } finally {
      allowFirstWrite.resolve();
    }
    const [a, b] = await Promise.all([first, second]);
    await shutdown;
    Assert.equal(a.status, "committed");
    Assert.equal(b.status, "committed");
    Assert.equal(b.snapshot.revision, initial.revision + 2);
    Assert.deepEqual(await IOUtils.readJSON(file), b.snapshot.graph);
    Assert.deepEqual(await IOUtils.readJSON(backup), a.snapshot.graph);
    Assert.deepEqual(
      b.snapshot.graph.folders,
      [nested],
      "Second transform saw the workspace from the first write"
    );
  }
);
