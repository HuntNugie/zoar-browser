/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { ZoarFeatureFlags } from "moz-src:///browser/components/zoar/ZoarFeatureFlags.sys.mjs";

export const ZoarStartup = Object.freeze({
  id: "zoar-startup",
  version: 1,
});

const PROFILE_SHUTDOWN_TOPIC = "profile-before-change";

export class ZoarProfileLifecycle {
  #observers;
  #featureFlags;
  #shutdown = false;
  #lifetime = null;

  constructor(observers = null, featureFlags = ZoarFeatureFlags) {
    this.#observers = observers;
    this.#featureFlags = featureFlags;
  }

  get signal() {
    return this.#lifetime?.signal ?? null;
  }

  get initialized() {
    return this.#lifetime !== null && !this.#shutdown;
  }

  ensureInitialized() {
    if (this.#shutdown || !this.#featureFlags.enabled) {
      return false;
    }
    if (!this.#lifetime) {
      const lifetime = new AbortController();
      this.#observers ??= Services.obs;
      this.#observers.addObserver(this, PROFILE_SHUTDOWN_TOPIC);
      this.#lifetime = lifetime;
    }
    return true;
  }

  observe(_subject, topic) {
    if (topic === PROFILE_SHUTDOWN_TOPIC) {
      this.shutdown();
    }
  }

  shutdown() {
    if (this.#shutdown) {
      return;
    }
    this.#shutdown = true;
    if (this.#lifetime) {
      this.#lifetime.abort();
      this.#observers.removeObserver(this, PROFILE_SHUTDOWN_TOPIC);
    }
  }
}

export const ZoarProfile = new ZoarProfileLifecycle();
