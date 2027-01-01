/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { KeyboardLockUtils } from "resource://gre/modules/KeyboardLockUtils.sys.mjs";
import { ShortcutUtils } from "resource://gre/modules/ShortcutUtils.sys.mjs";
import {
  hasNativeOverlay,
  observeNativeDismissal,
} from "moz-src:///browser/components/zoar/ui/chrome/NativeOverlay.sys.mjs";
import {
  projectRadialSession,
  refreshRadialSession,
  resolveNavigationTarget,
} from "moz-src:///browser/components/zoar/ui/navigation/NavigationProjection.sys.mjs";
import {
  RADIAL_MIN_HEIGHT,
  RADIAL_MIN_WIDTH,
  RadialSwitcherView,
} from "moz-src:///browser/components/zoar/ui/navigation/RadialSwitcherView.sys.mjs";

const FLUENT_RESOURCE = "browser/zoar.ftl";

function isShortcutCaptureFocused(win) {
  const chromeActive = win.document?.activeElement;
  if (chromeActive?.dataset?.zoarShortcutCapture) {
    return true;
  }
  const contentActive =
    win.gBrowser?.selectedBrowser?.contentDocument?.activeElement;
  return Boolean(contentActive?.dataset?.zoarShortcutCapture);
}

function isZoarChromeInputFocused(win) {
  const active = win.document?.activeElement;
  if (!active || !active.matches?.("input, textarea, select")) {
    return false;
  }
  return Boolean(
    active.closest?.(
      "[data-zoar-atlas], #zoar-clock-popup, #zoar-command-center"
    )
  );
}

export class RadialSwitcherController {
  #window;
  #document;
  #commands;
  #coordinator;
  #fallback;
  #lifetime;
  #unregister;
  #scope = null;
  #localized = false;

