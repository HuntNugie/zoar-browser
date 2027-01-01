/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { reconcileTabSnapshot } from "moz-src:///browser/components/zoar/tabs/TabSnapshot.sys.mjs";

export class TabRegistry {
  #adapter;
  #signal;
  #snapshot = reconcileTabSnapshot(null, []);
  #subscribers = new Set();
  #scheduled = false;

  constructor(adapter, signal) {
    this.#adapter = adapter;
    this.#signal = signal;
    if (signal.aborted) {
      this.#dispose();
      return;
    }
    try {
      adapter.start(this.#schedule);
      this.#snapshot = reconcileTabSnapshot(null, adapter.readTabs());
      signal.addEventListener("abort", this.#dispose, { once: true });
    } catch (error) {
      this.#dispose();
      throw error;
    }
  }

  getSnapshot() {
    return this.#snapshot;
  }

  getTabActivity() {
    return this.#signal.aborted
      ? new Map()
      : this.#adapter.readTabActivity?.() ?? new Map();
  }

  subscribe(listener) {
    if (typeof listener !== "function") {
      throw new TypeError("A tab snapshot listener must be a function");
    }
    if (!this.#signal.aborted) {
      this.#subscribers.add(listener);
    }
    return () => this.#subscribers.delete(listener);
  }

  openTab(url) {
    return this.#adapter.openTab(url);
  }

  selectTab(id, options) {
    return this.#adapter.selectTab(id, options);
  }

  setPinned(id, pinned) {
    return this.#adapter.setPinned(id, pinned);
  }

  closeTab(id) {
    return this.#adapter.closeTab(id);
  }

  #schedule = () => {
    if (this.#scheduled || this.#signal.aborted) {
      return;
    }
    this.#scheduled = true;
    // Native events may precede the end of the tab operation.
    Promise.resolve().then(() => {
      this.#scheduled = false;
      if (this.#signal.aborted) {
        return;
      }
      let snapshot;
      try {
        snapshot = reconcileTabSnapshot(
          this.#snapshot,
          this.#adapter.readTabs()
        );
      } catch {
        console.error("Zoar tab snapshot reconciliation failed");
        return;
      }
      if (snapshot === this.#snapshot) {
        return;
      }
      this.#snapshot = snapshot;
      for (const listener of [...this.#subscribers]) {
        if (this.#subscribers.has(listener)) {
          try {
            listener(snapshot);
          } catch {
            console.error("Zoar tab snapshot listener failed");
          }
        }
      }
    });
  };

  #dispose = () => {
    this.#signal.removeEventListener("abort", this.#dispose);
    this.#subscribers.clear();
    this.#adapter.dispose();
    this.#snapshot = reconcileTabSnapshot(this.#snapshot, []);
  };
}
