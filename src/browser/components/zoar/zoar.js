/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

pref("zoar.enabled", false);

// Live runtime UI feature flags (evaluated when zoar.enabled is active).
pref("zoar.ui.flexIsland.enabled", true);
pref("zoar.ui.zeroTab.enabled", true);
pref("zoar.ui.atlas.enabled", true);
pref("zoar.ui.commandCenter.enabled", true);
pref("zoar.ui.dock.enabled", true);
pref("zoar.ui.radial.enabled", true);

// User-configurable Zoar navigation shortcuts ("" disables an optional binding).
pref("zoar.shortcut.atlas", "Alt+Shift+A");
pref("zoar.shortcut.commandCenter", "Accel+Shift+Space");
pref("zoar.shortcut.dock", "Alt+Shift+D");
pref("zoar.shortcut.radial", "Alt+Shift+R");

// Native Focus Clock audible notification preferences.
pref("zoar.clock.sound.enabled", true);
pref("zoar.clock.alarm.sound.enabled", true);
pref("zoar.clock.timer.sound.enabled", true);
pref("zoar.clock.pomodoro.sound.enabled", true);

// Explicit isolated test profile opt-in for local MCP IPC (MUST stay false by default).
pref("zoar.mcp.isolatedTestProfile", false);
// Native Windows MCP named-pipe bridge gate (MUST stay false until Windows G5
// native security validation passes and Product Owner approves enabling it).
pref("zoar.mcp.windows.enabled", false);
// Approved default search provider endpoint for MCP web_search (M6-02A).
pref("zoar.mcp.search.endpoint", "https://html.duckduckgo.com/html/");

// First Launch Onboarding (enabled in packaged distributions via zoar.cfg;
// false in raw dev builds so existing automated test suites open cleanly).
pref("zoar.onboarding.enabled", false);
pref("zoar.onboarding.completed", false);
