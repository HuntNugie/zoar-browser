/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

const { HttpServer } = ChromeUtils.importESModule(
  "resource://testing-common/httpd.sys.mjs"
);
const { SearchTestUtils } = ChromeUtils.importESModule(
  "resource://testing-common/SearchTestUtils.sys.mjs"
);
const { PlacesTestUtils } = ChromeUtils.importESModule(
  "resource://testing-common/PlacesTestUtils.sys.mjs"
);
const { UrlbarTestUtils } = ChromeUtils.importESModule(
  "resource://testing-common/UrlbarTestUtils.sys.mjs"
);
const { CustomizableUI } = ChromeUtils.importESModule(
  "moz-src:///browser/components/customizableui/CustomizableUI.sys.mjs"
);
const { sinon } = ChromeUtils.importESModule(
  "resource://testing-common/Sinon.sys.mjs"
);
const { ZoarWindow } = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/ZoarWindow.sys.mjs"
);
const { ZoarChromeController } = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/ui/chrome/ZoarChromeController.sys.mjs"
);

SearchTestUtils.init(this);
UrlbarTestUtils.init(this);

const THEME_PREF = "extensions.activeThemeID";
const WIDGET_PREFIX = "zoar-test-overflow-";
const chromeFixture = getRootDirectory(gTestPath) + "flex-island-fixture.html";
const securePage = chromeFixture.replace(
  "chrome://mochitests/content",
  "https://example.com"
);
const insecurePage = securePage.replace("https://", "http://");

function islandMounted(win) {
  return (
    win
      .getComputedStyle(win.gURLBar)
      .getPropertyValue("--zoar-flex-island-stylesheet")
      .trim() === "mounted"
  );
}

function getBackground(win) {
  return win.gURLBar.querySelector(".urlbar-background");
}

async function openIslandWindow() {
  const win = await BrowserTestUtils.openNewBrowserWindow();
  registerCleanupFunction(async () => {
    if (!win.closed) {
      await BrowserTestUtils.closeWindow(win);
    }
  });
  await TestUtils.waitForCondition(() => islandMounted(win));
  return win;
}

async function assertResultsFit(win) {
  await TestUtils.waitForCondition(() => win.gURLBar.matches(":popover-open"));
  const row = await UrlbarTestUtils.waitForAutocompleteResultAt(win, 0);
  const rect = row.getBoundingClientRect();
  Assert.greater(rect.width, 0, "The native suggestion row is rendered");
  Assert.greater(rect.height, 0, "The native suggestion row has height");
  Assert.greaterOrEqual(rect.left, -1, "Left edge stays inside the viewport");
  Assert.lessOrEqual(
    rect.right,
    win.innerWidth + 1,
    "Right edge stays inside the viewport"
  );
  Assert.lessOrEqual(
    rect.bottom,
    win.innerHeight + 1,
    "The result is below the input and inside the viewport"
  );
  const point = row.ownerDocument.elementFromPoint(
    rect.left + rect.width / 2,
    rect.top + rect.height / 2
  );
  Assert.ok(
    row.contains(point),
    "The native row is hit-testable through the popover"
  );
}

