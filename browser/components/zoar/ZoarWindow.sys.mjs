/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { ZoarProfile } from "moz-src:///browser/components/zoar/ZoarStartup.sys.mjs";

const lazy = {};

ChromeUtils.defineESModuleGetters(lazy, {
  SessionStore: "resource:///modules/sessionstore/SessionStore.sys.mjs",
});

export class ZoarWindowLifecycle {
  #windows = new WeakMap();
  #profile;
  #waitForSessionStore;

  constructor(
    profile = ZoarProfile,
    waitForSessionStore = () => lazy.SessionStore.promiseInitialized
  ) {
    this.#profile = profile;
    this.#waitForSessionStore = waitForSessionStore;
  }

  init(window) {
    if (
      window.closed ||
      !window.gBrowser ||
      this.#windows.has(window) ||
      !this.#profile.ensureInitialized()
    ) {
      return;
    }

    this.#windows.set(window, {
      phase: "initialized",
      lifetime: new AbortController(),
    });
  }

  onDelayedStartup(window) {
    const state = this.#windows.get(window);
    if (state?.phase !== "initialized" || this.#profile.signal.aborted) {
      return;
    }

    state.phase = "waiting";
    return this.#waitForReadiness(state, window.delayedStartupPromise);
  }

  async #waitForReadiness(state, delayedStartupPromise) {
    try {
      await Promise.all([delayedStartupPromise, this.#waitForSessionStore()]);
    } catch (error) {
      if (!this.#isAborted(state)) {
        state.phase = "failed";
        console.error("Zoar window readiness failed", error);
      }
      return;
    }

    if (!this.#isAborted(state)) {
      state.phase = "ready";
    }
  }

  uninit(window) {
    const state = this.#windows.get(window);
    // Keep a weak tombstone even when unload happens before init.
    this.#windows.set(window, null);
    state?.lifetime.abort();
  }

  getPhase(window) {
    const state = this.#windows.get(window);
    return state && !this.#isAborted(state) ? state.phase : null;
  }

  #isAborted(state) {
    return state.lifetime.signal.aborted || this.#profile.signal.aborted;
  }
}

export const ZoarWindow = new ZoarWindowLifecycle();
