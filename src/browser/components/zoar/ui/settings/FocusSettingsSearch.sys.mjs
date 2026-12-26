/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Pure, bounded local routing & search metadata for Zoar Focus Settings.
 * Contains ONLY actual implemented settings controls (no placeholder categories,
 * no remote queries, no browser-history or website indexing).
 */

export const FOCUS_SETTINGS_CATEGORIES = Object.freeze([
  Object.freeze({
    id: "general",
    icon: "settings",
    titleId: "zoar-focus-cat-general",
    descId: "zoar-focus-cat-general-desc",
    fallbackTitle: "General",
    fallbackDesc: "Core browser experience",
  }),
  Object.freeze({
    id: "appearance",
    icon: "unload",
    titleId: "zoar-focus-cat-appearance",
    descId: "zoar-focus-cat-appearance-desc",
    fallbackTitle: "Appearance",
    fallbackDesc: "Theme and accessibility",
  }),
  Object.freeze({
    id: "navigation",
    icon: "atlas",
    titleId: "zoar-focus-cat-navigation",
    descId: "zoar-focus-cat-navigation-desc",
    fallbackTitle: "Navigation",
    fallbackDesc: "Browser navigation experience",
  }),
  Object.freeze({
    id: "shortcuts",
    icon: "controls",
    titleId: "zoar-focus-cat-shortcuts",
    descId: "zoar-focus-cat-shortcuts-desc",
    fallbackTitle: "Shortcuts",
    fallbackDesc: "Keyboard customization",
  }),
  Object.freeze({
    id: "tabs-session",
    icon: "history",
    titleId: "zoar-focus-cat-tabs-session",
    descId: "zoar-focus-cat-tabs-session-desc",
    fallbackTitle: "Tabs & Session",
    fallbackDesc: "Tab restoration and session behavior",
  }),
  Object.freeze({
    id: "ai-agents",
    icon: "extensions",
    titleId: "zoar-focus-cat-ai-agents",
    descId: "zoar-focus-cat-ai-agents-desc",
    fallbackTitle: "AI & Agents",
    fallbackDesc: "Local MCP bridge, permissions, activity, and emergency stop",
  }),
  Object.freeze({
    id: "recovery",
    icon: "restore",
    titleId: "zoar-focus-cat-recovery",
    descId: "zoar-focus-cat-recovery-desc",
    fallbackTitle: "Recovery",
    fallbackDesc: "Native browser fallback",
  }),
]);

export const VALID_CATEGORY_IDS = Object.freeze(
  new Set(FOCUS_SETTINGS_CATEGORIES.map(c => c.id))
);

