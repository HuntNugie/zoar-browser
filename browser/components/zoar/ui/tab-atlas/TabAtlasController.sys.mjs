/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import {
  TabAtlasView,
  removeClosingAtlasPanel,
} from "moz-src:///browser/components/zoar/ui/tab-atlas/TabAtlasView.sys.mjs";
import { openAtlasEditor } from "moz-src:///browser/components/zoar/ui/tab-atlas/TabAtlasEditing.sys.mjs";
import { listenForAtlasDrag } from "moz-src:///browser/components/zoar/ui/tab-atlas/TabAtlasDrag.sys.mjs";
import { hasNativeOverlay } from "moz-src:///browser/components/zoar/ui/chrome/NativeOverlay.sys.mjs";

const FLUENT_RESOURCE = "browser/zoar.ftl";

const INVALID_FEEDBACK = {
  "folder-cycle": "cycle",
  "protected-inbox": "inbox",
  "metadata-pending": "pending",
  "tab-unavailable": "target",
  "invalid-target": "target",
  "invalid-reorder-target": "target",
  "cross-workspace-parent": "destination",
  "cross-workspace-folder-move": "destination",
  "invalid-name": "name",
  "closed-window": "cancelled",
};

function showMutationResult(view, result) {
  const { status, reason, metadataDurability, graphCommitted } = result;
  let message;
  switch (status) {
    case "committed":
    case "applied":
      message = metadataDurability ? "native-save" : "saved";
      break;
    case "unchanged":
      message = "unchanged";
      break;
    case "partial":
      message = graphCommitted ? "graph-partial" : "partial";
      break;
    case "closed":
      message = "cancelled";
      break;
    case "stale-revision":
      message = "stale";
      break;
    default:
      message = Object.hasOwn(INVALID_FEEDBACK, reason)
        ? INVALID_FEEDBACK[reason]
        : "failed";
  }
  view.showStatus(
    "zoar-atlas-feedback-" + message,
    !["committed", "applied", "unchanged", "closed"].includes(status)
  );
}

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
  #openCommandCenter;
  #button;
  #scope;
  #localized = false;
  #destroyed = false;

  constructor(window, navBar, commands, fallback, openCommandCenter) {
    this.#window = window;
    this.#document = window.document;
    this.#navBar = navBar;
    this.#commands = commands;
    this.#fallback = fallback;
    this.#openCommandCenter = openCommandCenter;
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
    const extensions = doc.getElementById("unified-extensions-button");
    const anchor =
      extensions?.parentNode === widgets &&
      (address.compareDocumentPosition(extensions) &
        this.#window.Node.DOCUMENT_POSITION_FOLLOWING)
        ? extensions
        : address;
    anchor.after(button);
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
    this.close();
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
        this.open();
      }
    } catch (error) {
      this.#fallback(error);
    }
  };

  close() {
    this.#close();
    removeClosingAtlasPanel(
      this.#document.querySelector("[data-atlas-closing]")
    );
  }

  open(folderId = null) {
    const win = this.#window;
    const doc = this.#document;
    if (this.#destroyed || this.#scope || hasNativeOverlay(win)) {
      return false;
    }
    const browserArea = doc.getElementById("browser");
    const snapshot = this.#commands.getSnapshot();
    if (
      !browserArea ||
      !canShowAtlas(snapshot) ||
      (folderId !== null &&
        !snapshot.graph.folders.some(
          folder =>
            folder.id === folderId &&
            folder.workspaceId === snapshot.selectedWorkspaceId
        ))
    ) {
      return false;
    }
    removeClosingAtlasPanel(doc.querySelector("[data-atlas-closing]"));
    const view = new TabAtlasView(
      win,
      this.#fallback,
      Boolean(this.#openCommandCenter)
    );
    const { panel } = view;
    const lifetime = new win.AbortController();
    const { signal } = lifetime;
    const scope = (this.#scope = {
      view,
      lifetime,
      folderId,
      workspaceId: snapshot.selectedWorkspaceId,
    });
    const listen = { signal };
    const capture = { signal, capture: true };
    const island = doc.getElementById("zoar-flex-island-surface");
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
      const shell = island?.getBoundingClientRect();
      panel.style.setProperty(
        "--zoar-atlas-center",
        shell?.width ? shell.left + shell.width / 2 + "px" : "50%"
      );
      panel.style.setProperty("--zoar-atlas-anchor", top + "px");
      panel.style.setProperty("--zoar-atlas-space", available + "px");
    };
    place();
    if (signal.aborted) {
      return false;
    }
    this.#button.setAttribute("aria-controls", panel.id);
    this.#button.setAttribute("aria-expanded", "true");
    const observer = new win.ResizeObserver(place);
    observer.observe(browserArea);
    observer.observe(this.#navBar);
    if (island) {
      observer.observe(island);
    }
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

    let ownedSelectPopup;
    const outside = event => {
      if (
        !panel.contains(event.target) &&
        !this.#button.contains(event.target) &&
        !ownedSelectPopup?.contains(event.target)
      ) {
        this.#close();
      }
    };
    doc.addEventListener("pointerdown", outside, capture);
    doc.addEventListener("focusin", outside, capture);
    doc.addEventListener(
      "popupshowing",
      event => {
        if (
          event.target.parentElement?.id === "ContentSelectDropdown" &&
          doc.activeElement?.matches("select") &&
          panel.contains(doc.activeElement)
        ) {
          ownedSelectPopup = event.target;
          event.target.addEventListener(
            "popuphidden",
            () => {
              ownedSelectPopup = null;
            },
            { once: true, signal }
          );
        } else if (event.target.localName !== "tooltip") {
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
          if (scope.closeEditor) {
            this.#cancelEditor(scope);
          } else {
            this.#close("toggle");
          }
        }
      },
      listen
    );
    panel.addEventListener("click", this.#onClick, listen);
    listenForAtlasDrag(
      panel,
      signal,
      () => this.#commands.getSnapshot(),
      (command, revision) => this.#execute(scope, command, revision),
      (label, error) => view.showStatus(label, error)
    );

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
    return !signal.aborted;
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
        scope.closeEditor?.(false);
        scope.closeEditor = null;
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
    if (Object.hasOwn(target.dataset, "atlasCommandCenter")) {
      this.#openCommandCenter?.();
    } else if (Object.hasOwn(target.dataset, "atlasClose")) {
      this.#close("toggle");
    } else if (Object.hasOwn(target.dataset, "atlasNewTab") && !scope.busy) {
      this.#close();
      this.#document.getElementById("cmd_newNavigatorTabNoEvent").doCommand();
    } else if (target.dataset.atlasEdit && !scope.busy) {
      if (target.getAttribute("aria-expanded") === "true") {
        this.#cancelEditor(scope);
        return;
      }
      scope.closeEditor?.(false);
      scope.view.clearError();
      scope.closeEditor = openAtlasEditor(
        scope.view,
        target,
        this.#commands.getSnapshot(),
        scope.folderId,
        (command, revision) => {
          scope.closeEditor(true);
          scope.closeEditor = null;
          this.#execute(scope, command, revision);
        },
        () => this.#cancelEditor(scope),
        scope.lifetime.signal
      );
      if (!scope.closeEditor) {
        scope.view.showError("zoar-atlas-feedback-target");
      }
    } else if (Object.hasOwn(target.dataset, "atlasFolder")) {
      scope.closeEditor?.(false);
      scope.closeEditor = null;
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

  #cancelEditor(scope) {
    scope.closeEditor?.(true);
    scope.closeEditor = null;
    scope.view.showStatus("zoar-atlas-feedback-cancelled");
  }

  async #execute(
    scope,
    command,
    expectedRevision = this.#commands.getSnapshot()?.graphRevision
  ) {
    if (!scope || scope.busy) {
      return;
    }
    const restoreContentFocus =
      command.type === "tab.select" &&
      scope.view.panel.contains(this.#document.activeElement);
    scope.busy = true;
    scope.view.clearError();
    try {
      const result = await this.#commands.execute(
        { ...command, expectedRevision },
        scope.lifetime.signal
      );
      const { status } = result;
      if (this.#scope !== scope) {
        return;
      }
      if (command.type === "tab.select" && status === "applied") {
        this.#close(restoreContentFocus ? "content" : undefined);
        return;
      }
      if (command.type === "tab.select") {
        scope.view.showError("zoar-atlas-tab-error");
      } else if (status === "applied" && command.type === "tab.close") {
        scope.view.showStatus("zoar-atlas-feedback-tab-closed");
      } else if (status === "applied" && command.type === "tab.pin") {
        scope.view.showStatus(command.pinned ? "zoar-atlas-feedback-tab-pinned" : "zoar-atlas-feedback-tab-unpinned");
      } else {
        showMutationResult(scope.view, result);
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
    scope.closeEditor?.(false);
    scope.lifetime.abort();
    scope.view.destroy(restore === "toggle" || restore === "content");
    this.#button.setAttribute("aria-expanded", "false");
    this.#button.removeAttribute("aria-controls");
    if (restore === "content" && !hasNativeOverlay(this.#window)) {
      this.#window.gBrowser.selectedBrowser.focus();
    } else if (restore === "toggle" && this.#button.isConnected) {
      this.#button.focus({ preventScroll: true });
    }
  }
}
