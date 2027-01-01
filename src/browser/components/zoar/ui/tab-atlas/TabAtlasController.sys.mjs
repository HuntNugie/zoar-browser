/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import {
  PrivateTabAtlasView,
  TabAtlasView,
  removeClosingAtlasPanel,
} from "moz-src:///browser/components/zoar/ui/tab-atlas/TabAtlasView.sys.mjs";
import { openAtlasEditor } from "moz-src:///browser/components/zoar/ui/tab-atlas/TabAtlasEditing.sys.mjs";
import { listenForAtlasDrag } from "moz-src:///browser/components/zoar/ui/tab-atlas/TabAtlasDrag.sys.mjs";
import {
  SPATIAL_NARROW_BREAKPOINT,
  stepSpatialPosition,
} from "moz-src:///browser/components/zoar/ui/tab-atlas/TabAtlasSpatial.sys.mjs";
import {
  hasNativeOverlay,
  observeNativeDismissal,
} from "moz-src:///browser/components/zoar/ui/chrome/NativeOverlay.sys.mjs";
import {
  formatShortcutForAria,
  formatShortcutForDisplay,
  readConfiguredShortcuts,
} from "moz-src:///browser/components/zoar/ZoarShortcuts.sys.mjs";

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
  "invalid-position": "position",
  "invalid-folder-icon": "folder-icon",
  "folder-icon-storage-limit": "folder-icon-limit",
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

function positionAtlasPanel(win, browserArea, navBar, island, panel) {
  const area = browserArea.getBoundingClientRect();
  const top = Math.max(area.top, navBar.getBoundingClientRect().bottom);
  const available = Math.min(area.bottom, win.innerHeight) - top;
  if (available < 160) {
    return false;
  }
  const shell = island?.getBoundingClientRect();
  panel.style.setProperty(
    "--zoar-atlas-center",
    shell?.width ? shell.left + shell.width / 2 + "px" : "50%"
  );
  panel.style.setProperty("--zoar-atlas-anchor", top + "px");
  panel.style.setProperty("--zoar-atlas-space", available + "px");
  return true;
}

export function canShowAtlas(snapshot) {
  return Boolean(
    (snapshot?.health === "ready" || snapshot?.health === "recovered") &&
    snapshot.graph?.workspaces.some(
      workspace => workspace.id === snapshot.selectedWorkspaceId
    )
  );
}

function activeTabLocation(snapshot) {
  const tab = snapshot.tabs.find(row => row.selected && !row.hidden);
  const membership = tab?.membership;
  const workspaceId = snapshot.graph.workspaces.some(
    workspace => workspace.id === membership?.workspaceId
  )
    ? membership.workspaceId
    : snapshot.selectedWorkspaceId;
  const folderId = snapshot.graph.folders.find(
    folder =>
      folder.id === membership?.folderId && folder.workspaceId === workspaceId
  )?.id ?? null;
  return { workspaceId, folderId, tabId: tab?.id };
}

export class TabAtlasController {
  #window;
  #document;
  #navBar;
  #commands;
  #fallback;
  #openCommandCenter;
  #coordinator;
  #openDock;
  #openRadial;
  #getCapabilities;
  #unregister;
  #overlayCloseHandler = null;
  #button;
  #scope;
  #localized = false;
  #destroyed = false;

  constructor(
    window,
    navBar,
    commands,
    fallback,
    openCommandCenter,
    coordinator = null,
    openDock = null,
    openRadial = null,
    getCapabilities = null
  ) {
    this.#window = window;
    this.#document = window.document;
    this.#navBar = navBar;
    this.#commands = commands;
    this.#fallback = fallback;
    this.#openCommandCenter = openCommandCenter;
    this.#coordinator = coordinator;
    this.#openDock = openDock;
    this.#openRadial = openRadial;
    this.#getCapabilities = getCapabilities;
  }

