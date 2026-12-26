/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { hasNativeOverlay } from "moz-src:///browser/components/zoar/ui/chrome/NativeOverlay.sys.mjs";
import { openZoarFocusSettings } from "moz-src:///browser/components/zoar/ZoarAboutSettings.sys.mjs";
import {
  buildCommandChoices,
  resolveCommandTarget,
  searchCommandChoices,
} from "moz-src:///browser/components/zoar/ui/command-center/CommandSearch.sys.mjs";
import { CommandCenterView } from "moz-src:///browser/components/zoar/ui/command-center/CommandCenterView.sys.mjs";

const SEARCH_DELAY = 40;
const NATIVE_SEARCH = new Set(["Browser:OpenLocation", "Tools:Search"]);

export class CommandCenterController {
  #window;
  #document;
  #navBar;
  #commands;
  #atlas;
  #fallback;
  #coordinator;
  #openDock;
  #openRadial;
  #getCapabilities;
  #unregister;
  #lifetime;
  #actions;
  #scope;

  constructor(
    window,
    navBar,
    commands,
    atlas,
    fallback,
    coordinator = null,
    openDock = null,
    openRadial = null,
    getCapabilities = null
  ) {
    this.#window = window;
    this.#document = window.document;
    this.#navBar = navBar;
    this.#commands = commands;
    this.#atlas = atlas;
    this.#fallback = fallback;
    this.#coordinator = coordinator;
    this.#openDock = openDock;
    this.#openRadial = openRadial;
    this.#getCapabilities = getCapabilities;
  }

  setAtlas(atlas) {
    this.#atlas = atlas;
  }

