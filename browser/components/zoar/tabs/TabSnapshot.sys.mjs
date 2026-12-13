/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

export function reconcileTabSnapshot(previous, tabs) {
  if (
    previous &&
    previous.tabs.length === tabs.length &&
    tabs.every((tab, index) =>
      Object.keys(tab).every(key => tab[key] === previous.tabs[index][key])
    )
  ) {
    return previous;
  }
  return Object.freeze({
    revision: (previous?.revision ?? 0) + 1,
    selectedTabId: tabs.find(tab => tab.selected)?.id ?? null,
    tabs: Object.freeze(tabs.map(tab => Object.freeze(tab))),
  });
}