add_task(async function test_native_input_and_revision_owned_layout() {
  await TestUtils.waitForCondition(() => islandMounted(window));
  const urlBar = window.gURLBar;
  const { inputField, controller, view } = urlBar;
  const container = document.getElementById("urlbar-container");
  Assert.equal(document.querySelectorAll("#urlbar-input").length, 1);
  Assert.equal(document.getElementById("urlbar-input"), inputField);
  Assert.equal(urlBar.parentElement, container);
  Assert.equal(urlBar.getAttribute("popover"), "manual");

  await BrowserTestUtils.withNewTab(securePage, async browser => {
    browser.focus();
    const surface = document.getElementById("zoar-flex-island-surface");
    const background = getBackground(window);
    Assert.equal(getComputedStyle(surface).backgroundColor, "rgb(11, 11, 13)");
    Assert.equal(getComputedStyle(background).backgroundColor, "rgba(0, 0, 0, 0)");
    Assert.equal(getComputedStyle(background).outlineStyle, "none");

    await SimpleTest.promiseFocus(window);
    EventUtils.synthesizeKey("l", { accelKey: true });
    await TestUtils.waitForCondition(() => urlBar.focused);
    urlBar.view.close();
    await TestUtils.waitForCondition(
      () => getComputedStyle(surface).borderTopColor === "rgb(191, 167, 247)",
      "The whole Island highlights when the native input is focused"
    );

    const destination = securePage + "?submitted=yes";
    const loaded = BrowserTestUtils.browserLoaded(browser, false, destination);
    EventUtils.sendString(destination);
    EventUtils.synthesizeKey("KEY_Enter");
    await loaded;
    Assert.equal(
      browser.currentURI.spec,
      destination,
      "Enter uses native URL submission"
    );

    await TestUtils.waitForCondition(
      () => !document.getElementById("nav-bar").hasAttribute("data-zoar-search"),
      "Native navigation restores browsing presentation"
    );
    const back = BrowserTestUtils.waitForLocationChange(gBrowser, securePage);
    document.getElementById("back-button").click();
    await back;
    const forward = BrowserTestUtils.waitForLocationChange(
      gBrowser,
      destination
    );
    document.getElementById("forward-button").click();
    await forward;
    const reloadButton = document.getElementById("reload-button");
    await TestUtils.waitForCondition(
      () =>
        !browser.webProgress.isLoadingDocument &&
        BrowserTestUtils.isVisible(reloadButton)
    );
    const reloaded = BrowserTestUtils.browserLoaded(
      browser,
      false,
      destination
    );
    reloadButton.click();
    await reloaded;
    Assert.equal(window.gURLBar, urlBar);
    Assert.equal(urlBar.inputField, inputField);
    Assert.equal(urlBar.controller, controller);
    Assert.equal(urlBar.view, view);
    Assert.equal(
      inputField.parentElement.closest("#urlbar-container"),
      container
    );
  });
});

add_task(async function test_native_search_and_history_selection() {
  const server = new HttpServer();
  server.start(-1);
  registerCleanupFunction(() => new Promise(resolve => server.stop(resolve)));
  // eslint-disable-next-line sdl/no-insecure-url
  const origin = "http://localhost:" + server.identity.primaryPort;
  server.registerPathHandler("/engine", (_request, response) => {
    response.setHeader(
      "Content-Type",
      "application/opensearchdescription+xml",
      false
    );
    response.write(`<?xml version="1.0"?>
      <OpenSearchDescription xmlns="http://a9.com/-/spec/opensearch/1.1/">
        <ShortName>Zoar Local Search</ShortName>
        <Description>Test engine with a local suggestion endpoint</Description>
        <Url type="text/html" template="${origin}/search?q={searchTerms}"/>
        <Url type="application/x-suggestions+json" template="${origin}/suggest?q={searchTerms}"/>
      </OpenSearchDescription>`);
  });
  server.registerPathHandler("/search", (_request, response) => {
    response.setHeader("Content-Type", "text/html", false);
    response.write("<!doctype html><title>Local search results</title>");
  });
  let suggestionsRequested = 0;
  server.registerPathHandler("/suggest", (request, response) => {
    suggestionsRequested++;
    const query = new URLSearchParams(request.queryString).get("q");
    response.setHeader("Content-Type", "application/x-suggestions+json", false);
    response.write(JSON.stringify([query, ["islandexample chosen"]]));
  });

  await SearchTestUtils.installOpenSearchEngine({
    url: origin + "/engine",
    setAsDefault: true,
  });
  await SpecialPowers.pushPrefEnv({
    set: [
      ["browser.search.suggest.enabled", true],
      ["browser.urlbar.suggest.searches", true],
    ],
  });

  try {
    await BrowserTestUtils.withNewTab(securePage, async browser => {
      await SimpleTest.promiseFocus(window);
      EventUtils.synthesizeKey("k", { accelKey: true });
      await TestUtils.waitForCondition(() => gURLBar.focused);
      await UrlbarTestUtils.promiseAutocompleteResultPopup({
        window,
        value: "islandexample",
        fireInputEvent: true,
      });
      await assertResultsFit(window);
      const index = await UrlbarTestUtils.promiseSuggestionsPresent(window);
      Assert.greater(
        suggestionsRequested,
        0,
        "The configured local native suggestion endpoint was queried"
      );
      const searchResult = await UrlbarTestUtils.getDetailsOfResultAt(
        window,
        index
      );
      Assert.equal(
        searchResult.searchParams.suggestion,
        "islandexample chosen"
      );
      for (let i = 0; i < index; i++) {
        EventUtils.synthesizeKey("KEY_ArrowDown");
      }
      const searched = BrowserTestUtils.browserLoaded(
        browser,
        false,
        url =>
          url.startsWith(origin + "/search?") &&
          new URL(url).searchParams.get("q") === "islandexample chosen"
      );
      EventUtils.synthesizeKey("KEY_Enter");
      await searched;

      const historyURL = securePage + "?flexhistoryvisit=1";
      await PlacesTestUtils.addVisits({
        uri: historyURL,
        title: "flexhistoryvisit",
      });
      await UrlbarTestUtils.promiseAutocompleteResultPopup({
        window,
        value: "flexhistoryvisit",
        fireInputEvent: true,
      });
      let historyIndex = -1;
      for (let i = 0; i < UrlbarTestUtils.getResultCount(window); i++) {
        if (
          (await UrlbarTestUtils.getDetailsOfResultAt(window, i)).url ===
          historyURL
        ) {
          historyIndex = i;
          break;
        }
      }
      Assert.greater(
        historyIndex,
        0,
        "Native Places history supplies a selectable result"
      );
      await UrlbarTestUtils.pickResultAndWaitForLoad(window, historyURL);
      Assert.equal(browser.currentURI.spec, historyURL);
    });
  } finally {
    await SpecialPowers.popPrefEnv();
  }
});

