/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { ZoarProfile } from "moz-src:///browser/components/zoar/ZoarStartup.sys.mjs";
import { ensureZoarAboutSettingsRegistered } from "moz-src:///browser/components/zoar/ZoarAboutSettings.sys.mjs";
import {
  ensureZoarAboutWelcomeRegistered,
  maybeOpenZoarOnboarding,
} from "moz-src:///browser/components/zoar/ZoarAboutWelcome.sys.mjs";
import { FirefoxTabAdapter } from "moz-src:///browser/components/zoar/adapters/firefox/FirefoxTabAdapter.sys.mjs";
import { TabRegistry } from "moz-src:///browser/components/zoar/tabs/TabRegistry.sys.mjs";
import { ZoarChromeController } from "moz-src:///browser/components/zoar/ui/chrome/ZoarChromeController.sys.mjs";
import { mountEarlyZoarChrome } from "moz-src:///browser/components/zoar/ui/chrome/ZoarEarlyChrome.sys.mjs";

const lazy = {};

ChromeUtils.defineESModuleGetters(lazy, {
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
  SessionStore: "resource:///modules/sessionstore/SessionStore.sys.mjs",
  ZoarMcpGateway:
    "moz-src:///browser/components/zoar/mcp/ZoarMcpGateway.sys.mjs",
});

export class ZoarWindowLifecycle {
  #windows = new WeakMap();
  #earlyChrome = new WeakMap();
  #profile;
  #waitForSessionStore;

  constructor(
    profile = ZoarProfile,
    waitForSessionStore = () => lazy.SessionStore.promiseInitialized
  ) {
    this.#profile = profile;
    this.#waitForSessionStore = waitForSessionStore;
  }

  prepareEarlyPaint(window) {
    if (
      !window ||
      window.closed ||
      this.#earlyChrome.has(window) ||
      this.#windows.has(window) ||
      this.#profile.isShutdown
    ) {
      return;
    }
    try {
      const early = mountEarlyZoarChrome(window);
      if (early) {
        this.#earlyChrome.set(window, early);
      }
    } catch (error) {
      this.#rollbackEarlyChrome(window);
      console.warn("Zoar early paint preparation failed", error);
    }
  }

