/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Zoar Browser — Soft Aurora Wave loading indicator controller.
 *
 * Architecture & performance invariants:
 * - Mounted as a purely decorative, non-interactive layer (`z-index: -2`,
 *   `pointer-events: none`, `aria-hidden="true"`, clipped strictly to `#nav-bar`)
 *   directly behind the floating Black Flex Island capsule (`#zoar-flex-island-surface`).
 * - Uses static pre-baked organic SVG ribbon assets (`aurora-ribbon-primary.svg` and
 *   `aurora-ribbon-secondary.svg`) composited via pure GPU `translate3d` with zero
 *   inline SVG DOM trees, zero CSS mask render-target passes, zero CSS blur filters,
 *   zero JavaScript animation loops, zero polling, zero per-tab timers, zero WebGL,
 *   zero network requests, and zero external libraries.
 * - Driven exclusively by Firefox's authoritative active-tab `nsIWebProgressListener`
 *   (`gBrowser.addProgressListener`) and `TabSelect` / `visibilitychange` events.
 * - Completely stops CSS animations (`animation: none`) when idle, when loading
 *   completes/cancels/fails, or when the window is hidden.
 * - Never accesses `tab.linkedBrowser` on lazy-restored `[pending]` tabs.
 * - Strictly per-window; works identically in Normal and Private Browsing windows
 *   with zero cross-window or cross-profile state sharing.
 */

import { setTimeout, clearTimeout } from "resource://gre/modules/Timer.sys.mjs";

const HTML_NS = "http://www.w3.org/1999/xhtml";

// Slightly longer than the 420ms CSS fade-out transition so GPU animations
// stop cleanly right after opacity reaches 0.
const FADE_OUT_CLEANUP_MS = 480;

export class AuroraWaveController {
  #window;
  #doc;
  #navBar;
  #root = null;
  #lifetime = null;
  #progressListener = null;
  #fadeOutTimer = null;
  #loading = false;
  #mounted = false;
  #destroyed = false;

  constructor(window, navBar) {
    this.#window = window;
    this.#doc = window.document;
    this.#navBar = navBar;
  }

  get isLoading() {
    return this.#loading;
  }

  get element() {
    return this.#root;
  }

  mount() {
    if (this.#destroyed || this.#mounted || this.#window.closed || !this.#navBar) {
      return;
    }
    const doc = this.#doc;
    if (doc.getElementById("zoar-aurora-wave")) {
      return;
    }

    const root = doc.createElementNS(HTML_NS, "div");
    root.id = "zoar-aurora-wave";
    root.className = "zoar-aurora-wave";
    root.setAttribute("aria-hidden", "true");
    root.setAttribute("skipintoolbarset", "true");
    root.setAttribute("data-zoar-aurora", "true");

    const glow = doc.createElementNS(HTML_NS, "div");
    glow.className = "zoar-aurora-glow";
    glow.setAttribute("aria-hidden", "true");

    const primaryRibbon = doc.createElementNS(HTML_NS, "div");
    primaryRibbon.className = "zoar-aurora-ribbon zoar-aurora-ribbon-primary";
    primaryRibbon.setAttribute("aria-hidden", "true");

    const secondaryRibbon = doc.createElementNS(HTML_NS, "div");
    secondaryRibbon.className = "zoar-aurora-ribbon zoar-aurora-ribbon-secondary";
    secondaryRibbon.setAttribute("aria-hidden", "true");

    root.append(glow, primaryRibbon, secondaryRibbon);
    // Insert as first decorative child of #nav-bar; CSS z-index:-2 keeps it strictly
    // behind #zoar-flex-island-surface (z-index:-1) and all interactive toolbar controls.
    this.#navBar.prepend(root);

    this.#root = root;
    this.#mounted = true;
    this.#lifetime = new this.#window.AbortController();
    const { signal } = this.#lifetime;

    // Cleanly stop GPU animations right when fade-out opacity transition finishes.
    root.addEventListener(
      "transitionend",
      event => {
        if (event.target === root && event.propertyName === "opacity" && !this.#loading) {
          this.#finishFadeOut();
        }
      },
      { signal }
    );

    const gBrowser = this.#window.gBrowser;
    if (gBrowser) {
      this.#progressListener = {
        QueryInterface: ChromeUtils.generateQI([
          "nsIWebProgressListener",
          "nsISupportsWeakReference",
        ]),
        onStateChange: (_webProgress, _request, stateFlags, _status) => {
          if (this.#destroyed || this.#window.closed) {
            return;
          }
          if ((stateFlags & Ci.nsIWebProgressListener.STATE_IS_NETWORK) === 0) {
            return;
          }
          if (stateFlags & Ci.nsIWebProgressListener.STATE_START) {
            if (!this.#doc.hidden && !this.#isSelectedTabPending()) {
              this.#setLoading(true);
            }
          } else if (stateFlags & Ci.nsIWebProgressListener.STATE_STOP) {
            this.#setLoading(false);
          }
        },
        onLocationChange: () => {
          if (!this.#destroyed && !this.#window.closed) {
            this.#syncFromSelectedTab();
          }
        },
        onProgressChange() {},
        onStatusChange() {},
        onSecurityChange() {},
        onContentBlockingEvent() {},
      };
      gBrowser.addProgressListener(this.#progressListener);

      gBrowser.tabContainer?.addEventListener(
        "TabSelect",
        () => this.#syncFromSelectedTab(),
        { signal }
      );
    }

    doc.addEventListener(
      "visibilitychange",
      () => {
        if (this.#doc.hidden) {
          this.#setLoading(false, { immediate: true });
        } else {
          this.#syncFromSelectedTab();
        }
      },
      { signal }
    );

    this.#syncFromSelectedTab();
  }