add_task(async function test_native_tls_and_geolocation_anchor() {
  await BrowserTestUtils.withNewTab(insecurePage, async browser => {
    const secureState = Ci.nsIWebProgressListener.STATE_IS_SECURE;
    Assert.equal(
      browser.securityUI.state & secureState,
      0,
      "The HTTP fixture is not marked secure"
    );

    const loaded = BrowserTestUtils.browserLoaded(browser, false, securePage);
    BrowserTestUtils.startLoadingURIString(browser, securePage);
    await loaded;
    await TestUtils.waitForCondition(
      () => browser.securityUI.state & secureState
    );
    const trustButton = document.getElementById("trust-icon-container");
    Assert.ok(
      BrowserTestUtils.isVisible(trustButton),
      "Native trust indicator is visible for HTTPS"
    );
    await UrlbarTestUtils.openTrustPanel(window);
    Assert.equal(document.getElementById("trustpanel-popup").state, "open");
    await UrlbarTestUtils.closeTrustPanel(window);

    const popup = PopupNotifications.panel;
    const shown = BrowserTestUtils.waitForEvent(popup, "popupshown");
    const permission = SpecialPowers.spawn(
      browser,
      [],
      () =>
        new Promise(resolve => {
          content.navigator.geolocation.getCurrentPosition(
            () => resolve(0),
            error => resolve(error.code)
          );
        })
    );
    await shown;
    const indicator = document.getElementById("geo-notification-icon");
    Assert.ok(
      BrowserTestUtils.isVisible(indicator),
      "The geolocation request uses the native address-bar anchor"
    );
    Assert.equal(
      PopupNotifications.getNotification("geolocation").anchorElement,
      indicator
    );
    const hidden = BrowserTestUtils.waitForEvent(popup, "popuphidden");
    popup.querySelector(".popup-notification-secondary-button").click();
    await hidden;
    Assert.equal(
      await permission,
      1,
      "Native denial reached the requesting document"
    );
    const certificateError = BrowserTestUtils.waitForErrorPage(browser);
    BrowserTestUtils.startLoadingURIString(
      browser,
      securePage.replace("example.com", "expired.example.com")
    );
    await certificateError;
    await SpecialPowers.spawn(browser, [], () => {
      Assert.ok(
        content.document.documentURI.startsWith("about:certerror"),
        "The expired test certificate is rejected by Firefox"
      );
    });
  });
});

