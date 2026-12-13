/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { TabAtlasView } from "moz-src:///browser/components/zoar/ui/tab-atlas/TabAtlasView.sys.mjs";

const FLUENT_RESOURCE = "browser/zoar.ftl";

export function canShowAtlas(snapshot) {
  return Boolean(
    (snapshot?.health === "ready" || snapshot?.health === "recovered") &&
    snapshot.graph?.workspaces.some(
      workspace => workspace.id === snapshot.selectedWorkspaceId
    )
  );
}

export class TabAtlasController {
  #window;
  #document;
  #navBar;
  #commands;
  #fallback;
  #button;
  #scope;
  #localized = false;
  #destroyed = false;

  constructor(window, navBar, commands, fallback) {
    this.#window = window;
    this.#document = window.document;
    this.#navBar = navBar;
    this.#commands = commands;
    this.#fallback = fallback;
  }

  mount() {
    const doc = this.#document;
    const widgets = doc.getElementById("nav-bar-customization-target");
    const address = doc.getElementById("urlbar-container");
    if (
      widgets?.parentNode !== this.#navBar ||
      address?.parentNode !== widgets ||
      doc.getElementById("zoar-atlas-button")
    ) {
      throw new Error("Tab Atlas toolbar slot is unavailable");
    }
    const button = (this.#button = doc.createXULElement("toolbarbutton"));
    button.id = "zoar-atlas-button";
    button.className = "toolbarbutton-1 tabbable";
    button.setAttribute("skipintoolbarset", "true");
    button.setAttribute("overflows", "false");
    button.setAttribute("aria-expanded", "false");
    button.setAttribute("aria-haspopup", "dialog");
    doc.l10n.addResourceIds([FLUENT_RESOURCE]);
    this.#localized = true;
    doc.l10n.setAttributes(button, "zoar-atlas-toggle");
    widgets.insertBefore(button, address.nextSibling);
    if (
      this.#window
        .getComputedStyle(button)
        .getPropertyValue("--zoar-atlas-stylesheet")
        .trim() !== "mounted"
    ) {
      throw new Error("Tab Atlas stylesheet could not be applied");
    }
    button.addEventListener("command", this.#toggle);
  }

  destroy() {
    this.#destroyed = true;
    this.#close();
    this.#button?.removeEventListener("command", this.#toggle);
    this.#button?.remove();
    if (this.#localized) {
      this.#document.l10n.removeResourceIds([FLUENT_RESOURCE]);
      this.#localized = false;
    }
  }

  #toggle = () => {
    try {
      if (this.#scope) {
        this.#close("toggle");
      } else {
        this.#open();
      }
    } catch (error) {
      this.#fallback(error);
    }
  };

  #nativeSurfaceOpen() {
    const doc = this.#document;
    return (
      this.#window.gURLBar.hasAttribute("open") ||
      this.#window.gBrowser.selectedBrowser?.hasAttribute("tabDialogShowing") ||
      doc.querySelector(
        "#pointerlock-warning:popover-open, #fullscreen-warning:popover-open"
      ) ||
      Array.from(doc.querySelectorAll("panel, menupopup")).some(
        node => node.state === "open" || node.state === "showing"
      )
    );
  }

