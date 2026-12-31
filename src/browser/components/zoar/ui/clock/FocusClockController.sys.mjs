/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Per-window Flex Island Focus Clock Controller (M5-06).
 *
 * Responsibilities:
 * - Mounts compact `#zoar-clock-button` inside `#nav-bar-customization-target`
 *   (inside existing Black Flex Island `#zoar-flex-island-surface`).
 * - Displays compact digital local time + active countdown badge (normal windows only).
 * - Preserves horizontal viewport centering of Flex Island (`syncFlexIslandCentering`).
 * - Lazily imports & initializes `FocusClockPopupView.sys.mjs` ONLY when clicked.
 * - Integrates with `OverlayCoordinator` and native security prompt priority
 *   (`hasNativeOverlay`, `observeNativeDismissal`).
 * - Renders subtle non-blocking completion toast ONLY when targeted by the
 *   authoritative profile-scoped `FocusClockService` (zero multi-window duplicates).
 * - Strictly isolates Private Browsing windows (local read-only time only; zero
 *   subscription to normal-profile `FocusClockService`).
 */

import { AppConstants } from "resource://gre/modules/AppConstants.sys.mjs";
import { setTimeout, clearTimeout } from "resource://gre/modules/Timer.sys.mjs";
import { ALARM_MAX_DURATION_MS } from "moz-src:///browser/components/zoar/clock/FocusClockAudio.sys.mjs";
import {
  formatLocalClockTime,
  formatLocalDateLine,
  msUntilNextMinute,
  msUntilNextSecond,
} from "moz-src:///browser/components/zoar/clock/FocusClockModel.sys.mjs";
import { syncFlexIslandCentering } from "moz-src:///browser/components/zoar/ui/chrome/ZoarEarlyChrome.sys.mjs";
import {
  hasNativeOverlay,
  observeNativeDismissal,
} from "moz-src:///browser/components/zoar/ui/chrome/NativeOverlay.sys.mjs";

const HTML_NS = "http://www.w3.org/1999/xhtml";
const TOAST_AUTO_DISMISS_MS = 8_000;

export class FocusClockController {
  #window;
  #doc;
  #navBar;
  #service;
  #overlays;
  #isPrivate;
  #button = null;
  #timeSpan = null;
  #countdownSpan = null;
  #popupView = null;
  #popupClassPromise = null;
  #popupOpen = false;
  #popupLifetime = null;
  #mountLifetime = null;
  #unsubscribeService = null;
  #unregisterOverlay = null;
  #overlayCloseHandler = null;
  #ownedPopups = new Set();
  #lastInternalPointerTarget = null;
  #lastInternalPointerAt = 0;
  #privateTickTimer = null;
  #toastEl = null;
  #toastTimer = null;
  #toastAlarmEventKey = null;
  #lastCountdownVisible = false;
  #destroyed = false;

  constructor(
    window,
    navBar,
    service,
    overlays,
    { isPrivate = false } = {}
  ) {
    this.#window = window;
    this.#doc = window.document;
    this.#navBar = navBar;
    this.#service = isPrivate ? null : service;
    this.#overlays = overlays;
    this.#isPrivate = Boolean(isPrivate);
  }

  get isOpen() {
    return this.#popupOpen;
  }

  get button() {
    return this.#button;
  }

