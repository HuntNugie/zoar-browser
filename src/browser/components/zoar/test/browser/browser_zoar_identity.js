/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

const { SessionStore } = ChromeUtils.importESModule(
  "resource:///modules/sessionstore/SessionStore.sys.mjs"
);
const { ZoarWindow } = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/ZoarWindow.sys.mjs"
);
const { ZoarMcpGateway } = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/mcp/ZoarMcpGateway.sys.mjs"
);

add_task(async function test_zoar_brand_strings_and_chrome_identity_box() {
  const brandBundle = Services.strings.createBundle(
    "chrome://branding/locale/brand.properties"
  );
  Assert.equal(
    brandBundle.GetStringFromName("brandShortName"),
    "Zoar",
    "brandShortName uses Zoar identity"
  );
  Assert.equal(
    brandBundle.GetStringFromName("brandFullName"),
    "Zoar Browser",
    "brandFullName uses Zoar Browser identity"
  );

  const tab = await BrowserTestUtils.openNewForegroundTab(
    gBrowser,
    "about:zoar-settings"
  );
  try {
    const readIdentityLabel = () => {
      const el = document.getElementById("identity-icon-label");
      return (el?.value || el?.textContent || "").trim();
    };
    await TestUtils.waitForCondition(
      () => readIdentityLabel() === "Zoar",
      "Internal Zoar Settings identity pill displays Zoar, never Nightly"
    );
    const label = readIdentityLabel();
    Assert.equal(label, "Zoar");
    Assert.ok(!/nightly|firefox/i.test(label), "No Nightly/Firefox brand leakage");
    const identityIconImg = getComputedStyle(
      document.getElementById("identity-icon")
    ).listStyleImage;
    Assert.ok(
      identityIconImg.includes("zoar-hidden-path-white.svg"),
      `Flex Island chrome identity icon uses original Hidden Path SVG: ${identityIconImg}`
    );
    const settingsFavicon = tab.linkedBrowser.contentDocument
      ?.querySelector('link[rel~="icon"]')
      ?.getAttribute("href");
    Assert.ok(
      settingsFavicon?.includes("zoar-hidden-path-color.svg"),
      `Focus Settings favicon uses original Hidden Path SVG: ${settingsFavicon}`
    );
    await TestUtils.waitForCondition(
      () => tab.linkedBrowser.contentDocument?.querySelector(".zf-overview-logo"),
      "Focus Settings overview renders primary colored Hidden Path logo"
    );
    const overviewLogoSrc = tab.linkedBrowser.contentDocument
      ?.querySelector(".zf-overview-logo")
      ?.getAttribute("src");
    Assert.ok(
      overviewLogoSrc?.includes("zoar-hidden-path-color.svg"),
      `Focus Settings header uses primary colored Hidden Path SVG: ${overviewLogoSrc}`
    );
    Assert.equal(
      Services.prefs.getBoolPref("browser.promo.focus.enabled", true),
      false,
      "Firefox Focus promotional card pref is disabled in Zoar branding"
    );
    Assert.ok(
      !/nightly|mozilla\.org/i.test(
        Services.prefs.getStringPref("app.update.url.manual", "")
      ),
      "No unapproved Mozilla Nightly manual update endpoint"
    );
    Assert.ok(
      !/nightly|mozilla\.org/i.test(
        Services.prefs.getStringPref("app.update.url.details", "")
      ),
      "No unapproved Mozilla Nightly details update endpoint"
    );
  } finally {
    BrowserTestUtils.removeTab(tab);
  }
});

add_task(async function test_native_preferences_uses_zoar_about_icon() {
  await BrowserTestUtils.withNewTab("about:preferences#about", async browser => {
    await SpecialPowers.spawn(browser, [], () => {
      Assert.equal(
        content.document.getElementById("category-about-firefox")?.getAttribute("iconsrc"),
        "chrome://branding/content/zoar-hidden-path-color.svg",
        "Native preferences uses the official colored logo for the About entry"
      );
    });
  });
});

