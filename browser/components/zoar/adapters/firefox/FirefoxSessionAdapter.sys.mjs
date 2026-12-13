/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { TAB_METADATA_KEY } from "moz-src:///browser/components/zoar/session/TabMetadata.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  SessionStore: "resource:///modules/sessionstore/SessionStore.sys.mjs",
});

export class FirefoxSessionAdapter {
  constructor(store = lazy.SessionStore) {
    this.store = store;
  }

  read(tab) {
    const status = this.store.getCustomTabValueStatus(tab);
    if (!status) {
      return null;
    }
    const raw = this.store.getCustomTabValue(tab, TAB_METADATA_KEY);
    return { ...status, raw };
  }

  write(tab, raw) {
    this.store.setCustomTabValue(tab, TAB_METADATA_KEY, raw);
  }

  generateId() {
    return Services.uuid.generateUUID().toString().slice(1, -1);
  }
}
