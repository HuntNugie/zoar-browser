/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Zoar Browser branding-specific defaults.
// No unapproved update endpoints; no Firefox Focus or Mozilla marketing promos.

pref("startup.homepage_override_url", "");
pref("startup.homepage_welcome_url", "");
pref("startup.homepage_welcome_url.additional", "");

// Do not point manual or details update links to Mozilla Nightly endpoints.
pref("app.update.interval", 86400);
pref("app.update.promptWaitTime", 86400);
pref("app.update.url.manual", "");
pref("app.update.url.details", "");
pref("app.update.checkInstallTime.days", 2);
pref("app.update.badgeWaitTime", 0);

// Remove Firefox Focus and Mozilla promotional cards from about:privatebrowsing.
pref("browser.promo.focus.enabled", false);
pref("browser.promo.pin.enabled", false);
pref("browser.promo.cookiebanners.enabled", false);

// Preserve native DevTools self-XSS protection.
pref("devtools.selfxss.count", 5);
