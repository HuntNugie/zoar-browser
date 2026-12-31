/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

const guardedWindows = new WeakSet();
const LEGACY_PAGES = new Set(["about:sessionrestore", "about:welcomeback"]);

// Older Gecko builds stored the interrupted session in a synthetic one-tab
// session. The form value can be either a JSON string captured by the page or
// the object originally written by SessionStore.
export function readLegacyRecovery(state) {
  const window = state.windows?.length === 1 ? state.windows[0] : null;
  const tab = window?.tabs?.length === 1 ? window.tabs[0] : null;
  const entry = tab?.entries?.length === 1 ? tab.entries[0] : null;
  if (!LEGACY_PAGES.has(entry?.url)) {
    return null;
  }

  let recovered;
  if (tab.formdata?.url === entry.url) {
    try {
      const value = tab.formdata.id?.sessionData;
      recovered = typeof value === "string" ? JSON.parse(value) : value;
    } catch {
      // An invalid wrapper has no usable session payload.
    }
  }
  if (
    Array.isArray(recovered?.windows) &&
    recovered.windows.length &&
    recovered.windows.every(win => Array.isArray(win?.tabs) && win.tabs.length)
  ) {
    return recovered;
  }

  // Keep the surrounding session and window metadata. The placeholder
  // interstitial has no navigable page or recoverable form to restore.
  tab.entries = [];
  delete tab.formdata;
  return state;
}

// If upstream would interrupt startup, select a local blank tab in each
// recovered window and make the original tabs available on demand in Atlas.
// Reuse an already-selected blank tab so repeat crashes don't grow the session.
export function guardRecoveredSession(state) {
  for (const win of state.windows ?? []) {
    if (!win?.tabs?.length) {
      continue;
    }
    const selected = win.tabs[(win.selected || 1) - 1];
    if (
      !selected ||
      selected.pinned ||
      selected.hidden ||
      selected.groupId ||
      selected.splitViewId ||
      selected.entries?.length
    ) {
      win.selected = win.tabs.push({ entries: [] });
    }
    guardedWindows.add(win);
  }
}

export function shouldGuardRecoveredWindow(windowState) {
  return guardedWindows.has(windowState);
}
