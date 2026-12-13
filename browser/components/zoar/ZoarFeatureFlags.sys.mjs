/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

export function createZoarFeatureFlags(prefs = Services.prefs) {
  let enabled;
  return Object.freeze({
    get enabled() {
      // Latch at the first lifecycle entry point for this process.
      if (enabled === undefined) {
        try {
          enabled = prefs.getBoolPref("zoar.enabled", false) === true;
        } catch (error) {
          enabled = false;
          console.error("Could not read zoar.enabled", error);
        }
      }
      return enabled;
    },
  });
}

export const ZoarFeatureFlags = createZoarFeatureFlags();
