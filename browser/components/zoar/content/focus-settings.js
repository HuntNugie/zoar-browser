/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

const { mountFocusSettings } = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/ui/settings/FocusSettingsController.sys.mjs"
);

function start() {
  const root = document.getElementById("zoar-focus-settings-root");
  if (root) {
    mountFocusSettings(window, root);
  }
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", start, { once: true });
} else {
  start();
}