add_task(async function test_narrow_overflow_preserves_native_popover() {
  const win = await openIslandWindow();
  const { gURLBar: urlBar } = win;
  const parent = urlBar.parentElement;
  const ids = [];
  try {
    win.resizeTo(660, 650);
    await TestUtils.waitForCondition(
      () => Math.abs(win.outerWidth - 660) <= 12
    );
    for (let i = 0; i < 20; i++) {
      const id = WIDGET_PREFIX + i;
      ids.push(id);
      CustomizableUI.createWidget({
        id,
        label: "Overflow fixture",
        defaultArea: CustomizableUI.AREA_NAVBAR,
      });
    }

    const navBar = win.document.getElementById("nav-bar");
    await TestUtils.waitForCondition(() => navBar.hasAttribute("overflowing"));
    Assert.equal(
      win.getComputedStyle(parent).maxInlineSize,
      "none",
      "Narrow windows use native sizing"
    );
    Assert.ok(
      BrowserTestUtils.isVisible(
        win.document.getElementById("nav-bar-overflow-button")
      )
    );
    Assert.equal(urlBar.parentElement, parent);
    Assert.greater(
      urlBar.inputField.getBoundingClientRect().width,
      60,
      "Typing space survives native overflow"
    );
    Assert.ok(win.document.getElementById("downloads-button"));
    Assert.ok(win.document.getElementById("unified-extensions-button"));

    await UrlbarTestUtils.promiseAutocompleteResultPopup({
      window: win,
      value: "narrow fixture",
      fireInputEvent: true,
    });
    await assertResultsFit(win);
    await UrlbarTestUtils.promisePopupClose(win, () =>
      EventUtils.synthesizeKey("KEY_Escape", {}, win)
    );
    Assert.ok(
      urlBar.focused,
      "Escape closes the view while leaving focus in the native input"
    );
  } finally {
    for (const id of ids) {
      CustomizableUI.destroyWidget(id);
    }
    await BrowserTestUtils.closeWindow(win);
  }
});

add_task(async function test_platform_rtl_and_scaled_popover() {
  await SpecialPowers.pushPrefEnv({
    set: [
      ["intl.l10n.pseudo", "bidi"],
      ["layout.css.devPixelsPerPx", "1.25"],
    ],
  });
  let win;
  try {
    win = await openIslandWindow();
    Assert.ok(
      Services.locale.isAppLocaleRTL,
      "Firefox is using its RTL pseudolocale"
    );
    Assert.equal(win.getComputedStyle(win.gURLBar).direction, "rtl");
    Assert.equal(win.devicePixelRatio, 1.25);
    await UrlbarTestUtils.promiseAutocompleteResultPopup({
      window: win,
      value: "rtl scaled fixture",
      fireInputEvent: true,
    });
    await assertResultsFit(win);
  } finally {
    if (win && !win.closed) {
      await BrowserTestUtils.closeWindow(win);
    }
    await SpecialPowers.popPrefEnv();
  }
});

add_task(
  async function test_focus_survives_mount_failure_and_cleanup_continues() {
    const win = await openIslandWindow();
    const { gURLBar: urlBar } = win;
    const { inputField, view } = urlBar;
    const load = ZoarChromeController.prototype.loadStyleSheet;
    let loadFailure;
    try {
      await SpecialPowers.pushPrefEnv({
        set: [[THEME_PREF, "zoar-test-unsupported@example.invalid"]],
      });
      try {
        await TestUtils.waitForCondition(() => !islandMounted(win));
        await UrlbarTestUtils.promiseAutocompleteResultPopup({
          window: win,
          value: "focus survives",
          fireInputEvent: true,
        });
        loadFailure = sinon
          .stub(ZoarChromeController.prototype, "loadStyleSheet")
          .callsFake(function (uri) {
            load.call(this, uri);
            if (uri.endsWith("/flex-island.css")) {
              throw new Error("Injected Flex Island load failure");
            }
          });
      } finally {
        await SpecialPowers.popPrefEnv();
      }

      Assert.ok(loadFailure.called, "The stylesheet load failure was reached");
      Assert.ok(!islandMounted(win));
      Assert.equal(win.gURLBar.inputField, inputField);
      Assert.equal(win.gURLBar.view, view);
      Assert.ok(
        urlBar.focused && view.isOpen,
        "Native editing and suggestions remain active"
      );
      Assert.equal(urlBar.value, "focus survives");
      Assert.ok(ZoarWindow.getTabRegistry(win));
      Assert.ok(ZoarWindow.getCommands(win)?.getSnapshot()?.graph);
      await UrlbarTestUtils.promisePopupClose(win, () =>
        EventUtils.synthesizeKey("KEY_Escape", {}, win)
      );
    } finally {
      loadFailure?.restore();
    }

    ZoarWindow.uninit(win);
    const lifetime = new AbortController();
    const remove = sinon.spy(win, "removeEventListener");
    try {
      const repository = {
        getSnapshot: () => ({ health: "ready" }),
        subscribe: () => () => {
          throw new Error("Injected disposer failure");
        },
      };
      new ZoarChromeController(win, repository, lifetime.signal).start();
      Assert.ok(islandMounted(win));
      lifetime.abort();
      Assert.ok(!islandMounted(win));
      Assert.ok(
        remove.calledWith("fullscreen"),
        "A failing repository disposer does not block window listener cleanup"
      );
    } finally {
      lifetime.abort();
      remove.restore();
      await BrowserTestUtils.closeWindow(win);
    }
  }
);