add_task(async function test_native_settings_illustrations_use_zoar_palette() {
  const auditedIllustrations = [
    {
      uri: "chrome://browser/skin/preferences/fox-ai.svg",
      label: "AI Controls illustration",
      requiredPalette: /#a99cd0|#403858/i,
      forbiddenFirefoxPalette: /#fb2872|#fd5125|#ff6600|#ff9c00|#271aff/i,
    },
    {
      uri: "chrome://global/skin/illustrations/shield-check.svg",
      label: "Privacy & Security shield-check illustration",
      requiredPalette: /#a99cd0|#403858|#3a3152/i,
      forbiddenFirefoxPalette: /#2919fd|#2919ff|#ff9c00|#fb2872/i,
    },
    {
      uri: "chrome://global/skin/illustrations/shield-alert.svg",
      label: "Privacy & Security shield-alert illustration",
      requiredPalette: /#a99cd0|#403858|#3a3152/i,
      forbiddenFirefoxPalette: /#2919fd|#2919ff|#fb2872/i,
    },
    {
      uri: "chrome://browser/content/preferences/etp-advanced-banner.svg",
      label: "ETP advanced banner illustration",
      requiredPalette: /#a99cd0|#3a3152/i,
      forbiddenFirefoxPalette: /#2919ff|#5413f8|#892cff/i,
    },
    {
      uri: "chrome://browser/content/preferences/etp-toggle-promo.svg",
      label: "ETP toggle promo illustration",
      requiredPalette: /#403858|#a99cd0/i,
      forbiddenFirefoxPalette: /#0062fa|#0df\b/i,
    },
    {
      uri: "chrome://browser/content/ipprotection/assets/vpn-settings-get-started.svg",
      label: "IP protection settings illustration",
      requiredPalette: /#a99cd0|#403858|#3a3152/i,
      forbiddenFirefoxPalette: /#2919fd|#2919ff|#ff6600|#fb2872/i,
    },
    {
      uri: "chrome://browser/content/controlcenter/assets/breach-alert-shield-check.svg",
      label: "Trust Panel shield-check illustration",
      requiredPalette: /#a99cd0|#403858|#3a3152/i,
      forbiddenFirefoxPalette: /#2919fd|#2919ff|#fb2872/i,
    },
    {
      uri: "chrome://browser/skin/illustrations/tab-groups.svg",
      label: "Tab groups illustration",
      requiredPalette: /#a99cd0|#403858/i,
      forbiddenFirefoxPalette: /#feb574|#f87d20|#1c3afc/i,
    },
  ];

  for (const item of auditedIllustrations) {
    const response = await fetch(item.uri);
    Assert.ok(response.ok, `${item.label} loads cleanly (${item.uri})`);
    const svg = await response.text();
    Assert.ok(
      svg.includes("<svg") && item.requiredPalette.test(svg),
      `${item.label} uses Zoar Deep Purple / Lavender palette`
    );
    Assert.ok(
      !item.forbiddenFirefoxPalette.test(svg),
      `${item.label} contains no inherited Firefox fox/shield colors`
    );
  }

  // Legally required license attribution and legitimate Mozilla service logos remain intact.
  for (const preservedUri of [
    "chrome://global/skin/illustrations/about-license.svg",
    "chrome://browser/skin/preferences/mozilla-logo.svg",
  ]) {
    const response = await fetch(preservedUri);
    Assert.ok(response.ok, `Preserved attribution/service asset loads (${preservedUri})`);
  }
});

