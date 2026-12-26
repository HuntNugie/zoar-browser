/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import {
  parseTabMetadata,
  serializeTabMetadata,
} from "moz-src:///browser/components/zoar/session/TabMetadata.sys.mjs";

export class TabIdentityManager {
  #session;
  #owners = new Map();
  #records = new WeakMap();
  #lifetimes = new WeakMap();
  #handledCopies = new WeakSet();
  #listeners = new Set();

  constructor(session) {
    this.#session = session;
  }

  subscribe(onRelease) {
    this.#listeners.add(onRelease);
    return () => this.#listeners.delete(onRelease);
  }

  #setOwner(tab, record, id) {
    if (record.id === id) {
      return id;
    }
    if (record.id) {
      this.#owners.delete(record.id);
    }
    const changedOwner = record.id !== null;
    record.id = id;
    if (id) {
      this.#owners.set(id, tab);
    }
    if (changedOwner) {
      for (const listener of this.#listeners) {
        listener();
      }
    }
    return id;
  }

  resolve(tab) {
    let record = this.#records.get(tab);
    if (!record) {
      record = { id: null, failedId: null };
      this.#records.set(tab, record);
    }

    const state = this.#session.read(tab);
    if (!state) {
      return record.id;
    }

    const { raw, copyToken } = state;
    const metadata = parseTabMetadata(raw);
    if (metadata.status === "unsupported") {
      record.failedId = null;
      return this.#setOwner(tab, record, null);
    }

    const copied = copyToken && !this.#handledCopies.has(copyToken);
    const owner = this.#owners.get(metadata.id);
    if (
      !copied &&
      metadata.status === "valid" &&
      metadata.id !== record.failedId
    ) {
      if (!owner || owner === tab) {
        record.failedId = null;
        return this.#setOwner(tab, record, metadata.id);
      }
      // The old registry still owns the snapshot until it publishes the removal.
      if (
        owner.closing ||
        !owner.isConnected ||
        owner.ownerDocument?.defaultView?.closed
      ) {
        return this.#setOwner(tab, record, null);
      }
    }

    let id = record.failedId === metadata.id ? record.failedId : null;
    if (!id || owner) {
      do {
        id = this.#session.generateId();
      } while (this.#owners.has(id) || id === metadata.id);
    }
    try {
      this.#session.write(tab, serializeTabMetadata(id, metadata.value));
    } catch {
      if (!record.failedId) {
        console.error("Zoar could not write tab identity metadata");
      }
      record.failedId = id;
      return this.#setOwner(tab, record, null);
    }

    if (metadata.status === "malformed") {
      console.warn("Zoar repaired malformed tab identity metadata");
    }
    record.failedId = null;
    if (copyToken) {
      this.#handledCopies.add(copyToken);
    }
    return this.#setOwner(tab, record, id);
  }

  release(tab) {
    const record = this.#records.get(tab);
    if (record) {
      this.#setOwner(tab, record, null);
      this.#records.delete(tab);
    }
  }

  close(tab, adoptedBy) {
    const lifetime = this.#lifetimes.get(tab);
    if (lifetime) {
      if (adoptedBy) {
        this.#lifetimes.set(adoptedBy, lifetime);
      } else {
        lifetime.closed = true;
      }
      this.#lifetimes.delete(tab);
    }
  }

  readOwned(tab, id) {
    if (this.#owners.get(id) !== tab) {
      return null;
    }
    const state = this.#session.read(tab);
    if (
      !state ||
      (state.copyToken && !this.#handledCopies.has(state.copyToken))
    ) {
      return null;
    }
    const metadata = parseTabMetadata(state.raw);
    if (metadata.status !== "valid" || metadata.id !== id) {
      return null;
    }
    let lifetime = this.#lifetimes.get(tab);
    if (!lifetime) {
      lifetime = { closed: false };
      this.#lifetimes.set(tab, lifetime);
    }
    return { raw: state.raw, value: metadata.value, lifetime };
  }

  writeOwned(tab, id, expectedRaw, raw) {
    if (this.readOwned(tab, id)?.raw !== expectedRaw) {
      return false;
    }
    this.#session.write(tab, raw);
    return true;
  }
}