  constructor(window, commands, coordinator, fallback) {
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
    const sysCapture = { capture: true, mozSystemGroup: true };
    win.addEventListener("keydown", this.#onWindowKeyDown, sysCapture);
    this.#lifetime.signal.addEventListener(
      "abort",
      () => win.removeEventListener("keydown", this.#onWindowKeyDown, sysCapture),
      { once: true }
    );
    this.#unregister = this.#coordinator.register(() => this.close(false));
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

  handleShortcut() {
    if (this.#scope) {
      this.#step(this.#scope, 1);
      return true;
    }
    return this.open();
  }

  #onWindowKeyDown = event => {
    const win = this.#window;
    if (
      !this.#lifetime ||
      win.closed ||
      event.defaultPrevented ||
      event.isComposing ||
      event.keyCode === 229
    ) {
      return;
    }
    if (ShortcutUtils.getSystemActionForEvent(event) !== ShortcutUtils.CYCLE_TABS) {
      return;
    }
    if (isZoarChromeInputFocused(win)) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (
      win.fullScreen ||
      win.PointerLock?.isActive ||
      hasNativeOverlay(win) ||
      isShortcutCaptureFocused(win) ||
      KeyboardLockUtils.mustWaitForKeyboardLockRequestedReply(event)
    ) {
      return;
    }
    if (this.#scope) {
      event.preventDefault();
      event.stopPropagation();
      this.#step(this.#scope, event.shiftKey ? -1 : 1);
      return;
    }
    const visibleTabs = win.gBrowser?.visibleTabs;
    if (!visibleTabs || visibleTabs.length < 2) {
      return;
    }
    const snapshot = this.#commands.getSnapshot();
    if (!snapshot?.graph) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    this.open({ ctrlTabMode: true, reverse: event.shiftKey });
  };

  open = ({ ctrlTabMode = false, reverse = false } = {}) => {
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
    const session = projectRadialSession(snapshot, this.#commands.getTabActivity());
    if (ctrlTabMode && session.candidates.length < 2) {
      return false;
    }
    try {
      const origin = doc.activeElement;
      const closeSelf = () => this.close(false);
      this.#coordinator.activate(closeSelf);
      const view = new RadialSwitcherView(win);
      view.setCtrlTabMode(Boolean(ctrlTabMode));
      const lifetime = new win.AbortController();
      const { signal } = lifetime;
      if (reverse && session.candidates.length >= 2) {
        session.highlightIndex = session.candidates.length - 1;
      }
      const scope = (this.#scope = {
        view,
        lifetime,
        origin,
        session,
        ctrlTabMode: Boolean(ctrlTabMode),
        busy: false,
        selectingTab: false,
      });
      browserArea.append(view.panel);
      if (
        win
          .getComputedStyle(view.panel)
          .getPropertyValue("--zoar-radial-stylesheet")
          .trim() !== "mounted"
      ) {
        throw new Error("Zoar Radial Tab Switcher stylesheet could not be applied");
      }

      const listen = { signal };
      const capture = { signal, capture: true };
      const updateGeometry = () => {
        if (scope !== this.#scope) {
          return;
        }
        const area = browserArea.getBoundingClientRect();
        const availableWidth = Math.min(area.width, win.innerWidth);
        const availableHeight = Math.min(area.bottom, win.innerHeight) - area.top;
        if (availableHeight < 160 || availableWidth < 300) {
          this.close(false);
          return;
        }
        const nextLayout =
          availableWidth < RADIAL_MIN_WIDTH ||
          availableHeight < RADIAL_MIN_HEIGHT
            ? "list"
            : "ring";
        view.setLayout(nextLayout);
        view.render(scope.session);
      };
      const resize = new win.ResizeObserver(updateGeometry);
      resize.observe(browserArea);
      win.addEventListener("resize", updateGeometry, listen);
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

      if (scope.ctrlTabMode) {
        const sysCapture = { capture: true, mozSystemGroup: true };
        const onCtrlKeyUp = event => {
          if (scope !== this.#scope) {
            return;
          }
          if (
            event.key === "Control" ||
            event.keyCode === win.KeyEvent.DOM_VK_CONTROL
          ) {
            event.preventDefault();
            event.stopPropagation();
            this.#confirm(scope).catch(this.#fallback);
          }
        };
        const onCtrlEscape = event => {
          if (
            scope !== this.#scope ||
            event.isComposing ||
            event.key !== "Escape"
          ) {
            return;
          }
          event.preventDefault();
          event.stopPropagation();
          this.close(true);
        };
        win.addEventListener("keyup", onCtrlKeyUp, sysCapture);
        win.addEventListener("keydown", onCtrlEscape, sysCapture);
        signal.addEventListener(
          "abort",
          () => {
            win.removeEventListener("keyup", onCtrlKeyUp, sysCapture);
            win.removeEventListener("keydown", onCtrlEscape, sysCapture);
          },
          { once: true }
        );
        win.addEventListener(
          "blur",
          () => {
            if (scope === this.#scope) {
              this.close(false);
            }
          },
          listen
        );
      }

      // Dismiss if native UI switches tabs externally while Radial is open.
      win.gBrowser.tabContainer.addEventListener(
        "TabSelect",
        () => {
          if (!scope.selectingTab) {
            this.close(false);
          }
        },
        listen
      );

      // Refresh the live MRU list when tabs open, close, unload, or restore.
      const unsubscribe = this.#commands.subscribe(() => {
        if (scope !== this.#scope || scope.selectingTab) {
          return;
        }
        const current = this.#commands.getSnapshot();
        if (!current?.graph) {
          this.close(false);
          return;
        }
        scope.session = refreshRadialSession(
          scope.session,
          current,
          this.#commands.getTabActivity()
        );
        view.render(scope.session);
      });
      signal.addEventListener("abort", unsubscribe, { once: true });

      // Hover updates temporary highlight ONLY — never activates or loads tabs.
      view.panel.addEventListener(
        "pointerover",
        event => {
          const opt = event.target.closest?.("[data-radial-index]");
          if (!opt || scope !== this.#scope) {
            return;
          }
          const index = Number(opt.dataset.radialIndex);
          if (
            Number.isInteger(index) &&
            index >= 0 &&
            index < scope.session.candidates.length &&
            index !== scope.session.highlightIndex
          ) {
            scope.session.highlightIndex = index;
            view.render(scope.session);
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
          if (Object.hasOwn(target.dataset, "radialCancel")) {
            this.close(true);
          } else if (Object.hasOwn(target.dataset, "radialOverflowToggle")) {
            view.toggleOverflow();
            view.render(scope.session);
            view.focus();
          } else if (Object.hasOwn(target.dataset, "radialIndex")) {
            const index = Number(target.dataset.radialIndex);
            if (
              Number.isInteger(index) &&
              index >= 0 &&
              index < scope.session.candidates.length
            ) {
              scope.session.highlightIndex = index;
              this.#confirm(scope).catch(this.#fallback);
            }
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
          } else if (event.key === "Enter" || event.key === " ") {
            if (event.target.matches?.("[data-radial-overflow-toggle]")) {
              return;
            }
            event.preventDefault();
            event.stopPropagation();
            this.#confirm(scope).catch(this.#fallback);
          } else if (
            event.key === "ArrowRight" ||
            event.key === "ArrowDown" ||
            (event.key === "Tab" && !event.shiftKey && !event.ctrlKey)
          ) {
            event.preventDefault();
            event.stopPropagation();
            this.#step(scope, 1);
          } else if (
            event.key === "ArrowLeft" ||
            event.key === "ArrowUp" ||
            (event.key === "Tab" && event.shiftKey && !event.ctrlKey)
          ) {
            event.preventDefault();
            event.stopPropagation();
            this.#step(scope, -1);
          } else if (event.key === "Home") {
            event.preventDefault();
            event.stopPropagation();
            this.#jump(scope, 0);
          } else if (event.key === "End") {
            event.preventDefault();
            event.stopPropagation();
            this.#jump(scope, scope.session.candidates.length - 1);
          }
        },
        listen
      );

      updateGeometry();
      if (!signal.aborted) {
        view.focus();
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
    scope.session = null;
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

  #step(scope, delta) {
    const count = scope.session?.candidates.length ?? 0;
    if (!count) {
      return;
    }
    const current =
      scope.session.highlightIndex < 0 ? 0 : scope.session.highlightIndex;
    scope.session.highlightIndex = (current + delta + count) % count;
    scope.view.render(scope.session);
  }

  #jump(scope, index) {
    const count = scope.session?.candidates.length ?? 0;
    if (!count) {
      return;
    }
    scope.session.highlightIndex = Math.max(0, Math.min(count - 1, index));
    scope.view.render(scope.session);
  }

  async #confirm(scope) {
    if (
      scope !== this.#scope ||
      scope.busy ||
      hasNativeOverlay(this.#window)
    ) {
      return;
    }
    const candidate = scope.session.candidates[scope.session.highlightIndex];
    if (!candidate) {
      this.close(true);
      return;
    }
    const snapshot = this.#commands.getSnapshot();
    scope.session = refreshRadialSession(
      scope.session,
      snapshot,
      this.#commands.getTabActivity()
    );
    const target = scope.session.candidates.some(item => item.id === candidate.id)
      ? resolveNavigationTarget(snapshot, candidate)
      : null;
    if (!target) {
      scope.view.showStatus("zoar-radial-stale", true);
      scope.view.render(scope.session);
      return;
    }
    if (target.alreadySelected) {
      this.close(false);
      if (!hasNativeOverlay(this.#window)) {
        this.#window.gBrowser.selectedBrowser?.focus();
      }
      return;
    }
    scope.busy = true;
    scope.selectingTab = true;
    scope.view.clearStatus();
    try {
      const result = await this.#commands.execute(
        { ...target.command, type: "tab.selectLive" },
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
        scope.session = refreshRadialSession(
          scope.session,
          this.#commands.getSnapshot(),
          this.#commands.getTabActivity()
        );
        scope.view.showStatus("zoar-radial-stale", true);
        scope.view.render(scope.session);
      }
    } finally {
      scope.busy = false;
      scope.selectingTab = false;
    }
  }
}
