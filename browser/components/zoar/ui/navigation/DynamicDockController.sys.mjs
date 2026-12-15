/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import {
  hasNativeOverlay,
  observeNativeDismissal,
} from "moz-src:///browser/components/zoar/ui/chrome/NativeOverlay.sys.mjs";
import {
  projectDockCandidates,
  projectManagePinnedTabs,
  resolveNavigationTarget,
  resolvePinCommand,
} from "moz-src:///browser/components/zoar/ui/navigation/NavigationProjection.sys.mjs";
import { DynamicDockView } from "moz-src:///browser/components/zoar/ui/navigation/DynamicDockView.sys.mjs";

const FLUENT_RESOURCE = "browser/zoar.ftl";

function isEditableTarget(target) {
  return Boolean(
    target?.matches?.("input, textarea, select, [contenteditable]")
  );
}

export class DynamicDockController {
  #window;
  #document;
  #commands;
  #coordinator;
  #fallback;
  #lifetime;
  #unregister;
  #scope = null;
  #localized = false;

  constructor(
    window,
    commands,
    coordinator,
    _openAtlas,
    _openRadial,
    fallback
  ) {
    this.#window = window;
    this.#document = window.document;
    this.#commands = commands;
    this.#coordinator = coordinator;
    this.#fallback = fallback;
  }