add_task(async function test_private_browsing_zoar_visual_identity_and_isolation() {
  const priv = await BrowserTestUtils.openNewBrowserWindow({
    private: true,
    waitForTabURL: "about:privatebrowsing",
  });
  registerCleanupFunction(async () => {
    if (!priv.closed) {
      await BrowserTestUtils.closeWindow(priv);
    }
  });
  await TestUtils.waitForCondition(() => ZoarWindow.getPhase(priv) === "ready");

  const doc = priv.document;
  const toolbox = doc.getElementById("navigator-toolbox");
  const navBar = doc.getElementById("nav-bar");
  const surface = doc.getElementById("zoar-flex-island-surface");

  Assert.ok(
    toolbox.hasAttribute("data-zoar-private-chrome"),
    "Private window displays Zoar Private Chrome"
  );
  Assert.ok(
    !toolbox.hasAttribute("data-zoar-chrome"),
    "Private window never mounts workspace chrome marker"
  );
  Assert.ok(surface, "Private window displays Black Flex Island surface");
  Assert.equal(
    priv.getComputedStyle(navBar).getPropertyValue("--zoar-chrome-stylesheet").trim(),
    "mounted",
    "Private window applies Zoar chrome stylesheet"
  );
  Assert.equal(
    priv
      .getComputedStyle(doc.getElementById("urlbar"))
      .getPropertyValue("--zoar-flex-island-stylesheet")
      .trim(),
    "mounted",
    "Private window applies Zoar Flex Island stylesheet"
  );

  // Strict PB data, workspace, and MCP isolation checks
  Assert.equal(ZoarWindow.getTabRegistry(priv), null, "No TabRegistry in PB");
  Assert.equal(
    ZoarWindow.getWorkspaceRepository(priv),
    null,
    "No WorkspaceRepository in PB"
  );
  Assert.equal(ZoarWindow.getCommands(priv), null, "No ZoarCommands in PB");
  Assert.ok(
    doc.getElementById("zoar-atlas-button"),
    "Private tab navigation remains available without the workspace engine"
  );
  Assert.equal(
    SessionStore.getCustomTabValue(priv.gBrowser.selectedTab, "zoar.tab.v1"),
    "",
    "No Zoar tab metadata written in PB"
  );
  Assert.equal(
    SessionStore.getCustomWindowValue(priv, "zoar.window.v1"),
    "",
    "No Zoar window metadata written in PB"
  );

  const enableResult = await ZoarMcpGateway.enable({ window: priv });
  Assert.equal(enableResult.ok, false, "MCP bridge remains blocked in PB");
  Assert.equal(enableResult.code, "PERMISSION_DENIED");
  Assert.equal(enableResult.reason, "private_browsing");

  // Verify about:privatebrowsing shows Zoar copy, primary colored Hidden Path logo,
  // and ZERO Firefox Focus promotional card.
  const pbCheck = await SpecialPowers.spawn(
    priv.gBrowser.selectedBrowser,
    [],
    () => {
      const infoEl = content.document.getElementById("info-body");
      const logoEl = content.document.querySelector(".logo");
      const promoEl = content.document.querySelector(".promo.promo-visible, .promo");
      const bodyText = content.document.body?.textContent || "";
      return {
        infoBody: infoEl ? infoEl.textContent.trim() : "",
        logoBg: logoEl ? content.getComputedStyle(logoEl).backgroundImage : "",
        promoVisible: Boolean(
          promoEl &&
            content.getComputedStyle(promoEl).display !== "none" &&
            promoEl.getBoundingClientRect().height > 0
        ),
        hasFocusText: /Firefox Focus|Download Firefox/i.test(bodyText),
      };
    }
  );
  Assert.ok(
    pbCheck.infoBody.includes("Zoar"),
    `about:privatebrowsing mentions Zoar: ${pbCheck.infoBody}`
  );
  Assert.ok(
    !/nightly|firefox/i.test(pbCheck.infoBody),
    `about:privatebrowsing has no Nightly/Firefox text: ${pbCheck.infoBody}`
  );
  Assert.ok(
    pbCheck.logoBg.includes("zoar-hidden-path-color.svg"),
    `about:privatebrowsing uses primary colored Hidden Path logo: ${pbCheck.logoBg}`
  );
  Assert.equal(
    pbCheck.promoVisible,
    false,
    "about:privatebrowsing does not display Firefox Focus promotional card"
  );
  Assert.equal(
    pbCheck.hasFocusText,
    false,
    "about:privatebrowsing contains zero Firefox Focus marketing copy"
  );

  // Forced-colors / high-contrast suspends Zoar Private Chrome cleanly
  await SpecialPowers.pushPrefEnv({ set: [["ui.useAccessibilityTheme", 1]] });
  try {
    await TestUtils.waitForCondition(
      () =>
        priv.matchMedia("(prefers-contrast)").matches &&
        !toolbox.hasAttribute("data-zoar-private-chrome"),
      "High-contrast mode cleanly suspends Zoar Private Chrome"
    );
  } finally {
    await SpecialPowers.popPrefEnv();
  }
  await TestUtils.waitForCondition(
    () => toolbox.hasAttribute("data-zoar-private-chrome"),
    "Zoar Private Chrome restores cleanly when high-contrast ends"
  );
  await TestUtils.waitForCondition(
    () => window.gNavToolbox.hasAttribute("data-zoar-chrome"),
    "Main harness window restored Zoar chrome after high-contrast check"
  );

  await BrowserTestUtils.closeWindow(priv);
  await SimpleTest.promiseFocus(window);
});

