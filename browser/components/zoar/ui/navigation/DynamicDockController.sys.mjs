/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import {
  hasNativeOverlay,
  observeNativeDismissal,
} from "moz-src:///browser/components/zoar/ui/chrome/NativeOverlay.sys.mjs";
import {
  projectDockCandidates,
  resolveNavigationTarget,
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
  #openAtlas;
  #openRadial;
  #fallback;
  #lifetime;
  #unregister;
  #scope = null;
  #localized = false;

  constructor(
    window,
    commands,
    coordinator,
    openAtlas,
    openRadial,
    fallback
  ) {
    this.#window = window;
    this.#document = window.document;
    this.#commands = commands;
    this.#coordinator = coordinator;
    this.#openAtlas = openAtlas;
    this.#openRadial = openRadial;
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
        }
      };
      const resize = new win.ResizeObserver(place);
      resize.observe(browserArea);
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

      view.panel.addEventListener(
        "keydown",
        event => {
          if (event.isComposing || event.defaultPrevented) {
            return;
          }
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            this.close(true);
          } else if (event.key === "ArrowRight") {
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
          if (Object.hasOwn(target.dataset, "dockClose")) {
            this.close(true);
          } else if (Object.hasOwn(target.dataset, "dockAtlas")) {
            this.close(false);
            this.#openAtlas?.(null);
          } else if (Object.hasOwn(target.dataset, "dockRadial")) {
            this.close(false);
            this.#openRadial?.();
          } else if (target.dataset.dockKey) {
            this.#activate(scope, target.dataset.dockKey).catch(this.#fallback);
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
      const projection = projectDockCandidates(
        snapshot,
        this.#commands.getTabActivity()
      );
      scope.view.render(projection);
    } catch (error) {
      this.#fallback(error);
    }
  }

  async #activate(scope, key) {
    if (scope !== this.#scope || scope.busy || hasNativeOverlay(this.#window)) {
      return;
    }
    const item = scope.view.getItem(key);
    const snapshot = this.#commands.getSnapshot();
    const target = resolveNavigationTarget(snapshot, item);
    if (!target) {
      scope.view.showStatus("zoar-dock-stale", true);
      this.#render(scope);
      return;
    }
    if (target.kind === "tab" && target.alreadySelected) {
      this.close(false);
      this.#window.gBrowser.selectedBrowser?.focus();
      return;
    }
    scope.busy = true;
    scope.selectingTab = target.kind === "tab";
    scope.view.clearStatus();
    try {
      const result = await this.#commands.execute(
        target.command,
        scope.lifetime.signal
      );
      if (scope !== this.#scope) {
        return;
      }
      if (target.kind === "tab" && result.status === "applied") {
        this.close(false);
        if (!hasNativeOverlay(this.#window)) {
          this.#window.gBrowser.selectedBrowser?.focus();
        }
      } else if (
        target.kind === "folder" &&
        ["applied", "unchanged"].includes(result.status) &&
        resolveNavigationTarget(this.#commands.getSnapshot(), item)
      ) {
        this.close(false);
        this.#openAtlas?.(target.folderId);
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
