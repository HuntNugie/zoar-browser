/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { ZoarFeatureFlags } from "moz-src:///browser/components/zoar/ZoarFeatureFlags.sys.mjs";
import { FirefoxSessionAdapter } from "moz-src:///browser/components/zoar/adapters/firefox/FirefoxSessionAdapter.sys.mjs";
import { FocusClockService } from "moz-src:///browser/components/zoar/clock/FocusClockService.sys.mjs";
import { TabIdentityManager } from "moz-src:///browser/components/zoar/session/TabIdentityManager.sys.mjs";
import { ZoarCommands } from "moz-src:///browser/components/zoar/commands/ZoarCommands.sys.mjs";
import { WorkspaceRepository } from "moz-src:///browser/components/zoar/workspaces/WorkspaceRepository.sys.mjs";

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
  #tabIdentityManager = null;
  #workspaceRepository = null;
  #commands = null;
  #focusClock = null;
  #createWorkspaceRepository;

  constructor(
    observers = null,
    featureFlags = ZoarFeatureFlags,
    createWorkspaceRepository = () => new WorkspaceRepository()
  ) {
    this.#observers = observers;
    this.#featureFlags = featureFlags;
    this.#createWorkspaceRepository = createWorkspaceRepository;
  }

  get signal() {
    return this.#lifetime?.signal ?? null;
  }

  get initialized() {
    return this.#lifetime !== null && !this.#shutdown;
  }

  get isShutdown() {
    return this.#shutdown;
  }

  get tabIdentityManager() {
    if (!this.initialized) {
      return null;
    }
    return (this.#tabIdentityManager ??= new TabIdentityManager(
      new FirefoxSessionAdapter()
    ));
  }

  get workspaceRepository() {
    if (!this.initialized) {
      return null;
    }
    return (this.#workspaceRepository ??= this.#createWorkspaceRepository());
  }

  get commands() {
    const repository = this.workspaceRepository;
    return repository
      ? (this.#commands ??= new ZoarCommands(repository))
      : null;
  }

  get focusClock() {
    if (!this.initialized) {
      return null;
    }
    if (!this.#focusClock) {
      this.#focusClock = new FocusClockService();
      this.#focusClock.start();
    }
    return this.#focusClock;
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
      this.#commands?.shutdown();
      this.#commands = null;
      this.#focusClock?.shutdown();
      this.#focusClock = null;
      this.#tabIdentityManager = null;
      this.#workspaceRepository?.shutdown();
      this.#workspaceRepository = null;
      this.#observers.removeObserver(this, PROFILE_SHUTDOWN_TOPIC);
    }
  }
}

export const ZoarProfile = new ZoarProfileLifecycle();
