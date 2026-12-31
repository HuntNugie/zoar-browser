/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

const {
  guardRecoveredSession,
  readLegacyRecovery,
  shouldGuardRecoveredWindow,
} = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/session/ZoarSessionRecovery.sys.mjs"
);

function legacySession(url, sessionData) {
  return {
    windows: [
      { tabs: [{ entries: [{ url }], formdata: { url, id: { sessionData } } }] },
    ],
  };
}

add_task(function test_saved_recovery_preserves_tab_and_window_data() {
  const tab = {
    entries: [{ url: "https://example.com/" }, { url: "https://example.org/" }],
    index: 2,
    pinned: true,
    userContextId: 1,
    extData: { "zoar.tabId": "tab-a" },
  };
  const session = {
    windows: [{ tabs: [tab], selected: 1 }, { tabs: [{ entries: [] }] }],
    _closedWindows: [{ tabs: [tab] }],
  };
  for (const url of ["about:sessionrestore", "about:welcomeback"]) {
    for (const value of [session, JSON.stringify(session)]) {
      const original = structuredClone(session);
      const restored = readLegacyRecovery(legacySession(url, value));
      Assert.deepEqual(restored, original);
      Assert.ok(!shouldGuardRecoveredWindow(restored.windows[0]));
      guardRecoveredSession(restored);
      guardRecoveredSession(restored);
      Assert.deepEqual(restored.windows[0].tabs, [original.windows[0].tabs[0], { entries: [] }]);
      Assert.equal(restored.windows[0].selected, 2);
      Assert.deepEqual(restored.windows[1].tabs, original.windows[1].tabs);
      Assert.deepEqual(restored._closedWindows, original._closedWindows);
      Assert.ok(shouldGuardRecoveredWindow(restored.windows[0]));
      Assert.ok(shouldGuardRecoveredWindow(restored.windows[1]));
      Assert.ok(!shouldGuardRecoveredWindow(restored._closedWindows[0]));
      Assert.equal(readLegacyRecovery(restored), null);
      // Reuse the same original fixture for the next representation.
      session.windows = original.windows;
    }
  }
});

add_task(function test_invalid_recovery_placeholder_and_unrelated_sessions() {
  const invalid = legacySession("about:sessionrestore", "{{");
  invalid.windows[0].extData = { "zoar.test": "preserved" };
  Assert.equal(readLegacyRecovery(invalid), invalid);
  Assert.deepEqual(invalid.windows[0].tabs, [{ entries: [] }]);
  Assert.equal(invalid.windows[0].extData["zoar.test"], "preserved");

  const ordinary = { windows: [{ tabs: [{ entries: [{ url: "about:newtab" }] }] }] };
  Assert.equal(readLegacyRecovery(ordinary), null);
  Assert.ok(!shouldGuardRecoveredWindow(ordinary.windows[0]));
  Assert.ok(!shouldGuardRecoveredWindow(undefined));
});