add_task(async function test_bookmark_keyboard_command_without_chrome_star() {
  const { PlacesUtils } = ChromeUtils.importESModule(
    "resource://gre/modules/PlacesUtils.sys.mjs"
  );
  const uri = securePage + "?keyboard-bookmark";
  await SpecialPowers.pushPrefEnv({
    set: [["browser.bookmarks.editDialog.showForNewBookmarks", true]],
  });
  const win = await openIslandWindow();
  try {
    await BrowserTestUtils.withNewTab({ gBrowser: win.gBrowser, url: uri }, async browser => {
      await SimpleTest.promiseFocus(win);
      browser.focus();
      const star = win.document.getElementById("star-button-box");
      await TestUtils.waitForCondition(
        () => win.getComputedStyle(star).display === "none"
      );
      const opened = BrowserTestUtils.waitForEvent(
        win.document,
        "popupshown",
        true,
        event => event.target.id === "editBookmarkPanel"
      );
      EventUtils.synthesizeKey("d", { accelKey: true }, win);
      const panel = (await opened).target;
      Assert.equal(panel.state, "open", "Firefox opens its bookmark editor");
      panel.hidePopup();
      await BrowserTestUtils.waitForPopupEvent(panel, "hidden");
      await TestUtils.waitForCondition(
        () => PlacesUtils.bookmarks.fetch({ url: uri }),
        "Firefox saves the bookmark after closing its editor"
      );
    });
  } finally {
    const item = await PlacesUtils.bookmarks.fetch({ url: uri });
    if (item) {
      await PlacesUtils.bookmarks.remove(item.guid);
    }
    await BrowserTestUtils.closeWindow(win);
    await SpecialPowers.popPrefEnv();
  }
});