  mount(adoptedSlot = null) {
    const doc = this.#document;
    const widgets = doc.getElementById("nav-bar-customization-target");
    const address = doc.getElementById("urlbar-container");
    const existingButton = doc.getElementById("zoar-atlas-button");
    const adopting =
      Boolean(adoptedSlot?.button) &&
      adoptedSlot.button === existingButton &&
      existingButton.isConnected;
    if (
      widgets?.parentNode !== this.#navBar ||
      address?.parentNode !== widgets ||
      (existingButton && !adopting)
    ) {
      throw new Error("Tab Atlas toolbar slot is unavailable");
    }
    const extensions = doc.getElementById("unified-extensions-button");
    const anchor =
      extensions?.parentNode === widgets &&
      (address.compareDocumentPosition(extensions) &
        this.#window.Node.DOCUMENT_POSITION_FOLLOWING)
        ? extensions
        : address;
    let button;
    if (adopting) {
      button = this.#button = adoptedSlot.button;
      this.#localized = Boolean(adoptedSlot.localized);
      if (button.previousElementSibling !== anchor) {
        anchor.after(button);
      }
    } else {
      button = this.#button = doc.createXULElement("toolbarbutton");
      button.id = "zoar-atlas-button";
      button.className = "toolbarbutton-1 tabbable";
      button.setAttribute("skipintoolbarset", "true");
      button.setAttribute("overflows", "false");
      button.setAttribute("aria-expanded", "false");
      button.setAttribute("aria-haspopup", "dialog");
      doc.l10n.addResourceIds([FLUENT_RESOURCE]);
      this.#localized = true;
      doc.l10n.setAttributes(button, "zoar-atlas-toggle");
      anchor.after(button);
    }
    if (
      this.#window
        .getComputedStyle(button)
        .getPropertyValue("--zoar-atlas-stylesheet")
        .trim() !== "mounted"
    ) {
      throw new Error("Tab Atlas stylesheet could not be applied");
    }
    button.addEventListener("command", this.#toggle);
    this.#overlayCloseHandler = () => this.close();
    this.#unregister = this.#coordinator?.register(this.#overlayCloseHandler);
    if (adopting && adoptedSlot.pendingOpen) {
      this.#window.queueMicrotask(() => {
        if (!this.#destroyed && !this.#scope) {
          this.open();
        }
      });
    }
  }

  destroy() {
    this.#destroyed = true;
    this.#unregister?.();
    this.#unregister = null;
    this.close();
    this.#button?.removeEventListener("command", this.#toggle);
    this.#button?.remove();
    if (this.#localized) {
      this.#document.l10n.removeResourceIds([FLUENT_RESOURCE]);
      this.#localized = false;
    }
  }