  mount() {
    if (this.#destroyed || this.#button || this.#window.closed) {
      return;
    }
    const doc = this.#doc;
    const target = doc.getElementById("nav-bar-customization-target");
    if (!target || target.parentNode !== this.#navBar) {
      return;
    }
    if (doc.getElementById("zoar-clock-button")) {
      return;
    }

    this.#mountLifetime = new this.#window.AbortController();
    const { signal } = this.#mountLifetime;

    const btn = doc.createElementNS(HTML_NS, "button");
    btn.type = "button";
    btn.id = "zoar-clock-button";
    btn.className = "toolbarbutton-1 tabbable zoar-clock-pill";
    btn.setAttribute("skipintoolbarset", "true");
    btn.setAttribute("overflows", "false");
    btn.setAttribute("aria-haspopup", "dialog");
    btn.setAttribute("aria-expanded", "false");
    btn.setAttribute("aria-label", "Focus Clock");

    const timeSpan = doc.createElementNS(HTML_NS, "span");
    timeSpan.className = "zoar-clock-time";
    timeSpan.id = "zoar-clock-time";

    const countdownSpan = doc.createElementNS(HTML_NS, "span");
    countdownSpan.className = "zoar-clock-countdown";
    countdownSpan.id = "zoar-clock-countdown";
    countdownSpan.hidden = true;

    btn.append(timeSpan, countdownSpan);

    // Anchor cleanly inside existing Flex Island right after #zoar-atlas-button
    const atlasBtn = doc.getElementById("zoar-atlas-button");
    const extBtn = doc.getElementById("unified-extensions-button");
    const urlbar = doc.getElementById("urlbar-container");
    const anchor =
      atlasBtn?.parentNode === target
        ? atlasBtn
        : extBtn?.parentNode === target
          ? extBtn
          : urlbar?.parentNode === target
            ? urlbar
            : null;
    if (anchor) {
      anchor.after(btn);
    } else {
      target.append(btn);
    }

    this.#button = btn;
    this.#timeSpan = timeSpan;
    this.#countdownSpan = countdownSpan;

    btn.addEventListener(
      "click",
      event => {
        event.stopPropagation();
        if (AppConstants.platform === "win" && event.detail > 1) {
          return;
        }
        void this.toggle();
      },
      { signal }
    );

    if (this.#overlays) {
      this.#overlayCloseHandler = () => this.close({ restoreFocus: false });
      this.#unregisterOverlay = this.#overlays.register(
        this.#overlayCloseHandler
      );
    }

    doc.addEventListener(
      "visibilitychange",
      () => {
        if (this.#isPrivate) {
          this.#schedulePrivateTick();
        } else {
          this.#service?.notifyVisibilityChanged();
        }
      },
      { signal }
    );

