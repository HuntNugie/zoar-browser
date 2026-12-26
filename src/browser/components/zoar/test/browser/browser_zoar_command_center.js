/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

const { ZoarWindow } = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/ZoarWindow.sys.mjs"
);
const { CommandCenterView } = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/ui/command-center/CommandCenterView.sys.mjs"
);
const { sinon } = ChromeUtils.importESModule(
  "resource://testing-common/Sinon.sys.mjs"
);

const get = (win, id) => win.document.getElementById(id);
const center = win => get(win, "zoar-command-center");
const input = win => get(win, "zoar-command-input");

async function browserWindow(options) {
  const win = await BrowserTestUtils.openNewBrowserWindow(options);
  registerCleanupFunction(async () => {
    if (!win.closed) {
      await BrowserTestUtils.closeWindow(win);
    }
  });
  if (!options?.private) {
    await TestUtils.waitForCondition(() =>
      win.gNavToolbox.hasAttribute("data-zoar-tab-strip-hidden")
    );
  }
  return win;
}

async function openCenter(win) {
  await SimpleTest.promiseFocus(win);
  get(win, "zoar-atlas-button").doCommand();
  const entry = await TestUtils.waitForCondition(() =>
    win.document.querySelector("[data-atlas-command-center]")
  );
  entry.click();
  await TestUtils.waitForCondition(() =>
    center(win)?.querySelector('[role="option"]')
  );
  Assert.equal(win.document.activeElement, input(win));
  Assert.ok(!get(win, "zoar-tab-atlas"));
  return input(win);
}

function query(win, text) {
  const field = input(win);
  field.value = text;
  field.dispatchEvent(new win.InputEvent("input", { bubbles: true }));
}

function rows(win, kind) {
  return [...center(win).querySelectorAll(`[data-command-choice^="${kind}:"]`)];
}

function pick(win, kind, title) {
  return TestUtils.waitForCondition(
    () =>
      get(win, "zoar-command-list")?.getAttribute("aria-busy") === "false" &&
      rows(win, kind).find(row => row.textContent.includes(title)),
    `${kind} result for ${title}`
  );
}

async function openFixture(win, title) {
  const url = `data:text/html,${encodeURIComponent(`<!doctype html><title>${title}</title>`)}`;
  return BrowserTestUtils.openNewForegroundTab(win.gBrowser, url);
}

async function execute(win, command) {
  const facade = ZoarWindow.getCommands(win);
  return facade.execute({
    ...command,
    expectedRevision: facade.getSnapshot().graphRevision,
  });
}

add_task(
  async function test_local_search_keyboard_and_workspace_destinations() {
    const win = await browserWindow();
    const tab = await openFixture(win, "Quarterly planning unique");
    const other = await openFixture(win, "Second fixture");
    const workspace = await execute(win, {
      type: "workspace.create",
      name: "Command research",
      color: "#7c56a8",
      order: 1,
    });
    Assert.equal(workspace.status, "committed");
    const parent = await execute(win, {
      type: "folder.create",
      workspaceId: workspace.id,
      parentId: null,
      name: "Experiments",
      position: { x: 0, y: 0 },
      order: 0,
    });
    const folder = await execute(win, {
      type: "folder.create",
      workspaceId: workspace.id,
      parentId: parent.id,
      name: "Command archive",
      position: { x: 0, y: 0 },
      order: 0,
    });
    Assert.equal(folder.status, "committed");

    await openCenter(win);
    query(win, "quarterly");
    query(win, "exactly-no-result");
    await TestUtils.waitForCondition(
      () =>
        center(win)
          .querySelector('[role="status"]')
          .getAttribute("data-l10n-id") === "zoar-command-empty"
    );
    Assert.equal(
      rows(win, "tab").length,
      0,
      "Superseded query never becomes visible"
    );

    query(win, "quarterly");
    const result = await pick(win, "tab", "Quarterly planning unique");
    Assert.equal(input(win).getAttribute("aria-activedescendant"), result.id);
    input(win).dispatchEvent(
      new win.CompositionEvent("compositionstart", { bubbles: true })
    );
    EventUtils.synthesizeKey("KEY_Enter", {}, win);
    Assert.equal(
      win.gBrowser.selectedTab,
      other,
      "Enter during composition does not switch tabs"
    );
    input(win).dispatchEvent(
      new win.CompositionEvent("compositionend", { bubbles: true })
    );
    await TestUtils.waitForCondition(
      () => !result.isConnected,
      "Wait for post-composition results"
    );
    await pick(win, "tab", "Quarterly planning unique");
    const count = win.gBrowser.tabs.length;
    await TestUtils.waitForCondition(() =>
      input(win).getAttribute("aria-activedescendant")
    );
    EventUtils.synthesizeKey("KEY_ArrowDown", {}, win);
    EventUtils.synthesizeKey("KEY_Enter", {}, win);
    await TestUtils.waitForCondition(
      () => !center(win) && win.gBrowser.selectedTab === tab,
      "Enter selects the existing native tab"
    );
    Assert.equal(
      win.gBrowser.tabs.length,
      count,
      "Selecting the UUID keeps the native tab count"
    );

    await openCenter(win);
    query(win, "experiments archive");
    (await pick(win, "folder", "Command archive")).click();
    await TestUtils.waitForCondition(
      () =>
        get(win, "zoar-tab-atlas")?.querySelector(
          `[data-atlas-folder="${folder.id}"][aria-current]`
        ),
      "Atlas opens the nested folder breadcrumb"
    );
    Assert.equal(
      ZoarWindow.getCommands(win).getSnapshot().selectedWorkspaceId,
      workspace.id
    );

    get(win, "zoar-tab-atlas")
      .querySelector("[data-atlas-command-center]")
      .click();
    query(win, "Inbox");
    (await pick(win, "workspace", "Inbox")).click();
    await TestUtils.waitForCondition(
      () =>
        get(win, "zoar-tab-atlas")?.querySelector(".zoar-atlas-workspace")
          ?.textContent === "Inbox"
    );
    Assert.ok(!center(win));
    await BrowserTestUtils.closeWindow(win);
  }
);