export const FOCUS_SETTINGS_ITEMS = Object.freeze([
  // General
  Object.freeze({
    id: "zoar-enabled",
    category: "general",
    controlId: "zoar-focus-pref-enabled",
    titleId: "zoar-settings-enable-label",
    descId: "zoar-settings-enable-desc",
    fallbackTitle: "Enable Zoar Browser experience",
    fallbackDesc: "Activates Workspace Engine, Flex Island, Tab Atlas, and spatial navigation. Requires restart.",
    keywords: "general master switch enable disable zoar restart workspace engine",
  }),
  Object.freeze({
    id: "clock-sound",
    category: "general",
    controlId: "zoar-focus-pref-clock-sound",
    titleId: "zoar-settings-clock-sound-label",
    descId: "zoar-settings-clock-sound-desc",
    fallbackTitle: "Focus Clock sounds",
    fallbackDesc: "Play calm local audio cues for alarms, completed timers, and Pomodoro transitions while honoring system audio settings.",
    keywords: "general focus clock sound audio mute alarm timer pomodoro notification",
  }),
  // Appearance
  Object.freeze({
    id: "theme-mode",
    category: "appearance",
    controlId: "zoar-focus-theme-system",
    titleId: "zoar-focus-appearance-theme-title",
    descId: "zoar-settings-appearance-desc",
    fallbackTitle: "Browser theme",
    fallbackDesc: "Switch between native System, Light, and Dark browser themes.",
    keywords: "appearance theme dark light system color scheme flex island",
  }),
  Object.freeze({
    id: "a11y-status",
    category: "appearance",
    controlId: "zoar-focus-a11y-status",
    titleId: "zoar-focus-appearance-a11y-title",
    descId: "zoar-settings-a11y-status-desc",
    fallbackTitle: "System accessibility status",
    fallbackDesc: "Read-only reduced motion, transparency, high contrast, forced colors, and text direction.",
    keywords: "accessibility reduced motion contrast forced colors transparency liquid glass rtl",
  }),
  // Navigation
  Object.freeze({
    id: "nav-flex-island",
    category: "navigation",
    controlId: "zoar-focus-pref-nav-flexIsland",
    titleId: "zoar-settings-nav-flex-island",
    descId: "zoar-settings-nav-flex-island-desc",
    fallbackTitle: "Black Flex Island",
    fallbackDesc: "Single-surface #0B0B0D address capsule with permanent Extensions and Tab Atlas icons.",
    keywords: "navigation flex island address bar urlbar chrome capsule",
  }),
  Object.freeze({
    id: "nav-zero-tab",
    category: "navigation",
    controlId: "zoar-focus-pref-nav-zeroTab",
    titleId: "zoar-settings-nav-zero-tab",
    descId: "zoar-settings-nav-zero-tab-desc",
    fallbackTitle: "Zero Tab Interface",
    fallbackDesc: "Hide the top Firefox tab strip while Tab Atlas and Flex Island are active.",
    keywords: "navigation zero tab strip hide native tabs focus mode",
  }),
  Object.freeze({
    id: "nav-atlas",
    category: "navigation",
    controlId: "zoar-focus-pref-nav-atlas",
    titleId: "zoar-settings-nav-atlas",
    descId: "zoar-settings-nav-atlas-desc",
    fallbackTitle: "Tab Atlas",
    fallbackDesc: "Floating Liquid Glass spatial workspace, folder, and tab organizer.",
    keywords: "navigation tab atlas workspaces folders spatial organizer",
  }),
  Object.freeze({
    id: "nav-command-center",
    category: "navigation",
    controlId: "zoar-focus-pref-nav-commandCenter",
    titleId: "zoar-settings-nav-command-center",
    descId: "zoar-settings-nav-command-center-desc",
    fallbackTitle: "Command Center",
    fallbackDesc: "Local-only quick search across open tabs, folders, workspaces, and browser commands.",
    keywords: "navigation command center quick search palette local",
  }),
  Object.freeze({
    id: "nav-dock",
    category: "navigation",
    controlId: "zoar-focus-pref-nav-dock",
    titleId: "zoar-settings-nav-dock",
    descId: "zoar-settings-nav-dock-desc",
    fallbackTitle: "Dynamic Dock",
    fallbackDesc: "Compact bottom icon dock for native pinned tabs with Manage Pinned Tabs.",
    keywords: "navigation dynamic dock pinned tabs icons bottom bar",
  }),
  Object.freeze({
    id: "nav-radial",
    category: "navigation",
    controlId: "zoar-focus-pref-nav-radial",
    titleId: "zoar-settings-nav-radial",
    descId: "zoar-settings-nav-radial-desc",
    fallbackTitle: "Radial Tab Switcher",
    fallbackDesc: "MRU open-tab switcher for Ctrl+Tab cycling with release-to-switch and overflow list fallback.",
    keywords: "navigation radial tab switcher ctrl tab mru cycle recent open tabs",
  }),
  // Shortcuts
  Object.freeze({
    id: "shortcut-atlas",
    category: "shortcuts",
    controlId: "zoar-focus-shortcut-edit-atlas",
    titleId: "zoar-focus-shortcut-search-atlas",
    descId: "zoar-settings-shortcut-atlas-desc",
    fallbackTitle: "Tab Atlas shortcut",
    fallbackDesc: "Customize keyboard shortcut to open or close Tab Atlas.",
    keywords: "shortcuts hotkey keybinding keyboard tab atlas alt shift a workspace",
  }),
  Object.freeze({
    id: "shortcut-command-center",
    category: "shortcuts",
    controlId: "zoar-focus-shortcut-edit-commandCenter",
    titleId: "zoar-focus-shortcut-search-commandCenter",
    descId: "zoar-settings-shortcut-commandCenter-desc",
    fallbackTitle: "Command Center shortcut",
    fallbackDesc: "Customize keyboard shortcut to open or close local Command Center search.",
    keywords: "shortcuts hotkey keybinding keyboard command center ctrl shift space",
  }),
  Object.freeze({
    id: "shortcut-dock",
    category: "shortcuts",
    controlId: "zoar-focus-shortcut-edit-dock",
    titleId: "zoar-focus-shortcut-search-dock",
    descId: "zoar-settings-shortcut-dock-desc",
    fallbackTitle: "Dynamic Dock shortcut",
    fallbackDesc: "Customize keyboard shortcut to open or close the pinned-tab Dynamic Dock.",
    keywords: "shortcuts hotkey keybinding keyboard dynamic dock alt shift d pinned",
  }),
  Object.freeze({
    id: "shortcut-radial",
    category: "shortcuts",
    controlId: "zoar-focus-shortcut-edit-radial",
    titleId: "zoar-focus-shortcut-search-radial",
    descId: "zoar-settings-shortcut-radial-desc",
    fallbackTitle: "Radial Tab Switcher shortcut",
    fallbackDesc: "Customize keyboard shortcut to open Radial Tab Switcher or cycle recent tabs.",
    keywords: "shortcuts hotkey keybinding keyboard radial switcher alt shift r mru",
  }),
  Object.freeze({
    id: "shortcut-reset-all",
    category: "shortcuts",
    controlId: "zoar-focus-shortcuts-reset-all",
    titleId: "zoar-settings-shortcuts-reset-all",
    descId: "zoar-settings-shortcuts-desc",
    fallbackTitle: "Reset all shortcut defaults",
    fallbackDesc: "Restore all Zoar keyboard shortcuts to their defaults.",
    keywords: "shortcuts reset defaults keybindings conflict",
  }),
  // Tabs & Session
  Object.freeze({
    id: "session-restore-prev",
    category: "tabs-session",
    controlId: "zoar-focus-pref-restore-session",
    titleId: "zoar-settings-session-restore-prev",
    descId: "zoar-settings-session-restore-prev-desc",
    fallbackTitle: "Open previous windows and tabs",
    fallbackDesc: "Restores your previous Firefox session, workspaces, and folders on startup.",
    keywords: "tabs session restore startup previous windows browser.startup.page",
  }),
  Object.freeze({
    id: "session-on-demand",
    category: "tabs-session",
    controlId: "zoar-focus-pref-restore-on-demand",
    titleId: "zoar-settings-session-on-demand",
    descId: "zoar-settings-session-on-demand-desc",
    fallbackTitle: "Don’t load restored tabs until selected",
    fallbackDesc: "Keeps restored ordinary tabs unloaded until explicitly selected.",
    keywords: "tabs session lazy loading restore on demand unloaded pending memory",
  }),
  Object.freeze({
    id: "session-pinned-on-demand",
    category: "tabs-session",
    controlId: "zoar-focus-pref-restore-pinned-on-demand",
    titleId: "zoar-settings-session-pinned-on-demand",
    descId: "zoar-settings-session-pinned-on-demand-desc",
    fallbackTitle: "Restore pinned tabs on demand",
    fallbackDesc: "Defers loading restored pinned tabs on browser restart until selected.",
    keywords: "tabs session pinned on demand restore lazy restart browser.sessionstore.restore_pinned_tabs_on_demand",
  }),
  // AI & Agents
  Object.freeze({
    id: "ai-mcp-bridge",
    category: "ai-agents",
    controlId: "zoar-focus-mcp-enabled",
    titleId: "zoar-mcp-bridge-enable-label",
    descId: "zoar-mcp-bridge-enable-desc",
    fallbackTitle: "Enable local MCP IPC (session only)",
    fallbackDesc: "Starts a local Unix domain socket listener on a verified isolated test profile.",
    keywords: "ai agents mcp local ipc bridge unix socket connect isolated profile",
  }),
  Object.freeze({
    id: "ai-agent-pairing",
    category: "ai-agents",
    controlId: "zoar-focus-mcp-pair-btn",
    titleId: "zoar-mcp-bridge-pair-label",
    descId: "zoar-mcp-bridge-pair-desc",
    fallbackTitle: "Agent pairing",
    fallbackDesc: "Opens a 60-second single-use pairing window in this window only.",
    keywords: "ai agents pair connect authorization permission metadata scope",
  }),
  Object.freeze({
    id: "ai-emergency-stop",
    category: "ai-agents",
    controlId: "zoar-agents-emergency-stop",
    titleId: "zoar-agents-emergency-stop-label",
    descId: "zoar-agents-emergency-stop-desc",
    fallbackTitle: "Emergency Stop",
    fallbackDesc: "Immediately revokes all agent access, cancels active requests, and stops the local MCP listener.",
    keywords: "ai agents emergency stop kill revoke disconnect halt mcp",
  }),
  Object.freeze({
    id: "ai-activity-log",
    category: "ai-agents",
    controlId: "zoar-agents-activity",
    titleId: "zoar-agents-activity-heading",
    descId: "zoar-agents-activity-privacy",
    fallbackTitle: "Local agent activity",
    fallbackDesc: "Session-only bounded, redacted log of allowed, denied, expired, revoked, and stopped agent events.",
    keywords: "ai agents activity audit log redacted history permissions",
  }),
  // Recovery
  Object.freeze({
    id: "recovery-native-nav",
    category: "recovery",
    controlId: "zoar-focus-recovery-native-nav",
    titleId: "zoar-settings-recovery-native",
    descId: "zoar-settings-recovery-desc",
    fallbackTitle: "Restore native Firefox navigation",
    fallbackDesc: "Return to the native Firefox tab strip and toolbar without deleting any data.",
    keywords: "recovery fallback native firefox tab strip undo disable safe",
  }),
  Object.freeze({
    id: "recovery-zoar-defaults",
    category: "recovery",
    controlId: "zoar-focus-recovery-zoar-defaults",
    titleId: "zoar-settings-recovery-defaults",
    descId: "zoar-settings-recovery-desc",
    fallbackTitle: "Re-enable Zoar navigation defaults",
    fallbackDesc: "Restore default Zoar navigation preferences.",
    keywords: "recovery reset defaults zoar navigation restore",
  }),
  Object.freeze({
    id: "recovery-shortcuts",
    category: "recovery",
    controlId: "zoar-focus-recovery-shortcuts",
    titleId: "zoar-settings-recovery-shortcuts",
    descId: "zoar-settings-shortcuts-reset-done",
    fallbackTitle: "Reset Zoar shortcuts",
    fallbackDesc: "Restore default Zoar keyboard shortcuts.",
    keywords: "recovery reset shortcuts keyboard defaults",
  }),
  Object.freeze({
    id: "recovery-theme",
    category: "recovery",
    controlId: "zoar-focus-recovery-theme",
    titleId: "zoar-settings-recovery-theme",
    descId: "zoar-settings-recovery-theme-done",
    fallbackTitle: "Reset appearance to System theme",
    fallbackDesc: "Switch browser appearance back to the default System theme.",
    keywords: "recovery reset theme appearance system default",
  }),
]);