  #takeEarlyChrome(window) {
    if (!window) {
      return null;
    }
    const early = this.#earlyChrome.get(window) ?? null;
    this.#earlyChrome.delete(window);
    return early;
  }

  #rollbackEarlyChrome(window) {
    const early = this.#takeEarlyChrome(window);
    early?.rollback();
  }

  init(window) {
    // Register about:zoar-settings and about:zoar-welcome even when
    // zoar.enabled=false so internal Zoar pages always resolve cleanly.
    ensureZoarAboutSettingsRegistered();
    ensureZoarAboutWelcomeRegistered();
    // SEC-B4: Safely sweep any dead SIGKILL MCP runtime files once per startup
    // while strictly keeping the bridge default-off.
    if (window?.docShell && !lazy.PrivateBrowsingUtils.isWindowPrivate(window)) {
      void lazy.ZoarMcpGateway.cleanupStaleOnStartup();
    }
    if (this.#windows.has(window)) {
      return;
    }
    if (window.closed || !window.gBrowser) {
      this.#rollbackEarlyChrome(window);
      return;
    }

    try {
      if (!this.#profile.ensureInitialized()) {
        this.#rollbackEarlyChrome(window);
        return;
      }
      const lifetime = new AbortController();
      const profileSignal = this.#profile.signal;
      this.#windows.set(window, {
        phase: "initialized",
        lifetime,
        profileSignal,
        signal: AbortSignal.any([lifetime.signal, profileSignal]),
      });
    } catch (error) {
      this.uninit(window);
      console.error("Zoar window initialization failed", error);
    }
  }

  onDelayedStartup(window) {
    const state = this.#windows.get(window);
    if (state?.phase !== "initialized" || state.signal.aborted) {
      return;
    }

    state.phase = "waiting";
    return this.#waitForReadiness(
      state,
      window.delayedStartupPromise,
      new WeakRef(window)
    );
  }

  async #waitForReadiness(state, delayedStartupPromise, windowRef) {
    const { signal } = state;
    let onAbort;
    const cancelled = new Promise(resolve => {
      onAbort = () => resolve(false);
      signal.addEventListener("abort", onAbort, { once: true });
    });
    try {
      // The race handles late rejections without cancelling native promises.
      const ready = Promise.all([
        delayedStartupPromise,
        Promise.resolve().then(() => {
          if (!signal.aborted) {
            return this.#waitForSessionStore();
          }
          return undefined;
        }),
      ]).then(() => true);
      if ((await Promise.race([ready, cancelled])) && !signal.aborted) {
        const window = windowRef.deref();
        if (!window || window.closed) {
          return;
        }
        const isPrivate = Boolean(
          window.docShell && lazy.PrivateBrowsingUtils.isWindowPrivate(window)
        );
        if (window.gBrowser?.tabContainer && !isPrivate) {
          const adapter = new FirefoxTabAdapter(
            window.gBrowser,
            this.#profile.tabIdentityManager
          );
          state.tabRegistry = new TabRegistry(adapter, signal);
          try {
            state.workspaceRepository = this.#profile.workspaceRepository?.view;
            state.commands = this.#profile.commands?.attachWindow(
              state.tabRegistry,
              adapter,
              signal
            );
          } catch {
            console.warn("Zoar workspace repository could not start");
          }
        }
        state.phase = "ready";
        // Match the pre-paint eligibility check so Troubleshoot Mode retains
        // native chrome after delayed startup as well.
        if (Services.appinfo.inSafeMode) {
          this.#rollbackEarlyChrome(window);
          return;
        }
        if (isPrivate || (state.commands && state.workspaceRepository)) {
          const earlyChrome = this.#takeEarlyChrome(window);
          try {
            new ZoarChromeController(
              window,
              state.workspaceRepository ?? null,
              signal,
              state.commands ?? null,
              earlyChrome,
              { isPrivate }
            ).start();
            if (!isPrivate) {
              maybeOpenZoarOnboarding(window);
            }
          } catch (error) {
            earlyChrome?.rollback();
            console.warn("Zoar chrome could not initialize", error);
          }
        } else {
          this.#rollbackEarlyChrome(window);
        }
      } else {
        this.#rollbackEarlyChrome(windowRef.deref());
      }
    } catch (error) {
      this.#rollbackEarlyChrome(windowRef.deref());
      if (!signal.aborted) {
        state.phase = "failed";
        state.lifetime.abort();
        console.error("Zoar window readiness failed", error);
      }
    } finally {
      signal.removeEventListener("abort", onAbort);
    }
  }

  uninit(window) {
    this.#rollbackEarlyChrome(window);
    const state = this.#windows.get(window);
    // Keep a weak tombstone even when unload happens before init.
    this.#windows.set(window, null);
    state?.lifetime.abort();
    if (window?.docShell) {
      try {
        lazy.ZoarMcpGateway.onWindowClosed(window);
      } catch {
        // Ignore if gateway not loaded.
      }
    }
  }

  getPhase(window) {
    const state = this.#windows.get(window);
    return state && !state.profileSignal.aborted ? state.phase : null;
  }

  getTabRegistry(window) {
    const state = this.#windows.get(window);
    return state?.phase === "ready" && !state.signal.aborted
      ? (state.tabRegistry ?? null)
      : null;
  }

  getWorkspaceRepository(window) {
    const state = this.#windows.get(window);
    return state?.phase === "ready" && !state.signal.aborted
      ? (state.workspaceRepository ?? null)
      : null;
  }

  getCommands(window) {
    const state = this.#windows.get(window);
    return state?.phase === "ready" && !state.signal.aborted
      ? (state.commands ?? null)
      : null;
  }
}

export const ZoarWindow = new ZoarWindowLifecycle();