    this.#window.addEventListener(
      "resize",
      () => {
        if (this.#popupOpen && this.#popupView) {
          this.#popupView.position(this.#button);
        }
      },
      { signal }
    );

    if (this.#isPrivate) {
      this.#renderPrivateClock();
      this.#schedulePrivateTick();
    } else if (this.#service) {
      this.#unsubscribeService = this.#service.subscribe({
        onState: snap => this.#renderState(snap),
        onNotify: payload => this.#showToast(payload),
        getWindow: () => this.#window,
        isVisible: () =>
          !this.#destroyed && !this.#window.closed && !this.#doc.hidden,
        isPopupOpen: () => this.#popupOpen,
      });
    }

    syncFlexIslandCentering(this.#window, this.#navBar);
  }

  #getPrivateSnapshot() {
    const nowWall = Date.now();
    return Object.freeze({
      nowWall,
      use24Hour: true,
      clockText: formatLocalClockTime(nowWall, { use24Hour: true }),
      clockSecondsText: formatLocalClockTime(nowWall, {
        use24Hour: true,
        includeSeconds: true,
      }),
      dateText: formatLocalDateLine(nowWall),
      activeCountdown: null,
    });
  }

  #renderPrivateClock() {
    if (!this.#button || this.#destroyed) {
      return;
    }
    const snap = this.#getPrivateSnapshot();
    this.#timeSpan.textContent = snap.clockText;
    this.#countdownSpan.hidden = true;
    this.#button.setAttribute(
      "aria-label",
      `Focus Clock, ${snap.clockText} (Private Browsing)`
    );
    if (this.#popupOpen && this.#popupView) {
      this.#popupView.render(snap);
    }
  }

  #schedulePrivateTick() {
    if (this.#privateTickTimer !== null) {
      clearTimeout(this.#privateTickTimer);
      this.#privateTickTimer = null;
    }
    if (this.#destroyed || this.#window.closed || this.#doc.hidden) {
      return;
    }
    const nowWall = Date.now();
    const waitMs = this.#popupOpen
      ? msUntilNextSecond(nowWall)
      : msUntilNextMinute(nowWall);
    this.#privateTickTimer = setTimeout(() => {
      this.#privateTickTimer = null;
      this.#renderPrivateClock();
      this.#schedulePrivateTick();
    }, waitMs);
  }

  #renderState(snap) {
    if (!this.#button || this.#destroyed || !snap) {
      return;
    }
    this.#timeSpan.textContent = snap.clockText;
    const cd = snap.activeCountdown;
    const showCd = Boolean(cd);
    if (showCd) {
      this.#countdownSpan.hidden = false;
      this.#countdownSpan.textContent = cd.formatted;
      this.#countdownSpan.dataset.kind = cd.kind;
      this.#countdownSpan.dataset.status = cd.status;
      this.#button.setAttribute("data-countdown-active", "true");
      this.#button.setAttribute(
        "aria-label",
        `Focus Clock, ${snap.clockText}, ${cd.kind} ${cd.formatted} ${cd.status}`
      );
    } else {
      this.#countdownSpan.hidden = true;
      this.#countdownSpan.textContent = "";
      this.#button.removeAttribute("data-countdown-active");
      this.#button.setAttribute("aria-label", `Focus Clock, ${snap.clockText}`);
    }

    const ringing = snap.ringingAlarm ?? null;
    if (ringing) {
      this.#button.setAttribute("data-alarm-ringing", "true");
    } else {
      this.#button.removeAttribute("data-alarm-ringing");
      if (this.#toastAlarmEventKey) {
        this.#clearToast();
      }
    }

    if (showCd !== this.#lastCountdownVisible) {
      this.#lastCountdownVisible = showCd;
      syncFlexIslandCentering(this.#window, this.#navBar);
      if (this.#popupOpen && this.#popupView) {
        this.#popupView.position(this.#button);
      }
    }

    if (this.#popupOpen && this.#popupView) {
      this.#popupView.render(snap);
    }
  }

  async toggle() {
    if (this.#popupOpen) {
      this.close({ restoreFocus: true });
    } else {
      await this.open();
    }
  }

  #isNodeInsidePopupOrOwned(node, event = null) {
    const root = this.#popupView?.element;
    if (!root) {
      return false;
    }
    const checkNode = n => {
      if (!n || typeof n.nodeType !== "number") {
        return false;
      }
      if (root.contains(n) || this.#button?.contains(n)) {
        return true;
      }
      for (const popup of this.#ownedPopups) {
        if (popup === n || popup.contains?.(n)) {
          return true;
        }
      }
      return false;
    };
    if (checkNode(node)) {
      return true;
    }
    if (event?.originalTarget && checkNode(event.originalTarget)) {
      return true;
    }
    if (typeof event?.composedPath === "function") {
      for (const pathNode of event.composedPath()) {
        if (checkNode(pathNode)) {
          return true;
        }
      }
    }
    return false;
  }

  #isOwnedNativePopup(popupNode) {
    const root = this.#popupView?.element;
    if (!root || !popupNode) {
      return false;
    }
    const isSelectPopup =
      popupNode.id === "ContentSelectDropdownPopup" ||
      popupNode.parentElement?.id === "ContentSelectDropdown";
    if (isSelectPopup) {
      const active = this.#doc.activeElement;
      if (active && root.contains(active) && active.matches?.("select")) {
        return true;
      }
      // Allow pointer fallback ONLY while focus is unsettled during the exact
      // same pointer gesture on a <select> inside this popup (never stale).
      const focusUnsettled =
        !active ||
        active === this.#doc.body ||
        active === this.#doc.documentElement;
      const fromPointer =
        focusUnsettled &&
        this.#lastInternalPointerTarget &&
        Date.now() - this.#lastInternalPointerAt < 250 &&
        root.contains(this.#lastInternalPointerTarget) &&
        Boolean(this.#lastInternalPointerTarget.closest?.("select"));
      return Boolean(fromPointer);
    }

    if (popupNode.id === "DateTimePickerPanel") {
      const active = this.#doc.activeElement;
      return Boolean(active && root.contains(active));
    }

    // Native context menus (e.g., Cut/Copy/Paste) opened directly on an input inside the popup
    if (
      popupNode.localName === "menupopup" &&
      popupNode.triggerNode &&
      root.contains(popupNode.triggerNode)
    ) {
      return true;
    }
    return false;
  }

  #trackOwnedPopup(popupNode, signal) {
    this.#ownedPopups.add(popupNode);
    popupNode.addEventListener(
      "popuphidden",
      () => {
        this.#ownedPopups.delete(popupNode);
        this.#lastInternalPointerTarget = null;
        this.#lastInternalPointerAt = 0;
      },
      { once: true, signal }
    );
  }

  async open(mode = null) {
    if (this.#destroyed || this.#popupOpen || !this.#button || this.#window.closed) {
      return false;
    }
    if (hasNativeOverlay(this.#window)) {
      return false;
    }
    this.#overlays?.activate(this.#overlayCloseHandler);

    // Lazy module import: zero popup overhead until first user interaction.
    if (!this.#popupClassPromise) {
      this.#popupClassPromise = ChromeUtils.importESModule(
        "moz-src:///browser/components/zoar/ui/clock/FocusClockPopupView.sys.mjs"
      ).FocusClockPopupView;
    }
    const PopupViewClass = this.#popupClassPromise;
    if (this.#destroyed || this.#window.closed || hasNativeOverlay(this.#window)) {
      return false;
    }

    this.#ownedPopups.clear();
    this.#lastInternalPointerTarget = null;
    this.#lastInternalPointerAt = 0;
    this.#popupView = new PopupViewClass(this.#window, this.#service, {
      isPrivate: this.#isPrivate,
      onClose: opts => this.close(opts),
      hasOwnedPopupOpen: () => this.#ownedPopups.size > 0,
    });

    const snap = this.#isPrivate
      ? this.#getPrivateSnapshot()
      : this.#service?.getSnapshot();
    this.#popupOpen = true;
    this.#button.setAttribute("aria-expanded", "true");
    this.#popupView.mount(this.#button, snap);
    if (mode && !this.#isPrivate) {
      this.#popupView.setMode(mode);
    }

    this.#popupLifetime = new this.#window.AbortController();
    const { signal } = this.#popupLifetime;

    // Outside-click dismissal (preserves clicks inside popup, native anonymous
    // form controls, and native dropdowns/pickers owned by the popup).
    this.#doc.addEventListener(
      "pointerdown",
      event => {
        if (this.#isNodeInsidePopupOrOwned(event.target, event)) {
          if (this.#popupView?.element?.contains(event.target)) {
            this.#lastInternalPointerTarget = event.target;
            this.#lastInternalPointerAt = Date.now();
          }
          return;
        }
        this.close({ restoreFocus: false });
      },
      { signal, capture: true }
    );

    // Dismiss when user intentionally moves focus outside the popup (e.g., clicking
    // into a remote web page <browser> or focusing the address bar), while NEVER
    // dismissing for transient picker focus shifts or owned dropdowns.
    this.#doc.addEventListener(
      "focusin",
      event => {
        if (this.#ownedPopups.size > 0) {
          return;
        }
        const target = event.target;
        if (
          !target ||
          target === this.#doc ||
          target === this.#doc.body ||
          target === this.#doc.documentElement
        ) {
          return;
        }
        if (this.#isNodeInsidePopupOrOwned(target, event)) {
          if (!target.matches?.("select")) {
            this.#lastInternalPointerTarget = null;
            this.#lastInternalPointerAt = 0;
          }
          return;
        }
        this.close({ restoreFocus: false });
      },
      { signal, capture: true }
    );

    // Native security & permission prompt priority: dismiss immediately for
    // external browser/security overlays while preserving popups owned by Focus Clock.
    const browserArea = this.#doc.getElementById("browser");
    observeNativeDismissal(
      this.#window,
      browserArea,
      signal,
      () => this.close({ restoreFocus: false }),
      {
        isOwnedPopup: popupNode => {
          if (this.#isOwnedNativePopup(popupNode)) {
            this.#trackOwnedPopup(popupNode, signal);
            return true;
          }
          return false;
        },
      }
    );

    if (this.#isPrivate) {
      this.#schedulePrivateTick();
    } else {
      this.#service?.notifyVisibilityChanged();
    }
    return true;
  }

  close({ restoreFocus = false } = {}) {
    if (!this.#popupOpen) {
      return;
    }
    this.#popupOpen = false;
    this.#ownedPopups.clear();
    this.#lastInternalPointerTarget = null;
    this.#lastInternalPointerAt = 0;
    this.#popupLifetime?.abort();
    this.#popupLifetime = null;
    this.#popupView?.destroy();
    this.#popupView = null;
    this.#button?.setAttribute("aria-expanded", "false");
    if (restoreFocus && this.#button?.isConnected && !this.#window.closed) {
      try {
        this.#button.focus({ preventScroll: true });
      } catch {
        // Ignore.
      }
    }
    if (this.#isPrivate) {
      this.#schedulePrivateTick();
    } else {
      this.#service?.notifyVisibilityChanged();
    }
  }

  #showToast(payload) {
    if (this.#destroyed || this.#isPrivate || this.#window.closed || hasNativeOverlay(this.#window)) {
      return;
    }
    this.#clearToast();
    const isAlarm = payload.kind === "alarm";
    const doc = this.#doc;
    const toast = doc.createElementNS(HTML_NS, "div");
    toast.id = "zoar-clock-toast";
    toast.className = isAlarm
      ? "zoar-clock-toast zoar-clock-toast-alarm"
      : "zoar-clock-toast";
    toast.setAttribute("data-zoar-clock-toast", "");
    toast.setAttribute("data-kind", payload.kind || "info");
    toast.setAttribute("role", isAlarm ? "alert" : "status");
    toast.setAttribute("aria-live", isAlarm ? "assertive" : "polite");

    const textWrap = doc.createElementNS(HTML_NS, "div");
    textWrap.className = "zoar-clock-toast-copy";
    const titleEl = doc.createElementNS(HTML_NS, "strong");
    titleEl.className = "zoar-clock-toast-title";
    titleEl.textContent = payload.title;
    const bodyEl = doc.createElementNS(HTML_NS, "span");
    bodyEl.className = "zoar-clock-toast-body";
    bodyEl.textContent = payload.body;
    textWrap.append(titleEl, bodyEl);

    const actions = doc.createElementNS(HTML_NS, "div");
    actions.className = "zoar-clock-toast-actions";

    const stopAndDismiss = () => {
      if (isAlarm) {
        this.#service?.stopRingingAlarm(payload.eventKey);
      }
      this.#clearToast();
    };

    if (isAlarm) {
      const stopBtn = doc.createElementNS(HTML_NS, "button");
      stopBtn.type = "button";
      stopBtn.id = "zoar-clock-toast-stop";
      stopBtn.className = "zoar-clock-btn zoar-clock-btn-primary zoar-clock-btn-sm zoar-clock-toast-stop";
      stopBtn.textContent = "Stop";
      stopBtn.setAttribute("aria-label", "Stop alarm sound");
      stopBtn.addEventListener("click", stopAndDismiss);
      actions.append(stopBtn);
      this.#toastAlarmEventKey = payload.eventKey || "__alarm__";
    }

    const dismiss = doc.createElementNS(HTML_NS, "button");
    dismiss.type = "button";
    dismiss.className = "zoar-clock-toast-dismiss";
    dismiss.setAttribute(
      "aria-label",
      isAlarm ? "Stop and dismiss alarm" : "Dismiss notification"
    );
    dismiss.textContent = "×";
    dismiss.addEventListener("click", stopAndDismiss);
    actions.append(dismiss);

    toast.append(textWrap, actions);
    const host = doc.getElementById("browser") || doc.documentElement;
    host.append(toast);
    this.#toastEl = toast;

    this.#toastTimer = setTimeout(
      () => {
        this.#clearToast();
      },
      isAlarm ? ALARM_MAX_DURATION_MS : TOAST_AUTO_DISMISS_MS
    );
  }

  #clearToast() {
    if (this.#toastTimer !== null) {
      clearTimeout(this.#toastTimer);
      this.#toastTimer = null;
    }
    this.#toastAlarmEventKey = null;
    this.#toastEl?.remove();
    this.#toastEl = null;
  }

  destroy() {
    if (this.#destroyed) {
      return;
    }
    this.#destroyed = true;
    this.close({ restoreFocus: false });
    this.#clearToast();
    if (this.#privateTickTimer !== null) {
      clearTimeout(this.#privateTickTimer);
      this.#privateTickTimer = null;
    }
    this.#unsubscribeService?.();
    this.#unsubscribeService = null;
    this.#unregisterOverlay?.();
    this.#unregisterOverlay = null;
    this.#mountLifetime?.abort();
    this.#mountLifetime = null;
    this.#button?.remove();
    this.#button = null;
    this.#timeSpan = null;
    this.#countdownSpan = null;
  }
}
