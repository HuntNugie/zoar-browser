/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

export const ZoarStartup = Object.freeze({
  id: "zoar-startup",
  version: 1,
});

const PROFILE_SHUTDOWN_TOPIC = "profile-before-change";

export class ZoarProfileLifecycle {
  #observers;
  #observing = false;
  #lifetime = new AbortController();

  constructor(observers = Services.obs) {
    this.#observers = observers;
  }

  get signal() {
    return this.#lifetime.signal;
  }

  get initialized() {
    return this.#observing;
  }

  ensureInitialized() {
    if (this.signal.aborted) {
      return false;
    }
    if (!this.#observing) {
      this.#observers.addObserver(this, PROFILE_SHUTDOWN_TOPIC);
      this.#observing = true;
    }
    return true;
  }

  observe(_subject, topic) {
    if (topic === PROFILE_SHUTDOWN_TOPIC) {
      this.shutdown();
    }
  }

  shutdown() {
    if (this.signal.aborted) {
      return;
    }
    this.#lifetime.abort();
    if (this.#observing) {
      this.#observing = false;
      this.#observers.removeObserver(this, PROFILE_SHUTDOWN_TOPIC);
    }
  }
}

export const ZoarProfile = new ZoarProfileLifecycle();