  mount() {
    const win = this.#window;
    this.#document.l10n.addResourceIds([FLUENT_RESOURCE]);
    this.#localized = true;
    this.#lifetime = new win.AbortController();
    this.#unregister = this.#coordinator.register(() => this.close(false));
    win.addEventListener("keydown", this.#onShortcut, {
      signal: this.#lifetime.signal,
    });
  }

  destroy() {
    this.close(false);
    this.#unregister?.();
    this.#unregister = null;
    this.#lifetime?.abort();
    this.#lifetime = null;
    if (this.#localized) {
      this.#document.l10n.removeResourceIds([FLUENT_RESOURCE]);
      this.#localized = false;
    }
  }

  get isOpen() {
    return Boolean(this.#scope);
  }

  toggle = () => {
    if (this.#scope) {
      this.close(true);
      return false;
    }
    return this.open();
  };

  #onShortcut = event => {
    const win = this.#window;
    if (
      event.code !== "KeyD" ||
      !event.altKey ||
      !event.shiftKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.defaultPrevented ||
      event.repeat ||
      event.isComposing ||
      event.target.ownerDocument !== this.#document ||
      this.#document.activeElement === win.gBrowser.selectedBrowser ||
      isEditableTarget(event.target)
    ) {
      return;
    }
    if (this.#scope) {
      this.close(true);
    } else if (!this.open()) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
  };

  open = () => {
    const win = this.#window;
    const doc = this.#document;
    const snapshot = this.#commands.getSnapshot();
    if (
      !this.#lifetime ||
      this.#scope ||
      !snapshot?.graph ||
      hasNativeOverlay(win)
    ) {
      return false;
    }
    const browserArea = doc.getElementById("browser");
    if (!browserArea || browserArea.clientHeight < 160) {
      return false;
    }
    try {
      const origin = doc.activeElement;
      const closeSelf = () => this.close(false);
      this.#coordinator.activate(closeSelf);
      const view = new DynamicDockView(win);
      const lifetime = new win.AbortController();
      const { signal } = lifetime;
      const scope = (this.#scope = {
        view,
        lifetime,
        origin,
        frame: null,
        busy: false,
        selectingTab: false,
        query: "",
        hoveredTabId: null,
        focusedTabId: null,
      });
      browserArea.append(view.panel);
      if (
        win
          .getComputedStyle(view.panel)
          .getPropertyValue("--zoar-dock-stylesheet")
          .trim() !== "mounted"
      ) {
        throw new Error("Zoar Dynamic Dock stylesheet could not be applied");
      }

      const listen = { signal };
      const capture = { signal, capture: true };
      const place = () => {
        if (browserArea.clientHeight < 160 || win.innerWidth < 320) {
          this.close(false);
          return;
        }
        view.repositionTooltip();
      };
      const resize = new win.ResizeObserver(place);
      resize.observe(browserArea);
      win.addEventListener("resize", place, listen);
      signal.addEventListener("abort", () => resize.disconnect(), {
        once: true,
      });

      observeNativeDismissal(win, browserArea, signal, () => this.close(false));

      const outside = event => {
        if (!view.panel.contains(event.target)) {
          this.close(false);
        }
      };
      doc.addEventListener("pointerdown", outside, capture);
      doc.addEventListener("focusin", outside, capture);

      win.gBrowser.tabContainer.addEventListener(
        "TabSelect",
        () => {
          if (!scope.selectingTab) {
            this.#scheduleRender(scope);
          }
        },
        listen
      );

      // Passive hover tooltip on pinned icons (never activates or loads tabs).
      view.strip.addEventListener(
        "pointerover",
        event => {
          const tile = event.target.closest?.("[data-dock-tab]");
          if (!tile || scope !== this.#scope) {
            return;
          }
          const tabId = tile.dataset.dockTab;
          if (scope.hoveredTabId === tabId) {
            return;
          }
          scope.hoveredTabId = tabId;
          this.#syncTooltip(scope, tile);
        },
        listen
      );

      view.strip.addEventListener(
        "pointerout",
        event => {
          const tile = event.target.closest?.("[data-dock-tab]");
          if (!tile || scope !== this.#scope) {
            return;
          }
          const related = event.relatedTarget?.closest?.("[data-dock-tab]");
          if (related === tile) {
            return;
          }
          if (!related) {
            scope.hoveredTabId = null;
            this.#syncTooltip(scope);
          }
        },
        listen
      );

      // Passive keyboard-focus tooltip on pinned icons.
      view.strip.addEventListener(
        "focusin",
        event => {
          const tile = event.target.closest?.("[data-dock-tab]");
          if (!tile || scope !== this.#scope) {
            return;
          }
          scope.focusedTabId = tile.dataset.dockTab;
          this.#syncTooltip(scope, tile);
        },
        listen
      );

      view.strip.addEventListener(
        "focusout",
        event => {
          const tile = event.target.closest?.("[data-dock-tab]");
          if (!tile || scope !== this.#scope) {
            return;
          }
          const related = event.relatedTarget?.closest?.("[data-dock-tab]");
          if (!related) {
            scope.focusedTabId = null;
            this.#syncTooltip(scope);
          }
        },
        listen
      );

      view.strip.addEventListener(
        "scroll",
        () => {
          if (scope === this.#scope) {
            view.repositionTooltip();
          }
        },
        { signal, passive: true }
      );

      // Local metadata-only search inside Manage Pinned Tabs.
      view.manager.addEventListener(
        "input",
        event => {
          if (
            scope !== this.#scope ||
            !view.isManagerOpen ||
            event.target !== view.manageSearch
          ) {
            return;
          }
          scope.query = event.target.value;
          this.#renderManager(scope);
        },
        listen
      );

      win.addEventListener(
        "keydown",
        event => {
          if (
            event.key !== "Escape" ||
            event.isComposing ||
            event.defaultPrevented ||
            scope !== this.#scope
          ) {
            return;
          }
          event.preventDefault();
          event.stopPropagation();
          if (view.isManagerOpen) {
            this.#closeManager(scope, true);
          } else {
            this.close(true);
          }
        },
        listen
      );

      view.panel.addEventListener(
        "keydown",
        event => {
          if (event.isComposing || event.defaultPrevented) {
            return;
          }
          if (view.isManagerOpen && view.manager.contains(event.target)) {
            if (event.key === "ArrowDown") {
              event.preventDefault();
              event.stopPropagation();
              view.moveManagerFocus(1);
            } else if (event.key === "ArrowUp") {
              event.preventDefault();
              event.stopPropagation();
              view.moveManagerFocus(-1);
            }
            return;
          }
          if (event.key === "ArrowRight") {
            event.preventDefault();
            view.moveFocus(1);
          } else if (event.key === "ArrowLeft") {
            event.preventDefault();
            view.moveFocus(-1);
          } else if (event.key === "Home") {
            event.preventDefault();
            view.moveFocus("home");
          } else if (event.key === "End") {
            event.preventDefault();
            view.moveFocus("end");
          }
        },
        listen
      );

      view.panel.addEventListener(
        "click",
        event => {
          const target = event.target.closest?.("button");
          if (!target || target.disabled || scope !== this.#scope) {
            return;
          }
          if (Object.hasOwn(target.dataset, "dockManage")) {
            if (view.isManagerOpen) {
              this.#closeManager(scope, true);
            } else {
              this.#openManager(scope);
            }
          } else if (Object.hasOwn(target.dataset, "dockManageClose")) {
            this.#closeManager(scope, true);
          } else if (target.dataset.dockManageTab) {
            this.#togglePin(scope, target.dataset.dockManageTab).catch(
              this.#fallback
            );
          } else if (target.dataset.dockTab) {
            this.#activate(scope, target.dataset.dockTab).catch(this.#fallback);
          }
        },
        listen
      );

      const unsubscribe = this.#commands.subscribe(() =>
        this.#scheduleRender(scope)
      );
      signal.addEventListener(
        "abort",
        () => {
          unsubscribe();
          win.cancelAnimationFrame(scope.frame);
        },
        { once: true }
      );

      this.#render(scope);
      if (!signal.aborted) {
        view.focusInitial();
      }
      return !signal.aborted;
    } catch (error) {
      this.#fallback(error);
      return false;
    }
  };

  close(restoreFocus = false) {
    const scope = this.#scope;
    if (!scope) {
      return;
    }
    this.#scope = null;
    scope.query = "";
    scope.hoveredTabId = null;
    scope.focusedTabId = null;
    scope.lifetime.abort();
    scope.view.destroy();
    if (
      restoreFocus &&
      !this.#window.closed &&
      !hasNativeOverlay(this.#window)
    ) {
      const origin = scope.origin?.isConnected
        ? scope.origin
        : this.#document.getElementById("zoar-atlas-button");
      origin?.focus({ preventScroll: true });
    }
  }

  #openManager(scope) {
    if (scope !== this.#scope) {
      return;
    }
    scope.query = "";
    scope.hoveredTabId = null;
    scope.focusedTabId = null;
    scope.view.clearStatus();
    scope.view.openManager();
    this.#renderManager(scope);
    scope.view.manageSearch?.focus({ preventScroll: true });
  }

  #closeManager(scope, restoreToSettings = false) {
    if (scope !== this.#scope || !scope.view.isManagerOpen) {
      return;
    }
    scope.query = "";
    scope.view.closeManager();
    if (restoreToSettings && !this.#window.closed) {
      scope.view.manageButton?.focus({ preventScroll: true });
    }
  }

  #syncTooltip(scope, preferredAnchor = null) {
    if (scope !== this.#scope) {
      return;
    }
    if (scope.view.isManagerOpen) {
      scope.view.hideTooltip();
      return;
    }
    const targetId = scope.hoveredTabId ?? scope.focusedTabId;
    if (!targetId) {
      scope.view.hideTooltip();
      return;
    }
    const item = scope.view.getItem(targetId);
    const anchor =
      preferredAnchor && preferredAnchor.dataset?.dockTab === targetId
        ? preferredAnchor
        : scope.view.strip.querySelector(
            `[data-dock-tab="${this.#window.CSS.escape(targetId)}"]`
          );
    if (item && anchor) {
      scope.view.showTooltip(item, anchor);
    } else {
      scope.view.hideTooltip();
    }
  }

  #scheduleRender(scope) {
    if (scope !== this.#scope || scope.frame) {
      return;
    }
    scope.frame = this.#window.requestAnimationFrame(() => {
      scope.frame = null;
      this.#render(scope);
    });
  }

  #render(scope) {
    if (scope !== this.#scope) {
      return;
    }
    try {
      const snapshot = this.#commands.getSnapshot();
      if (!snapshot?.graph) {
        this.close(false);
        return;
      }
      const activity = this.#commands.getTabActivity();
      const projection = projectDockCandidates(snapshot, activity);
      scope.view.render(projection);
      if (scope.view.isManagerOpen) {
        this.#renderManager(scope, snapshot, activity);
      } else {
        this.#syncTooltip(scope);
      }
    } catch (error) {
      this.#fallback(error);
    }
  }

  #renderManager(scope, snapshot = null, activity = null) {
    if (scope !== this.#scope || !scope.view.isManagerOpen) {
      return;
    }
    const snap = snapshot ?? this.#commands.getSnapshot();
    if (!snap?.graph) {
      this.close(false);
      return;
    }
    const act = activity ?? this.#commands.getTabActivity();
    const projection = projectManagePinnedTabs(snap, act, scope.query);
    scope.view.renderManager(projection);
  }

  async #togglePin(scope, tabId) {
    if (scope !== this.#scope || scope.busy || hasNativeOverlay(this.#window)) {
      return;
    }
    const snapshot = this.#commands.getSnapshot();
    const liveRow = snapshot?.tabs?.find(tab => tab.persistentId === tabId);
    if (!liveRow || liveRow.hidden || !liveRow.membership) {
      scope.view.showStatus("zoar-dock-stale", true);
      this.#render(scope);
      return;
    }
    const nextPinned = !Boolean(liveRow.pinned);
    const resolved = resolvePinCommand(snapshot, tabId, nextPinned);
    if (!resolved) {
      scope.view.showStatus("zoar-dock-stale", true);
      this.#render(scope);
      return;
    }
    if (resolved.unchanged) {
      this.#render(scope);
      return;
    }
    scope.busy = true;
    scope.view.clearStatus();
    try {
      const result = await this.#commands.execute(
        resolved.command,
        scope.lifetime.signal
      );
      if (scope !== this.#scope) {
        return;
      }
      if (!["applied", "unchanged"].includes(result.status)) {
        scope.view.showStatus(
          result.status === "invalid-target"
            ? "zoar-dock-stale"
            : "zoar-dock-pin-failed",
          true
        );
      }
      this.#render(scope);
    } finally {
      scope.busy = false;
    }
  }

  async #activate(scope, tabId) {
    if (scope !== this.#scope || scope.busy || hasNativeOverlay(this.#window)) {
      return;
    }
    const item = scope.view.getItem(tabId);
    const snapshot = this.#commands.getSnapshot();
    const target = resolveNavigationTarget(snapshot, item);
    if (!target) {
      scope.view.showStatus("zoar-dock-stale", true);
      this.#render(scope);
      return;
    }
    if (target.alreadySelected) {
      this.close(false);
      this.#window.gBrowser.selectedBrowser?.focus();
      return;
    }
    scope.busy = true;
    scope.selectingTab = true;
    scope.view.clearStatus();
    try {
      const result = await this.#commands.execute(
        target.command,
        scope.lifetime.signal
      );
      if (scope !== this.#scope) {
        return;
      }
      if (result.status === "applied") {
        this.close(false);
        if (!hasNativeOverlay(this.#window)) {
          this.#window.gBrowser.selectedBrowser?.focus();
        }
      } else {
        scope.view.showStatus("zoar-dock-stale", true);
        this.#render(scope);
      }
    } finally {
      scope.busy = false;
      scope.selectingTab = false;
    }
  }
}