const VALID_CONTROL_BY_CATEGORY = new Map();
for (const item of FOCUS_SETTINGS_ITEMS) {
  let set = VALID_CONTROL_BY_CATEGORY.get(item.category);
  if (!set) {
    set = new Set();
    VALID_CONTROL_BY_CATEGORY.set(item.category, set);
  }
  set.add(item.controlId);
  set.add(item.id);
}

/**
 * Parses `location.hash` into a validated Focus Settings route.
 * Examples:
 * - "" or "#" -> { view: "overview", category: null, targetControlId: null }
 * - "#appearance" -> { view: "category", category: "appearance", targetControlId: null }
 * - "#tabs-session:zoar-focus-pref-restore-pinned-on-demand" -> deep link to control
 * - "#unknown" -> safe fallback to overview!
 */
export function parseFocusSettingsHash(rawHash) {
  if (typeof rawHash !== "string") {
    return Object.freeze({
      view: "overview",
      category: null,
      targetControlId: null,
    });
  }
  const clean = rawHash.replace(/^#/, "").trim();
  if (!clean || clean === "overview") {
    return Object.freeze({
      view: "overview",
      category: null,
      targetControlId: null,
    });
  }
  const colonIdx = clean.indexOf(":");
  const category = (
    colonIdx === -1 ? clean : clean.slice(0, colonIdx)
  ).toLowerCase();
  const rawTarget = colonIdx === -1 ? "" : clean.slice(colonIdx + 1).trim();

  if (!VALID_CATEGORY_IDS.has(category)) {
    return Object.freeze({
      view: "overview",
      category: null,
      targetControlId: null,
    });
  }
  let targetControlId = null;
  if (rawTarget) {
    const allowed = VALID_CONTROL_BY_CATEGORY.get(category);
    if (allowed?.has(rawTarget)) {
      const matched = FOCUS_SETTINGS_ITEMS.find(
        item =>
          item.category === category &&
          (item.controlId === rawTarget || item.id === rawTarget)
      );
      targetControlId = matched?.controlId ?? null;
    }
  }
  return Object.freeze({
    view: "category",
    category,
    targetControlId,
  });
}

export function buildFocusSettingsHash(
  view,
  category = null,
  targetControlId = null
) {
  if (view !== "category" || !VALID_CATEGORY_IDS.has(category)) {
    return "";
  }
  if (targetControlId) {
    const allowed = VALID_CONTROL_BY_CATEGORY.get(category);
    if (allowed?.has(targetControlId)) {
      return `#${category}:${targetControlId}`;
    }
  }
  return `#${category}`;
}

function fold(str) {
  return String(str || "")
    .normalize("NFKC")
    .toLowerCase();
}

/**
 * Local-only settings search against actual settings items.
 * Supports multi-term queries and localized title/description maps.
 */
export function searchFocusSettings(rawQuery, localizedMap = null) {
  const trimmed = typeof rawQuery === "string" ? rawQuery.trim() : "";
  if (!trimmed) {
    return [];
  }
  const terms = fold(trimmed).split(/\s+/u).filter(Boolean);
  if (!terms.length) {
    return [];
  }
  const catById = new Map(FOCUS_SETTINGS_CATEGORIES.map(c => [c.id, c]));
  const scored = [];

  for (const item of FOCUS_SETTINGS_ITEMS) {
    const cat = catById.get(item.category);
    const title = localizedMap?.get(item.titleId) || item.fallbackTitle;
    const desc = localizedMap?.get(item.descId) || item.fallbackDesc;
    const catTitle =
      (cat && localizedMap?.get(cat.titleId)) || cat?.fallbackTitle || "";

    const titleFold = fold(title);
    const descFold = fold(desc);
    const catFold = fold(catTitle);
    const kwFold = fold(item.keywords);

    let totalScore = 0;
    let matchedAll = true;
    for (const term of terms) {
      let score = Infinity;
      if (titleFold === term) {
        score = 0;
      } else if (titleFold.startsWith(term)) {
        score = 1;
      } else if (titleFold.includes(term)) {
        score = 2;
      } else if (kwFold.includes(term)) {
        score = 3;
      } else if (descFold.includes(term)) {
        score = 4;
      } else if (catFold.includes(term)) {
        score = 5;
      }
      if (!Number.isFinite(score)) {
        matchedAll = false;
        break;
      }
      totalScore += score;
    }

    if (matchedAll) {
      scored.push({
        score: totalScore,
        item: Object.freeze({
          id: item.id,
          category: item.category,
          categoryTitle: catTitle,
          categoryTitleId: cat?.titleId ?? "",
          categoryIcon: cat?.icon ?? "settings",
          controlId: item.controlId,
          title,
          titleId: item.titleId,
          desc,
          descId: item.descId,
        }),
      });
    }
  }

  scored.sort(
    (a, b) =>
      a.score - b.score ||
      a.item.title.localeCompare(b.item.title) ||
      a.item.id.localeCompare(b.item.id)
  );
  return scored.map(entry => entry.item);
}