  get isOpen() {
    return Boolean(this.#scope);
  }

  handleShortcut() {
    this.#toggle();
    return true;
  }

  setShortcutHint(spec) {
    if (!this.#button || this.#destroyed) {
      return;
    }
    const aria = formatShortcutForAria(spec);
    const display = formatShortcutForDisplay(spec);
    if (aria) {
      this.#button.setAttribute("aria-keyshortcuts", aria);
    } else {
      this.#button.removeAttribute("aria-keyshortcuts");
    }
    if (display) {
      this.#document.l10n.setAttributes(
        this.#button,
        "zoar-atlas-toggle-with-shortcut",
        { shortcut: display }
      );
    } else {
      this.#document.l10n.setAttributes(this.#button, "zoar-atlas-toggle");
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

  open(folderId) {
    const win = this.#window;
    const doc = this.#document;
    if (this.#destroyed || this.#scope || hasNativeOverlay(win)) {
      return false;
    }
    const browserArea = doc.getElementById("browser");
    const followActive = folderId === undefined;
    folderId ??= null;
    if (!this.#commands) {
      return (
        folderId === null && Boolean(browserArea) && this.#openPrivate(browserArea)
      );
    }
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
    this.#coordinator?.activate(this.#overlayCloseHandler);
    removeClosingAtlasPanel(doc.querySelector("[data-atlas-closing]"));
    const caps = this.#getCapabilities?.() ?? {
      commandCenter: Boolean(this.#openCommandCenter),
      dock: Boolean(this.#openDock),
      radial: Boolean(this.#openRadial),
    };
    const configuredShortcuts = readConfiguredShortcuts();
    const view = new TabAtlasView(
      win,
      this.#fallback,
      caps.commandCenter && Boolean(this.#openCommandCenter),
      caps.dock && Boolean(this.#openDock),
      caps.radial && Boolean(this.#openRadial),
      {
        commandCenter: formatShortcutForAria(configuredShortcuts.commandCenter),
        dock: formatShortcutForAria(configuredShortcuts.dock),
        radial: formatShortcutForAria(configuredShortcuts.radial),
      }
    );
    const { panel } = view;
    const lifetime = new win.AbortController();
    const { signal } = lifetime;
    const scope = (this.#scope = {
      view,
      lifetime,
      folderId,
      workspaceId: snapshot.selectedWorkspaceId,
      selectedWorkspaceId: snapshot.selectedWorkspaceId,
      followActive,
      activeTabId: null,
      ownedPopups: new Set(),
      lastInternalPointerTarget: null,
      editorTransitioning: false,
      reconciling: false,
    });
    const listen = { signal };
    const capture = { signal, capture: true };
    const island = doc.getElementById("zoar-flex-island-surface");
    browserArea.append(panel);
    const place = (initial = false) => {
      if (
        !initial &&
        (doc.hidden ||
          win.innerHeight <= 0 ||
          browserArea.getBoundingClientRect().height <= 0)
      ) {
        // Never dismiss Tab Atlas due to transient occluded/minimized/0px
        // Wayland layout frames while idle; reposition once visible again.
        return;
      }
      if (!positionAtlasPanel(win, browserArea, this.#navBar, island, panel)) {
        this.#close("toggle");
        return;
      }
      const narrow =
        panel.getBoundingClientRect().width < SPATIAL_NARROW_BREAKPOINT;
      panel.toggleAttribute("data-atlas-narrow", narrow);
      if (scope.arrange) {
        if (narrow || !scope.arrange.item.isConnected) {
          view.clearSpatialSlots();
        } else {
          view.showSpatialSlots(
            scope.arrange.grid,
            scope.arrange.cols,
            scope.arrange.dropRows,
            scope.arrange.slot,
            false
          );
        }
      }
    };
    place(true);
    if (signal.aborted) {
      return false;
    }
    this.#button.setAttribute("aria-controls", panel.id);
    this.#button.setAttribute("aria-expanded", "true");
    const observer = new win.ResizeObserver(() => place(false));
    observer.observe(browserArea);
    observer.observe(this.#navBar);
    if (island) {
      observer.observe(island);
    }
    doc.addEventListener(
      "visibilitychange",
      () => {
        if (!doc.hidden) {
          place(false);
        }
      },
      listen
    );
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
    win.gBrowser.tabContainer.addEventListener(
      "TabSelect",
      suspendForNative,
      listen
    );

    const isInsideAtlasOrOwned = (node, event = null) => {
      const checkNode = n => {
        if (!n || typeof n.nodeType !== "number") {
          return false;
        }
        if (panel.contains(n) || this.#button?.contains(n)) {
          return true;
        }
        for (const popup of scope.ownedPopups) {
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
    };

    const isOwnedNativePopup = popupNode => {
      if (!popupNode) {
        return false;
      }
      // Native <select> dropdown owned by a <select> inside Tab Atlas
      // (checks both activeElement and lastInternalPointerTarget for Wayland
      // where popupshowing can fire before focus settles onto the <select>).
      const isSelectPopup =
        popupNode.id === "ContentSelectDropdownPopup" ||
        popupNode.parentElement?.id === "ContentSelectDropdown";
      if (isSelectPopup) {
        const active = doc.activeElement;
        const fromActive =
          active && panel.contains(active) && active.matches?.("select");
        const fromPointer =
          scope.lastInternalPointerTarget &&
          panel.contains(scope.lastInternalPointerTarget) &&
          Boolean(scope.lastInternalPointerTarget.closest?.("select"));
        return Boolean(fromActive || fromPointer);
      }

      // Native form helper / validation / picker popups owned by an active
      // form control inside Tab Atlas (never unrelated browser/content popups).
      if (
        popupNode.id === "DateTimePickerPanel" ||
        popupNode.id === "invalid-form-popup" ||
        popupNode.id === "PopupAutoComplete"
      ) {
        const active = doc.activeElement;
        return Boolean(
          active &&
            panel.contains(active) &&
            active.matches?.("input, textarea, select")
        );
      }

      // Native text-editing context menus (Cut/Copy/Paste/Select All) and
      // their submenus opened directly on an input/control inside Tab Atlas.
      if (popupNode.localName === "menupopup") {
        if (popupNode.triggerNode && panel.contains(popupNode.triggerNode)) {
          return true;
        }
        const parentPopup = popupNode.parentElement?.closest?.("menupopup");
        if (parentPopup && scope.ownedPopups.has(parentPopup)) {
          return true;
        }
        if (popupNode.id === "textbox-contextmenu") {
          const active = doc.activeElement;
          const fromActive =
            active &&
            panel.contains(active) &&
            active.matches?.("input, textarea");
          const fromPointer =
            scope.lastInternalPointerTarget &&
            panel.contains(scope.lastInternalPointerTarget) &&
            Boolean(
              scope.lastInternalPointerTarget.closest?.("input, textarea")
            );
          return Boolean(fromActive || fromPointer);
        }
      }

      return false;
    };

    const trackOwnedPopup = popupNode => {
      scope.ownedPopups.add(popupNode);
      popupNode.addEventListener(
        "popuphidden",
        () => {
          scope.ownedPopups.delete(popupNode);
        },
        { once: true, signal }
      );
    };

    // Outside-click dismissal (preserves clicks inside Tab Atlas, anonymous
    // input internals, and native popups/dropdowns owned by Tab Atlas).
    doc.addEventListener(
      "pointerdown",
      event => {
        if (isInsideAtlasOrOwned(event.target, event)) {
          if (
            event.target &&
            typeof event.target.nodeType === "number" &&
            panel.contains(event.target)
          ) {
            scope.lastInternalPointerTarget = event.target;
          }
          return;
        }
        this.#close();
      },
      capture
    );

    // Outside-focus dismissal (preserves transient focus drops during internal
    // menu->form DOM replacement, Wayland IME activation, and owned popups,
    // while immediately dismissing when focus intentionally leaves Tab Atlas).
    doc.addEventListener(
      "focusin",
      event => {
        if (
          scope.editorTransitioning ||
          scope.reconciling ||
          scope.ownedFilePicker ||
          scope.ownedPopups.size > 0
        ) {
          return;
        }
        const target = event.target;
        if (
          !target ||
          target === doc ||
          target === doc.body ||
          target === doc.documentElement ||
          (target.nodeType === win.Node.ELEMENT_NODE && !target.isConnected)
        ) {
          return;
        }
        if (isInsideAtlasOrOwned(target, event)) {
          return;
        }
        this.#close();
      },
      capture
    );

    // Native security, permission, and external browser overlay priority:
    // dismiss immediately for all unowned overlays while allowing owned form popups.
    observeNativeDismissal(win, browserArea, signal, () => this.#close(), {
      isOwnedPopup: popupNode => {
        if (isOwnedNativePopup(popupNode)) {
          trackOwnedPopup(popupNode);
          return true;
        }
        return false;
      },
    });
    panel.addEventListener(
      "keydown",
      event => {
        if (event.isComposing || event.defaultPrevented) {
          return;
        }
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          if (scope.arrange) {
            this.#cancelArrange(scope, true);
          } else if (scope.closeEditor) {
            this.#cancelEditor(scope);
          } else {
            this.#close("toggle");
          }
          return;
        }
        if (
          scope.arrange &&
          !event.ctrlKey &&
          !event.metaKey &&
          !event.altKey
        ) {
          const arrange = scope.arrange;
          if (!arrange.item.isConnected) {
            this.#cancelArrange(scope, false);
            return;
          }
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            event.stopPropagation();
            this.#commitArrange(scope);
            return;
          }
          const rtl =
            win.getComputedStyle(arrange.grid).direction === "rtl";
          const next = stepSpatialPosition(
            arrange.slot,
            event.key,
            arrange.kind,
            arrange.dropRows,
            rtl
          );
          if (next) {
            event.preventDefault();
            event.stopPropagation();
            arrange.slot = next;
            arrange.item.style.setProperty("--spatial-col", String(next.x));
            arrange.item.style.setProperty("--spatial-row", String(next.y));
            if (!panel.hasAttribute("data-atlas-narrow")) {
              view.showSpatialSlots(
                arrange.grid,
                arrange.cols,
                arrange.dropRows,
                next,
                false
              );
            }
            view.showStatus("zoar-atlas-feedback-arrange", false, {
              row: next.y,
              col: next.x,
            });
          }
        }
      },
      listen
    );
    panel.addEventListener("click", this.#onClick, listen);
    listenForAtlasDrag(
      view,
      signal,
      () => this.#viewSnapshot(scope),
      (command, revision) => this.#execute(scope, command, revision),
      (label, error) => view.showStatus(label, error),
      () => this.#cancelArrange(scope, false)
    );

    const scheduleRender = () => {
      if (!scope.frame) {
        scope.frame = win.requestAnimationFrame(() => {
          scope.frame = null;
          this.#render(scope);
        });
      }
    };
    const unsubscribe = this.#commands.subscribe(scheduleRender);
    // Native icon changes can leave the tab and workspace snapshots unchanged.
    win.gBrowser.tabContainer.addEventListener("TabAttrModified", event => {
      if (event.detail?.changed?.includes("image")) {
        scheduleRender();
      }
    }, listen);
    win.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", scheduleRender, listen);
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

  #openPrivate(browserArea) {
    this.#coordinator?.activate(this.#overlayCloseHandler);
    const win = this.#window;
    const doc = this.#document;
    const browser = win.gBrowser;
    const view = new PrivateTabAtlasView(doc);
    const { panel } = view;
    const lifetime = new win.AbortController();
    const { signal } = lifetime;
    this.#scope = { view, lifetime };
    const capture = { signal, capture: true };
    browserArea.append(panel);

    const island = doc.getElementById("zoar-flex-island-surface");
    const place = (initial = false) => {
      if (
        !initial &&
        (doc.hidden ||
          win.innerHeight <= 0 ||
          browserArea.getBoundingClientRect().height <= 0)
      ) {
        return;
      }
      if (!positionAtlasPanel(win, browserArea, this.#navBar, island, panel)) {
        this.#close("toggle");
      }
    };
    place(true);
    if (signal.aborted) {
      return false;
    }
    const observer = new win.ResizeObserver(() => place(false));
    observer.observe(browserArea);
    observer.observe(this.#navBar);
    if (island) {
      observer.observe(island);
    }
    doc.addEventListener(
      "visibilitychange",
      () => {
        if (!doc.hidden) {
          place(false);
        }
      },
      { signal }
    );
    const render = () => {
      try {
        view.render(browser.nonHiddenTabs, browser.selectedTab);
      } catch (error) {
        this.#fallback(error);
      }
    };
    let frame;
    const scheduleRender = () => {
      frame ??= win.requestAnimationFrame(() => {
        frame = null;
        render();
      });
    };
    signal.addEventListener(
      "abort",
      () => {
        observer.disconnect();
        if (frame != null) {
          win.cancelAnimationFrame(frame);
        }
      },
      { once: true }
    );
    for (const type of [
      "TabOpen",
      "TabClose",
      "TabMove",
      "TabSelect",
      "TabAttrModified",
      "TabHide",
      "TabShow",
      "TabPinned",
      "TabUnpinned",
    ]) {
      browser.tabContainer.addEventListener(type, scheduleRender, { signal });
    }
    win.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", scheduleRender, { signal });

    observeNativeDismissal(win, browserArea, signal, () => this.#close());
    const outsidePointer = event => {
      if (!panel.contains(event.target) && !this.#button.contains(event.target)) {
        this.#close();
      }
    };
    const outsideFocus = event => {
      const target = event.target;
      if (
        !target ||
        target === doc ||
        target === doc.body ||
        target === doc.documentElement ||
        (target.nodeType === win.Node.ELEMENT_NODE && !target.isConnected)
      ) {
        return;
      }
      if (!panel.contains(target) && !this.#button.contains(target)) {
        this.#close();
      }
    };
    doc.addEventListener("pointerdown", outsidePointer, capture);
    doc.addEventListener("focusin", outsideFocus, capture);
    panel.addEventListener(
      "keydown",
      event => {
        if (
          event.key === "Escape" &&
          !event.defaultPrevented &&
          !event.isComposing
        ) {
          event.preventDefault();
          event.stopPropagation();
          this.#close("toggle");
        }
      },
      { signal }
    );
    panel.addEventListener(
      "click",
      event => {
        const button = event.target.closest("button");
        if (button === view.close) {
          this.#close("toggle");
        } else if (button === view.newTab) {
          this.#close();
          doc.getElementById("cmd_newNavigatorTabNoEvent").doCommand();
        } else {
          const tab = view.tabFor(button);
          if (tab && browser.nonHiddenTabs.includes(tab)) {
            browser.selectedTab = tab;
            this.#close("content");
          }
        }
      },
      { signal }
    );
    this.#button.setAttribute("aria-controls", panel.id);
    this.#button.setAttribute("aria-expanded", "true");
    render();
    if (!signal.aborted) {
      view.focus(browser.selectedTab, { reveal: true });
    }
    return !signal.aborted;
  }

  #viewSnapshot(scope, snapshot = this.#commands.getSnapshot()) {
    if (!snapshot || snapshot.selectedWorkspaceId === scope.workspaceId) {
      return snapshot;
    }
    return { ...snapshot, selectedWorkspaceId: scope.workspaceId };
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
      let revealActiveTab = revealLocation ? false : undefined;
      let workspaceId = scope.workspaceId;
      let folderId = scope.folderId;
      if (scope.selectedWorkspaceId !== snapshot.selectedWorkspaceId) {
        // A workspace picker is an explicit navigation action.
        scope.selectedWorkspaceId = snapshot.selectedWorkspaceId;
        scope.followActive = false;
        workspaceId = snapshot.selectedWorkspaceId;
        folderId = null;
        revealActiveTab = false;
      } else if (scope.followActive) {
        const active = activeTabLocation(snapshot);
        workspaceId = active.workspaceId;
        folderId = active.folderId;
        if (
          scope.activeTabId !== active.tabId ||
          scope.workspaceId !== workspaceId ||
          scope.folderId !== folderId
        ) {
          scope.activeTabId = active.tabId;
          revealActiveTab = true;
        }
      } else if (!snapshot.graph.workspaces.some(workspace => workspace.id === workspaceId)) {
        workspaceId = snapshot.selectedWorkspaceId;
        folderId = null;
        revealLocation = true;
        revealActiveTab = false;
      }
      if (scope.workspaceId !== workspaceId || scope.folderId !== folderId) {
        this.#cancelArrange(scope, false);
        scope.closeEditor?.(false);
        scope.closeEditor = null;
      }
      scope.workspaceId = workspaceId;
      scope.reconciling = true;
      try {
        scope.folderId = scope.view.render(this.#viewSnapshot(scope, snapshot), folderId, {
          revealLocation,
          revealActiveTab,
          activity: this.#commands.getTabActivity(),
        });
      } finally {
        scope.reconciling = false;
      }
      if (scope.arrange && !scope.arrange.item.isConnected) {
        this.#cancelArrange(scope, false);
      }
    } catch (error) {
      this.#fallback(error);
    }
  }

  #onClick = event => {
    const scope = this.#scope;
    if (!scope || scope.view.editorHost?.contains(event.target)) {
      return;
    }
    const target = event.target.closest?.("button");
    if (!target || target.disabled) {
      return;
    }
    if (target.dataset.atlasGrip && !scope.busy) {
      if (target.dataset.atlasSuppressClick) {
        delete target.dataset.atlasSuppressClick;
        return;
      }
      if (scope.arrange?.grip === target) {
        this.#commitArrange(scope);
      } else {
        this.#startArrange(scope, target);
      }
      return;
    }
    if (scope.arrange) {
      this.#cancelArrange(scope, false);
    }
    if (Object.hasOwn(target.dataset, "atlasCommandCenter")) {
      this.#openCommandCenter?.();
    } else if (Object.hasOwn(target.dataset, "atlasDock")) {
      this.#close();
      this.#openDock?.();
    } else if (Object.hasOwn(target.dataset, "atlasRadial")) {
      this.#close();
      this.#openRadial?.();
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
        this.#viewSnapshot(scope),
        scope.folderId,
        (command, revision) => {
          scope.editorTransitioning = true;
          try {
            scope.closeEditor(true);
            scope.closeEditor = null;
          } finally {
            scope.editorTransitioning = false;
          }
          this.#execute(scope, command, revision);
        },
        () => this.#cancelEditor(scope),
        scope.lifetime.signal,
        fn => {
          scope.editorTransitioning = true;
          try {
            fn();
          } finally {
            scope.editorTransitioning = false;
          }
        },
        async selectFile => {
          scope.ownedFilePicker = true;
          try {
            return await selectFile();
          } finally {
            scope.ownedFilePicker = false;
          }
        }
      );
      if (!scope.closeEditor) {
        scope.view.showError("zoar-atlas-feedback-target");
      }
    } else if (Object.hasOwn(target.dataset, "atlasFolder")) {
      scope.closeEditor?.(false);
      scope.closeEditor = null;
      scope.view.clearError();
      scope.followActive = false;
      scope.folderId = target.dataset.atlasFolder || null;
      this.#render(scope, true);
    } else if (target.dataset.atlasTab) {
      this.#execute(scope, {
        type: "tab.select",
        tabId: target.dataset.atlasTab,
      });
    }
  };

  #startArrange(scope, grip) {
    this.#cancelArrange(scope, false);
    scope.closeEditor?.(false);
    scope.closeEditor = null;
    scope.view.clearError();
    const item = grip.closest(".zoar-atlas-item");
    const grid = grip.closest(".zoar-atlas-grid[data-atlas-spatial]");
    const snapshot = this.#commands.getSnapshot();
    const kind = grip.dataset.atlasGrip;
    const id = grip.dataset.atlasGripId;
    const cols = Number(grid?.dataset.atlasCols);
    const dropRows = Number(
      grid?.dataset.atlasDropRows || grid?.dataset.atlasRows
    );
    if (!item || !grid || !snapshot?.graph || !kind || !id || !cols) {
      scope.view.showError("zoar-atlas-feedback-target");
      return;
    }
    const origin = {
      x: Number(item.dataset.spatialCol) || 1,
      y: Number(item.dataset.spatialRow) || 1,
    };
    scope.arrange = {
      grip,
      item,
      grid,
      kind,
      id,
      cols,
      dropRows,
      origin,
      slot: { ...origin },
      revision: snapshot.graphRevision,
    };
    grip.setAttribute("aria-pressed", "true");
    item.dataset.atlasArranging = "true";
    if (!scope.view.panel.hasAttribute("data-atlas-narrow")) {
      scope.view.showSpatialSlots(grid, cols, dropRows, origin, false);
    }
    scope.view.showStatus("zoar-atlas-feedback-arrange", false, {
      row: origin.y,
      col: origin.x,
    });
    grip.focus({ preventScroll: true });
  }

  #commitArrange(scope) {
    const arrange = scope.arrange;
    if (!arrange) {
      return;
    }
    scope.arrange = null;
    arrange.grip.setAttribute("aria-pressed", "false");
    delete arrange.item.dataset.atlasArranging;
    scope.view.clearSpatialSlots();
    const current = this.#commands.getSnapshot();
    if (current && current.graphRevision !== arrange.revision) {
      arrange.item.style.setProperty("--spatial-col", String(arrange.origin.x));
      arrange.item.style.setProperty("--spatial-row", String(arrange.origin.y));
      scope.view.showStatus("zoar-atlas-feedback-stale", true);
      return;
    }
    if (
      arrange.slot.x === arrange.origin.x &&
      arrange.slot.y === arrange.origin.y
    ) {
      scope.view.showStatus("zoar-atlas-feedback-unchanged");
      return;
    }
    this.#execute(
      scope,
      arrange.kind === "folder"
        ? {
            type: "folder.setPosition",
            folderId: arrange.id,
            position: arrange.slot,
          }
        : {
            type: "tab.setPosition",
            tabId: arrange.id,
            position: arrange.slot,
          },
      arrange.revision
    );
  }

  #cancelArrange(scope, announce) {
    const arrange = scope.arrange;
    if (!arrange) {
      return;
    }
    scope.arrange = null;
    arrange.grip.setAttribute("aria-pressed", "false");
    delete arrange.item.dataset.atlasArranging;
    arrange.item.style.setProperty("--spatial-col", String(arrange.origin.x));
    arrange.item.style.setProperty("--spatial-row", String(arrange.origin.y));
    scope.view.clearSpatialSlots();
    if (announce) {
      if (arrange.grip.isConnected) {
        arrange.grip.focus({ preventScroll: true });
      }
      scope.view.showStatus("zoar-atlas-feedback-cancelled");
    }
  }