add_task(async function test_flex_island_viewport_centering_and_import_button_hidden() {
  const win = await openIslandWindow();
  let priv;
  try {
    // 1. Standard desktop viewport: Flex Island centered on true viewport midpoint
    win.resizeTo(1280, 760);
    await TestUtils.waitForCondition(() => win.innerWidth >= 1100);
    await new Promise(r => win.requestAnimationFrame(() => win.requestAnimationFrame(r)));
    const navRect = win.document.getElementById("nav-bar").getBoundingClientRect();
    const islandRect = win.document
      .getElementById("zoar-flex-island-surface")
      .getBoundingClientRect();
    const centerDelta = Math.abs(
      islandRect.left + islandRect.width / 2 - (navRect.left + navRect.width / 2)
    );
    Assert.lessOrEqual(
      centerDelta,
      2,
      `Normal 1280px Flex Island centered on viewport midpoint (delta=${centerDelta.toFixed(1)}px)`
    );

    // 2. Zero Tab Interface: #PersonalToolbar MUST stay hidden even when #import-button is unhidden
    const personalToolbar = win.document.getElementById("PersonalToolbar");
    const importBtn = win.document.getElementById("import-button");
    if (importBtn) {
      const wasHidden = importBtn.hidden;
      importBtn.hidden = false;
      try {
        Assert.equal(
          personalToolbar.getBoundingClientRect().height,
          0,
          "Import Bookmarks onboarding button does not force a second toolbar row"
        );
      } finally {
        importBtn.hidden = wasHidden;
      }
    }

    // 3. Narrow 500px window: zero Atlas/Settings overlap or island overflow
    win.resizeTo(500, 700);
    await TestUtils.waitForCondition(() => win.innerWidth <= 560);
    await new Promise(r => win.requestAnimationFrame(() => win.requestAnimationFrame(r)));
    const narrowIsland = win.document
      .getElementById("zoar-flex-island-surface")
      .getBoundingClientRect();
    const atlasBtn = win.document
      .getElementById("zoar-atlas-button")
      .getBoundingClientRect();
    const panelBtn = win.document
      .getElementById("PanelUI-button")
      .getBoundingClientRect();
    Assert.lessOrEqual(
      atlasBtn.right,
      narrowIsland.right + 1,
      "Tab Atlas button stays inside Flex Island at 500px"
    );
    Assert.lessOrEqual(
      atlasBtn.right,
      panelBtn.left + 1,
      "Tab Atlas button never overlaps PanelUI button at 500px"
    );

    // 4. Unified Flex Island edge-attached badge geometry:
    //    Search Engine Selector, Zoar chromeUI identity badge (about:zoar-settings),
    //    and HTTPS Trust / Identity badge all share full internal height & matched capsule curvature.
    win.resizeTo(1280, 760);
    await TestUtils.waitForCondition(() => win.innerWidth >= 1100);
    const assertFlushBadgeGeometry = (el, label, { requireLeftCurve = true } = {}) => {
      const shell = win.document
        .getElementById("zoar-flex-island-surface")
        .getBoundingClientRect();
      const rect = el.getBoundingClientRect();
      Assert.greater(rect.height, 28, `${label} fills Flex Island internal height`);
      Assert.lessOrEqual(
        Math.abs(rect.top - (shell.top + 1)),
        1.5,
        `${label} top sits flush inside Flex Island border (top=${rect.top.toFixed(1)}, shellInnerTop=${(shell.top + 1).toFixed(1)})`
      );
      Assert.lessOrEqual(
        Math.abs(shell.bottom - 1 - rect.bottom),
        1.5,
        `${label} bottom sits flush inside Flex Island border (bottom=${rect.bottom.toFixed(1)}, shellInnerBottom=${(shell.bottom - 1).toFixed(1)})`
      );
      if (requireLeftCurve) {
        const st = win.getComputedStyle(el);
        Assert.greaterOrEqual(
          parseFloat(st.borderTopLeftRadius),
          12,
          `${label} top-left radius matches Flex Island capsule curvature (${st.borderTopLeftRadius})`
        );
        Assert.greaterOrEqual(
          parseFloat(st.borderBottomLeftRadius),
          12,
          `${label} bottom-left radius matches Flex Island capsule curvature (${st.borderBottomLeftRadius})`
        );
      }
      return rect;
    };

    const newTab = BrowserTestUtils.addTab(win.gBrowser, "about:blank");
    win.gBrowser.selectedTab = newTab;
    try {
      await new Promise(r =>
        win.requestAnimationFrame(() => win.requestAnimationFrame(r))
      );
      const switcher = win.document.querySelector(
        "#urlbar > .urlbar-input-container > .searchmode-switcher"
      );
      if (switcher && !switcher.hasAttribute("offscreen")) {
        const bg =
          switcher.shadowRoot?.querySelector(".button-background") || switcher;
        const bgRect = assertFlushBadgeGeometry(bg, "Search Engine Selector");
        const drop = switcher.querySelector(".searchmode-switcher-dropmarker");
        if (drop) {
          const dr = drop.getBoundingClientRect();
          const midDelta = Math.abs(
            dr.top + dr.height / 2 - (bgRect.top + bgRect.height / 2)
          );
          Assert.lessOrEqual(
            midDelta,
            2,
            "Search Engine Selector dropmarker is vertically centered"
          );
        }
      }
    } finally {
      BrowserTestUtils.removeTab(newTab);
    }

    // 4b. Zoar internal page (about:zoar-settings) chromeUI "Zoar" identity badge
    const settingsTab = await BrowserTestUtils.openNewForegroundTab(
      win.gBrowser,
      "about:zoar-settings"
    );
    try {
      await new Promise(r =>
        win.requestAnimationFrame(() => win.requestAnimationFrame(r))
      );
      const idIconBox = win.document.getElementById("identity-icon-box");
      const idRect = assertFlushBadgeGeometry(idIconBox, "Zoar chromeUI identity badge");
      const idStyle = win.getComputedStyle(idIconBox);
      Assert.notEqual(
        idStyle.backgroundColor,
        "rgba(0, 0, 0, 0)",
        "Zoar chromeUI identity badge paints a visible background directly on #identity-icon-box"
      );
      Assert.equal(
        idStyle.marginTop,
        "0px",
        "Zoar identity badge has 0px top margin"
      );
      Assert.equal(
        idStyle.marginBottom,
        "0px",
        "Zoar identity badge has 0px bottom margin"
      );
      Assert.equal(
        idStyle.outlineColor,
        "rgba(0, 0, 0, 0)",
        "Unfocused Zoar identity badge paints no stray outline border"
      );
      const idIcon = win.document.getElementById("identity-icon");
      if (idIcon) {
        const iconRect = idIcon.getBoundingClientRect();
        Assert.lessOrEqual(
          Math.abs(iconRect.top + iconRect.height / 2 - (idRect.top + idRect.height / 2)),
          2,
          "Zoar identity icon is vertically centered inside badge"
        );
      }
    } finally {
      BrowserTestUtils.removeTab(settingsTab);
    }

    // 4c. Ordinary HTTPS page trust/identity indicator
    const httpsTab = await BrowserTestUtils.openNewForegroundTab(
      win.gBrowser,
      securePage
    );
    try {
      await new Promise(r =>
        win.requestAnimationFrame(() => win.requestAnimationFrame(r))
      );
      const trustBadge = win.document.getElementById("trust-icon-container");
      const tpBadge = win.document.getElementById("tracking-protection-icon-container");
      const activeBadge =
        trustBadge && trustBadge.getBoundingClientRect().width > 0
          ? trustBadge
          : tpBadge;
      if (activeBadge && activeBadge.getBoundingClientRect().width > 0) {
        assertFlushBadgeGeometry(activeBadge, "HTTPS Trust/Protection badge");
      }
    } finally {
      BrowserTestUtils.removeTab(httpsTab);
    }

    // 4. Private window centering at 1280px & zero overflow at 500px
    priv = await BrowserTestUtils.openNewBrowserWindow({ private: true });
    await TestUtils.waitForCondition(
      () =>
        priv.document
          .getElementById("navigator-toolbox")
          ?.hasAttribute("data-zoar-private-chrome")
    );
    priv.resizeTo(1280, 760);
    await TestUtils.waitForCondition(() => priv.innerWidth >= 1100);
    await new Promise(r => priv.requestAnimationFrame(() => priv.requestAnimationFrame(r)));
    const pNav = priv.document.getElementById("nav-bar").getBoundingClientRect();
    const pIsland = priv.document
      .getElementById("zoar-flex-island-surface")
      .getBoundingClientRect();
    const pDelta = Math.abs(
      pIsland.left + pIsland.width / 2 - (pNav.left + pNav.width / 2)
    );
    Assert.lessOrEqual(
      pDelta,
      2,
      `Private 1280px Flex Island centered on viewport midpoint (delta=${pDelta.toFixed(1)}px)`
    );

    priv.resizeTo(500, 700);
    await TestUtils.waitForCondition(() => priv.innerWidth <= 560);
    await new Promise(r => priv.requestAnimationFrame(() => priv.requestAnimationFrame(r)));
    const pNarrowIsland = priv.document
      .getElementById("zoar-flex-island-surface")
      .getBoundingClientRect();
    const pAtlas = priv.document
      .getElementById("zoar-atlas-button")
      .getBoundingClientRect();
    Assert.lessOrEqual(
      pAtlas.right,
      pNarrowIsland.right + 1,
      "Private Tab Atlas button stays inside Flex Island at 500px"
    );
  } finally {
    if (priv && !priv.closed) {
      await BrowserTestUtils.closeWindow(priv);
    }
    await BrowserTestUtils.closeWindow(win);
  }
});
