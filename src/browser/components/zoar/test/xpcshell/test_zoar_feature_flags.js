/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

const { createZoarFeatureFlags } = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/ZoarFeatureFlags.sys.mjs"
);

add_task(function test_missing_or_invalid_pref_fails_closed() {
  const prefs = Services.prefs.getBranch("test.zoar.flags.invalid.");
  Assert.equal(createZoarFeatureFlags(prefs).enabled, false, "Missing boolean");
  prefs.setStringPref("zoar.enabled", "true");
  try {
    Assert.equal(createZoarFeatureFlags(prefs).enabled, false, "Wrong pref type");
  } finally {
    prefs.deleteBranch("");
  }
});

add_task(function test_flag_latches_per_launch() {
  const prefs = Services.prefs.getBranch("test.zoar.flags.restart.");
  try {
    prefs.setBoolPref("zoar.enabled", false);
    const firstLaunch = createZoarFeatureFlags(prefs);
    Assert.equal(firstLaunch.enabled, false);
    prefs.setBoolPref("zoar.enabled", true);
    Assert.equal(firstLaunch.enabled, false, "The running instance stays disabled");
    const nextLaunch = createZoarFeatureFlags(prefs);
    Assert.equal(nextLaunch.enabled, true, "A new instance sees the saved value");
    prefs.setBoolPref("zoar.enabled", false);
    Assert.equal(nextLaunch.enabled, true, "The running instance stays enabled");
  } finally {
    prefs.deleteBranch("");
  }
});