  #open() {
    const win = this.#window;
    const doc = this.#document;
    if (this.#destroyed || this.#nativeSurfaceOpen()) {
      return;
    }
    const browserArea = doc.getElementById("browser");
    if (!browserArea || !canShowAtlas(this.#commands.getSnapshot())) {
      return;
    }
    const view = new TabAtlasView(win, this.#fallback);
    const { panel } = view;
    const lifetime = new win.AbortController();
    const { signal } = lifetime;
    const scope = (this.#scope = { view, lifetime, folderId: null });
    const listen = { signal };
    const capture = { signal, capture: true };
    browserArea.append(panel);
    const place = () => {
      const area = browserArea.getBoundingClientRect();
      const top = Math.max(
        area.top,
        this.#navBar.getBoundingClientRect().bottom
      );
      const available = Math.min(area.bottom, win.innerHeight) - top;
      if (available < 160) {
        this.#close("toggle");
        return;
      }
      panel.style.setProperty("--zoar-atlas-anchor", top + "px");
      panel.style.setProperty("--zoar-atlas-space", available + "px");
    };
    place();
    if (signal.aborted) {
      return;
    }
    this.#button.setAttribute("aria-controls", panel.id);
    this.#button.setAttribute("aria-expanded", "true");
    const observer = new win.ResizeObserver(place);
    observer.observe(browserArea);
    observer.observe(this.#navBar);
    signal.addEventListener("abort", () => observer.disconnect(), {
      once: true,
    });

    const suspendForNative = () => {
      if (
        win.gURLBar.hasAttribute("open") ||
        win.gBrowser.selectedBrowser?.hasAttribute("tabDialogShowing")
      ) {
        this.#close();
      }
    };
    const nativeObserver = new win.MutationObserver(suspendForNative);
    nativeObserver.observe(win.gURLBar, { attributeFilter: ["open"] });
    nativeObserver.observe(browserArea, {
      subtree: true,
      attributeFilter: ["tabDialogShowing"],
    });
    signal.addEventListener("abort", () => nativeObserver.disconnect(), {
      once: true,
    });
    win.gBrowser.tabContainer.addEventListener(
      "TabSelect",
      suspendForNative,
      listen
    );

    const outside = event => {
      if (
        !panel.contains(event.target) &&
        !this.#button.contains(event.target)
      ) {
        this.#close();
      }
    };
    doc.addEventListener("pointerdown", outside, capture);
    doc.addEventListener("focusin", outside, capture);
    doc.addEventListener(
      "popupshowing",
      event => {
        if (event.target.localName !== "tooltip") {
          this.#close();
        }
      },
      capture
    );
    doc.addEventListener(
      "beforetoggle",
      event => {
        if (
          event.newState === "open" &&
          ["pointerlock-warning", "fullscreen-warning"].includes(
            event.target.id
          )
        ) {
          this.#close();
        }
      },
      capture
    );
    win.addEventListener(
      "DOMWillOpenModalDialog",
      () => this.#close(),
      capture
    );
    panel.addEventListener(
      "keydown",
      event => {
        if (
          event.key === "Escape" &&
          !event.isComposing &&
          !event.defaultPrevented
        ) {
          event.preventDefault();
          event.stopPropagation();
          this.#close("toggle");
        }
      },
      listen
    );
    panel.addEventListener("click", this.#onClick, listen);
    panel.addEventListener("change", this.#onWorkspace, listen);

    const unsubscribe = this.#commands.subscribe(() => {
      if (!scope.frame) {
        scope.frame = win.requestAnimationFrame(() => {
          scope.frame = null;
          this.#render(scope);
        });
      }
    });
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
      view.focusWorkspace();
    }
  }

  #render(scope, revealLocation = false) {
    if (scope !== this.#scope) {
      return;
    }
    try {
      const snapshot = this.#commands.getSnapshot();
      if (!canShowAtlas(snapshot)) {
        this.#close();
        return;
      }
      if (scope.workspaceId !== snapshot.selectedWorkspaceId) {
        scope.workspaceId = snapshot.selectedWorkspaceId;
        scope.folderId = null;
      }
      scope.folderId = scope.view.render(
        snapshot,
        scope.folderId,
        revealLocation
      );
    } catch (error) {
      this.#fallback(error);
    }
  }

  #onClick = event => {
    const target = event.target.closest?.("button");
    const scope = this.#scope;
    if (!target || target.disabled || !scope) {
      return;
    }
    if (Object.hasOwn(target.dataset, "atlasClose")) {
      this.#close("toggle");
    } else if (Object.hasOwn(target.dataset, "atlasFolder")) {
      scope.view.clearError();
      scope.folderId = target.dataset.atlasFolder || null;
      this.#render(scope, true);
    } else if (target.dataset.atlasTab) {
      this.#execute(scope, {
        type: "tab.select",
        tabId: target.dataset.atlasTab,
      });
    }
  };

  #onWorkspace = event => {
    this.#execute(this.#scope, {
      type: "workspace.select",
      workspaceId: event.target.value,
    });
  };

  async #execute(scope, command) {
    if (!scope || scope.busy) {
      return;
    }
    const expectedRevision = this.#commands.getSnapshot()?.graphRevision;
    const restoreContentFocus =
      command.type === "tab.select" &&
      scope.view.panel.contains(this.#document.activeElement);
    scope.busy = true;
    scope.view.clearError();
    try {
      const { status } = await this.#commands.execute(
        { ...command, expectedRevision },
        scope.lifetime.signal
      );
      if (this.#scope !== scope) {
        return;
      }
      if (command.type === "tab.select" && status === "applied") {
        this.#close(restoreContentFocus ? "content" : undefined);
        return;
      }
      if (status !== "applied" && status !== "unchanged") {
        scope.view.showError(
          command.type === "tab.select"
            ? "zoar-atlas-tab-error"
            : "zoar-atlas-workspace-error"
        );
      }
      this.#render(scope);
    } catch (error) {
      this.#fallback(error);
    } finally {
      scope.busy = false;
    }
  }

  #close(restore) {
    const scope = this.#scope;
    if (!scope) {
      return;
    }
    this.#scope = null;
    scope.lifetime.abort();
    scope.view.destroy();
    this.#button.setAttribute("aria-expanded", "false");
    this.#button.removeAttribute("aria-controls");
    if (restore === "content" && !this.#nativeSurfaceOpen()) {
      this.#window.gBrowser.selectedBrowser.focus();
    } else if (restore === "toggle" && this.#button.isConnected) {
      this.#button.focus({ preventScroll: true });
    }
  }
}
