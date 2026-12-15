/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import {
  TabAtlasController,
  canShowAtlas,
} from "moz-src:///browser/components/zoar/ui/tab-atlas/TabAtlasController.sys.mjs";

import { OverlayCoordinator } from "moz-src:///browser/components/zoar/ui/chrome/NativeOverlay.sys.mjs";
import { ZoarTabStrip } from "moz-src:///browser/components/zoar/ui/chrome/ZoarTabStrip.sys.mjs";
import { CommandCenterController } from "moz-src:///browser/components/zoar/ui/command-center/CommandCenterController.sys.mjs";
import { DynamicDockController } from "moz-src:///browser/components/zoar/ui/navigation/DynamicDockController.sys.mjs";
import { RadialSwitcherController } from "moz-src:///browser/components/zoar/ui/navigation/RadialSwitcherController.sys.mjs";
import {
  observeZoarPreferences,
  resolveNavigationState,
} from "moz-src:///browser/components/zoar/ZoarPreferences.sys.mjs";
import {
  canDispatchZoarShortcut,
  mountZoarKeyset,
  readConfiguredShortcuts,
} from "moz-src:///browser/components/zoar/ZoarShortcuts.sys.mjs";
import {
  SUPPORTED_THEME_IDS,
  THEME_PREF,
  ZOAR_THEME_IDS,
} from "moz-src:///browser/components/zoar/ZoarTheme.sys.mjs";

const MARKER = "data-zoar-chrome";
const TOKEN_STYLESHEET = "chrome://browser/content/zoar/tokens.css";
const NAV_STYLESHEETS = [
  "chrome://browser/content/zoar/icons.css",
  "chrome://browser/content/zoar/tab-atlas.css",
  "chrome://browser/content/zoar/dynamic-dock.css",
  "chrome://browser/content/zoar/radial-switcher.css",
];
const ISLAND_STYLESHEETS = [
  "chrome://browser/content/zoar/chrome.css",
  "chrome://browser/content/zoar/flex-island.css",
  "chrome://browser/content/zoar/command-center.css",
];
const SUSPEND_ATTRIBUTES = [
  "customizing",
  "inFullscreen",
  "inDOMFullscreen",
  "taskbartab",
  "theme-image-in-toolbox",
];

export class ZoarChromeController {
  #window;
  #root;
  #toolbox;
  #navBar;
  #islandSurface;
  #islandLifetime;
  #keysetLifetime;
  #repository;
  #commands;
  #overlays;
  #atlas;
  #commandCenter;
  #dock;
  #radial;
  #tabStrip;
  #signal;
  #accessibilityColors;
  #running = false;
  #customizing = false;
  #baseMounted = false;
  #islandMounted = false;
  #baseSheets = [];
  #islandSheets = [];
  #cleanup = [];