add_task(
  async function test_command_destination_keeps_empty_atlas_header_readable() {
    await SpecialPowers.pushPrefEnv({ set: [["ui.prefersReducedMotion", 1]] });
    const win = await browserWindow();
    try {
      const workspaceName =
        "Visual review and accessibility research workspaces";
      const workspace = await execute(win, {
        type: "workspace.create",
        name: workspaceName,
        color: "#7c56a8",
        order: 1,
      });
      const addFolder = (name, parentId, order) =>
        execute(win, {
          type: "folder.create",
          workspaceId: workspace.id,
          name,
          parentId,
          order,
          position: { x: 0, y: 0 },
        });
      const parent = await addFolder(
        "Visual review reference library",
        null,
        0
      );
      const folderName =
        "Empty nested layout regression folder with a long title";
      await addFolder(folderName, parent.id, 0);
      await addFolder("Second nested folder", parent.id, 1);

      await openCenter(win);
      query(win, "visual review reference library");
      (await pick(win, "folder", "Visual review reference library")).click();
      const parentAtlas = await TestUtils.waitForCondition(() => {
        const atlas = get(win, "zoar-tab-atlas");
        return atlas?.querySelector("[aria-current=location]")?.textContent ===
          "Visual review reference library"
          ? atlas
          : null;
      });
      const parentWidth = parentAtlas.getBoundingClientRect().width;
      parentAtlas.querySelector("[data-atlas-command-center]").click();
      query(win, "empty nested layout regression folder");
      await pick(win, "folder", folderName);
      EventUtils.synthesizeKey("KEY_Enter", {}, win);
      const atlas = await TestUtils.waitForCondition(() => {
        const panel = get(win, "zoar-tab-atlas");
        return panel?.querySelector("[aria-current=location]")?.textContent ===
          folderName
          ? panel
          : null;
      });
      await win.document.l10n.translateFragment(atlas);
      Assert.ok(!atlas.querySelector(".zoar-atlas-empty").hidden);

      const header = atlas.querySelector("header");
      const title = get(win, "zoar-atlas-title");
      const selector = header.querySelector(".zoar-atlas-workspace");
      const assertHeader = () => {
        const range = win.document.createRange();
        range.selectNodeContents(title);
        const lines = new Set(
          Array.from(range.getClientRects(), rect => rect.top)
        );
        Assert.equal(lines.size, 1, "The title is rendered on one line");
        Assert.greaterOrEqual(title.clientWidth, title.scrollWidth);
        Assert.greaterOrEqual(header.clientWidth, header.scrollWidth);
        Assert.greater(selector.querySelector("bdi").clientWidth, 60);
        Assert.stringContains(
          selector.getAttribute("aria-label"),
          workspaceName
        );
        const bounds = header.getBoundingClientRect();
        for (const button of header.querySelectorAll("button")) {
          const rect = button.getBoundingClientRect();
          Assert.ok(rect.left >= bounds.left && rect.right <= bounds.right);
        }
        Assert.ok(atlas.getBoundingClientRect().right <= win.innerWidth);
      };
      assertHeader();
      Assert.equal(
        atlas.getBoundingClientRect().width,
        parentWidth,
        "The empty folder keeps the Atlas panel width"
      );
      win.resizeTo(560, 650);
      await TestUtils.waitForCondition(() => win.innerWidth <= 560);
      Assert.equal(get(win, "zoar-tab-atlas"), atlas);
      assertHeader();
      Assert.equal(win.document.activeElement, selector);
    } finally {
      await BrowserTestUtils.closeWindow(win);
      await SpecialPowers.popPrefEnv();
    }
  }
);

