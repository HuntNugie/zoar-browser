/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

export function hasNativeOverlay(window) {
  const { document, gBrowser, gURLBar } = window;
  return (
    gURLBar.hasAttribute("open") ||
    gBrowser.selectedBrowser?.hasAttribute("tabDialogShowing") ||
    Boolean(
      document.querySelector(
        "#pointerlock-warning:popover-open, #fullscreen-warning:popover-open"
      )
    ) ||
    Array.from(document.querySelectorAll("panel, menupopup")).some(
      node => node.state === "open" || node.state === "showing"
    )
  );
}
