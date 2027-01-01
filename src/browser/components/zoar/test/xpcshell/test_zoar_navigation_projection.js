/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

const {
  compareMru,
  projectDockCandidates,
  projectManagePinnedTabs,
  projectOpenTabs,
  projectRadialSession,
  refreshRadialSession,
  resolveNavigationTarget,
  resolvePinCommand,
  safeIcon,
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
          order: 5,
          favorite: true,
          position: { x: 0, y: 0 },
        },
      },
      {
        id: "r7",
        persistentId: "t-pinned-second",
        url: "https://mail.example.test/inbox",
        title: "Team Mail",
        selected: false,
        pinned: true,
        hidden: false,
        pending: true,
        busy: false,
        residency: "unloaded",
        membership: {
          workspaceId: wsUni,
          folderId: null,
          order: 0,
          favorite: false,
          position: { x: 0, y: 0 },
        },
      },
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
        pinned: true,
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

add_task(function test_pinned_only_dock_vs_radial_mru_policy() {
  const snapshot = makeSnapshot();
  const svgRemote =
    "moz-remote-image://?url=data%3Aimage%2Fsvg%2Bxml%3Bbase64%2CPHN2Zz48L3N2Zz4%3D";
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
    [
      "r4",
      {
        lastAccessed: 1000,
        accessSeq: 10,
        icon: "chrome://browser/skin/tab.svg",
      },
    ],
    ["r5", { lastAccessed: 2000, accessSeq: 20, icon: "" }],
    ["r7", { lastAccessed: 1500, accessSeq: 15, icon: svgRemote }],
  ]);

  const open = projectOpenTabs(snapshot, activity);
  Assert.equal(
    open.length,
    6,
    "Hidden tabs (even if pinned) are excluded from navigation projection"
  );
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
  Assert.equal(
    open.find(t => t.id === "t-pinned-second").icon,
    svgRemote,
    "Safe Firefox sandboxed SVG data URI (moz-remote-image:?url=data%3Aimage%2F...) preserved"
  );
  Assert.equal(
    safeIcon("moz-remote-image://?url=https%3A%2F%2Fevil.test%2Fx.svg"),
    "",
    "Remote URL wrapped inside moz-remote-image is rejected"
  );

  // Dynamic Dock (M4-03-R1): ACTUAL NATIVE PINNED TABS ONLY in native pin order!
  const dock = projectDockCandidates(snapshot, activity);
  Assert.deepEqual(
    dock.tabs.map(t => t.id),
    ["t-pinned-fav", "t-pinned-second"],
    "Dock includes ONLY actual native pinned tabs in native pin order (ignoring membership.order & MRU)"
  );
  Assert.equal(dock.totalPinned, 2);
  Assert.equal(
    dock.folders,
    undefined,
    "Folders are excluded from pinned-only Dynamic Dock"
  );
  Assert.ok(
    !dock.tabs.some(t => t.id === "t-fav-only"),
    "Unpinned favorite tabs excluded from Dynamic Dock"
  );
  Assert.ok(
    !dock.tabs.some(t => t.id === "t-github" || t.id === "t-notion"),
    "Unpinned recent/active tabs excluded from Dynamic Dock"
  );

  // Zero pinned tabs returns strictly empty list (no recent/favorite/folder fallback).
  const noPinnedSnap = {
    ...snapshot,
    tabs: snapshot.tabs.map(t => ({ ...t, pinned: false })),
  };
  const emptyDock = projectDockCandidates(noPinnedSnap, activity);
  Assert.equal(
    emptyDock.tabs.length,
    0,
    "Zero pinned tabs produces empty Dock without recent/favorite fallback"
  );

  // Manage Pinned Tabs: lists ALL actual open tabs (pinned first in native order, then unpinned in MRU order).
  const manageAll = projectManagePinnedTabs(snapshot, activity, "");
  Assert.deepEqual(
    manageAll.items.map(t => t.id),
    [
      "t-pinned-fav",
      "t-pinned-second",
      "t-github",
      "t-notion",
      "t-laravel",
      "t-fav-only",
    ],
    "Manage Pinned Tabs lists pinned tabs first in native pin order, then unpinned open tabs in MRU order"
  );
  Assert.equal(manageAll.pinnedCount, 2);
  Assert.equal(manageAll.totalOpenTabs, 6);

  // Local metadata-only search by title & domain.
  const searchByTitle = projectManagePinnedTabs(snapshot, activity, "laravel");
  Assert.deepEqual(searchByTitle.items.map(t => t.id), ["t-laravel"]);
  const searchByDomain = projectManagePinnedTabs(
    snapshot,
    activity,
    "mail.example"
  );
  Assert.deepEqual(searchByDomain.items.map(t => t.id), ["t-pinned-second"]);
  const searchEmpty = projectManagePinnedTabs(
    snapshot,
    activity,
    "nonexistent-query"
  );
  Assert.equal(searchEmpty.items.length, 0);

  // resolvePinCommand validation.
  const pinCmd = resolvePinCommand(snapshot, "t-github", true);
  Assert.equal(pinCmd.unchanged, false);
  Assert.equal(pinCmd.command.type, "tab.pin");
  Assert.equal(pinCmd.command.pinned, true);
  Assert.equal(pinCmd.command.expectedRevision, 5);
  const alreadyPinned = resolvePinCommand(snapshot, "t-pinned-fav", true);
  Assert.equal(alreadyPinned.unchanged, true);
  Assert.equal(
    resolvePinCommand(snapshot, "t-hidden", true),
    null,
    "Hidden tab rejected by resolvePinCommand"
  );
  Assert.equal(
    resolvePinCommand(snapshot, "missing-uuid", true),
    null,
    "Stale/closed tab rejected by resolvePinCommand"
  );

  const radial = projectRadialSession(snapshot, activity);
  Assert.deepEqual(
    radial.candidates.map(c => c.id),
    ["t-github", "t-notion", "t-fav-only", "t-pinned-fav"],
    "Radial orders live tabs across the current window's workspaces by MRU"
  );
  Assert.equal(radial.activeId, "t-github");
  Assert.equal(radial.highlightIndex, 1, "Previous live MRU tab highlighted");
  Assert.equal(radial.ring.length, 4);
  Assert.equal(radial.overflow.length, 0);

  const afterClose = {
    ...snapshot,
    tabs: snapshot.tabs.filter(t => t.persistentId !== "t-notion"),
  };
  const refreshed = refreshRadialSession(radial, afterClose, activity);
  Assert.deepEqual(
    refreshed.candidates.map(c => c.id),
    ["t-github", "t-fav-only", "t-pinned-fav"],
    "Closed tabs disappear and MRU order is preserved"
  );
  Assert.equal(refreshed.highlightIndex, 1);

  const afterRestore = {
    ...afterClose,
    tabs: afterClose.tabs.map(row =>
      row.persistentId === "t-laravel"
        ? { ...row, residency: "inserted", pending: false }
        : row
    ),
  };
  const restored = refreshRadialSession(refreshed, afterRestore, activity);
  Assert.deepEqual(
    restored.candidates.map(c => c.id),
    ["t-github", "t-laravel", "t-fav-only", "t-pinned-fav"],
    "Restored nested tab joins MRU without moving the current highlight"
  );
  Assert.equal(restored.candidates[restored.highlightIndex].id, "t-fav-only");

  const oneLive = {
    ...afterRestore,
    tabs: afterRestore.tabs.map(row =>
      row.selected ? row : { ...row, pending: true }
    ),
  };
  Assert.equal(refreshRadialSession(restored, oneLive, activity).highlightIndex, 0);
  const none = projectRadialSession({ ...snapshot, tabs: [] }, activity);
  Assert.equal(none.highlightIndex, -1);
  Assert.equal(none.activeId, null);

  // Target revalidation rejects closed/stale items.
  Assert.ok(resolveNavigationTarget(snapshot, radial.candidates[1]));
  Assert.equal(
    resolveNavigationTarget(afterClose, radial.candidates[1]),
    null,
    "Closed tab rejected as stale target"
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
      pending: false,
      busy: false,
      residency: "inserted",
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
  Assert.equal(
    session.overflow.length,
    4,
    "Remaining 4 open tabs accessible in overflow"
  );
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

add_task(function test_cached_favicon_security_matrix() {
  // 1. Valid cached raster data URI
  const pngData = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
  Assert.equal(safeIcon(pngData), pngData, "Valid cached PNG data URI allowed");
  const webpData = "data:image/webp;base64,UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA=";
  Assert.equal(safeIcon(webpData), webpData, "Valid cached WebP data URI allowed");

  // 2. Valid sandboxed cached SVG favicon (actual Firefox FaviconUtils format)
  const validSvgParams = new URLSearchParams({
    url: "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciPjwvc3ZnPg==",
    colorScheme: "light",
    contentParentId: "42",
    width: "16",
    height: "16",
  });
  const validSandboxedSvg = "moz-remote-image://?" + validSvgParams;
  Assert.equal(
    safeIcon(validSandboxedSvg),
    validSandboxedSvg,
    "Valid FaviconUtils sandboxed SVG moz-remote-image:// URI allowed"
  );

  // 3. Raw unsandboxed SVG data URI MUST be rejected (no unrestricted active SVG execution)
  Assert.equal(
    safeIcon("data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9ImFsZXJ0KDEpIj48L3N2Zz4="),
    "",
    "Raw unsandboxed data:image/svg+xml rejected"
  );
  Assert.equal(
    safeIcon("data:image/svg+xml,<svg onload=alert(1)></svg>"),
    "",
    "Non-base64 raw SVG data URI rejected"
  );

  // 4. Malformed moz-remote-image wrappers
  Assert.equal(
    safeIcon("moz-remote-image:?url=data%3Aimage%2Fsvg%2Bxml%3Bbase64%2CPHN2Zz4%3D"),
    "",
    "Single-colon moz-remote-image:? malformed wrapper rejected"
  );
  Assert.equal(
    safeIcon("moz-remote-image://evil.test/?url=data%3Aimage%2Fsvg%2Bxml%3Bbase64%2CPHN2Zz4%3D"),
    "",
    "moz-remote-image with host authority rejected"
  );
  Assert.equal(
    safeIcon("moz-remote-image://?url=data%3Aimage%2Fsvg%2Bxml%3Bbase64%2CPHN2Zz4%3D&url=https%3A%2F%2Fevil.test%2Fx.svg"),
    "",
    "Duplicate url= parameter in moz-remote-image rejected"
  );
  Assert.equal(
    safeIcon("moz-remote-image://?url=data%3Aimage%2Fsvg%2Bxml%3Bbase64%2CPHN2Zz4%3D#fragment"),
    "",
    "Fragment in moz-remote-image rejected"
  );
  Assert.equal(
    safeIcon("moz-remote-image://?url=data%3Aimage%2Fsvg%2Bxml%3Bbase64%2CPHN2Zz4%3D&unknown=1"),
    "",
    "Unknown query param in moz-remote-image rejected"
  );
  Assert.equal(
    safeIcon("moz-remote-image://?url=data%3Aimage%2Fsvg%2Bxml%3Bbase64%2CPHN2Zz4%3D&width=999999"),
    "",
    "Out-of-bounds width param in moz-remote-image rejected"
  );

  // 5. Arbitrary remote URL (direct or wrapped)
  Assert.equal(
    safeIcon("https://example.test/favicon.ico"),
    "",
    "Direct https:// favicon rejected (zero remote fetch)"
  );
  Assert.equal(
    safeIcon("http://example.test/favicon.png"),
    "",
    "Direct http:// favicon rejected"
  );
  Assert.equal(
    safeIcon("moz-remote-image://?url=https%3A%2F%2Fevil.test%2Ficon.svg"),
    "",
    "Remote https:// wrapped inside moz-remote-image rejected"
  );

  // 6. Nested unsafe URL inside moz-remote-image
  Assert.equal(
    safeIcon("moz-remote-image://?url=moz-remote-image%3A%2F%2F%3Furl%3Dhttps%253A%252F%252Fevil.test%252Fx.svg"),
    "",
    "Nested moz-remote-image wrapper rejected"
  );

  // 7. Invalid protocols
  for (const unsafe of [
    "javascript:alert(1)",
    "file:///etc/passwd",
    "blob:null/1234",
    "page-icon:https://example.test/",
    "data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==",
    "moz-remote-image://?url=javascript%3Aalert(1)",
    "moz-remote-image://?url=file%3A%2F%2F%2Fetc%2Fpasswd",
  ]) {
    Assert.equal(safeIcon(unsafe), "", `Invalid protocol rejected: ${unsafe}`);
  }

  // 8. Double-encoded or encoded unsafe targets & chrome path traversal
  Assert.equal(
    safeIcon("moz-remote-image://?url=data%253Aimage%252Fsvg%252Bxml%253Bbase64%252CPHN2Zz4%253D"),
    "",
    "Double-encoded data URI rejected"
  );
  Assert.equal(
    safeIcon("chrome://browser/skin/../../secret.svg"),
    "",
    "chrome:// path traversal rejected"
  );
  Assert.equal(
    safeIcon("chrome://browser/content/browser.xhtml"),
    "",
    "Non-image chrome:// asset rejected"
  );
  Assert.equal(
    safeIcon("chrome://browser/content/zoar/icons/globe.svg"),
    "chrome://browser/content/zoar/icons/globe.svg",
    "Trusted local chrome:// SVG icon allowed"
  );

  // 9. Missing / empty / non-string / control-char metadata
  for (const empty of [null, undefined, "", "   ", 123, {}, "data:image/png;base64,AA\nBB"]) {
    Assert.equal(safeIcon(empty), "", `Malformed/missing favicon returns empty fallback`);
  }
});
