/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

const {
  compareMru,
  projectDockCandidates,
  projectOpenTabs,
  projectRadialSession,
  pruneRadialSession,
  resolveNavigationTarget,
} = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/ui/navigation/NavigationProjection.sys.mjs"
);

function makeSnapshot() {
  const wsDev = "ws-dev";
  const wsUni = "ws-uni";
  const fBackend = "f-backend";
  const fLaravel = "f-laravel";
  const fFrontend = "f-frontend";
  return {
    health: "ready",
    graphRevision: 5,
    selectedWorkspaceId: wsDev,
    graph: {
      defaultWorkspaceId: wsDev,
      workspaces: [
        { id: wsDev, name: "Development", color: "#bfa7f7", order: 0 },
        { id: wsUni, name: "University", color: "#8ab4f8", order: 1 },
      ],
      folders: [
        {
          id: fBackend,
          workspaceId: wsDev,
          parentId: null,
          name: "Backend",
          position: { x: 1, y: 1 },
          order: 0,
        },
        {
          id: fLaravel,
          workspaceId: wsDev,
          parentId: fBackend,
          name: "Laravel",
          position: { x: 0, y: 0 },
          order: 0,
        },
        {
          id: fFrontend,
          workspaceId: wsDev,
          parentId: null,
          name: "Frontend",
          position: { x: 2, y: 1 },
          order: 1,
        },
      ],
    },
    tabs: [
      {
        id: "r1",
        persistentId: "t-github",
        url: "https://github.com/zoar",
        title: "GitHub",
        selected: true,
        pinned: false,
        hidden: false,
        pending: false,
        busy: false,
        residency: "inserted",
        membership: {
          workspaceId: wsDev,
          folderId: null,
          order: 0,
          favorite: false,
          position: { x: 0, y: 0 },
        },
      },
      {
        id: "r2",
        persistentId: "t-notion",
        url: "https://notion.so/zoar",
        title: "Notion",
        selected: false,
        pinned: false,
        hidden: false,
        pending: false,
        busy: false,
        residency: "inserted",
        membership: {
          workspaceId: wsUni,
          folderId: null,
          order: 1,
          favorite: false,
          position: { x: 0, y: 0 },
        },
      },
      {
        id: "r3",
        persistentId: "t-laravel",
        url: "https://laravel.com/docs",
        title: "Laravel Docs",
        selected: false,
        pinned: false,
        hidden: false,
        pending: true,
        busy: false,
        residency: "unloaded",
        membership: {
          workspaceId: wsDev,
          folderId: fLaravel,
          order: 2,
          favorite: false,
          position: { x: 0, y: 0 },
        },
      },
      {
        id: "r4",
        persistentId: "t-pinned-fav",
        url: "https://ci.example.test",
        title: "CI Status",
        selected: false,
        pinned: true,
        hidden: false,
        pending: false,
        busy: false,
        residency: "inserted",
        membership: {
          workspaceId: wsDev,
          folderId: fBackend,
          order: 0,
          favorite: true,
          position: { x: 0, y: 0 },
        },
      },
      {
        id: "r5",
        persistentId: "t-fav-only",
        url: "https://vue.example.test",
        title: "Vue Docs",
        selected: false,
        pinned: false,
        hidden: false,
        pending: false,
        busy: false,
        residency: "inserted",
        membership: {
          workspaceId: wsDev,
          folderId: fFrontend,
          order: 3,
          favorite: true,
          position: { x: 0, y: 0 },
        },
      },
      {
        id: "r6",
        persistentId: "t-hidden",
        url: "https://hidden.example.test",
        title: "Hidden Tab",
        selected: false,
        pinned: false,
        hidden: true,
        pending: false,
        busy: false,
        residency: "inserted",
        membership: {
          workspaceId: wsDev,
          folderId: null,
          order: 4,
          favorite: true,
          position: { x: 0, y: 0 },
        },
      },
    ],
  };
}