add_task(async function test_stale_targets_and_downloads_command() {
  const win = await browserWindow();
  const staleTab = await openFixture(win, "Stale result fixture");
  const currentTab = await openFixture(win, "Current fixture");
  await openCenter(win);
  query(win, "stale result");
  const stale = await pick(win, "tab", "Stale result fixture");
  win.gBrowser.removeTab(staleTab, { animate: false });
  stale.click();
  await TestUtils.waitForCondition(
    () =>
      center(win)
        ?.querySelector('[role="status"]')
        ?.getAttribute("data-l10n-id") === "zoar-command-stale",
    "A closed UUID is rejected and the search stays open"
  );
  Assert.equal(win.gBrowser.selectedTab, currentTab);
  Assert.equal(win.gBrowser.tabs.length, 2);

  query(win, "open downloads");
  const downloads = await pick(win, "command", "Open Downloads");
  downloads.click();
  await TestUtils.waitForCondition(
    () => win.DownloadsPanel.panel.state === "open"
  );
  Assert.ok(!center(win));
  win.DownloadsPanel.hidePanel();
  await TestUtils.waitForCondition(
    () => win.DownloadsPanel.panel.state === "closed"
  );
  await BrowserTestUtils.closeWindow(win);
});

add_task(async function test_new_tab_command() {
  const win = await browserWindow();
  await openCenter(win);
  query(win, "new tab");
  const result = await pick(win, "command", "New tab");
  const opened = BrowserTestUtils.waitForEvent(
    win.gBrowser.tabContainer,
    "TabOpen"
  );
  result.click();
  await opened;
  Assert.ok(!center(win));
  await BrowserTestUtils.closeWindow(win);
});

add_task(async function test_settings_command() {
  const win = await browserWindow();
  await openCenter(win);
  query(win, "open settings");
  (await pick(win, "command", "Open Settings")).click();
  await TestUtils.waitForCondition(() =>
    win.gBrowser.selectedBrowser.currentURI.spec.startsWith("about:preferences")
  );
  Assert.ok(!center(win));
  await BrowserTestUtils.closeWindow(win);
});

add_task(
  async function test_window_scope_shortcuts_and_native_popup_priority() {
    const win = await browserWindow();
    const other = await browserWindow();
    const privateWin = await browserWindow({ private: true });
    await openFixture(other, "Other window secret fixture");
    await openCenter(win);
    query(win, "other window secret");
    await TestUtils.waitForCondition(
      () =>
        center(win)
          .querySelector('[role="status"]')
          .getAttribute("data-l10n-id") === "zoar-command-empty"
    );
    Assert.ok(!center(other) && !center(privateWin));
    Assert.ok(
      get(privateWin, "zoar-atlas-button"),
      "Window-local private navigation is available without the Command Center"
    );
    Assert.equal(ZoarWindow.getCommands(privateWin), null);
    EventUtils.synthesizeKey("KEY_Escape", {}, win);
    Assert.equal(win.document.activeElement, get(win, "zoar-atlas-button"));

    EventUtils.synthesizeKey(
      " ",
      { code: "Space", accelKey: true, shiftKey: true },
      win
    );
    await TestUtils.waitForCondition(() => center(win));
    EventUtils.synthesizeKey("l", { accelKey: true }, win);
    await TestUtils.waitForCondition(() => !center(win) && win.gURLBar.focused);
    EventUtils.synthesizeKey("KEY_Escape", {}, win);

    await openCenter(win);
    EventUtils.synthesizeKey("k", { accelKey: true }, win);
    await TestUtils.waitForCondition(() => !center(win) && win.gURLBar.focused);
    EventUtils.synthesizeKey("KEY_Escape", {}, win);

    await openCenter(win);
    const shown = BrowserTestUtils.waitForEvent(
      win.PanelUI.panel,
      "popupshown"
    );
    await win.PanelUI.show();
    await shown;
    Assert.ok(!center(win));
    win.PanelUI.hide();
    await BrowserTestUtils.closeWindow(win);
    await BrowserTestUtils.closeWindow(other);
    await BrowserTestUtils.closeWindow(privateWin);
  }
);

