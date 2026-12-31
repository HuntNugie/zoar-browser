/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { PrivateBrowsingUtils } from "resource://gre/modules/PrivateBrowsingUtils.sys.mjs";
import {
  ZOAR_PREFS,
  enableZoarNavigationDefaults,
  getMasterZoarState,
  getSessionRestoreState,
  isPrefLocked,
  observeZoarPreferences,
  readBoolPref,
  resetShortcutDefaults,
  resolveNavigationState,
  restoreNativeNavigation,
  setBoolPrefSafe,
  setRestoreOnDemand,
  setRestorePinnedTabsOnDemand,
  setRestorePreviousSession,
} from "moz-src:///browser/components/zoar/ZoarPreferences.sys.mjs";
import {
  ZOAR_SHORTCUT_ACTIONS,
  ZOAR_SHORTCUT_ACTION_IDS,
  captureShortcutFromEvent,
  formatShortcutForDisplay,
  readConfiguredShortcuts,
  resetSingleShortcut,
  saveShortcutAssignment,
} from "moz-src:///browser/components/zoar/ZoarShortcuts.sys.mjs";
import {
  applyThemeMode,
  getAccessibilityStatus,
  getThemeState,
  observeThemeChanges,
  resetAppearanceDefaults,
} from "moz-src:///browser/components/zoar/ZoarTheme.sys.mjs";
import {
  FOCUS_SETTINGS_CATEGORIES,
  FOCUS_SETTINGS_ITEMS,
  buildFocusSettingsHash,
  parseFocusSettingsHash,
  searchFocusSettings,
} from "moz-src:///browser/components/zoar/ui/settings/FocusSettingsSearch.sys.mjs";
import { ZoarMcpGateway } from "moz-src:///browser/components/zoar/mcp/ZoarMcpGateway.sys.mjs";
import { buildCodexCliCommand } from "moz-src:///browser/components/zoar/mcp/McpClientSetup.sys.mjs";

const HTML_NS = "http://www.w3.org/1999/xhtml";

const NAV_ITEMS = Object.freeze([
  {
    key: "flexIsland",
    icon: "workspace",
    pref: ZOAR_PREFS.FLEX_ISLAND,
    labelId: "zoar-settings-nav-flex-island",
    descId: "zoar-settings-nav-flex-island-desc",
  },
  {
    key: "zeroTab",
    icon: "globe",
    pref: ZOAR_PREFS.ZERO_TAB,
    labelId: "zoar-settings-nav-zero-tab",
    descId: "zoar-settings-nav-zero-tab-desc",
  },
  {
    key: "atlas",
    icon: "atlas",
    pref: ZOAR_PREFS.ATLAS,
    labelId: "zoar-settings-nav-atlas",
    descId: "zoar-settings-nav-atlas-desc",
  },
  {
    key: "commandCenter",
    icon: "search",
    pref: ZOAR_PREFS.COMMAND_CENTER,
    labelId: "zoar-settings-nav-command-center",
    descId: "zoar-settings-nav-command-center-desc",
  },
  {
    key: "dock",
    icon: "dock",
    pref: ZOAR_PREFS.DOCK,
    labelId: "zoar-settings-nav-dock",
    descId: "zoar-settings-nav-dock-desc",
  },
  {
    key: "radial",
    icon: "radial",
    pref: ZOAR_PREFS.RADIAL,
    labelId: "zoar-settings-nav-radial",
    descId: "zoar-settings-nav-radial-desc",
  },
]);

const SHORTCUT_ERROR_L10N = Object.freeze({
  "modifier-required": "zoar-settings-shortcut-err-modifier",
  "unsupported-modifier": "zoar-settings-shortcut-err-modifier",
  "unsupported-key": "zoar-settings-shortcut-err-key",
  "invalid-combination": "zoar-settings-shortcut-err-invalid",
  "reserved-native": "zoar-settings-shortcut-err-native",
  "duplicate-zoar": "zoar-settings-shortcut-err-duplicate",
  locked: "zoar-settings-err-locked",
});

const AUDIT_ACTION_L10N = Object.freeze({
  "bridge.enabled": "zoar-agents-action-bridge-enabled",
  "bridge.disabled": "zoar-agents-action-bridge-disabled",
  "bridge.emergency_stop": "zoar-agents-action-bridge-emergency-stop",
  "pairing.window_opened": "zoar-agents-action-pairing-window-opened",
  "pairing.window_closed": "zoar-agents-action-pairing-window-closed",
  "pairing.approved": "zoar-agents-action-pairing-approved",
  "pairing.denied": "zoar-agents-action-pairing-denied",
  "pairing.expired": "zoar-agents-action-pairing-expired",
  "pairing.stopped": "zoar-agents-action-pairing-stopped",
  "permission.granted": "zoar-agents-action-permission-granted",
  "permission.denied": "zoar-agents-action-permission-denied",
  "permission.expired": "zoar-agents-action-permission-expired",
  "permission.revoked": "zoar-agents-action-permission-revoked",
  "agent.disconnected": "zoar-agents-action-agent-disconnected",
  "agent.revoked_all": "zoar-agents-action-agent-revoked-all",
  "tool.zoar_status": "zoar-agents-action-tool-zoar-status",
  "tool.workspace_list": "zoar-agents-action-tool-workspace-list",
  "tool.folder_list": "zoar-agents-action-tool-folder-list",
  "tool.tab_list": "zoar-agents-action-tool-tab-list",
  "tool.tab_get": "zoar-agents-action-tool-tab-get",
  "tool.web_search": "zoar-agents-action-tool-web-search",
  "tool.tab_open": "zoar-agents-action-tool-tab-open",
  "tool.tab_switch": "zoar-agents-action-tool-tab-switch",
  "tool.tab_close": "zoar-agents-action-tool-tab-close",
  "tool.page_read": "zoar-agents-action-tool-page-read",
  "tool.page_search": "zoar-agents-action-tool-page-search",
  "tool.page_links": "zoar-agents-action-tool-page-links",
  "tool.page_screenshot": "zoar-agents-action-tool-page-screenshot",
  "tool.page_extract": "zoar-agents-action-tool-page-extract",
  "tool.page_scroll": "zoar-agents-action-tool-page-scroll",
  "tool.page_wait": "zoar-agents-action-tool-page-wait",
  "ipc.rejected": "zoar-agents-action-ipc-rejected",
});

const AUDIT_OUTCOME_L10N = Object.freeze({
  allowed: "zoar-agents-outcome-allowed",
  denied: "zoar-agents-outcome-denied",
  expired: "zoar-agents-outcome-expired",
  revoked: "zoar-agents-outcome-revoked",
  stopped: "zoar-agents-outcome-stopped",
});

const CAPABILITY_CHIP_L10N = Object.freeze({
  "workspaces.read": "zoar-agents-cap-workspaces",
  "folders.read": "zoar-agents-cap-folders",
  "tabs.read": "zoar-agents-cap-tabs",
  "metadata.workspaces.read": "zoar-agents-cap-workspaces",
  "metadata.folders.read": "zoar-agents-cap-folders",
  "metadata.tabs.read": "zoar-agents-cap-tabs",
  "research.web_search": "zoar-agents-cap-web-search",
  "research.tabs.manage": "zoar-agents-cap-tabs-manage",
  "research.page.read": "zoar-agents-cap-page-read",
  "research.page.screenshot": "zoar-agents-cap-page-screenshot",
});