add_task(function test_radial_mru_policy_vs_dock_quick_access_policy() {
  const snapshot = makeSnapshot();
  const activity = new Map([
    [
      "r1",
      {
        lastAccessed: Number.MAX_SAFE_INTEGER,
        accessSeq: 50,
        icon: "data:image/png;base64,AAAA",
      },
    ],
    [
      "r2",
      {
        lastAccessed: 5000,
        accessSeq: 40,
        icon: "https://unsafe-network-fetch.example.test/favicon.ico",
      },
    ],
    ["r3", { lastAccessed: 4000, accessSeq: 30, icon: "" }],
    ["r4", { lastAccessed: 1000, accessSeq: 10, icon: "chrome://browser/skin/tab.svg" }],
    ["r5", { lastAccessed: 2000, accessSeq: 20, icon: "" }],
  ]);

  const open = projectOpenTabs(snapshot, activity);
  Assert.equal(open.length, 5, "Hidden tabs are excluded from navigation projection");
  Assert.equal(
    open.find(t => t.id === "t-github").icon,
    "data:image/png;base64,AAAA",
    "Safe data:image URI preserved"
  );
  Assert.equal(
    open.find(t => t.id === "t-notion").icon,
    "",
    "External network favicon URI stripped to prevent passive fetches"
  );
  Assert.equal(
    open.find(t => t.id === "t-pinned-fav").icon,
    "chrome://browser/skin/tab.svg",
    "Safe chrome:// URI preserved"
  );

  // Radial Tab Switcher: STRICT MRU across all workspaces, NO favorite/pinned priority!
  const radial = projectRadialSession(snapshot, activity);
  Assert.deepEqual(
    radial.candidates.map(c => c.id),
    ["t-github", "t-notion", "t-laravel", "t-fav-only", "t-pinned-fav"],
    "Radial orders strictly by MRU; ordinary & pending tabs beat older pinned/favorite tabs"
  );
  Assert.equal(radial.activeId, "t-github");
  Assert.equal(
    radial.highlightIndex,
    1,
    "Initial highlight points to previous MRU tab (Notion)"
  );
  Assert.equal(
    radial.ring.length,
    5,
    "Radial does not fabricate empty/fake slots when fewer than 8 tabs exist"
  );
  Assert.equal(radial.overflow.length, 0);

  // Prune closed tab during switching session without reshuffling remaining order!
  const afterClose = {
    ...snapshot,
    tabs: snapshot.tabs.filter(t => t.persistentId !== "t-notion"),
  };
  const pruned = pruneRadialSession(radial, afterClose, activity);
  Assert.deepEqual(
    pruned.candidates.map(c => c.id),
    ["t-github", "t-laravel", "t-fav-only", "t-pinned-fav"],
    "Closed tab removed while remaining frozen session order is preserved"
  );
  Assert.equal(
    pruned.highlightIndex,
    1,
    "Highlight adjusts safely when previously highlighted tab closes"
  );

  // Dynamic Dock: DISTINCT quick-access policy (Pinned -> Favorite -> Recent, deduplicated + folder shortcuts).
  const dock = projectDockCandidates(snapshot, activity);
  Assert.deepEqual(
    dock.tabs.map(t => `${t.dockGroup}:${t.id}`),
    [
      "pinned:t-pinned-fav",
      "favorite:t-fav-only",
      "recent:t-github",
      "recent:t-notion",
      "recent:t-laravel",
    ],
    "Dock deduplicates pinned+favorite tab and separates pinned, favorite, and recent groups"
  );
  Assert.equal(dock.folders.length, 2, "Current workspace root folders projected");
  Assert.equal(
    dock.folders[0].tabCount,
    1,
    "Backend folder count excludes pinned tab and includes nested Laravel pending tab"
  );
  Assert.equal(dock.folders[0].subfolderCount, 1);

  // Target revalidation rejects closed/stale items.
  Assert.ok(resolveNavigationTarget(snapshot, radial.candidates[1]));
  Assert.equal(
    resolveNavigationTarget(afterClose, radial.candidates[1]),
    null,
    "Closed tab rejected as stale target"
  );
  Assert.ok(resolveNavigationTarget(snapshot, dock.folders[0]));
  Assert.equal(
    resolveNavigationTarget(
      { ...snapshot, graph: { ...snapshot.graph, folders: [] } },
      dock.folders[0]
    ),
    null,
    "Deleted folder rejected as stale target"
  );
});

add_task(function test_radial_ring_capacity_and_overflow_ordering() {
  const snapshot = {
    health: "ready",
    graphRevision: 1,
    selectedWorkspaceId: "ws-1",
    graph: {
      defaultWorkspaceId: "ws-1",
      workspaces: [{ id: "ws-1", name: "Work", color: "#bfa7f7", order: 0 }],
      folders: [],
    },
    tabs: Array.from({ length: 12 }, (_, idx) => ({
      id: `r-${idx}`,
      persistentId: `t-${String(idx).padStart(2, "0")}`,
      url: `https://example.test/${idx}`,
      title: `Tab ${idx}`,
      selected: idx === 0,
      pinned: false,
      hidden: false,
      pending: idx >= 4,
      busy: false,
      residency: idx >= 4 ? "unloaded" : "inserted",
      membership: {
        workspaceId: "ws-1",
        folderId: null,
        order: idx,
        favorite: false,
        position: { x: 0, y: 0 },
      },
    })),
  };
  const activity = new Map(
    snapshot.tabs.map((t, idx) => [
      t.id,
      { lastAccessed: 10000 - idx * 100, accessSeq: 0, icon: "" },
    ])
  );
  const session = projectRadialSession(snapshot, activity);
  Assert.equal(session.ring.length, 8, "Compact ring capped at 8 MRU candidates");
  Assert.equal(session.overflow.length, 4, "Remaining 4 open tabs accessible in overflow");
  Assert.equal(session.candidates.length, 12);
  Assert.deepEqual(
    session.overflow.map(t => t.id),
    ["t-08", "t-09", "t-10", "t-11"],
    "Overflow preserves strict MRU order"
  );
  Assert.less(
    compareMru(session.candidates[0], session.candidates[1]),
    0,
    "compareMru is deterministic"
  );
});