  get isOpen() {
    return Boolean(this.#scope);
  }

  mount() {
    const win = this.#window;
    this.#lifetime = new win.AbortController();
    this.#unregister = this.#coordinator?.register(() => this.close(false));
  }

  #buildActions() {
    const win = this.#window;
    const doc = this.#document;
    const newTab = doc.getElementById("cmd_newNavigatorTabNoEvent");
    const caps = this.#getCapabilities?.() ?? {
      atlas: Boolean(this.#atlas),
      dock: Boolean(this.#openDock),
      radial: Boolean(this.#openRadial),
    };
    return [
      newTab && {
        id: "new-tab",
        icon: "new-tab",
        run: () => newTab.doCommand(),
      },
      caps.atlas &&
        this.#atlas && {
          id: "atlas",
          icon: "atlas",
          run: () => this.#atlas?.open(),
        },
      win.openTrustedLinkIn && {
        id: "zoar-settings",
        icon: "settings",
        run: () => openZoarFocusSettings(win),
      },
      win.openPreferences && {
        id: "settings",
        icon: "settings",
        run: () => win.openPreferences(),
      },
      win.DownloadsPanel?.showPanel && {
        id: "downloads",
        icon: "downloads",
        run: () => win.DownloadsPanel.showPanel(true),
      },
      caps.dock &&
        this.#openDock && {
          id: "dock",
          icon: "dock",
          run: () => this.#openDock(),
        },
      caps.radial &&
        this.#openRadial && {
          id: "radial",
          icon: "radial",
          run: () => this.#openRadial(),
        },
    ].filter(Boolean);
  }

  destroy() {
    this.close();
    this.#unregister?.();
    this.#unregister = null;
    this.#lifetime?.abort();
    this.#lifetime = null;
    this.#actions = null;
  }

  handleShortcut() {
    if (this.#scope) {
      if (this.#scope.composing) {
        return false;
      }
      this.close(true);
      return true;
    }
    return this.open();
  }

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
    try {
      const editable = win.gURLBar.inputField.closest(".urlbar-input-box");
      const browserArea = doc.getElementById("browser");
      const island = doc.getElementById("zoar-flex-island-surface");
      if (
        !editable ||
        !browserArea ||
        !island ||
        browserArea.clientHeight < 160
      ) {
        return false;
      }
      const view = new CommandCenterView(doc);
      const lifetime = new win.AbortController();
      const origin = doc.activeElement;
      this.#coordinator?.activate(null);
      this.#atlas?.close();
      this.#actions = this.#buildActions();
      const scope = (this.#scope = { view, lifetime, origin, generation: 0 });
      this.#navBar.setAttribute("data-zoar-command", "");
      editable.before(view.field);
      browserArea.append(view.panel);
      if (
        win
          .getComputedStyle(view.field)
          .getPropertyValue("--zoar-command-stylesheet")
          .trim() !== "mounted"
      ) {
        throw new Error("Zoar Command Center stylesheet could not be applied");
      }
      this.#listen(scope, browserArea, island);
      if (lifetime.signal.aborted) {
        return false;
      }
      view.input.focus({ preventScroll: true });
      this.#localize(scope).catch(error => {
        if (!lifetime.signal.aborted) {
          this.#fallback(error);
        }
      });
      return true;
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
    this.#window.clearTimeout(scope.timer);
    this.#navBar.removeAttribute("data-zoar-command");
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

  #listen(scope, browserArea, island) {
    const win = this.#window;
    const doc = this.#document;
    const {
      view,
      lifetime: { signal },
    } = scope;
    const listen = { signal };
    const capture = { signal, capture: true };
    const place = () => {
      const anchor = island.getBoundingClientRect();
      const address = win.gURLBar.getBoundingClientRect();
      const rect = anchor.width ? anchor : address;
      const area = browserArea.getBoundingClientRect();
      const top = Math.max(
        area.top,
        this.#navBar.getBoundingClientRect().bottom
      );
      const room = Math.min(area.bottom, win.innerHeight) - top;
      if (room < 160) {
        this.close();
        return;
      }
      view.panel.style.setProperty(
        "--command-center",
        `${rect.left + rect.width / 2}px`
      );
      view.panel.style.setProperty("--command-width", `${rect.width}px`);
      view.panel.style.setProperty("--command-top", `${top}px`);
      view.panel.style.setProperty("--command-space", `${room}px`);
    };
    const resize = new win.ResizeObserver(place);
    resize.observe(browserArea);
    resize.observe(this.#navBar);
    resize.observe(island);
    signal.addEventListener("abort", () => resize.disconnect(), { once: true });
    place();
    if (signal.aborted) {
      return;
    }

    const outside = ({ target }) => {
      if (!view.field.contains(target) && !view.panel.contains(target)) {
        this.close();
      }
    };
    doc.addEventListener("pointerdown", outside, capture);
    doc.addEventListener("focusin", outside, capture);
    doc.addEventListener(
      "popupshowing",
      event => {
        if (event.target.localName !== "tooltip") {
          this.close();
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
          this.close();
        }
      },
      capture
    );
    doc.addEventListener(
      "command",
      event => {
        if (NATIVE_SEARCH.has(event.target.id)) {
          this.close();
        }
      },
      capture
    );
    win.addEventListener("DOMWillOpenModalDialog", () => this.close(), capture);
    win.gBrowser.tabContainer.addEventListener(
      "TabSelect",
      () => {
        if (!scope.selectingTab) {
          this.close();
        }
      },
      listen
    );
    const types = new win.MutationObserver(() => {
      if (
        win.gURLBar.hasAttribute("open") ||
        win.gBrowser.selectedBrowser?.hasAttribute("tabDialogShowing")
      ) {
        this.close();
      }
    });
    types.observe(win.gURLBar, { attributeFilter: ["open"] });
    types.observe(browserArea, {
      subtree: true,
      attributeFilter: ["tabDialogShowing"],
    });
    signal.addEventListener("abort", () => types.disconnect(), { once: true });

    const schedule = () => this.#schedule(scope);
    const unsubscribe = this.#commands.subscribe(schedule);
    signal.addEventListener("abort", unsubscribe, { once: true });
    view.input.addEventListener(
      "input",
      () => {
        scope.message = null;
        schedule();
      },
      listen
    );
    view.input.addEventListener(
      "compositionstart",
      () => {
        scope.composing = true;
        schedule();
      },
      listen
    );
    view.input.addEventListener(
      "compositionend",
      () => {
        scope.composing = false;
        schedule();
      },
      listen
    );
    view.field.addEventListener(
      "keydown",
      event => this.#onKey(event, scope),
      listen
    );
    view.closeButton.addEventListener("click", () => this.close(true), listen);
    view.panel.addEventListener(
      "mousedown",
      event => {
        if (
          event.button === 0 &&
          event.target.closest("[data-command-choice]")
        ) {
          event.preventDefault();
        }
      },
      listen
    );
    view.panel.addEventListener(
      "click",
      event => {
        const key = event.target.closest("[data-command-choice]")?.dataset
          .commandChoice;
        this.#select(scope, key).catch(this.#fallback);
      },
      listen
    );
  }

  async #localize(scope) {
    const actions = this.#actions;
    const labels = await this.#document.l10n.formatValues(
      actions.map(action => ({ id: `zoar-command-action-${action.id}` }))
    );
    if (!scope.lifetime.signal.aborted) {
      scope.catalog = actions.map((action, i) => ({
        ...action,
        title: labels[i],
      }));
      this.#schedule(scope, 0);
    }
  }

  #schedule(scope, delay = SEARCH_DELAY) {
    const win = this.#window;
    win.clearTimeout(scope.timer);
    const generation = ++scope.generation;
    scope.view.setBusy(true);
    if (scope.composing || !scope.catalog) {
      return;
    }
    scope.timer = win.setTimeout(() => this.#render(scope, generation), delay);
  }

  #render(scope, generation) {
    if (scope.lifetime.signal.aborted || generation !== scope.generation) {
      return;
    }
    try {
      const { view } = scope;
      const snapshot = this.#commands.getSnapshot();
      if (snapshot !== scope.snapshot) {
        scope.snapshot = snapshot;
        scope.choices = snapshot?.graph
          ? buildCommandChoices(snapshot, scope.catalog)
          : [];
      }
      scope.query = view.input.value;
      view.render(
        searchCommandChoices(scope.choices, scope.query),
        view.activeKey
      );
      if (scope.message) {
        view.showStatus(scope.message);
      }
      scope.rendered = generation;
    } catch (error) {
      this.#fallback(error);
    }
  }

  #onKey(event, scope) {
    if (event.isComposing || scope.composing || event.keyCode === 229) {
      return;
    }
    if (event.key === "Escape") {
      this.close(true);
    } else if (event.target !== scope.view.input) {
      return;
    } else if (event.key === "Enter") {
      if (scope.catalog && scope.rendered !== scope.generation) {
        this.#window.clearTimeout(scope.timer);
        this.#render(scope, scope.generation);
      }
      this.#select(scope, scope.view.activeKey).catch(this.#fallback);
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      scope.view.move(event.key === "ArrowDown" ? 1 : -1);
    } else {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
  }

  async #select(scope, key) {
    const choice = scope.view.getChoice(key);
    if (
      !choice ||
      scope !== this.#scope ||
      scope.busy ||
      scope.composing ||
      hasNativeOverlay(this.#window)
    ) {
      return;
    }
    if (
      scope.view.input.value !== scope.query &&
      !searchCommandChoices([choice], scope.view.input.value).length
    ) {
      return;
    }
    if (choice.kind === "command") {
      const action = this.#actions.find(item => item.id === choice.id);
      this.close();
      action.run();
      return;
    }
    const target = resolveCommandTarget(this.#commands.getSnapshot(), choice);
    if (!target) {
      this.#stale(scope);
      return;
    }
    scope.busy = true;
    scope.selectingTab = choice.kind === "tab";
    try {
      const result = await this.#commands.execute(
        target,
        scope.lifetime.signal
      );
      if (scope !== this.#scope) {
        return;
      }
      if (choice.kind === "tab" && result.status === "applied") {
        this.close();
        this.#window.gBrowser.selectedBrowser.focus();
      } else if (
        choice.kind !== "tab" &&
        ["applied", "unchanged"].includes(result.status) &&
        this.#commands.getSnapshot()?.selectedWorkspaceId ===
          target.workspaceId &&
        resolveCommandTarget(this.#commands.getSnapshot(), choice)
      ) {
        this.close();
        this.#atlas.open(choice.kind === "folder" ? choice.id : null);
      } else {
        this.#stale(
          scope,
          result.status === "partial"
            ? "zoar-command-workspace-failed"
            : undefined
        );
      }
    } finally {
      scope.busy = false;
      scope.selectingTab = false;
    }
  }

  #stale(scope, message = "zoar-command-stale") {
    scope.message = message;
    scope.view.showStatus(scope.message);
    this.#schedule(scope, 0);
  }
}