  #isSelectedTabPending() {
    const tab = this.#window.gBrowser?.selectedTab;
    return Boolean(!tab || tab.closing || tab.hasAttribute("pending"));
  }

  #isTabActivelyLoading(tab) {
    // CRITICAL lazy-loading invariant: NEVER inspect linkedBrowser on a pending tab.
    if (!tab || tab.closing || tab.hasAttribute("pending")) {
      return false;
    }
    if (tab.hasAttribute("busy")) {
      return true;
    }
    try {
      return Boolean(tab.linkedBrowser?.webProgress?.isLoadingDocument);
    } catch {
      return false;
    }
  }

  #syncFromSelectedTab() {
    if (this.#destroyed || !this.#mounted || this.#window.closed) {
      return;
    }
    if (this.#doc.hidden) {
      this.#setLoading(false, { immediate: true });
      return;
    }
    const tab = this.#window.gBrowser?.selectedTab;
    this.#setLoading(this.#isTabActivelyLoading(tab));
  }

  #clearFadeTimer() {
    if (this.#fadeOutTimer !== null) {
      clearTimeout(this.#fadeOutTimer);
      this.#fadeOutTimer = null;
    }
  }

  #finishFadeOut() {
    this.#clearFadeTimer();
    if (!this.#loading && this.#root) {
      this.#root.removeAttribute("data-animating");
    }
  }

  #setLoading(nextLoading, { immediate = false } = {}) {
    const active = Boolean(nextLoading);
    if (!this.#mounted || !this.#root || !this.#navBar) {
      return;
    }

    if (active) {
      this.#clearFadeTimer();
      this.#loading = true;
      this.#root.setAttribute("data-animating", "true");
      this.#navBar.setAttribute("data-zoar-loading", "true");
      return;
    }

    const wasLoading = this.#loading;
    this.#loading = false;
    this.#navBar.removeAttribute("data-zoar-loading");

    if (immediate || !wasLoading) {
      this.#finishFadeOut();
      return;
    }

    // Keep animating briefly while CSS opacity fades cleanly to 0, then stop all GPU work.
    this.#clearFadeTimer();
    this.#fadeOutTimer = setTimeout(() => {
      this.#fadeOutTimer = null;
      this.#finishFadeOut();
    }, FADE_OUT_CLEANUP_MS);
  }

  destroy() {
    if (this.#destroyed) {
      return;
    }
    this.#destroyed = true;
    this.#mounted = false;
    this.#loading = false;
    this.#clearFadeTimer();
    this.#lifetime?.abort();
    this.#lifetime = null;
    if (this.#progressListener && this.#window.gBrowser) {
      try {
        this.#window.gBrowser.removeProgressListener(this.#progressListener);
      } catch {
        // Ignore during late window teardown.
      }
    }
    this.#progressListener = null;
    this.#navBar?.removeAttribute("data-zoar-loading");
    this.#root?.remove();
    this.#root = null;
  }
}
