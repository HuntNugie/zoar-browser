/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Explicit allowlist of passive, non-security Firefox tooltip/preview/hint
// panels that must NOT dismiss Zoar overlays (e.g. Tab Atlas left idle).
// Security, permission, identity, trust, protections, extension, app/context
// menu, and all unknown panels/menupopups ALWAYS fail-closed and dismiss.
const PASSIVE_NON_SECURITY_PANEL_IDS = new Set([
  "confirmation-hint",
  "tab-preview-panel",
  "tab-note-preview-panel",
  "tabgroup-preview-panel",
  "UITourTooltip",
  "UITourHighlightContainer",
  "feature-callout",
]);

export function resolvePopupTarget(event) {
  // Gecko's chrome default <tooltip> is Native Anonymous Content (NAC)
  // attached to <html id="main-window">. DOM retargeting reports
  // event.target === #main-window, while event.originalTarget exposes
  // the actual <tooltip>/<panel>/<menupopup> node.
  const original = event?.originalTarget;
  if (original && typeof original.localName === "string") {
    return original;
  }
  return event?.target || null;
}

export function isPassiveNonSecurityPopup(node) {
  if (!node) {
    return false;
  }
  if (node.localName === "tooltip") {
    return true;
  }
  if (node.localName === "panel") {
    if (node.getAttribute?.("role") === "tooltip") {
      return true;
    }
    if (node.id && PASSIVE_NON_SECURITY_PANEL_IDS.has(node.id)) {
      return true;
    }
  }
  return false;
}

export function hasNativeOverlay(window) {
  const { document, gBrowser, gURLBar } = window;
  return (
    gURLBar.hasAttribute("open") ||
    gBrowser.selectedBrowser?.hasAttribute("tabDialogShowing") ||
    Boolean(
      document.querySelector(
        "#pointerlock-warning:popover-open, #fullscreen-warning:popover-open"
      )
    ) ||
    Array.from(document.querySelectorAll("panel, menupopup")).some(
      node =>
        !isPassiveNonSecurityPopup(node) &&
        (node.state === "open" || node.state === "showing")
    )
  );
}

export function observeNativeDismissal(
  window,
  browserArea,
  signal,
  onDismiss,
  { isOwnedPopup = null } = {}
) {
  const doc = window.document;
  const capture = { signal, capture: true };
  const check = () => {
    if (
      window.gURLBar.hasAttribute("open") ||
      window.gBrowser.selectedBrowser?.hasAttribute("tabDialogShowing")
    ) {
      onDismiss();
    }
  };
  const observer = new window.MutationObserver(check);
  observer.observe(window.gURLBar, { attributeFilter: ["open"] });
  if (browserArea) {
    observer.observe(browserArea, {
      subtree: true,
      attributeFilter: ["tabDialogShowing"],
    });
  }
  signal.addEventListener("abort", () => observer.disconnect(), { once: true });
  doc.addEventListener(
    "popupshowing",
    event => {
      const popup = resolvePopupTarget(event);
      if (isPassiveNonSecurityPopup(popup)) {
        return;
      }
      if (typeof isOwnedPopup === "function" && isOwnedPopup(popup, event)) {
        return;
      }
      onDismiss();
    },
    capture
  );
  doc.addEventListener(
    "beforetoggle",
    event => {
      if (
        event.newState === "open" &&
        ["pointerlock-warning", "fullscreen-warning"].includes(event.target.id)
      ) {
        onDismiss();
      }
    },
    capture
  );
  window.addEventListener("DOMWillOpenModalDialog", () => onDismiss(), capture);
}

export class OverlayCoordinator {
  #overlays = new Set();

  register(close) {
    this.#overlays.add(close);
    return () => this.#overlays.delete(close);
  }

  activate(ownerClose) {
    for (const close of [...this.#overlays]) {
      if (close !== ownerClose) {
        try {
          close();
        } catch {
          // Best-effort peer overlay dismissal.
        }
      }
    }
  }

  closeAll() {
    this.activate(null);
  }
}