add_task(async function test_command_center_in_a_narrow_rtl_window() {
  const bidiPreference = "bidi.browser.ui";
  const hadBidiPreference = Services.prefs.prefHasUserValue(bidiPreference);
  const originalBidi = Services.prefs.getBoolPref(bidiPreference, false);
  await SpecialPowers.pushPrefEnv({
    set: [
      ["intl.l10n.pseudo", "bidi"],
      ["ui.prefersReducedMotion", 1],
    ],
  });
  const win = await browserWindow();
  try {
    win.resizeTo(610, 650);
    await TestUtils.waitForCondition(() => win.outerWidth <= 640);
    const field = await openCenter(win);
    const panel = center(win);
    const rect = panel.getBoundingClientRect();
    Assert.equal(win.getComputedStyle(panel).direction, "rtl");
    Assert.equal(win.getComputedStyle(panel).animationDuration, "0s");
    Assert.ok(rect.left >= 0 && rect.right <= win.innerWidth);
    Assert.greater(field.getBoundingClientRect().width, 90);
    const active = field.getAttribute("aria-activedescendant");
    EventUtils.synthesizeKey("KEY_ArrowUp", {}, win);
    Assert.notEqual(field.getAttribute("aria-activedescendant"), active);
    EventUtils.synthesizeKey("KEY_Escape", {}, win);
    Assert.ok(!center(win));
  } finally {
    await BrowserTestUtils.closeWindow(win);
    await SpecialPowers.popPrefEnv();
    if (hadBidiPreference) {
      Services.prefs.setBoolPref(bidiPreference, originalBidi);
    } else {
      Services.prefs.clearUserPref(bidiPreference);
    }
  }
});

add_task(
  async function test_native_security_panels_take_priority_in_a_compact_window() {
    const win = await browserWindow();
    try {
      win.resizeTo(520, 650);
      await TestUtils.waitForCondition(() => win.innerWidth <= 530);
      const tab = await BrowserTestUtils.openNewForegroundTab(
        win.gBrowser,
        "https://test1.example.com/"
      );
      await openCenter(win);
      Assert.greaterOrEqual(center(win).getBoundingClientRect().width, 320);
      const trustShown = BrowserTestUtils.waitForEvent(
        win.document,
        "popupshown",
        true,
        event => event.target.id === "trustpanel-popup"
      );
      EventUtils.synthesizeMouseAtCenter(get(win, "trust-icon"), {}, win);
      const trust = (await trustShown).target;
      Assert.ok(!center(win), "The native Trust Panel closes Command Center");
      const trustHidden = BrowserTestUtils.waitForEvent(trust, "popuphidden");
      trust.hidePopup();
      await trustHidden;

      await openCenter(win);
      const notifications = win.PopupNotifications;
      const promptShown = BrowserTestUtils.waitForEvent(
        notifications.panel,
        "popupshown"
      );
      await SpecialPowers.spawn(tab.linkedBrowser, [], () => {
        content.navigator.geolocation.getCurrentPosition(() => {});
      });
      await promptShown;
      Assert.ok(
        notifications.getNotification("geolocation", tab.linkedBrowser),
        "Firefox shows the real location permission request"
      );
      Assert.ok(!center(win), "The permission prompt takes precedence");
      const promptHidden = BrowserTestUtils.waitForEvent(
        notifications.panel,
        "popuphidden"
      );
      notifications.panel.firstElementChild.secondaryButton.click();
      await promptHidden;
    } finally {
      await BrowserTestUtils.closeWindow(win);
    }
  }
);

add_task(async function test_failure_returns_window_to_native_controls() {
  const win = await browserWindow();
  const unaffected = await browserWindow();
  const render = sinon
    .stub(CommandCenterView.prototype, "render")
    .throws(new Error("Controlled Command Center render failure"));
  try {
    get(win, "zoar-atlas-button").doCommand();
    win.document.querySelector("[data-atlas-command-center]").click();
    await TestUtils.waitForCondition(
      () => !win.gNavToolbox.hasAttribute("data-zoar-chrome")
    );
    Assert.ok(
      !center(win) && !input(win) && !get(win, "TabsToolbar").collapsed
    );
    Assert.ok(
      unaffected.gNavToolbox.hasAttribute("data-zoar-tab-strip-hidden")
    );
  } finally {
    render.restore();
    await BrowserTestUtils.closeWindow(win);
    await BrowserTestUtils.closeWindow(unaffected);
  }
});