  constructor(window, repository, signal, commands) {
    this.#window = window;
    this.#repository = repository;
    this.#signal = signal;
    this.#commands = commands;
    this.#tabStrip = new ZoarTabStrip(window, commands, error =>
      this.#fallback(error)
    );
  }

  start() {
    const win = this.#window;
    if (
      this.#running ||
      this.#signal.aborted ||
      win.closed ||
      !win.toolbar?.visible ||
      !win.gBrowserInit?.delayedStartupFinished
    ) {
      return;
    }

    const document = win.document;
    this.#root = document.documentElement;
    this.#toolbox = document.getElementById("navigator-toolbox");
    this.#navBar = document.getElementById("nav-bar");
    if (
      document.documentURI !== "chrome://browser/content/browser.xhtml" ||
      this.#root.hasAttribute("taskbartab") ||
      this.#toolbox?.hasAttribute(MARKER) ||
      this.#navBar?.parentElement !== this.#toolbox ||
      !document.getElementById("TabsToolbar") ||
      !win.gURLBar ||
      win.gURLBar !== document.getElementById("urlbar")
    ) {
      return;
    }

    this.#running = true;
    try {
      this.#listen(this.#signal, "abort", this.#stop);
      this.#listen(this.#toolbox, "beforecustomization", () => {
        this.#customizing = true;
        this.#update();
      });
      this.#listen(this.#toolbox, "aftercustomization", () => {
        this.#customizing = false;
        this.#update();
      });
      this.#listen(win, "fullscreen", this.#update);
      this.#listen(win, "MozPointerLockExited", this.#update);
      Services.obs.addObserver(this.#update, "pointer-lock-entered");
      this.#cleanup.push(() =>
        Services.obs.removeObserver(this.#update, "pointer-lock-entered")
      );
      this.#accessibilityColors = win.matchMedia(
        "(forced-colors: active), (prefers-contrast)"
      );
      this.#listen(this.#accessibilityColors, "change", this.#update);

      const observer = new win.MutationObserver(this.#update);
      observer.observe(this.#root, { attributeFilter: SUSPEND_ATTRIBUTES });
      this.#cleanup.push(() => observer.disconnect());

      Services.prefs.addObserver(THEME_PREF, this.#update);
      this.#cleanup.push(() =>
        Services.prefs.removeObserver(THEME_PREF, this.#update)
      );
      this.#cleanup.push(observeZoarPreferences(this.#update));
      this.#cleanup.push(this.#repository.subscribe(this.#update));
      if (this.#commands) {
        this.#cleanup.push(this.#commands.subscribe(this.#syncNavigation));
      }
      this.#update();
    } catch (error) {
      this.#fallback(error);
    }
  }

  #listen(target, type, listener) {
    target.addEventListener(type, listener);
    this.#cleanup.push(() => target.removeEventListener(type, listener));
  }

  #update = () => {
    if (!this.#running || this.#signal.aborted || this.#window.closed) {
      return;
    }
    try {
      const { health } = this.#repository.getSnapshot();
      const nav = resolveNavigationState();
      const themeId = Services.prefs.getStringPref(
        THEME_PREF,
        ZOAR_THEME_IDS.system
      );
      const canPresent =
        (health === "ready" || health === "recovered") &&
        !this.#customizing &&
        !this.#window.fullScreen &&
        !this.#window.PointerLock?.isActive &&
        !this.#accessibilityColors.matches &&
        !SUSPEND_ATTRIBUTES.some(attr => this.#root.hasAttribute(attr)) &&
        SUPPORTED_THEME_IDS.has(themeId) &&
        nav.effective.anyCustomUi;

      if (!canPresent) {
        this.#unmountAll();
        return;
      }

      if (!this.#baseMounted) {
        this.#mountBase(nav.effective.flexIsland);
      } else if (nav.effective.flexIsland) {
        if (!this.#islandMounted) {
          this.#mountIsland();
        }
      } else if (this.#islandMounted) {
        this.#unmountIsland();
      }
      this.#syncNavigation();
    } catch (error) {
      this.#fallback(error);
    }
  };

  loadStyleSheet(uri) {
    this.#window.windowUtils.loadSheetUsingURIString(
      uri,
      Ci.nsIDOMWindowUtils.AUTHOR_SHEET
    );
  }

  #removeStyleSheets(list) {
    for (const uri of list.splice(0).reverse()) {
      try {
        this.#window.windowUtils.removeSheetUsingURIString(
          uri,
          Ci.nsIDOMWindowUtils.AUTHOR_SHEET
        );
      } catch {
        // A failed load or a destroyed document may have no associated sheet.
      }
    }
  }

  #mountBase(withIsland) {
    this.#baseSheets.push(TOKEN_STYLESHEET);
    this.loadStyleSheet(TOKEN_STYLESHEET);
    if (withIsland) {
      this.#mountIsland();
    }
    for (const uri of NAV_STYLESHEETS) {
      this.#baseSheets.push(uri);
      this.loadStyleSheet(uri);
    }
    this.#baseMounted = true;
  }

  #mountIsland() {
    if (this.#toolbox.hasAttribute(MARKER)) {
      throw new Error("Zoar chrome marker is already in use");
    }
    for (const uri of ISLAND_STYLESHEETS) {
      this.#islandSheets.push(uri);
      this.loadStyleSheet(uri);
    }
    this.#toolbox.setAttribute(MARKER, "");
    this.#islandMounted = true;

    const style = this.#window.getComputedStyle(this.#navBar);
    const urlBarStyle = this.#window.getComputedStyle(this.#window.gURLBar);
    if (
      style.getPropertyValue("--zoar-space-unit").trim() !== "4px" ||
      style.getPropertyValue("--zoar-chrome-stylesheet").trim() !== "mounted" ||
      urlBarStyle.getPropertyValue("--zoar-flex-island-stylesheet").trim() !==
        "mounted"
    ) {
      throw new Error("Zoar chrome styles could not be applied");
    }
    this.#islandSurface = this.#window.document.createXULElement("box");
    this.#islandSurface.id = "zoar-flex-island-surface";
    this.#islandSurface.setAttribute("aria-hidden", "true");
    this.#islandSurface.setAttribute("skipintoolbarset", "true");
    this.#navBar.append(this.#islandSurface);

    const win = this.#window;
    const urlbar = win.gURLBar;
    const { inputField } = urlbar;
    this.#islandLifetime = new win.AbortController();
    const { signal } = this.#islandLifetime;
    const enterSearch = () => this.#navBar.setAttribute("data-zoar-search", "");
    const exitSearch = () => this.#navBar.removeAttribute("data-zoar-search");
    inputField.addEventListener("input", enterSearch, { signal });
    inputField.addEventListener(
      "pointerdown",
      event => {
        if (event.button === 0) {
          enterSearch();
        }
      },
      { signal }
    );
    inputField.addEventListener("blur", exitSearch, { signal });
    win.document.addEventListener(
      "command",
      event => {
        if (event.target.id === "Browser:OpenLocation") {
          enterSearch();
        }
      },
      { signal, capture: true }
    );
    urlbar.addEventListener("SetURI", exitSearch, { signal });
    let resultsWereOpen = urlbar.hasAttribute("open");
    const resultsObserver = new win.MutationObserver(() => {
      const resultsOpen = urlbar.hasAttribute("open");
      if (resultsWereOpen && !resultsOpen) {
        exitSearch();
      }
      resultsWereOpen = resultsOpen;
    });
    resultsObserver.observe(urlbar, { attributeFilter: ["open"] });
    signal.addEventListener("abort", () => resultsObserver.disconnect(), {
      once: true,
    });
    urlbar.addEventListener(
      "keydown",
      event => {
        if (event.key === "Escape" && !event.isComposing) {
          win.queueMicrotask(() => {
            if (!signal.aborted && !urlbar.view.isOpen) {
              exitSearch();
            }
          });
        }
      },
      { signal, capture: true }
    );
  }

  #unmountIsland() {
    this.#commandCenter?.destroy();
    this.#commandCenter = null;
    this.#islandLifetime?.abort();
    this.#islandLifetime = null;
    this.#navBar?.removeAttribute("data-zoar-search");
    this.#islandSurface?.remove();
    this.#islandSurface = null;
    if (this.#islandMounted) {
      this.#toolbox?.removeAttribute(MARKER);
      this.#islandMounted = false;
    }
    this.#removeStyleSheets(this.#islandSheets);
  }

  #syncNavigation = () => {
    if (!this.#baseMounted || !this.#commands) {
      return;
    }
    try {
      const snapshot = this.#commands.getSnapshot();
      if (!canShowAtlas(snapshot)) {
        this.#unmountNavigation();
        return;
      }

      const nav = resolveNavigationState();
      if (!this.#overlays) {
        this.#overlays = new OverlayCoordinator();
      }

      // Tab Atlas
      if (nav.effective.atlas) {
        if (!this.#atlas) {
          this.#atlas = new TabAtlasController(
            this.#window,
            this.#navBar,
            this.#commands,
            error => this.#fallback(error),
            () => this.#commandCenter?.open(),
            this.#overlays,
            () => this.#dock?.open(),
            () => this.#radial?.open(),
            () => ({
              commandCenter: Boolean(this.#commandCenter),
              dock: Boolean(this.#dock),
              radial: Boolean(this.#radial),
            })
          );
          this.#atlas.mount();
        }
      } else if (this.#atlas) {
        try {
          this.#atlas.destroy();
        } catch (error) {
          console.warn("Zoar could not release the Tab Atlas", error);
        }
        this.#atlas = null;
      }

      // Dynamic Dock
      if (nav.effective.dock) {
        if (!this.#dock) {
          this.#dock = new DynamicDockController(
            this.#window,
            this.#commands,
            this.#overlays,
            folderId => this.#atlas?.open(folderId),
            () => this.#radial?.open(),
            error => this.#fallback(error)
          );
          this.#dock.mount();
        }
      } else if (this.#dock) {
        this.#dock.destroy();
        this.#dock = null;
      }

      // Radial Tab Switcher
      if (nav.effective.radial) {
        if (!this.#radial) {
          this.#radial = new RadialSwitcherController(
            this.#window,
            this.#commands,
            this.#overlays,
            error => this.#fallback(error)
          );
          this.#radial.mount();
        }
      } else if (this.#radial) {
        this.#radial.destroy();
        this.#radial = null;
      }

      // Command Center (requires Flex Island surface)
      if (nav.effective.commandCenter && this.#islandMounted) {
        if (!this.#commandCenter) {
          this.#commandCenter = new CommandCenterController(
            this.#window,
            this.#navBar,
            this.#commands,
            this.#atlas,
            error => this.#fallback(error),
            this.#overlays,
            () => this.#dock?.open(),
            () => this.#radial?.open(),
            () => ({
              atlas: Boolean(this.#atlas),
              dock: Boolean(this.#dock),
              radial: Boolean(this.#radial),
            })
          );
          this.#commandCenter.mount();
        } else {
          this.#commandCenter.setAtlas(this.#atlas);
        }
      } else if (this.#commandCenter) {
        this.#commandCenter.destroy();
        this.#commandCenter = null;
      }

      // Tab strip & AppMenu controls (automatically yields to native strip when zeroTab is off or blocked)
      if (!this.#tabStrip.mounted) {
        this.#tabStrip.mount();
      }
      this.#tabStrip.refresh(nav.effective.zeroTab);

      // Unified native <keyset id="zoar-keyset"> for active Zoar shortcuts
      this.#syncKeyset();
    } catch (error) {
      this.#fallback(error);
    }
  };

  #syncKeyset() {
    this.#keysetLifetime?.abort();
    this.#keysetLifetime = null;
    if (!this.#baseMounted || this.#window.closed) {
      return;
    }
    const win = this.#window;
    const configured = readConfiguredShortcuts();
    const activeBindings = {
      commandCenter: this.#commandCenter ? configured.commandCenter : "",
      dock: this.#dock ? configured.dock : "",
      radial: this.#radial ? configured.radial : "",
    };
    const handlers = {
      commandCenter: () => {
        if (!this.#commandCenter) {
          return;
        }
        const cmdInput = win.document.getElementById("zoar-command-input");
        if (
          !canDispatchZoarShortcut(win, {
            allowActiveElement: this.#commandCenter.isOpen ? cmdInput : null,
          })
        ) {
          return;
        }
        this.#commandCenter.handleShortcut();
      },
      dock: () => {
        if (!this.#dock) {
          return;
        }
        const active = win.document.activeElement;
        const dockPanel = win.document.getElementById("zoar-dynamic-dock");
        if (
          !canDispatchZoarShortcut(win, {
            allowActiveElement:
              this.#dock.isOpen && dockPanel?.contains(active) ? active : null,
          })
        ) {
          return;
        }
        this.#dock.handleShortcut();
      },
      radial: () => {
        if (!this.#radial) {
          return;
        }
        const active = win.document.activeElement;
        const radialPanel = win.document.getElementById("zoar-radial-switcher");
        if (
          !canDispatchZoarShortcut(win, {
            allowActiveElement:
              this.#radial.isOpen && radialPanel?.contains(active)
                ? active
                : null,
          })
        ) {
          return;
        }
        this.#radial.handleShortcut();
      },
    };
    this.#keysetLifetime = new win.AbortController();
    mountZoarKeyset(win, activeBindings, handlers, this.#keysetLifetime.signal);
  }

  #unmountNavigation() {
    this.#keysetLifetime?.abort();
    this.#keysetLifetime = null;
    this.#tabStrip.unmount();
    this.#radial?.destroy();
    this.#radial = null;
    this.#dock?.destroy();
    this.#dock = null;
    this.#commandCenter?.destroy();
    this.#commandCenter = null;
    if (this.#atlas) {
      try {
        this.#atlas.destroy();
      } catch (error) {
        console.warn("Zoar could not release the Tab Atlas", error);
      }
      this.#atlas = null;
    }
    this.#overlays?.closeAll();
    this.#overlays = null;
  }

  #unmountAll() {
    this.#unmountNavigation();
    this.#unmountIsland();
    if (this.#baseMounted) {
      this.#baseMounted = false;
    }
    this.#removeStyleSheets(this.#baseSheets);
  }

  #stop = () => {
    this.#running = false;
    this.#unmountAll();
    for (const dispose of this.#cleanup.splice(0).reverse()) {
      try {
        dispose();
      } catch (error) {
        console.warn(
          "Zoar chrome could not release a presentation listener",
          error
        );
      }
    }
  };

  #fallback(error) {
    this.#stop();
    console.warn("Zoar chrome fell back to native presentation", error);
  }
}