  #cancelEditor(scope) {
    scope.editorTransitioning = true;
    try {
      scope.closeEditor?.(true);
      scope.closeEditor = null;
    } finally {
      scope.editorTransitioning = false;
    }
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
      const pickedWorkspace =
        command.type === "workspace.select" &&
        (status === "applied" || status === "unchanged");
      if (pickedWorkspace) {
        scope.followActive = false;
        scope.selectedWorkspaceId = command.workspaceId;
        scope.workspaceId = command.workspaceId;
        scope.folderId = null;
      }
      if (command.type === "tab.select") {
        scope.view.showError("zoar-atlas-tab-error");
      } else if (status === "applied" && command.type === "tab.close") {
        scope.view.showStatus("zoar-atlas-feedback-tab-closed");
      } else if (status === "applied" && command.type === "tab.pin") {
        scope.view.showStatus(command.pinned ? "zoar-atlas-feedback-tab-pinned" : "zoar-atlas-feedback-tab-unpinned");
      } else if (status === "applied" && command.type === "tab.setFavorite") {
        scope.view.showStatus(
          command.favorite
            ? "zoar-atlas-feedback-tab-favorited"
            : "zoar-atlas-feedback-tab-unfavorited"
        );
      } else {
        showMutationResult(scope.view, result);
      }
      this.#render(scope, pickedWorkspace);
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
    this.#cancelArrange(scope, false);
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