function formatRemainingDuration(ms) {
  const totalSec = Math.max(0, Math.ceil((ms || 0) / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  if (mins > 0) {
    return `${mins}m ${String(secs).padStart(2, "0")}s`;
  }
  return `${secs}s`;
}

function formatAuditTime(ts) {
  try {
    const d = new Date(ts);
    return (
      String(d.getHours()).padStart(2, "0") +
      ":" +
      String(d.getMinutes()).padStart(2, "0") +
      ":" +
      String(d.getSeconds()).padStart(2, "0")
    );
  } catch {
    return "--:--:--";
  }
}

function el(doc, tag, className, l10nId, l10nArgs) {
  const node = doc.createElementNS(HTML_NS, tag);
  if (className) {
    node.className = className;
  }
  if (l10nId) {
    doc.l10n.setAttributes(node, l10nId, l10nArgs);
  }
  return node;
}

function iconEl(doc, name, extraClass = "") {
  const span = el(
    doc,
    "span",
    extraClass ? `zf-icon ${extraClass}` : "zf-icon"
  );
  span.dataset.icon = name;
  span.setAttribute("aria-hidden", "true");
  return span;
}

function formatSpacedShortcut(spec) {
  const display = formatShortcutForDisplay(spec);
  if (!display) {
    return "";
  }
  return display.includes("+") ? display.replace(/\+/g, " + ") : display;
}

export class FocusSettingsController {
  #window;
  #document;
  #root;
  #lifetime = null;
  #viewLifetime = null;
  #switcherLifetime = null;
  #captureLifetime = null;
  #route = { view: "overview", category: null, targetControlId: null };
  #lastCategoryId = null;
  #searchQuery = "";
  #searchActiveIndex = 0;
  #searchResults = [];
  #localizedSearchMap = new Map();
  #editingShortcut = null;
  #capturingShortcut = null;
  #refs = {};

  constructor(window, root) {
    this.#window = window;
    this.#document = window.document;
    this.#root = root;
  }

  init() {
    if (this.#lifetime) {
      return;
    }
    const win = this.#window;
    this.#lifetime = new win.AbortController();
    const { signal } = this.#lifetime;

    const stopPrefObs = observeZoarPreferences(() => this.#syncCurrentView());
    const stopThemeObs = observeThemeChanges(() => this.#syncCurrentView());
    const mediaQueries = [
      "(prefers-reduced-motion: reduce)",
      "(prefers-reduced-transparency: reduce)",
      "(prefers-contrast: more)",
      "(forced-colors: active)",
    ].map(q => win.matchMedia(q));
    const onMedia = () => this.#syncCurrentView();
    for (const mq of mediaQueries) {
      mq.addEventListener("change", onMedia, { signal });
    }

    const onRouteChange = () => {
      const next = parseFocusSettingsHash(win.location.hash);
      this.#applyRoute(next, { updateHistory: false });
    };
    win.addEventListener("hashchange", onRouteChange, { signal });
    win.addEventListener("popstate", onRouteChange, { signal });
    win.addEventListener("unload", () => this.destroy(), { once: true });

    signal.addEventListener(
      "abort",
      () => {
        stopPrefObs();
        stopThemeObs();
        this.#teardownView();
      },
      { once: true }
    );

    this.#loadLocalizedSearchStrings().catch(() => {});

    const initial = parseFocusSettingsHash(win.location.hash);
    if (win.location.hash && initial.view === "overview") {
      // Safe invalid-route fallback: normalize invalid hash cleanly without adding history junk.
      win.history.replaceState(initial, "", win.location.pathname || "about:zoar-settings");
    }
    this.#applyRoute(initial, { updateHistory: false });
  }

  destroy() {
    this.#lifetime?.abort();
    this.#lifetime = null;
  }

  #topChromeWindow() {
    return (
      this.#window.browsingContext?.topChromeWindow ??
      this.#window.windowRoot?.ownerGlobal ??
      null
    );
  }

  #openAdvancedFirefoxSettings() {
    const topWin = this.#topChromeWindow();
    if (topWin?.openPreferences) {
      topWin.openPreferences();
    } else {
      this.#window.open("about:preferences", "_blank");
    }
  }

  async #loadLocalizedSearchStrings() {
    const ids = new Set();
    for (const cat of FOCUS_SETTINGS_CATEGORIES) {
      ids.add(cat.titleId);
      ids.add(cat.descId);
    }
    for (const item of FOCUS_SETTINGS_ITEMS) {
      ids.add(item.titleId);
      ids.add(item.descId);
    }
    const idList = [...ids];
    const values = await this.#document.l10n.formatValues(
      idList.map(id => ({ id }))
    );
    if (!this.#lifetime || this.#lifetime.signal.aborted) {
      return;
    }
    const map = new Map();
    for (let i = 0; i < idList.length; i++) {
      if (values[i]) {
        map.set(idList[i], values[i]);
      }
    }
    this.#localizedSearchMap = map;
    if (this.#route.view === "overview" && this.#searchQuery) {
      this.#renderSearchResults();
    }
  }

  #navigate(view, category = null, targetControlId = null) {
    const nextRoute = Object.freeze({
      view,
      category: view === "category" ? category : null,
      targetControlId: view === "category" ? targetControlId : null,
    });
    this.#applyRoute(nextRoute, { updateHistory: true });
  }

  #applyRoute(nextRoute, { updateHistory }) {
    const win = this.#window;
    const prevRoute = this.#route;
    this.#route = nextRoute;
    if (nextRoute.view === "category" && nextRoute.category) {
      this.#lastCategoryId = nextRoute.category;
    }
    if (updateHistory) {
      const nextHash = buildFocusSettingsHash(
        nextRoute.view,
        nextRoute.category,
        nextRoute.targetControlId
      );
      const targetUrl = nextHash
        ? `about:zoar-settings${nextHash}`
        : "about:zoar-settings";
      if (win.location.hash !== nextHash) {
        win.history.pushState(nextRoute, "", targetUrl);
      }
    }
    this.#renderCurrentRoute(prevRoute);
  }

  #teardownView() {
    this.#stopCapture();
    this.#closeSwitcher(false);
    this.#viewLifetime?.abort();
    this.#viewLifetime = null;
    this.#editingShortcut = null;
    this.#refs = {};
  }

  #renderCurrentRoute(prevRoute) {
    this.#teardownView();
    this.#viewLifetime = new this.#window.AbortController();
    this.#root.textContent = "";

    if (this.#route.view === "category" && this.#route.category) {
      this.#renderCategoryDetail(this.#route.category);
      this.#syncCurrentView();
      if (this.#route.targetControlId) {
        this.#focusTargetControl(this.#route.targetControlId);
      } else {
        this.#refs.backBtn?.focus({ preventScroll: true });
      }
    } else {
      this.#renderOverview();
      this.#syncCurrentView();
      if (prevRoute?.view === "category" && this.#lastCategoryId) {
        const restoreBtn = this.#root.querySelector(
          `[data-focus-category="${this.#lastCategoryId}"]`
        );
        restoreBtn?.focus({ preventScroll: true });
      }
    }
  }

  #focusTargetControl(controlId) {
    const doc = this.#document;
    const target = doc.getElementById(controlId);
    if (!target) {
      return;
    }
    const row = target.closest(".zf-row, .zf-shortcut-item, .zf-a11y-list");
    if (row) {
      row.dataset.focusHighlight = "true";
      const reduced = this.#window.matchMedia(
        "(prefers-reduced-motion: reduce)"
      ).matches;
      row.scrollIntoView({
        behavior: reduced ? "instant" : "smooth",
        block: "center",
      });
    }
    target.focus({ preventScroll: true });
  }

  // =========================================================================
  // VIEW 1 — SETTINGS OVERVIEW (Centered, Minimal, Zero Permanent Sidebar)
  // =========================================================================
  #renderOverview() {
    const doc = this.#document;
    const { signal } = this.#viewLifetime;
    const view = el(doc, "section", "zf-view");
    view.id = "zoar-focus-overview";
    view.setAttribute("aria-labelledby", "zoar-focus-overview-title");

    // Header: official colored Hidden Path brand mark + "Settings." + "Pure Focus"
    const header = el(doc, "header", "zf-overview-header");
    const brandRow = el(doc, "div", "zf-overview-brand");
    const brandLogo = el(doc, "img", "zf-overview-logo");
    brandLogo.src = "chrome://branding/content/zoar-hidden-path-color.svg";
    brandLogo.alt = "";
    brandLogo.setAttribute("aria-hidden", "true");
    brandLogo.width = 40;
    brandLogo.height = 40;
    const brandText = el(doc, "div", "zf-overview-brand-text");
    const title = el(doc, "h1", "zf-overview-title", "zoar-focus-overview-title");
    title.id = "zoar-focus-overview-title";
    const tagline = el(
      doc,
      "p",
      "zf-overview-tagline",
      "zoar-focus-overview-tagline"
    );
    brandText.append(title, tagline);
    brandRow.append(brandLogo, brandText);
    header.append(brandRow);

    // Minimal local search field: "Find a setting..."
    const searchWrap = el(doc, "div", "zf-search-wrap");
    const searchIcon = iconEl(doc, "search", "zf-search-icon");
    const searchInput = el(doc, "input", "zf-search-input");
    searchInput.type = "text";
    searchInput.setAttribute("role", "searchbox");
    searchInput.id = "zoar-focus-search";
    searchInput.autocomplete = "off";
    searchInput.value = this.#searchQuery;
    doc.l10n.setAttributes(searchInput, "zoar-focus-search-input");

    const clearBtn = el(
      doc,
      "button",
      "zf-search-clear",
      "zoar-focus-search-clear"
    );
    clearBtn.type = "button";
    clearBtn.id = "zoar-focus-search-clear";
    clearBtn.hidden = !this.#searchQuery;
    clearBtn.append(iconEl(doc, "close"));
    clearBtn.addEventListener(
      "click",
      () => {
        this.#searchQuery = "";
        searchInput.value = "";
        clearBtn.hidden = true;
        this.#renderSearchResults();
        searchInput.focus({ preventScroll: true });
      },
      { signal }
    );

    searchInput.addEventListener(
      "input",
      () => {
        this.#searchQuery = searchInput.value;
        this.#searchActiveIndex = 0;
        clearBtn.hidden = !this.#searchQuery;
        this.#renderSearchResults();
      },
      { signal }
    );
    searchInput.addEventListener(
      "keydown",
      event => {
        if (event.isComposing) {
          return;
        }
        if (event.key === "Escape") {
          if (this.#searchQuery) {
            event.preventDefault();
            this.#searchQuery = "";
            searchInput.value = "";
            clearBtn.hidden = true;
            this.#renderSearchResults();
          }
          return;
        }
        if (!this.#searchResults.length) {
          return;
        }
        if (event.key === "ArrowDown") {
          event.preventDefault();
          this.#searchActiveIndex =
            (this.#searchActiveIndex + 1) % this.#searchResults.length;
          this.#updateSearchSelection();
        } else if (event.key === "ArrowUp") {
          event.preventDefault();
          this.#searchActiveIndex =
            (this.#searchActiveIndex - 1 + this.#searchResults.length) %
            this.#searchResults.length;
          this.#updateSearchSelection();
        } else if (event.key === "Enter") {
          event.preventDefault();
          const chosen = this.#searchResults[this.#searchActiveIndex];
          if (chosen) {
            this.#openSearchResult(chosen);
          }
        }
      },
      { signal }
    );

    searchWrap.append(searchIcon, searchInput, clearBtn);

    // Search Results Container (hidden when query is empty)
    const searchResults = el(doc, "div", "zf-search-results");
    searchResults.id = "zoar-focus-search-results";
    searchResults.setAttribute("role", "listbox");
    searchResults.hidden = true;

    // 2-Column Compact Category Grid (6 real categories only — no fake AI & Agents)
    const grid = el(doc, "nav", "zf-category-grid");
    grid.id = "zoar-focus-category-grid";
    doc.l10n.setAttributes(grid, "zoar-focus-categories-nav");
    for (const cat of FOCUS_SETTINGS_CATEGORIES) {
      const btn = el(doc, "button", "zf-category-item");
      btn.type = "button";
      btn.id = `zoar-focus-cat-${cat.id}`;
      btn.dataset.focusCategory = cat.id;
      const iconWrap = el(doc, "span", "zf-category-icon-wrap");
      iconWrap.append(iconEl(doc, cat.icon));
      const copy = el(doc, "span", "zf-category-copy");
      copy.append(
        el(doc, "span", "zf-category-title", cat.titleId),
        el(doc, "span", "zf-category-desc", cat.descId)
      );
      btn.append(iconWrap, copy, iconEl(doc, "forward", "zf-category-chevron"));
      btn.addEventListener(
        "click",
        () => this.#navigate("category", cat.id, null),
        { signal }
      );
      grid.append(btn);
    }

    // Subtle footer link: "Advanced Firefox settings"
    const footer = el(doc, "footer", "zf-overview-footer");
    const advancedBtn = el(doc, "button", "zf-text-link");
    advancedBtn.type = "button";
    advancedBtn.id = "zoar-focus-advanced-firefox";
    advancedBtn.append(
      el(doc, "span", null, "zoar-focus-advanced-firefox"),
      iconEl(doc, "forward", "zf-category-chevron")
    );
    advancedBtn.addEventListener(
      "click",
      () => this.#openAdvancedFirefoxSettings(),
      { signal }
    );
    footer.append(advancedBtn);

    view.append(header, searchWrap, searchResults, grid, footer);
    this.#root.append(view);

    this.#refs = {
      searchInput,
      clearBtn,
      searchResults,
      grid,
    };

    if (this.#searchQuery) {
      this.#renderSearchResults();
    }
  }

  #openSearchResult(result) {
    this.#searchQuery = "";
    this.#searchResults = [];
    this.#navigate("category", result.category, result.controlId);
  }

  #renderSearchResults() {
    const doc = this.#document;
    const { searchResults, grid } = this.#refs;
    if (!searchResults || !grid) {
      return;
    }
    const query = this.#searchQuery.trim();
    if (!query) {
      this.#searchResults = [];
      searchResults.textContent = "";
      searchResults.hidden = true;
      grid.hidden = false;
      return;
    }

    grid.hidden = true;
    searchResults.hidden = false;
    searchResults.textContent = "";

    const matches = searchFocusSettings(query, this.#localizedSearchMap);
    this.#searchResults = matches;
    this.#searchActiveIndex = Math.min(
      this.#searchActiveIndex,
      Math.max(0, matches.length - 1)
    );

    if (!matches.length) {
      const empty = el(doc, "p", "zf-search-empty", "zoar-focus-search-empty");
      empty.setAttribute("role", "status");
      searchResults.append(empty);
      return;
    }

    const { signal } = this.#viewLifetime;
    matches.forEach((item, index) => {
      const btn = el(doc, "button", "zf-search-result");
      btn.type = "button";
      btn.setAttribute("role", "option");
      btn.setAttribute(
        "aria-selected",
        String(index === this.#searchActiveIndex)
      );
      btn.dataset.searchResultId = item.id;
      const copy = el(doc, "span", "zf-search-result-copy");
      const crumb = el(doc, "span", "zf-search-result-crumb");
      crumb.textContent = item.categoryTitle;
      const title = el(doc, "span", "zf-search-result-title");
      title.textContent = item.title;
      const desc = el(doc, "span", "zf-search-result-desc");
      desc.textContent = item.desc;
      copy.append(crumb, title, desc);
      btn.append(copy, iconEl(doc, "forward", "zf-category-chevron"));
      btn.addEventListener("click", () => this.#openSearchResult(item), {
        signal,
      });
      searchResults.append(btn);
    });
  }

  #updateSearchSelection() {
    const options = this.#refs.searchResults?.querySelectorAll("[role='option']");
    if (!options) {
      return;
    }
    options.forEach((opt, i) => {
      opt.setAttribute("aria-selected", String(i === this.#searchActiveIndex));
    });
  }

  // =========================================================================
  // VIEW 2 — DEDICATED CATEGORY DETAIL ("One Page. One Context. One Focus.")
  // =========================================================================
  #renderCategoryDetail(categoryId) {
    const doc = this.#document;
    const { signal } = this.#viewLifetime;
    const category = FOCUS_SETTINGS_CATEGORIES.find(c => c.id === categoryId);
    if (!category) {
      this.#navigate("overview");
      return;
    }

    const view = el(doc, "section", "zf-view");
    view.id = `zoar-focus-detail-${category.id}`;
    view.dataset.focusDetail = category.id;
    view.setAttribute("aria-labelledby", "zoar-focus-detail-title");

    // Top bar: "<- Settings" (left) | "Appearance v" compact switcher (right)
    const topbar = el(doc, "nav", "zf-detail-topbar");
    doc.l10n.setAttributes(topbar, "zoar-focus-detail-nav");

    const backBtn = el(doc, "button", "zf-back-btn");
    backBtn.type = "button";
    backBtn.id = "zoar-focus-back";
    backBtn.append(
      iconEl(doc, "back"),
      el(doc, "span", null, "zoar-focus-back-settings")
    );
    backBtn.addEventListener("click", () => this.#navigate("overview"), {
      signal,
    });

    const switcherWrap = el(doc, "div", "zf-switcher-wrap");
    const switcherBtn = el(doc, "button", "zf-switcher-btn");
    switcherBtn.type = "button";
    switcherBtn.id = "zoar-focus-category-switcher";
    switcherBtn.setAttribute("aria-haspopup", "menu");
    switcherBtn.setAttribute("aria-expanded", "false");
    switcherBtn.setAttribute("aria-controls", "zoar-focus-switcher-menu");
    switcherBtn.append(
      el(doc, "span", null, category.titleId),
      iconEl(doc, "dropdown")
    );

    const switcherMenu = el(doc, "div", "zf-switcher-menu");
    switcherMenu.id = "zoar-focus-switcher-menu";
    switcherMenu.setAttribute("role", "menu");
    switcherMenu.hidden = true;

    for (const cat of FOCUS_SETTINGS_CATEGORIES) {
      const opt = el(doc, "button", "zf-switcher-item");
      opt.type = "button";
      opt.setAttribute("role", "menuitem");
      opt.dataset.switcherTarget = cat.id;
      if (cat.id === category.id) {
        opt.setAttribute("aria-current", "true");
      }
      opt.append(iconEl(doc, cat.icon), el(doc, "span", null, cat.titleId));
      opt.addEventListener(
        "click",
        () => {
          this.#closeSwitcher(false);
          if (cat.id !== category.id) {
            this.#navigate("category", cat.id, null);
          }
        },
        { signal }
      );
      switcherMenu.append(opt);
    }

    switcherBtn.addEventListener(
      "click",
      () => {
        if (switcherMenu.hidden) {
          this.#openSwitcher();
        } else {
          this.#closeSwitcher(true);
        }
      },
      { signal }
    );

    switcherWrap.append(switcherBtn, switcherMenu);
    topbar.append(backBtn, switcherWrap);

    // Category Header: 1 Lucide icon + Title + Short description + hairline divider
    const header = el(doc, "header", "zf-detail-header");
    const iconBox = el(doc, "span", "zf-detail-icon");
    iconBox.append(iconEl(doc, category.icon));
    const headCopy = el(doc, "div");
    const h1 = el(doc, "h1", "zf-detail-title", category.titleId);
    h1.id = "zoar-focus-detail-title";
    const desc = el(doc, "p", "zf-detail-desc", category.descId);
    headCopy.append(h1, desc);
    header.append(iconBox, headCopy);

    view.append(topbar, header);
    this.#refs = { backBtn, switcherBtn, switcherMenu };

    switch (category.id) {
      case "general":
        this.#buildGeneralDetail(view);
        break;
      case "appearance":
        this.#buildAppearanceDetail(view);
        break;
      case "navigation":
        this.#buildNavigationDetail(view);
        break;
      case "shortcuts":
        this.#buildShortcutsDetail(view);
        break;
      case "tabs-session":
        this.#buildTabsSessionDetail(view);
        break;
      case "ai-agents":
        this.#buildAiAgentsDetail(view);
        break;
      case "recovery":
        this.#buildRecoveryDetail(view);
        break;
    }

    this.#root.append(view);
  }

  #openSwitcher() {
    const { switcherBtn, switcherMenu } = this.#refs;
    if (!switcherBtn || !switcherMenu || !switcherMenu.hidden) {
      return;
    }
    this.#switcherLifetime?.abort();
    this.#switcherLifetime = new this.#window.AbortController();
    const { signal } = this.#switcherLifetime;

    switcherMenu.hidden = false;
    switcherBtn.setAttribute("aria-expanded", "true");
    const currentItem =
      switcherMenu.querySelector('[aria-current="true"]') ||
      switcherMenu.firstElementChild;
    currentItem?.focus({ preventScroll: true });

    const onOutside = event => {
      if (
        !switcherMenu.contains(event.target) &&
        !switcherBtn.contains(event.target)
      ) {
        this.#closeSwitcher(false);
      }
    };
    this.#document.addEventListener("pointerdown", onOutside, {
      signal,
      capture: true,
    });
    this.#document.addEventListener(
      "keydown",
      event => {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          this.#closeSwitcher(true);
        } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          const items = [...switcherMenu.querySelectorAll('[role="menuitem"]')];
          const idx = items.indexOf(this.#document.activeElement);
          if (items.length) {
            event.preventDefault();
            const delta = event.key === "ArrowDown" ? 1 : -1;
            const next = (idx + delta + items.length) % items.length;
            items[next].focus({ preventScroll: true });
          }
        }
      },
      { signal }
    );
  }

  #closeSwitcher(restoreFocus) {
    this.#switcherLifetime?.abort();
    this.#switcherLifetime = null;
    const { switcherBtn, switcherMenu } = this.#refs;
    if (switcherMenu) {
      switcherMenu.hidden = true;
    }
    if (switcherBtn) {
      switcherBtn.setAttribute("aria-expanded", "false");
      if (restoreFocus && !this.#window.closed) {
        switcherBtn.focus({ preventScroll: true });
      }
    }
  }

  #makeSwitchRow({ id, icon = null, labelId, descId, onChange }) {
    const doc = this.#document;
    const { signal } = this.#viewLifetime;
    const row = el(doc, "div", "zf-row");
    const lead = el(doc, "div", "zf-row-lead");
    if (icon) {
      lead.append(iconEl(doc, icon, "zf-row-icon"));
    }
    const copy = el(doc, "div", "zf-row-copy");
    const label = el(doc, "label", "zf-row-label", labelId);
    label.htmlFor = id;
    const desc = el(doc, "span", "zf-row-desc", descId);
    const note = el(doc, "span", "zf-row-note");
    note.hidden = true;
    copy.append(label, desc, note);
    lead.append(copy);

    const sw = el(doc, "span", "zf-switch");
    const input = el(doc, "input");
    input.type = "checkbox";
    input.setAttribute("role", "switch");
    input.id = id;
    input.addEventListener("change", event => onChange(input.checked, event), { signal });
    sw.append(input);

    row.append(lead, sw);
    return { row, input, note };
  }

  #showNotice(node, l10nId, tone = "info", l10nArgs = undefined) {
    if (!node) {
      return;
    }
    node.dataset.tone = tone;
    this.#document.l10n.setAttributes(node, l10nId, l10nArgs);
    node.hidden = false;
  }

  #hideNotice(node) {
    if (node) {
      node.hidden = true;
    }
  }

  // --- 1. GENERAL ---
  #buildGeneralDetail(view) {
    const doc = this.#document;
    const rows = el(doc, "div", "zf-rows");
    const master = this.#makeSwitchRow({
      id: "zoar-focus-pref-enabled",
      labelId: "zoar-settings-enable-label",
      descId: "zoar-settings-enable-desc",
      onChange: checked => {
        const res = setBoolPrefSafe(ZOAR_PREFS.ENABLED, checked);
        if (!res.ok) {
          this.#showNotice(
            this.#refs.generalNotice,
            "zoar-settings-err-locked",
            "error"
          );
        } else {
          this.#hideNotice(this.#refs.generalNotice);
        }
        this.#syncCurrentView();
      },
    });
    rows.append(master.row);

    const clockSound = this.#makeSwitchRow({
      id: "zoar-focus-pref-clock-sound",
      icon: "bell",
      labelId: "zoar-settings-clock-sound-label",
      descId: "zoar-settings-clock-sound-desc",
      onChange: checked => {
        const res = setBoolPrefSafe(ZOAR_PREFS.CLOCK_SOUND, checked);
        if (!res.ok) {
          this.#showNotice(
            this.#refs.generalNotice,
            "zoar-settings-err-locked",
            "error"
          );
        } else {
          this.#hideNotice(this.#refs.generalNotice);
        }
        this.#syncCurrentView();
      },
    });
    rows.append(clockSound.row);

    const restartNotice = el(
      doc,
      "p",
      "zf-notice",
      "zoar-settings-restart-required"
    );
    restartNotice.id = "zoar-focus-restart-notice";
    restartNotice.setAttribute("role", "status");
    restartNotice.hidden = true;

    const generalNotice = el(doc, "p", "zf-notice");
    generalNotice.setAttribute("role", "status");
    generalNotice.hidden = true;

    view.append(rows, restartNotice, generalNotice);

    const topWin = this.#topChromeWindow();
    const isPrivate = Boolean(
      topWin && PrivateBrowsingUtils.isWindowPrivate(topWin)
    );
    if (isPrivate) {
      const pbmNotice = el(
        doc,
        "p",
        "zf-notice",
        "zoar-settings-private-notice"
      );
      pbmNotice.id = "zoar-focus-private-notice";
      view.append(pbmNotice);
    }

    this.#refs.enabledInput = master.input;
    this.#refs.enabledNote = master.note;
    this.#refs.clockSoundInput = clockSound.input;
    this.#refs.restartNotice = restartNotice;
    this.#refs.generalNotice = generalNotice;
    this.#refs.isPrivateWindow = isPrivate;
  }

  // --- 5b. AI & AGENTS (M5-04) ---
  #buildAiAgentsDetail(view) {
    const doc = this.#document;
    const { signal } = this.#viewLifetime;
    const topWin = this.#topChromeWindow();
    const isPrivate = Boolean(
      topWin && PrivateBrowsingUtils.isWindowPrivate(topWin)
    );

    if (isPrivate) {
      const pbmNotice = el(
        doc,
        "p",
        "zf-notice",
        "zoar-mcp-bridge-private-blocked"
      );
      pbmNotice.id = "zoar-agents-private-notice";
      view.append(pbmNotice);
    }

    // 1. Emergency Stop control (synchronous kill-switch, zero silent reconnect)
    const stopCard = el(doc, "div", "zf-agents-stop-card");
    stopCard.id = "zoar-agents-stop-card";
    const stopCopy = el(doc, "div", "zf-row-copy");
    const stopLabel = el(
      doc,
      "span",
      "zf-row-label",
      "zoar-agents-emergency-stop-label"
    );
    const stopDesc = el(
      doc,
      "span",
      "zf-row-desc",
      "zoar-agents-emergency-stop-desc"
    );
    stopCopy.append(stopLabel, stopDesc);

    const stopBtn = el(
      doc,
      "button",
      "zf-btn zf-btn-danger",
      "zoar-agents-emergency-stop-btn"
    );
    stopBtn.type = "button";
    stopBtn.id = "zoar-agents-emergency-stop";
    stopBtn.addEventListener(
      "click",
      () => {
        ZoarMcpGateway.emergencyStop("user_emergency_stop");
        this.#showNotice(
          this.#refs.agentsNotice,
          "zoar-agents-emergency-stop-done",
          "ok"
        );
        this.#syncCurrentView();
      },
      { signal }
    );
    stopCard.append(stopCopy, stopBtn);

    const agentsNotice = el(doc, "p", "zf-notice");
    agentsNotice.id = "zoar-agents-notice";
    agentsNotice.setAttribute("role", "status");
    agentsNotice.setAttribute("aria-live", "polite");
    agentsNotice.hidden = true;

    const honestyNote = el(
      doc,
      "p",
      "zf-agents-honesty",
      "zoar-agents-revoke-honesty-note"
    );

    // 1b. Simplified Connect -> Approve -> Connected progress indicator
    const flowStrip = el(doc, "div", "zf-mcp-flow");
    flowStrip.id = "zoar-mcp-flow-strip";
    flowStrip.setAttribute("role", "list");
    const step1 = el(doc, "div", "zf-mcp-flow-step", "zoar-mcp-flow-step-1");
    step1.setAttribute("role", "listitem");
    const step2 = el(doc, "div", "zf-mcp-flow-step", "zoar-mcp-flow-step-2");
    step2.setAttribute("role", "listitem");
    const step3 = el(doc, "div", "zf-mcp-flow-step", "zoar-mcp-flow-step-3");
    step3.setAttribute("role", "listitem");
    flowStrip.append(step1, step2, step3);

    // 2. Local MCP Bridge & Simplified Connect controls
    const bridgeHeading = el(
      doc,
      "h2",
      "zf-subheading",
      "zoar-agents-section-bridge"
    );
    const mcpRows = el(doc, "div", "zf-rows");
    const mcpEnable = this.#makeSwitchRow({
      id: "zoar-focus-mcp-enabled",
      labelId: "zoar-mcp-bridge-enable-label",
      descId: "zoar-mcp-bridge-enable-desc",
      onChange: async (checked, event) => {
        const win = this.#topChromeWindow();
        if (isPrivate) {
          this.#syncCurrentView();
          return;
        }
        if (checked) {
          const res = await ZoarMcpGateway.enable({
            window: win,
            userConsent: event.isTrusted && win?.windowUtils.isHandlingUserInput,
          });
          if (!res.ok) {
            const errL10n =
              res.reason === "windows_mcp_disabled_pending_validation"
                ? "zoar-mcp-bridge-windows-pending"
                : "zoar-mcp-bridge-ineligible-profile";
            this.#showNotice(this.#refs.agentsNotice, errL10n, "error");
          } else {
            this.#hideNotice(this.#refs.agentsNotice);
          }
        } else {
          ZoarMcpGateway.disable("user_disabled");
        }
        this.#syncCurrentView();
      },
    });
    mcpRows.append(mcpEnable.row);

    const mcpPairRow = el(doc, "div", "zf-mcp-pair-row");
    mcpPairRow.id = "zoar-focus-mcp-pair-row";
    mcpPairRow.hidden = true;
    const pairCopy = el(doc, "div", "zf-row-copy");
    const pairLabel = el(
      doc,
      "span",
      "zf-row-label",
      "zoar-mcp-bridge-pair-label"
    );
    const pairDesc = el(
      doc,
      "span",
      "zf-row-desc",
      "zoar-mcp-bridge-pair-desc"
    );
    pairCopy.append(pairLabel, pairDesc);
    const pairActions = el(doc, "div", "zf-mcp-pair-actions");
    const pairBtn = el(doc, "button", "zf-btn", "zoar-mcp-bridge-pair-btn");
    pairBtn.type = "button";
    pairBtn.id = "zoar-focus-mcp-pair-btn";
    pairBtn.dataset.primary = "true";
    pairBtn.addEventListener(
      "click",
      async event => {
        const win = this.#topChromeWindow();
        const trusted = Boolean(
          event.isTrusted && win?.windowUtils.isHandlingUserInput
        );
        const res = await ZoarMcpGateway.startConnectFlow(win, {
          userConsent: trusted,
        });
        if (!res.ok) {
          const errL10n =
            res.reason === "windows_mcp_disabled_pending_validation"
              ? "zoar-mcp-bridge-windows-pending"
              : "zoar-mcp-bridge-ineligible-profile";
          this.#showNotice(this.#refs.agentsNotice, errL10n, "error");
        } else {
          const closeOwnedRequest = () => {
            if (ZoarMcpGateway.pairingService.getWindowState().generation === res.generation) {
              ZoarMcpGateway.closePairingWindow("CANCELLED", "Connection settings closed.");
            }
          };
          if (signal.aborted) {
            closeOwnedRequest();
          } else {
            signal.addEventListener("abort", closeOwnedRequest, { once: true });
          }
          this.#hideNotice(this.#refs.agentsNotice);
        }
        this.#syncCurrentView();
      },
      { signal }
    );
    const cancelPairBtn = el(
      doc,
      "button",
      "zf-btn",
      "zoar-mcp-bridge-cancel-pair-btn"
    );
    cancelPairBtn.type = "button";
    cancelPairBtn.id = "zoar-focus-mcp-cancel-pair-btn";
    cancelPairBtn.hidden = true;
    cancelPairBtn.addEventListener(
      "click",
      () => {
        ZoarMcpGateway.closePairingWindow(
          "USER_DENIED",
          "User closed the pairing window."
        );
        this.#syncCurrentView();
      },
      { signal }
    );
    const copyConfigBtn = el(doc, "button", "zf-btn", "zoar-mcp-bridge-copy-config");
    copyConfigBtn.type = "button";
    copyConfigBtn.id = "zoar-focus-mcp-copy-config";
    copyConfigBtn.hidden = true;
    copyConfigBtn.addEventListener("click", event => {
      const win = this.#topChromeWindow();
      if (!event.isTrusted || !win?.windowUtils.isHandlingUserInput) {
        return;
      }
      const config = ZoarMcpGateway.getStaticAgentConfiguration(win);
      if (config) {
        Cc["@mozilla.org/widget/clipboardhelper;1"].getService(Ci.nsIClipboardHelper).copyString(config);
        this.#showNotice(this.#refs.agentsNotice, "zoar-mcp-bridge-config-copied", "ok");
      }
    }, { signal });
    pairActions.append(pairBtn, copyConfigBtn, cancelPairBtn);
    mcpPairRow.append(pairCopy, pairActions);
    mcpRows.append(mcpPairRow);

    // 2b. Detected Local MCP Clients (Antigravity prioritized + Generic stdio)
    const clientsHeading = el(
      doc,
      "h2",
      "zf-subheading",
      "zoar-mcp-clients-heading"
    );
    const clientsDesc = el(
      doc,
      "p",
      "zf-agents-honesty",
      "zoar-mcp-clients-desc"
    );
    const clientsList = el(doc, "div", "zf-mcp-clients");
    clientsList.id = "zoar-mcp-clients-list";

    // 3. Connected Agents & Active Permissions
    const connectedHeading = el(
      doc,
      "h2",
      "zf-subheading",
      "zoar-agents-section-connected"
    );
    const agentsEmpty = el(doc, "p", "zf-agents-empty", "zoar-agents-empty");
    agentsEmpty.id = "zoar-agents-empty";

    const mcpAgentsBox = el(doc, "div", "zf-mcp-agents");
    mcpAgentsBox.id = "zoar-focus-mcp-agents";
    mcpAgentsBox.hidden = true;

    const mcpRevokeRow = el(doc, "div", "zf-mcp-actions");
    mcpRevokeRow.hidden = true;
    const revokeAllBtn = el(
      doc,
      "button",
      "zf-btn",
      "zoar-mcp-bridge-revoke-all"
    );
    revokeAllBtn.type = "button";
    revokeAllBtn.id = "zoar-focus-mcp-revoke-all";
    revokeAllBtn.addEventListener(
      "click",
      () => {
        ZoarMcpGateway.revokeAll();
        this.#syncCurrentView();
      },
      { signal }
    );
    mcpRevokeRow.append(revokeAllBtn);

    // 4. Bounded Redacted Local Activity Log
    const activitySection = el(doc, "section", "zf-agents-activity");
    activitySection.id = "zoar-agents-activity";
    const activityHeader = el(doc, "div", "zf-activity-header");
    const activityHeading = el(
      doc,
      "h2",
      "zf-subheading",
      "zoar-agents-activity-heading"
    );
    const activityMeta = el(doc, "div", "zf-activity-meta");
    const activityCount = el(doc, "span", "zf-activity-count");
    activityCount.id = "zoar-agents-activity-count";
    const clearActivityBtn = el(
      doc,
      "button",
      "zf-btn",
      "zoar-agents-activity-clear"
    );
    clearActivityBtn.type = "button";
    clearActivityBtn.id = "zoar-agents-clear-activity";
    clearActivityBtn.addEventListener(
      "click",
      () => {
        ZoarMcpGateway.clearActivityLog();
        this.#syncCurrentView();
      },
      { signal }
    );
    activityMeta.append(activityCount, clearActivityBtn);
    activityHeader.append(activityHeading, activityMeta);

    const activityPrivacy = el(
      doc,
      "p",
      "zf-agents-honesty",
      "zoar-agents-activity-privacy",
      { max: ZoarMcpGateway.auditLog.maxEntries }
    );
    const activityEmpty = el(
      doc,
      "p",
      "zf-agents-empty",
      "zoar-agents-activity-empty"
    );
    activityEmpty.id = "zoar-agents-activity-empty";
    const activityList = el(doc, "div", "zf-activity-list");
    activityList.id = "zoar-agents-activity-list";
    activityList.setAttribute("role", "list");
    activityList.hidden = true;

    activitySection.append(
      activityHeader,
      activityPrivacy,
      activityEmpty,
      activityList
    );

    view.append(
      stopCard,
      agentsNotice,
      honestyNote,
      flowStrip,
      bridgeHeading,
      mcpRows,
      clientsHeading,
      clientsDesc,
      clientsList,
      connectedHeading,
      agentsEmpty,
      mcpAgentsBox,
      mcpRevokeRow,
      activitySection
    );

    const unsubMcp = ZoarMcpGateway.subscribe(() => this.#syncCurrentView());
    signal.addEventListener("abort", unsubMcp, { once: true });

    // Live 1s expiry countdown ONLY while AI & Agents view is open and has active timers.
    const tickId = this.#window.setInterval(() => {
      if (this.#route.category !== "ai-agents") {
        return;
      }
      const st = ZoarMcpGateway.getUiState(this.#topChromeWindow());
      if (
        st.connectedAgents.length > 0 ||
        st.pendingPermissions.length > 0
      ) {
        this.#syncAiAgentsView();
      }
    }, 1000);
    signal.addEventListener(
      "abort",
      () => this.#window.clearInterval(tickId),
      { once: true }
    );

    this.#refs.isPrivateWindow = isPrivate;
    this.#refs.stopCard = stopCard;
    this.#refs.stopBtn = stopBtn;
    this.#refs.agentsNotice = agentsNotice;
    this.#refs.flowSteps = [step1, step2, step3];
    this.#refs.clientsHeading = clientsHeading;
    this.#refs.clientsDesc = clientsDesc;
    this.#refs.clientsList = clientsList;
    this.#refs.mcpEnableInput = mcpEnable.input;
    this.#refs.mcpEnableNote = mcpEnable.note;
    this.#refs.mcpPairRow = mcpPairRow;
    this.#refs.mcpPairBtn = pairBtn;
    this.#refs.mcpCopyConfigBtn = copyConfigBtn;
    this.#refs.mcpCancelPairBtn = cancelPairBtn;
    this.#refs.agentsEmpty = agentsEmpty;
    this.#refs.mcpAgentsBox = mcpAgentsBox;
    this.#refs.mcpRevokeRow = mcpRevokeRow;
    this.#refs.activityCount = activityCount;
    this.#refs.clearActivityBtn = clearActivityBtn;
    this.#refs.activityEmpty = activityEmpty;
    this.#refs.activityList = activityList;
    this.#refs.clientsRefreshPending = false;
    void this.#refreshDetectedClients();
  }

  async #refreshDetectedClients() {
    if (this.#refs.clientsRefreshPending || !this.#refs.clientsList) {
      return;
    }
    this.#refs.clientsRefreshPending = true;
    try {
      const topWin = this.#topChromeWindow();
      const clients = await ZoarMcpGateway.listDetectedClients(topWin);
      if (this.#route.category !== "ai-agents" || !this.#refs.clientsList) {
        return;
      }
      this.#refs.detectedClients = clients;
      this.#renderDetectedClients();
    } catch {
      // Ignore detection races during page teardown.
    } finally {
      this.#refs.clientsRefreshPending = false;
    }
  }

  #renderDetectedClients() {
    const list = this.#refs.clientsList;
    if (!list) {
      return;
    }
    const doc = this.#document;
    const { signal } = this.#viewLifetime;
    const topWin = this.#topChromeWindow();
    const mcpState = ZoarMcpGateway.getUiState(topWin);
    const eligible =
      !this.#refs.isPrivateWindow && Boolean(mcpState.eligibility?.eligible);
    const sidecarAvailable = Boolean(
      ZoarMcpGateway.getStaticAgentConfiguration(topWin)
    );

    const showClients = eligible && sidecarAvailable;
    const clients = this.#refs.detectedClients || [];
    // Show Antigravity always when sidecar is available, plus any other detected client.
    const visible = clients.filter(c => c.id === "antigravity" || c.detected);
    const renderKey = JSON.stringify({
      showClients,
      items: visible.map(c => [c.id, c.status, c.hasZoarEntry]),
    });
    if (this.#refs.lastClientsRenderKey === renderKey) {
      return;
    }
    this.#refs.lastClientsRenderKey = renderKey;

    if (this.#refs.clientsHeading) {
      this.#refs.clientsHeading.hidden = !showClients;
    }
    if (this.#refs.clientsDesc) {
      this.#refs.clientsDesc.hidden = !showClients;
    }
    list.hidden = !showClients;
    list.textContent = "";
    if (!showClients) {
      return;
    }

    for (const client of visible) {
      const row = el(doc, "div", "zf-mcp-client-row");
      row.dataset.clientId = client.id;

      const copy = el(doc, "div", "zf-row-copy");
      const header = el(doc, "div", "zf-mcp-client-header");
      const nameEl = el(doc, "span", "zf-row-label");
      nameEl.textContent = client.name;
      const pill = el(doc, "span", "zf-client-pill");
      pill.dataset.status = client.autoConfigureSupported
        ? client.status
        : "manual";
      const pillL10n = !client.autoConfigureSupported
        ? "zoar-mcp-client-status-manual"
        : client.status === "configured"
          ? "zoar-mcp-client-status-configured"
          : client.status === "needs_update"
            ? "zoar-mcp-client-status-update"
            : client.status === "config_error"
              ? "zoar-mcp-client-status-error"
              : "zoar-mcp-client-status-not-configured";
      doc.l10n.setAttributes(pill, pillL10n);
      header.append(nameEl, pill);

      const desc = el(doc, "span", "zf-row-desc", client.reloadGuidanceId);
      copy.append(header, desc);

      const actions = el(doc, "div", "zf-mcp-client-actions");
      if (client.autoConfigureSupported) {
        const cfgBtn = el(
          doc,
          "button",
          "zf-btn",
          client.status === "needs_update"
            ? "zoar-mcp-client-btn-update"
            : "zoar-mcp-client-btn-configure"
        );
        cfgBtn.type = "button";
        cfgBtn.dataset.configureClient = client.id;
        cfgBtn.disabled = client.status === "configured";
        if (client.id === "antigravity" && client.status !== "configured") {
          cfgBtn.dataset.primary = "true";
        }
        cfgBtn.addEventListener(
          "click",
          async event => {
            const win = this.#topChromeWindow();
            const trusted = Boolean(
              event.isTrusted && win?.windowUtils.isHandlingUserInput
            );
            const res = await ZoarMcpGateway.configureClient(client.id, win, {
              userConsent: trusted,
            });
            if (res.ok) {
              this.#showNotice(
                this.#refs.agentsNotice,
                "zoar-mcp-client-configured-done",
                "ok",
                { client: client.name, guidance: client.reloadGuidance }
              );
            } else {
              this.#showNotice(
                this.#refs.agentsNotice,
                "zoar-mcp-client-config-failed",
                "error",
                { client: client.name, reason: res.message || res.code }
              );
            }
            await this.#refreshDetectedClients();
          },
          { signal }
        );
        actions.append(cfgBtn);

        if (client.hasZoarEntry) {
          const rmBtn = el(doc, "button", "zf-btn", "zoar-mcp-client-btn-remove");
          rmBtn.type = "button";
          rmBtn.dataset.removeClient = client.id;
          rmBtn.addEventListener(
            "click",
            async event => {
              const win = this.#topChromeWindow();
              const trusted = Boolean(
                event.isTrusted && win?.windowUtils.isHandlingUserInput
              );
              const res = await ZoarMcpGateway.removeClientConfiguration(
                client.id,
                win,
                { userConsent: trusted }
              );
              if (res.ok) {
                this.#showNotice(
                  this.#refs.agentsNotice,
                  "zoar-mcp-client-removed-done",
                  "ok",
                  { client: client.name }
                );
              }
              await this.#refreshDetectedClients();
            },
            { signal }
          );
          actions.append(rmBtn);
        }
      } else if (client.id === "codex") {
        const copyCmdBtn = el(
          doc,
          "button",
          "zf-btn",
          "zoar-mcp-client-btn-copy-cmd"
        );
        copyCmdBtn.type = "button";
        copyCmdBtn.dataset.copyCodexCmd = "true";
        copyCmdBtn.addEventListener(
          "click",
          event => {
            const win = this.#topChromeWindow();
            if (!event.isTrusted || !win?.windowUtils.isHandlingUserInput) {
              return;
            }
            const parsed = JSON.parse(
              ZoarMcpGateway.getStaticAgentConfiguration(win) || "{}"
            );
            const entry = parsed?.mcpServers?.zoar;
            const cmd = buildCodexCliCommand({
              sidecarPath: entry?.args?.[0],
              endpointPath: entry?.env?.ZOAR_MCP_ENDPOINT,
            });
            if (cmd) {
              Cc["@mozilla.org/widget/clipboardhelper;1"]
                .getService(Ci.nsIClipboardHelper)
                .copyString(cmd);
              this.#showNotice(
                this.#refs.agentsNotice,
                "zoar-mcp-client-cmd-copied",
                "ok",
                { guidance: client.reloadGuidance }
              );
            }
          },
          { signal }
        );
        actions.append(copyCmdBtn);
      }

      row.append(copy, actions);
      list.append(row);
    }

    // Generic local stdio client row (always available for any MCP client)
    const genericRow = el(doc, "div", "zf-mcp-client-row");
    genericRow.dataset.clientId = "generic-stdio";
    const genericCopy = el(doc, "div", "zf-row-copy");
    const genericName = el(
      doc,
      "span",
      "zf-row-label",
      "zoar-mcp-client-generic-name"
    );
    const genericDesc = el(
      doc,
      "span",
      "zf-row-desc",
      "zoar-mcp-client-generic-desc"
    );
    genericCopy.append(genericName, genericDesc);
    const genericBtn = el(
      doc,
      "button",
      "zf-btn",
      "zoar-mcp-bridge-copy-config"
    );
    genericBtn.type = "button";
    genericBtn.id = "zoar-focus-mcp-copy-static-config";
    genericBtn.addEventListener(
      "click",
      event => {
        const win = this.#topChromeWindow();
        if (!event.isTrusted || !win?.windowUtils.isHandlingUserInput) {
          return;
        }
        const config = ZoarMcpGateway.getStaticAgentConfiguration(win);
        if (config) {
          Cc["@mozilla.org/widget/clipboardhelper;1"]
            .getService(Ci.nsIClipboardHelper)
            .copyString(config);
          this.#showNotice(
            this.#refs.agentsNotice,
            "zoar-mcp-bridge-config-copied",
            "ok"
          );
        }
      },
      { signal }
    );
    genericRow.append(genericCopy, genericBtn);
    list.append(genericRow);
  }

  // --- 2. APPEARANCE ---
  #buildAppearanceDetail(view) {
    const doc = this.#document;
    const { signal } = this.#viewLifetime;

    const themeHeading = el(
      doc,
      "h2",
      "zf-subheading",
      "zoar-focus-appearance-theme-title"
    );
    themeHeading.id = "zoar-focus-appearance-theme-heading";
    const themeGrid = el(doc, "div", "zf-theme-grid");
    themeGrid.setAttribute("role", "radiogroup");
    themeGrid.setAttribute("aria-labelledby", themeHeading.id);

    this.#refs.themeCards = {};
    for (const mode of ["system", "light", "dark"]) {
      const card = el(doc, "button", "zf-theme-card");
      card.type = "button";
      card.id = `zoar-focus-theme-${mode}`;
      card.setAttribute("role", "radio");
      card.setAttribute("aria-checked", "false");
      card.dataset.themeMode = mode;

      // Lightweight visual preview of simplified Zoar chrome with Black Flex Island
      const preview = el(doc, "span", "zf-theme-preview");
      preview.dataset.mode = mode;
      preview.setAttribute("aria-hidden", "true");
      const bar = el(doc, "span", "zf-preview-bar");
      bar.append(el(doc, "span", "zf-preview-island"));
      const body = el(doc, "span", "zf-preview-body");
      body.append(
        el(doc, "span", "zf-preview-line"),
        el(doc, "span", "zf-preview-line zf-preview-line-short")
      );
      preview.append(bar, body);

      const foot = el(doc, "span", "zf-theme-card-foot");
      foot.append(
        el(doc, "span", null, `zoar-settings-theme-${mode}`),
        el(doc, "span", "zf-theme-dot")
      );

      card.append(preview, foot);
      card.addEventListener(
        "click",
        async () => {
          const res = await applyThemeMode(mode);
          if (!res.ok) {
            this.#showNotice(
              this.#refs.appearanceNotice,
              res.reason === "locked"
                ? "zoar-settings-err-locked"
                : "zoar-settings-theme-err",
              "error"
            );
          } else {
            this.#showNotice(
              this.#refs.appearanceNotice,
              "zoar-settings-theme-applied",
              "ok"
            );
          }
          this.#syncCurrentView();
        },
        { signal }
      );
      themeGrid.append(card);
      this.#refs.themeCards[mode] = card;
    }

    const customNotice = el(
      doc,
      "p",
      "zf-notice",
      "zoar-settings-theme-custom-note"
    );
    customNotice.hidden = true;

    const appearanceNotice = el(doc, "p", "zf-notice");
    appearanceNotice.id = "zoar-focus-appearance-status";
    appearanceNotice.setAttribute("role", "status");
    appearanceNotice.hidden = true;

    const a11yHeading = el(
      doc,
      "h2",
      "zf-subheading",
      "zoar-focus-appearance-a11y-title"
    );
    const a11yList = el(doc, "div", "zf-a11y-list");
    a11yList.id = "zoar-focus-a11y-status";
    a11yList.tabIndex = -1;

    this.#refs.a11yPills = {};
    const a11yRows = [
      ["reducedMotion", "zoar-focus-a11y-label-motion"],
      ["reducedTransparency", "zoar-focus-a11y-label-transparency"],
      ["highContrast", "zoar-focus-a11y-label-contrast"],
      ["forcedColors", "zoar-focus-a11y-label-forced"],
      ["rtl", "zoar-focus-a11y-label-direction"],
    ];
    for (const [key, labelId] of a11yRows) {
      const row = el(doc, "div", "zf-a11y-row");
      const label = el(doc, "span", null, labelId);
      const pill = el(doc, "span", "zf-a11y-pill");
      pill.dataset.a11yKey = key;
      row.append(label, pill);
      a11yList.append(row);
      this.#refs.a11yPills[key] = pill;
    }

    const details = el(doc, "details", "zf-disclosure");
    details.append(
      el(doc, "summary", null, "zoar-focus-appearance-details-summary"),
      el(doc, "p", null, "zoar-focus-appearance-details-body")
    );

    view.append(
      themeHeading,
      themeGrid,
      customNotice,
      appearanceNotice,
      a11yHeading,
      a11yList,
      details
    );
    this.#refs.customThemeNotice = customNotice;
    this.#refs.appearanceNotice = appearanceNotice;
  }

  // --- 3. NAVIGATION ---
  #buildNavigationDetail(view) {
    const doc = this.#document;
    const rows = el(doc, "div", "zf-rows");
    this.#refs.navInputs = {};
    this.#refs.navNotes = {};

    for (const item of NAV_ITEMS) {
      const rowObj = this.#makeSwitchRow({
        id: `zoar-focus-pref-nav-${item.key}`,
        icon: item.icon,
        labelId: item.labelId,
        descId: item.descId,
        onChange: checked => {
          const res = setBoolPrefSafe(item.pref, checked);
          if (!res.ok) {
            this.#showNotice(
              this.#refs.navNotice,
              "zoar-settings-err-locked",
              "error"
            );
          } else {
            this.#hideNotice(this.#refs.navNotice);
          }
          this.#syncCurrentView();
        },
      });
      this.#refs.navInputs[item.key] = rowObj.input;
      this.#refs.navNotes[item.key] = rowObj.note;
      rows.append(rowObj.row);
    }

    const navNotice = el(doc, "p", "zf-notice");
    navNotice.setAttribute("role", "status");
    navNotice.hidden = true;
    this.#refs.navNotice = navNotice;

    view.append(rows, navNotice);
  }

  // --- 4. SHORTCUTS ---
  #buildShortcutsDetail(view) {
    const doc = this.#document;
    const { signal } = this.#viewLifetime;
    const rows = el(doc, "div", "zf-rows");
    this.#refs.shortcutRows = {};

    for (const actionId of ZOAR_SHORTCUT_ACTION_IDS) {
      const item = el(doc, "div", "zf-shortcut-item");
      item.dataset.shortcutAction = actionId;

      const main = el(doc, "div", "zf-shortcut-main");
      const copy = el(doc, "div", "zf-row-copy");
      copy.append(
        el(doc, "span", "zf-row-label", `zoar-settings-shortcut-${actionId}`),
        el(
          doc,
          "span",
          "zf-row-desc",
          `zoar-settings-shortcut-${actionId}-desc`
        )
      );

      const right = el(doc, "div", "zf-shortcut-right");
      const kbd = el(doc, "kbd", "zf-kbd");
      kbd.id = `zoar-focus-shortcut-value-${actionId}`;

      const editBtn = el(doc, "button", "zf-btn", "zoar-focus-shortcut-edit");
      editBtn.type = "button";
      editBtn.id = `zoar-focus-shortcut-edit-${actionId}`;
      editBtn.setAttribute("aria-expanded", "false");
      editBtn.addEventListener(
        "click",
        () => {
          if (this.#editingShortcut === actionId) {
            this.#closeShortcutEditor();
          } else {
            this.#openShortcutEditor(actionId);
          }
        },
        { signal }
      );

      right.append(kbd, editBtn);
      main.append(copy, right);

      // Contextual editor — only visible when Edit is clicked!
      const editor = el(doc, "div", "zf-shortcut-editor");
      editor.id = `zoar-focus-shortcut-editor-${actionId}`;
      editor.hidden = true;

      const captureBtn = el(
        doc,
        "button",
        "zf-btn",
        "zoar-settings-shortcut-change"
      );
      captureBtn.type = "button";
      captureBtn.id = `zoar-focus-shortcut-capture-${actionId}`;
      captureBtn.addEventListener(
        "click",
        () => {
          if (this.#capturingShortcut === actionId) {
            this.#stopCapture();
            this.#showNotice(
              this.#refs.shortcutNotice,
              "zoar-settings-shortcut-cancelled",
              "info"
            );
          } else {
            this.#startCapture(actionId);
          }
        },
        { signal }
      );

      const disableBtn = el(
        doc,
        "button",
        "zf-btn",
        "zoar-settings-shortcut-disable"
      );
      disableBtn.type = "button";
      disableBtn.id = `zoar-focus-shortcut-disable-${actionId}`;
      disableBtn.addEventListener(
        "click",
        () => {
          this.#stopCapture();
          const res = saveShortcutAssignment(actionId, "", {
            win: this.#topChromeWindow(),
          });
          this.#showNotice(
            this.#refs.shortcutNotice,
            res.ok
              ? "zoar-settings-shortcut-disabled-done"
              : SHORTCUT_ERROR_L10N[res.reason] ||
                  "zoar-settings-shortcut-err-invalid",
            res.ok ? "ok" : "error"
          );
          this.#syncCurrentView();
        },
        { signal }
      );

      const resetBtn = el(
        doc,
        "button",
        "zf-btn",
        "zoar-settings-shortcut-reset"
      );
      resetBtn.type = "button";
      resetBtn.id = `zoar-focus-shortcut-reset-${actionId}`;
      resetBtn.addEventListener(
        "click",
        () => {
          this.#stopCapture();
          const res = resetSingleShortcut(actionId);
          this.#showNotice(
            this.#refs.shortcutNotice,
            res.ok
              ? "zoar-settings-shortcut-saved"
              : "zoar-settings-err-locked",
            res.ok ? "ok" : "error"
          );
          this.#syncCurrentView();
        },
        { signal }
      );

      const doneBtn = el(doc, "button", "zf-btn", "zoar-focus-shortcut-done");
      doneBtn.type = "button";
      doneBtn.addEventListener("click", () => this.#closeShortcutEditor(), {
        signal,
      });

      editor.append(captureBtn, disableBtn, resetBtn, doneBtn);
      item.append(main, editor);
      rows.append(item);

      this.#refs.shortcutRows[actionId] = {
        kbd,
        editBtn,
        editor,
        captureBtn,
        disableBtn,
        resetBtn,
      };
    }

    const shortcutNotice = el(doc, "p", "zf-notice");
    shortcutNotice.id = "zoar-focus-shortcut-status";
    shortcutNotice.setAttribute("role", "status");
    shortcutNotice.setAttribute("aria-live", "polite");
    shortcutNotice.hidden = true;
    this.#refs.shortcutNotice = shortcutNotice;

    const footer = el(doc, "div", "zf-shortcut-footer");
    const resetAllBtn = el(
      doc,
      "button",
      "zf-btn",
      "zoar-settings-shortcuts-reset-all"
    );
    resetAllBtn.type = "button";
    resetAllBtn.id = "zoar-focus-shortcuts-reset-all";
    resetAllBtn.addEventListener(
      "click",
      () => {
        this.#stopCapture();
        const res = resetShortcutDefaults();
        this.#showNotice(
          this.#refs.shortcutNotice,
          res.ok
            ? "zoar-settings-shortcuts-reset-done"
            : "zoar-settings-err-locked",
          res.ok ? "ok" : "error"
        );
        this.#syncCurrentView();
      },
      { signal }
    );
    footer.append(resetAllBtn);

    const details = el(doc, "details", "zf-disclosure");
    details.append(
      el(doc, "summary", null, "zoar-focus-shortcuts-details-summary"),
      el(doc, "p", null, "zoar-settings-shortcuts-limitations")
    );

    view.append(rows, shortcutNotice, footer, details);
  }

  #openShortcutEditor(actionId) {
    this.#closeShortcutEditor();
    const row = this.#refs.shortcutRows?.[actionId];
    if (!row) {
      return;
    }
    this.#editingShortcut = actionId;
    row.editor.hidden = false;
    row.editBtn.setAttribute("aria-expanded", "true");
    this.#startCapture(actionId);
  }

  #closeShortcutEditor() {
    this.#stopCapture();
    if (!this.#editingShortcut) {
      return;
    }
    const prev = this.#editingShortcut;
    this.#editingShortcut = null;
    const row = this.#refs.shortcutRows?.[prev];
    if (row) {
      row.editor.hidden = true;
      row.editBtn.setAttribute("aria-expanded", "false");
      row.editBtn.focus({ preventScroll: true });
    }
  }

  #startCapture(actionId) {
    this.#stopCapture();
    const row = this.#refs.shortcutRows?.[actionId];
    if (!row) {
      return;
    }
    this.#capturingShortcut = actionId;
    this.#captureLifetime = new this.#window.AbortController();
    const { signal } = this.#captureLifetime;
    row.captureBtn.dataset.capturing = "true";
    row.captureBtn.dataset.zoarShortcutCapture = "true";
    this.#document.l10n.setAttributes(
      row.captureBtn,
      "zoar-settings-shortcut-listening"
    );
    this.#showNotice(
      this.#refs.shortcutNotice,
      "zoar-settings-shortcut-prompt",
      "info"
    );
    row.captureBtn.focus({ preventScroll: true });

    const onKeyDown = event => {
      const captured = captureShortcutFromEvent(event);
      if (captured.kind === "ignore" || captured.kind === "modifier-only") {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      if (captured.kind === "cancel") {
        this.#stopCapture();
        this.#showNotice(
          this.#refs.shortcutNotice,
          "zoar-settings-shortcut-cancelled",
          "info"
        );
        return;
      }
      if (captured.kind === "clear") {
        this.#stopCapture();
        const res = saveShortcutAssignment(actionId, "", {
          win: this.#topChromeWindow(),
        });
        this.#showNotice(
          this.#refs.shortcutNotice,
          res.ok
            ? "zoar-settings-shortcut-disabled-done"
            : "zoar-settings-err-locked",
          res.ok ? "ok" : "error"
        );
        this.#syncCurrentView();
        return;
      }
      if (captured.kind === "invalid") {
        this.#showNotice(
          this.#refs.shortcutNotice,
          SHORTCUT_ERROR_L10N[captured.reason] ||
            "zoar-settings-shortcut-err-invalid",
          "error"
        );
        return;
      }
      const res = saveShortcutAssignment(actionId, captured.spec, {
        win: this.#topChromeWindow(),
      });
      if (!res.ok) {
        this.#showNotice(
          this.#refs.shortcutNotice,
          SHORTCUT_ERROR_L10N[res.reason] ||
            "zoar-settings-shortcut-err-invalid",
          "error"
        );
        return;
      }
      this.#stopCapture();
      this.#showNotice(
        this.#refs.shortcutNotice,
        "zoar-settings-shortcut-saved",
        "ok"
      );
      this.#syncCurrentView();
    };

    row.captureBtn.addEventListener("keydown", onKeyDown, { signal });
    row.captureBtn.addEventListener("blur", () => this.#stopCapture(), {
      signal,
    });
  }

  #stopCapture() {
    if (!this.#capturingShortcut) {
      return;
    }
    const actionId = this.#capturingShortcut;
    this.#capturingShortcut = null;
    this.#captureLifetime?.abort();
    this.#captureLifetime = null;
    const row = this.#refs.shortcutRows?.[actionId];
    if (row) {
      delete row.captureBtn.dataset.capturing;
      delete row.captureBtn.dataset.zoarShortcutCapture;
      this.#document.l10n.setAttributes(
        row.captureBtn,
        "zoar-settings-shortcut-change"
      );
    }
  }

  // --- 5. TABS & SESSION ---
  #buildTabsSessionDetail(view) {
    const doc = this.#document;
    const rows = el(doc, "div", "zf-rows");

    const restorePrev = this.#makeSwitchRow({
      id: "zoar-focus-pref-restore-session",
      labelId: "zoar-settings-session-restore-prev",
      descId: "zoar-settings-session-restore-prev-desc",
      onChange: checked => {
        const res = setRestorePreviousSession(checked);
        if (!res.ok) {
          this.#showNotice(
            this.#refs.sessionNotice,
            "zoar-settings-err-locked",
            "error"
          );
        } else {
          this.#hideNotice(this.#refs.sessionNotice);
        }
        this.#syncCurrentView();
      },
    });
    const onDemand = this.#makeSwitchRow({
      id: "zoar-focus-pref-restore-on-demand",
      labelId: "zoar-settings-session-on-demand",
      descId: "zoar-settings-session-on-demand-desc",
      onChange: checked => {
        const res = setRestoreOnDemand(checked);
        if (!res.ok) {
          this.#showNotice(
            this.#refs.sessionNotice,
            "zoar-settings-err-locked",
            "error"
          );
        } else {
          this.#hideNotice(this.#refs.sessionNotice);
        }
        this.#syncCurrentView();
      },
    });
    const pinnedOnDemand = this.#makeSwitchRow({
      id: "zoar-focus-pref-restore-pinned-on-demand",
      labelId: "zoar-settings-session-pinned-on-demand",
      descId: "zoar-settings-session-pinned-on-demand-desc",
      onChange: checked => {
        const res = setRestorePinnedTabsOnDemand(checked);
        if (!res.ok) {
          this.#showNotice(
            this.#refs.sessionNotice,
            "zoar-settings-err-locked",
            "error"
          );
        } else {
          this.#showNotice(
            this.#refs.sessionNotice,
            "zoar-settings-session-restart-note",
            "ok"
          );
        }
        this.#syncCurrentView();
      },
    });

    rows.append(restorePrev.row, onDemand.row, pinnedOnDemand.row);

    const sessionNotice = el(doc, "p", "zf-notice");
    sessionNotice.id = "zoar-focus-session-status";
    sessionNotice.setAttribute("role", "status");
    sessionNotice.hidden = true;

    const details = el(doc, "details", "zf-disclosure");
    details.append(
      el(doc, "summary", null, "zoar-focus-session-details-summary"),
      el(doc, "p", null, "zoar-focus-session-details-body")
    );

    view.append(rows, sessionNotice, details);

    this.#refs.sessionInputs = {
      restorePreviousSession: restorePrev.input,
      restoreOnDemand: onDemand.input,
      restorePinnedTabsOnDemand: pinnedOnDemand.input,
    };
    this.#refs.sessionNotice = sessionNotice;
  }

  // --- 6. RECOVERY ---
  #buildRecoveryDetail(view) {
    const doc = this.#document;
    const { signal } = this.#viewLifetime;
    const rows = el(doc, "div", "zf-rows");

    const addActionRow = ({ id, labelId, descId, btnId, primary, onClick }) => {
      const row = el(doc, "div", "zf-row");
      const lead = el(doc, "div", "zf-row-lead");
      const copy = el(doc, "div", "zf-row-copy");
      copy.append(
        el(doc, "span", "zf-row-label", labelId),
        el(doc, "span", "zf-row-desc", descId)
      );
      lead.append(copy);

      const btn = el(doc, "button", "zf-btn", btnId);
      btn.type = "button";
      btn.id = id;
      if (primary) {
        btn.dataset.primary = "true";
      }
      btn.addEventListener("click", onClick, { signal });
      row.append(lead, btn);
      rows.append(row);
    };

    addActionRow({
      id: "zoar-focus-recovery-native-nav",
      labelId: "zoar-settings-recovery-native",
      descId: "zoar-focus-recovery-native-desc",
      btnId: "zoar-focus-recovery-native-btn",
      primary: true,
      onClick: () => {
        const res = restoreNativeNavigation();
        this.#showNotice(
          this.#refs.recoveryNotice,
          res.ok
            ? "zoar-settings-recovery-native-done"
            : "zoar-settings-err-locked",
          res.ok ? "ok" : "error"
        );
      },
    });

    addActionRow({
      id: "zoar-focus-recovery-zoar-defaults",
      labelId: "zoar-settings-recovery-defaults",
      descId: "zoar-focus-recovery-defaults-desc",
      btnId: "zoar-focus-recovery-defaults-btn",
      primary: false,
      onClick: () => {
        const res = enableZoarNavigationDefaults();
        this.#showNotice(
          this.#refs.recoveryNotice,
          res.ok
            ? "zoar-settings-recovery-defaults-done"
            : "zoar-settings-err-locked",
          res.ok ? "ok" : "error"
        );
      },
    });

    addActionRow({
      id: "zoar-focus-recovery-shortcuts",
      labelId: "zoar-settings-recovery-shortcuts",
      descId: "zoar-focus-recovery-shortcuts-desc",
      btnId: "zoar-settings-shortcut-reset",
      primary: false,
      onClick: () => {
        const res = resetShortcutDefaults();
        this.#showNotice(
          this.#refs.recoveryNotice,
          res.ok
            ? "zoar-settings-shortcuts-reset-done"
            : "zoar-settings-err-locked",
          res.ok ? "ok" : "error"
        );
      },
    });

    addActionRow({
      id: "zoar-focus-recovery-theme",
      labelId: "zoar-settings-recovery-theme",
      descId: "zoar-focus-recovery-theme-desc",
      btnId: "zoar-settings-shortcut-reset",
      primary: false,
      onClick: async () => {
        const res = await resetAppearanceDefaults();
        this.#showNotice(
          this.#refs.recoveryNotice,
          res.ok
            ? "zoar-settings-recovery-theme-done"
            : "zoar-settings-theme-err",
          res.ok ? "ok" : "error"
        );
      },
    });

    const recoveryNotice = el(doc, "p", "zf-notice");
    recoveryNotice.id = "zoar-focus-recovery-status";
    recoveryNotice.setAttribute("role", "status");
    recoveryNotice.hidden = true;
    this.#refs.recoveryNotice = recoveryNotice;

    const footer = el(doc, "footer", "zf-overview-footer");
    const advancedBtn = el(doc, "button", "zf-text-link");
    advancedBtn.type = "button";
    advancedBtn.id = "zoar-focus-recovery-advanced";
    advancedBtn.append(
      el(doc, "span", null, "zoar-focus-advanced-firefox"),
      iconEl(doc, "forward", "zf-category-chevron")
    );
    advancedBtn.addEventListener(
      "click",
      () => this.#openAdvancedFirefoxSettings(),
      { signal }
    );
    footer.append(advancedBtn);

    view.append(rows, recoveryNotice, footer);
  }

  // =========================================================================
  // LIVE STATE SYNC
  // =========================================================================
  #syncCurrentView() {
    if (!this.#lifetime || this.#window.closed) {
      return;
    }
    const doc = this.#document;

    if (this.#route.category === "general" && this.#refs.enabledInput) {
      const master = getMasterZoarState();
      this.#refs.enabledInput.checked = master.saved;
      this.#refs.enabledInput.disabled = master.locked;
      this.#refs.enabledNote.hidden = false;
      doc.l10n.setAttributes(
        this.#refs.enabledNote,
        master.active
          ? "zoar-settings-runtime-active"
          : "zoar-settings-runtime-inactive"
      );
      this.#refs.restartNotice.hidden = !master.restartRequired;
      if (this.#refs.clockSoundInput) {
        this.#refs.clockSoundInput.checked = readBoolPref(
          ZOAR_PREFS.CLOCK_SOUND,
          true
        );
        this.#refs.clockSoundInput.disabled = isPrefLocked(
          ZOAR_PREFS.CLOCK_SOUND
        );
      }
    }

    if (this.#route.category === "ai-agents" && this.#refs.mcpEnableInput) {
      this.#syncAiAgentsView();
    }

    if (this.#route.category === "appearance" && this.#refs.themeCards) {
      const theme = getThemeState();
      for (const [mode, card] of Object.entries(this.#refs.themeCards)) {
        card.setAttribute("aria-checked", String(theme.mode === mode));
        card.disabled = theme.locked;
      }
      this.#refs.customThemeNotice.hidden = theme.isSupported;

      const status = getAccessibilityStatus(this.#window);
      const labels = {
        reducedMotion: status.reducedMotion
          ? "zoar-focus-a11y-val-reduced"
          : "zoar-focus-a11y-val-standard",
        reducedTransparency: status.reducedTransparency
          ? "zoar-focus-a11y-val-solid"
          : "zoar-focus-a11y-val-glass",
        highContrast: status.highContrast
          ? "zoar-focus-a11y-val-active"
          : "zoar-focus-a11y-val-standard",
        forcedColors: status.forcedColors
          ? "zoar-focus-a11y-val-active"
          : "zoar-focus-a11y-val-off",
        rtl: status.rtl ? "zoar-focus-a11y-val-rtl" : "zoar-focus-a11y-val-ltr",
      };
      for (const [key, l10nId] of Object.entries(labels)) {
        const pill = this.#refs.a11yPills?.[key];
        if (pill) {
          pill.dataset.active = String(Boolean(status[key]));
          doc.l10n.setAttributes(pill, l10nId);
        }
      }
    }

    if (this.#route.category === "navigation" && this.#refs.navInputs) {
      const nav = resolveNavigationState();
      for (const item of NAV_ITEMS) {
        const input = this.#refs.navInputs[item.key];
        const note = this.#refs.navNotes[item.key];
        input.checked = nav.raw[item.key];
        input.disabled = nav.locked[item.key];
        if (item.key === "zeroTab" && nav.dependencies.zeroTabBlocked) {
          doc.l10n.setAttributes(note, "zoar-settings-dep-zero-tab");
          note.hidden = false;
        } else if (
          item.key === "commandCenter" &&
          nav.dependencies.commandCenterBlocked
        ) {
          doc.l10n.setAttributes(note, "zoar-settings-dep-command-center");
          note.hidden = false;
        } else {
          note.hidden = true;
        }
      }
    }

    if (this.#route.category === "shortcuts" && this.#refs.shortcutRows) {
      const configured = readConfiguredShortcuts();
      for (const actionId of ZOAR_SHORTCUT_ACTION_IDS) {
        const row = this.#refs.shortcutRows[actionId];
        const action = ZOAR_SHORTCUT_ACTIONS[actionId];
        const spec = configured[actionId];
        const locked = isPrefLocked(action.pref);
        if (spec) {
          row.kbd.removeAttribute("data-l10n-id");
          row.kbd.textContent = formatSpacedShortcut(spec);
          row.kbd.dataset.disabled = "false";
        } else {
          doc.l10n.setAttributes(row.kbd, "zoar-settings-shortcut-disabled");
          row.kbd.dataset.disabled = "true";
        }
        row.editBtn.disabled = locked;
        row.captureBtn.disabled = locked;
        row.disableBtn.disabled = locked || !spec;
        row.resetBtn.disabled = locked || spec === action.defaultSpec;
      }
    }

    if (this.#route.category === "tabs-session" && this.#refs.sessionInputs) {
      const session = getSessionRestoreState();
      this.#refs.sessionInputs.restorePreviousSession.checked =
        session.restorePreviousSession;
      this.#refs.sessionInputs.restorePreviousSession.disabled =
        session.locked.restorePreviousSession;
      this.#refs.sessionInputs.restoreOnDemand.checked = session.restoreOnDemand;
      this.#refs.sessionInputs.restoreOnDemand.disabled =
        session.locked.restoreOnDemand;
      this.#refs.sessionInputs.restorePinnedTabsOnDemand.checked =
        session.restorePinnedTabsOnDemand;
      this.#refs.sessionInputs.restorePinnedTabsOnDemand.disabled =
        session.locked.restorePinnedTabsOnDemand;
    }
  }

  #syncAiAgentsView() {
    const doc = this.#document;
    const topWin = this.#topChromeWindow();
    const mcpState = ZoarMcpGateway.getUiState(topWin);
    const isPrivate = Boolean(this.#refs.isPrivateWindow);
    const eligible = !isPrivate && Boolean(mcpState.eligibility?.eligible);

    // 1. Emergency Stop availability (enabled whenever bridge, agents, or pending prompts are active)
    const hasActiveBridgeOrAgents =
      mcpState.enabled ||
      mcpState.connectedAgents.length > 0 ||
      mcpState.pendingPairings.length > 0 ||
      mcpState.pendingPermissions.length > 0 ||
      mcpState.activeConnectionCount > 0;
    if (this.#refs.stopBtn) {
      this.#refs.stopBtn.disabled = !hasActiveBridgeOrAgents;
    }
    if (this.#refs.stopCard) {
      this.#refs.stopCard.dataset.idle = hasActiveBridgeOrAgents
        ? "false"
        : "true";
    }

    // 2. Local MCP Bridge switch & truthful status
    this.#refs.mcpEnableInput.checked = eligible && mcpState.enabled;
    this.#refs.mcpEnableInput.disabled = !eligible;
    this.#refs.mcpEnableNote.hidden = false;

    if (isPrivate) {
      doc.l10n.setAttributes(
        this.#refs.mcpEnableNote,
        "zoar-mcp-bridge-private-blocked"
      );
    } else if (!eligible) {
      const l10nId =
        mcpState.eligibility?.reason === "zoar_master_disabled"
          ? "zoar-mcp-bridge-master-disabled"
          : mcpState.eligibility?.reason ===
              "windows_mcp_disabled_pending_validation"
            ? "zoar-mcp-bridge-windows-pending"
            : mcpState.eligibility?.reason?.startsWith("unsupported_platform_abi:")
              ? "zoar-mcp-bridge-unsupported-platform"
              : "zoar-mcp-bridge-ineligible-profile";
      doc.l10n.setAttributes(this.#refs.mcpEnableNote, l10nId);
    } else if (!mcpState.enabled) {
      doc.l10n.setAttributes(
        this.#refs.mcpEnableNote,
        mcpState.lastEmergencyStopAt
          ? "zoar-agents-status-stopped"
          : "zoar-mcp-bridge-status-disabled"
      );
    } else if (mcpState.pendingPairings.length > 0) {
      doc.l10n.setAttributes(
        this.#refs.mcpEnableNote,
        "zoar-mcp-bridge-status-pending"
      );
    } else if (mcpState.pairingWindow?.open) {
      doc.l10n.setAttributes(
        this.#refs.mcpEnableNote,
        "zoar-agents-pair-waiting"
      );
    } else if (mcpState.connectedAgents.length > 0) {
      const hasResearchGrant = mcpState.connectedAgents.some(a =>
        Boolean(a.metadataGrant?.hasResearch)
      );
      const hasMetaGrant = mcpState.connectedAgents.some(a =>
        Boolean(a.metadataGrant)
      );
      doc.l10n.setAttributes(
        this.#refs.mcpEnableNote,
        hasResearchGrant
          ? "zoar-mcp-bridge-status-connected-research"
          : hasMetaGrant
            ? "zoar-mcp-bridge-status-connected-metadata"
            : "zoar-mcp-bridge-status-connected",
        { count: mcpState.connectedAgents.length }
      );
    } else {
      doc.l10n.setAttributes(
        this.#refs.mcpEnableNote,
        "zoar-mcp-bridge-status-listening"
      );
    }

    if (this.#refs.flowSteps) {
      const [s1, s2, s3] = this.#refs.flowSteps;
      const connected = mcpState.connectedAgents.length > 0;
      const approving =
        mcpState.pendingPairings.length > 0 || Boolean(mcpState.pairingWindow?.open);
      s1.dataset.state = connected || approving ? "done" : eligible ? "active" : "idle";
      s2.dataset.state = connected ? "done" : approving ? "active" : "idle";
      s3.dataset.state = connected ? "active" : "idle";
    }

    if (this.#refs.mcpPairRow) {
      const showPairRow = eligible;
      const windowOpen = Boolean(mcpState.pairingWindow?.open);
      this.#refs.mcpPairRow.hidden = !showPairRow;
      this.#refs.mcpPairBtn.hidden = windowOpen;
      this.#refs.mcpPairBtn.disabled = !showPairRow || windowOpen;
      this.#refs.mcpCancelPairBtn.hidden = !windowOpen;
      this.#refs.mcpCopyConfigBtn.hidden = !windowOpen ||
        mcpState.eligibility.profileKind !== "production" || mcpState.pendingPairings.length > 0;
    }
    this.#renderDetectedClients();

    // 3. Connected Agents & Permissions (per-agent claimed label, capabilities, scope, expiry, revoke/disconnect)
    const agentsBox = this.#refs.mcpAgentsBox;
    agentsBox.textContent = "";
    if (eligible && mcpState.connectedAgents.length > 0) {
      if (this.#refs.agentsEmpty) {
        this.#refs.agentsEmpty.hidden = true;
      }
      agentsBox.hidden = false;
      this.#refs.mcpRevokeRow.hidden = false;
      for (const agent of mcpState.connectedAgents) {
        const row = el(doc, "div", "zf-mcp-agent-row");
        row.dataset.agentId = agent.agentId;
        row.dataset.agentStatus = agent.status;

        const info = el(doc, "div", "zf-row-copy");
        const header = el(doc, "div", "zf-agent-header");
        const nameEl = el(doc, "span", "zf-row-label");
        nameEl.textContent = agent.claimedLabel;
        const claimedBadge = el(
          doc,
          "span",
          "zf-agent-badge",
          "zoar-agents-claimed-badge"
        );
        const idEl = el(doc, "span", "zf-agent-id");
        idEl.textContent = agent.agentId;
        header.append(nameEl, claimedBadge, idEl);

        const scopeEl = el(doc, "span", "zf-row-desc");
        if (agent.metadataGrant) {
          doc.l10n.setAttributes(
            scopeEl,
            agent.metadataGrant.hasResearch
              ? "zoar-mcp-bridge-agent-research-active"
              : "zoar-mcp-bridge-agent-metadata-active",
            {
              workspaces: agent.metadataGrant.workspaceCount,
              tabs: agent.metadataGrant.tabCount,
            }
          );
        } else {
          doc.l10n.setAttributes(scopeEl, "zoar-mcp-bridge-agent-scope");
        }
        info.append(header, scopeEl);

        if (agent.metadataGrant?.capabilities?.length) {
          const capsRow = el(doc, "div", "zf-agent-caps");
          for (const cap of agent.metadataGrant.capabilities) {
            const capL10n = CAPABILITY_CHIP_L10N[cap];
            const pill = el(doc, "span", "zf-cap-pill", capL10n);
            if (!capL10n) {
              pill.textContent = cap;
            }
            pill.dataset.capability = cap;
            capsRow.append(pill);
          }
          info.append(capsRow);
        }

        const expiryEl = el(doc, "span", "zf-agent-expiry");
        if (agent.metadataGrant) {
          doc.l10n.setAttributes(expiryEl, "zoar-agents-meta-expires-in", {
            time: formatRemainingDuration(agent.metadataGrant.remainingMs),
          });
        } else {
          doc.l10n.setAttributes(expiryEl, "zoar-agents-expires-in", {
            time: formatRemainingDuration(agent.remainingMs),
          });
        }
        info.append(expiryEl);

        const actionGroup = el(doc, "div", "zf-mcp-pair-actions");
        if (agent.metadataGrant) {
          const revokeMetaBtn = el(
            doc,
            "button",
            "zf-btn",
            "zoar-mcp-bridge-revoke-metadata"
          );
          revokeMetaBtn.type = "button";
          revokeMetaBtn.dataset.revokeMetadataAgent = agent.agentId;
          revokeMetaBtn.addEventListener("click", () => {
            ZoarMcpGateway.revokeMetadataAccess(agent.agentId);
            this.#syncCurrentView();
          });
          actionGroup.append(revokeMetaBtn);
        } else {
          const allowCtxBtn = el(
            doc,
            "button",
            "zf-btn",
            "zoar-mcp-bridge-allow-context"
          );
          allowCtxBtn.type = "button";
          allowCtxBtn.dataset.allowContextAgent = agent.agentId;
          allowCtxBtn.addEventListener("click", () => {
            ZoarMcpGateway.openMetadataPermissionDialogForAgent(
              this.#topChromeWindow(),
              agent.agentId
            );
          });
          actionGroup.append(allowCtxBtn);
        }

        const discBtn = el(
          doc,
          "button",
          "zf-btn",
          "zoar-mcp-bridge-disconnect"
        );
        discBtn.type = "button";
        discBtn.dataset.disconnectAgent = agent.agentId;
        discBtn.addEventListener("click", () => {
          ZoarMcpGateway.disconnectAgent(agent.agentId);
          this.#syncCurrentView();
        });
        actionGroup.append(discBtn);
        row.append(info, actionGroup);
        agentsBox.append(row);
      }
    } else {
      if (this.#refs.agentsEmpty) {
        this.#refs.agentsEmpty.hidden = false;
      }
      agentsBox.hidden = true;
      this.#refs.mcpRevokeRow.hidden = true;
    }

    // 4. Bounded Redacted Local Activity Log
    if (this.#refs.activityCount) {
      doc.l10n.setAttributes(
        this.#refs.activityCount,
        "zoar-agents-activity-count",
        {
          count: mcpState.activityCount,
          max: mcpState.activityMaxEntries,
        }
      );
    }
    if (this.#refs.clearActivityBtn) {
      this.#refs.clearActivityBtn.disabled = mcpState.activityCount === 0;
    }
    const list = this.#refs.activityList;
    if (list) {
      list.textContent = "";
      if (mcpState.recentActivity?.length) {
        this.#refs.activityEmpty.hidden = true;
        list.hidden = false;
        for (const entry of mcpState.recentActivity) {
          const item = el(doc, "div", "zf-activity-item");
          item.setAttribute("role", "listitem");
          item.dataset.auditSeq = String(entry.seq);
          item.dataset.auditAction = entry.action;
          item.dataset.auditOutcome = entry.outcome;
          item.dataset.auditReason = entry.reasonCode;

          const left = el(doc, "div", "zf-activity-left");
          const actEl = el(
            doc,
            "span",
            "zf-activity-action",
            AUDIT_ACTION_L10N[entry.action]
          );
          if (!AUDIT_ACTION_L10N[entry.action]) {
            actEl.textContent = entry.action;
          }
          const sub = el(doc, "div", "zf-activity-sub");
          const timeEl = el(doc, "span");
          timeEl.textContent = formatAuditTime(entry.timestamp);
          const whoEl = el(doc, "span");
          whoEl.textContent = entry.agentId
            ? `${entry.claimedLabel} (${entry.agentId})`
            : entry.claimedLabel;
          const codeEl = el(doc, "span");
          codeEl.textContent = entry.reasonCode;
          sub.append(timeEl, whoEl, codeEl);
          left.append(actEl, sub);

          const right = el(doc, "div", "zf-activity-right");
          const outcomePill = el(
            doc,
            "span",
            "zf-outcome-pill",
            AUDIT_OUTCOME_L10N[entry.outcome]
          );
          outcomePill.dataset.outcome = entry.outcome;
          right.append(outcomePill);

          item.append(left, right);
          list.append(item);
        }
      } else {
        this.#refs.activityEmpty.hidden = false;
        list.hidden = true;
      }
    }
  }
}

export function mountFocusSettings(window, root) {
  const controller = new FocusSettingsController(window, root);
  controller.init();
  return controller;
}
