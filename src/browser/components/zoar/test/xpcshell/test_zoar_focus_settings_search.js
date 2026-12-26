/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

const {
  FOCUS_SETTINGS_CATEGORIES,
  FOCUS_SETTINGS_ITEMS,
  buildFocusSettingsHash,
  parseFocusSettingsHash,
  searchFocusSettings,
} = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/ui/settings/FocusSettingsSearch.sys.mjs"
);

add_task(function test_categories_and_routing() {
  Assert.deepEqual(
    FOCUS_SETTINGS_CATEGORIES.map(c => c.id),
    [
      "general",
      "appearance",
      "navigation",
      "shortcuts",
      "tabs-session",
      "ai-agents",
      "recovery",
    ],
    "Exactly 7 implemented categories including M5-04 AI & Agents"
  );
  Assert.deepEqual(
    parseFocusSettingsHash("#ai-agents:zoar-agents-emergency-stop"),
    {
      view: "category",
      category: "ai-agents",
      targetControlId: "zoar-agents-emergency-stop",
    },
    "Deep link to AI & Agents Emergency Stop resolves cleanly"
  );
  Assert.ok(
    searchFocusSettings("emergency stop").some(
      item => item.id === "ai-emergency-stop"
    ),
    "Local search finds Emergency Stop in AI & Agents"
  );

  // Overview routing
  Assert.deepEqual(parseFocusSettingsHash(""), {
    view: "overview",
    category: null,
    targetControlId: null,
  });
  Assert.deepEqual(parseFocusSettingsHash("#"), {
    view: "overview",
    category: null,
    targetControlId: null,
  });

  // Category detail routing
  Assert.deepEqual(parseFocusSettingsHash("#appearance"), {
    view: "category",
    category: "appearance",
    targetControlId: null,
  });

  // Deep link to specific setting control
  Assert.deepEqual(
    parseFocusSettingsHash("#tabs-session:zoar-focus-pref-restore-pinned-on-demand"),
    {
      view: "category",
      category: "tabs-session",
      targetControlId: "zoar-focus-pref-restore-pinned-on-demand",
    }
  );

  // Safe invalid-route fallback to overview
  Assert.deepEqual(parseFocusSettingsHash("#does-not-exist"), {
    view: "overview",
    category: null,
    targetControlId: null,
  });
  // Valid category + unknown control id safely opens category without crash
  Assert.deepEqual(parseFocusSettingsHash("#shortcuts:unknown-id"), {
    view: "category",
    category: "shortcuts",
    targetControlId: null,
  });

  // Hash builder
  Assert.equal(buildFocusSettingsHash("overview"), "");
  Assert.equal(buildFocusSettingsHash("category", "navigation"), "#navigation");
  Assert.equal(
    buildFocusSettingsHash(
      "category",
      "tabs-session",
      "zoar-focus-pref-restore-pinned-on-demand"
    ),
    "#tabs-session:zoar-focus-pref-restore-pinned-on-demand"
  );
  Assert.equal(buildFocusSettingsHash("category", "invalid"), "");
});

add_task(function test_local_settings_search() {
  Assert.equal(searchFocusSettings("").length, 0);
  Assert.equal(searchFocusSettings("   ").length, 0);
  Assert.equal(searchFocusSettings("zzzz-nonexistent-term").length, 0);

  // Query "pinned" -> Tabs & Session -> Restore pinned tabs on demand
  const pinnedResults = searchFocusSettings("pinned");
  Assert.ok(
    pinnedResults.some(
      r =>
        r.category === "tabs-session" &&
        r.controlId === "zoar-focus-pref-restore-pinned-on-demand"
    ),
    "Query 'pinned' finds Tabs & Session -> Restore pinned tabs on demand"
  );

  // Query "dock" -> BOTH Navigation -> Dynamic Dock AND Shortcuts -> Dynamic Dock shortcut!
  const dockResults = searchFocusSettings("dock");
  Assert.ok(
    dockResults.some(
      r => r.category === "navigation" && r.controlId === "zoar-focus-pref-nav-dock"
    ),
    "Query 'dock' finds Navigation -> Dynamic Dock"
  );
  Assert.ok(
    dockResults.some(
      r =>
        r.category === "shortcuts" &&
        r.controlId === "zoar-focus-shortcut-edit-dock"
    ),
    "Query 'dock' finds Shortcuts -> Dynamic Dock shortcut"
  );

  // Query "atlas" -> BOTH Navigation -> Tab Atlas AND Shortcuts -> Tab Atlas shortcut!
  const atlasResults = searchFocusSettings("atlas");
  Assert.ok(
    atlasResults.some(
      r => r.category === "navigation" && r.controlId === "zoar-focus-pref-nav-atlas"
    ),
    "Query 'atlas' finds Navigation -> Tab Atlas"
  );
  Assert.ok(
    atlasResults.some(
      r =>
        r.category === "shortcuts" &&
        r.controlId === "zoar-focus-shortcut-edit-atlas"
    ),
    "Query 'atlas' finds Shortcuts -> Tab Atlas shortcut"
  );

  // Multi-term query
  const multi = searchFocusSettings("native fallback");
  Assert.ok(
    multi.some(r => r.category === "recovery"),
    "Multi-term query matches Recovery"
  );

  // Every indexed item maps to a valid category
  const catIds = new Set(FOCUS_SETTINGS_CATEGORIES.map(c => c.id));
  for (const item of FOCUS_SETTINGS_ITEMS) {
    Assert.ok(catIds.has(item.category), `Item ${item.id} belongs to valid category`);
    Assert.ok(item.controlId, `Item ${item.id} has actual target controlId`);
  }
});