add_task(async function test_private_zero_tab_layout_and_native_navigation() {
  const priv = await BrowserTestUtils.openNewBrowserWindow({
    private: true,
    waitForTabURL: "about:privatebrowsing",
  });
  try {
    const doc = priv.document;
    const nav = doc.getElementById("nav-bar");
    const button = doc.getElementById("zoar-atlas-button");
    const getAtlas = () => doc.querySelector("[data-atlas-private]");
    await SimpleTest.promiseFocus(priv);
    await TestUtils.waitForCondition(() =>
      nav.parentElement.hasAttribute("data-zoar-tab-strip-hidden")
    );
    const indicator = nav.querySelector(".private-browsing-indicator-with-label");
    const strip = doc.getElementById("TabsToolbar");
    const bookmarks = doc.getElementById("PersonalToolbar");
    Assert.equal(strip.getBoundingClientRect().height, 0, "No physical tab row");
    Assert.equal(bookmarks.getBoundingClientRect().height, 0, "No empty bookmark row");
    Assert.greater(indicator.getBoundingClientRect().width, 0, "Native private indicator remains visible");
    Assert.ok(nav.contains(button) && nav.contains(priv.gURLBar), "Atlas and address bar share the navigation row");

    const pending = priv.gBrowser.addWebTab("https://example.invalid/", {
      createLazyBrowser: true,
      lazyTabTitle: "Private pending tab",
    });
    button.doCommand();
    const atlas = await TestUtils.waitForCondition(getAtlas, "Private Atlas opens");
    const cards = [...atlas.querySelectorAll(".zoar-atlas-card")];
    Assert.equal(cards.length, priv.gBrowser.openTabs.length, "Only this private window is projected");
    Assert.ok(!atlas.querySelector("[data-atlas-edit]"), "The private view has no workspace editor");
    Assert.ok(!pending.linkedPanel, "Rendering the private Atlas does not restore a pending tab");

    EventUtils.synthesizeKey("KEY_Escape", {}, priv);
    Assert.ok(
      !getAtlas(),
      "Escape closes the private Atlas"
    );
    Assert.equal(doc.activeElement, button, "Escape restores the toolbar focus");

    // Alt+Shift+A keyboard shortcut toggles Private Tab Atlas cleanly
    Assert.equal(
      button.getAttribute("aria-keyshortcuts"),
      "Alt+Shift+A",
      "Tab Atlas button exposes Alt+Shift+A aria-keyshortcuts"
    );
    EventUtils.synthesizeKey("A", { altKey: true, shiftKey: true }, priv);
    await TestUtils.waitForCondition(
      getAtlas,
      "Alt+Shift+A opens Private Tab Atlas"
    );
    EventUtils.synthesizeKey("A", { altKey: true, shiftKey: true }, priv);
    await TestUtils.waitForCondition(
      () => !getAtlas(),
      "Alt+Shift+A closes Private Tab Atlas"
    );

    button.doCommand();
    const opened = await TestUtils.waitForCondition(getAtlas, "Private Atlas can reopen");
    const target = [...opened.querySelectorAll(".zoar-atlas-card")].find(
      card => card.textContent.includes("Private pending tab")
    );
    target.focus();
    Assert.equal(doc.activeElement, target, "The private tab card can take keyboard focus");
    EventUtils.synthesizeKey("KEY_Enter", {}, priv);
    await TestUtils.waitForCondition(
      () => priv.gBrowser.selectedTab === pending,
      "Enter selects the pending private native tab"
    );
    Assert.ok(!getAtlas(), "Selecting a native tab closes the private overlay");
    Assert.equal(SessionStore.getCustomTabValue(pending, "zoar.tab.v1"), "");
    Assert.equal(ZoarWindow.getCommands(priv), null);
  } finally {
    await BrowserTestUtils.closeWindow(priv);
    await SimpleTest.promiseFocus(window);
  }
});

