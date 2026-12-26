/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

const { buildCommandChoices, resolveCommandTarget, searchCommandChoices } =
  ChromeUtils.importESModule(
    "moz-src:///browser/components/zoar/ui/command-center/CommandSearch.sys.mjs"
  );

const workspace = { id: "work", name: "Product Lab" };
const folder = {
  id: "nested",
  name: "Design",
  workspaceId: "work",
  parentId: "root",
};
const graph = {
  workspaces: [workspace],
  folders: [folder, { ...folder, id: "root", name: "Archive", parentId: null }],
};

function tab(id, title, properties = {}) {
  return {
    persistentId: id,
    title,
    url: "https://user:secret@example.test/private?q=hidden",
    membership: { workspaceId: "work", folderId: "nested" },
    ...properties,
  };
}

add_task(function test_ranked_search_only_uses_display_metadata() {
  const rows = [
    tab("3", "Reforecast"),
    tab("1", "Forecast Matrix", { pending: true, pinned: true }),
    tab("0", "Forecast"),
    tab("2", "Annual Forecast"),
    tab("hidden", "Forecast", { hidden: true }),
    tab(null, "Forecast"),
    tab("url", "https://user:secret@example.test/private?q=hidden"),
  ];
  const choices = buildCommandChoices({ graph, tabs: rows }, [
    { id: "atlas", title: "Open Tab Atlas", icon: "atlas" },
  ]);
  const search = query => searchCommandChoices(choices, query);
  Assert.deepEqual(
    search("  FoReCaSt  ")[0].choices.map(row => row.id),
    ["0", "1", "2", "3"]
  );
  Assert.deepEqual(search("matrix forecast")[0].choices[0].states, [
    "pending",
    "pinned",
  ]);
  Assert.deepEqual(
    search("design archive").map(group => group.kind),
    ["tab", "folder"]
  );
  Assert.equal(search("product lab").at(-1).choices[0].kind, "workspace");
  Assert.equal(search("atlas")[0].choices[0].kind, "command");
  Assert.equal(search("example.test")[0].choices.length, 5);
  Assert.equal(choices.find(row => row.id === "url").title, "example.test");
  Assert.deepEqual(search("secret"), []);
  Assert.deepEqual(search("private hidden"), []);
});

add_task(function test_bounded_deterministic_results() {
  const tabs = Array.from({ length: 45 }, (_, index) =>
    tab(String(index).padStart(2, "0"), "Research")
  );
  const search = (rows, query) =>
    searchCommandChoices(buildCommandChoices({ graph, tabs: rows }, []), query);
  const results = search(tabs, "research");
  Assert.equal(results[0].choices.length, 10);
  Assert.deepEqual(results, search(tabs.toReversed(), "RESEARCH"));
  Assert.equal(search(tabs, "")[0].choices.length, 5);
});

add_task(function test_fresh_ownership_and_graph_revision() {
  const row = tab("one", "Forecast");
  const snapshot = { health: "ready", graph, graphRevision: 17, tabs: [row] };
  const choices = buildCommandChoices(snapshot, []);
  const tabResult = choices.find(choice => choice.kind === "tab");
  const folderResult = choices.find(choice => choice.id === "nested");
  Assert.deepEqual(resolveCommandTarget(snapshot, tabResult), {
    type: "tab.select",
    tabId: "one",
    expectedRevision: 17,
  });
  Assert.equal(
    resolveCommandTarget({ ...snapshot, tabs: [] }, tabResult),
    null
  );
  Assert.equal(
    resolveCommandTarget(
      {
        ...snapshot,
        tabs: [{ ...row, membership: { workspaceId: "work", folderId: null } }],
      },
      tabResult
    ),
    null
  );
  Assert.deepEqual(resolveCommandTarget(snapshot, folderResult), {
    type: "workspace.select",
    workspaceId: "work",
    expectedRevision: 17,
  });
  Assert.equal(
    resolveCommandTarget(
      {
        ...snapshot,
        graph: { ...graph, folders: [{ ...folder, parentId: null }] },
      },
      folderResult
    ),
    null
  );
  Assert.equal(
    resolveCommandTarget({ ...snapshot, health: "read-only" }, tabResult),
    null
  );
});