add_task(async function test_account_promo_does_not_hide_native_account_status() {
  // Mount a copy of the real App Menu view so CSS can be exercised without
  // opening the menu, loading promotion services, or changing account state.
  const source = PanelUI.mainView;
  const view = document.createXULElement("panelview");
  view.id = source.id;
  const status = document.importNode(
    source.querySelector("#appMenu-fxa-status2"),
    false
  );
  view.append(status);
  const root = document.documentElement;
  const disabled = root.getAttribute("fxadisabled");
  try {
    root.removeAttribute("fxadisabled");
    root.append(view);
    status.removeAttribute("fxastatus");
    Assert.equal(
      getComputedStyle(status).display,
      "none",
      "The unconfigured account promotion stays out of the App Menu"
    );
    for (const state of ["login-failed", "unverified", "signedin"]) {
      status.setAttribute("fxastatus", state);
      Assert.notEqual(
        getComputedStyle(status).display,
        "none",
        `The native account row remains visible in the ${state} state`
      );
    }
  } finally {
    view.remove();
    if (disabled !== null) {
      root.setAttribute("fxadisabled", disabled);
    }
  }
});

add_task(async function test_classic_tab_strip_retains_zoar_flex_island_and_icons() {
  await SpecialPowers.pushPrefEnv({
    set: [["zoar.ui.zeroTab.enabled", false]],
  });
  let win;
  try {
    win = await BrowserTestUtils.openNewBrowserWindow();
    await TestUtils.waitForCondition(() => ZoarWindow.getPhase(win) === "ready");
    const doc = win.document;
    const toolbox = doc.getElementById("navigator-toolbox");
    Assert.ok(
      toolbox.hasAttribute("data-zoar-chrome"),
      "Classic tab strip mode retains Zoar chrome marker"
    );
    Assert.ok(
      !toolbox.hasAttribute("data-zoar-tab-strip-hidden"),
      "Classic tab strip is visible when zeroTab=false"
    );
    Assert.ok(
      doc.getElementById("zoar-flex-island-surface"),
      "Classic tab strip mode retains Black Flex Island surface"
    );
    const fxView = doc.getElementById("firefox-view-button");
    if (fxView) {
      Assert.equal(
        win.getComputedStyle(fxView).display,
        "none",
        "Firefox View button hidden in Zoar classic tab strip mode"
      );
    }
    const backIcon = win.getComputedStyle(doc.getElementById("back-button")).listStyleImage;
    Assert.ok(
      backIcon.includes("zoar/icons/back.svg"),
      `Classic tab strip mode uses Lucide toolbar icons: ${backIcon}`
    );
  } finally {
    if (win && !win.closed) {
      await BrowserTestUtils.closeWindow(win);
    }
    await SpecialPowers.popPrefEnv();
    await TestUtils.waitForCondition(
      () => window.gNavToolbox.hasAttribute("data-zoar-tab-strip-hidden"),
      "Main harness window restored Zero Tab state cleanly"
    );
    await SimpleTest.promiseFocus(window);
  }
});
